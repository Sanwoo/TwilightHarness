/**
 * Module: app/profile-resources-workspace
 * Responsibility: bind profile project/session state to workspace file tools and register Pi lifecycle observers.
 * Boundary: closures call into the assembled resource set lazily; no file authorization policy lives here.
 */
import type { ImageAttachmentRef } from '@workspace/shared/capabilities'
import { basename, join } from 'node:path'
import { operationApprovals } from '../execution/approvals/operation-approvals.ts'
import { createPiLifecycle, type PiLifecycle } from '../execution/agent/pi-lifecycle.ts'
import { resolveWorkspaceTarget } from '../resources/workspace/workspace-fs.ts'
import { verifyWorktreeIdentity } from '../capabilities/worktrees/worktree-identity.ts'
import { createWorkspaceFiles, type WorkspaceFiles } from '../resources/workspace/workspace-tools.ts'
import type { WorkspaceHost } from '../resources/workspace/workspace-tool-context.ts'
import { containsPath } from '../storage/path-containment.ts'
import { LocalOperationError } from '../storage/local-error.ts'
import type { ProjectState } from '../storage/profile-storage-schema.ts'
import type { ProfileCapabilityStores, ProfileHistoryStores } from './profile-resources-stores.ts'
import type { ProfileResourceScope, ProfileScopeGuard, ProfileResources } from './profile-resources-types.ts'

/** Inputs used to construct workspace tools and Pi lifecycle observers for one profile. */
export interface ProfileWorkspaceInput {
  directory: string
  scope: ProfileResourceScope
  guard: ProfileScopeGuard
  readProject: (id: string) => ProjectState
  conversations: ProfileHistoryStores['conversations']
  journal: ProfileHistoryStores['journal']
  models: ProfileCapabilityStores['models']
  skills: ProfileCapabilityStores['skills']
  imagePaths: Map<string, ImageAttachmentRef>
  resources: () => ProfileResources
}

/** Workspace files service and Pi lifecycle initialized for one scope. */
export interface ProfileWorkspaceBundle {
  workspace: WorkspaceFiles
  lifecycle: PiLifecycle
}

const workspaceCwdForProfile = (input: ProfileWorkspaceInput): ((taskId: string, sessionId?: string) => string | undefined) => {
  return (taskId, sessionId): string | undefined => {
    const resources = input.resources()
    const child = sessionId ? resources.readTask(taskId).children.find((row) => row.work?.agent.sessionId === sessionId)?.work?.subagent : undefined
    if (child) return child.cwd
    const conversation = input.conversations.find(taskId)
    if (conversation?.pendingWorktree && !conversation.worktree) throw new LocalOperationError('Worktree 尚未创建成功，当前会话不能在原目录执行。')
    if (conversation?.worktree && conversation.cwd && containsPath(conversation.worktree.path, conversation.cwd)) {
      const project = input.readProject(conversation.projectId)
      ;[conversation.worktree.path, conversation.worktree.gitCommonDir, conversation.worktree.gitDirectory].forEach((path) => resolveWorkspaceTarget(project.id, path, path, project.grants))
      verifyWorktreeIdentity(conversation.worktree)
    }
    return conversation?.cwd
  }
}

const workspaceSetCwdForProfile = (input: ProfileWorkspaceInput): ((taskId: string, cwd: string, sessionId?: string) => Promise<void>) => {
  return async (taskId, cwd, sessionId): Promise<void> => {
    const resources = input.resources()
    const child = sessionId ? resources.readTask(taskId).children.find((row) => row.work?.agent.sessionId === sessionId && row.work.subagent) : undefined
    if (child) {
      await resources.updateTask(taskId, (saved) => ({
        ...saved,
        children: saved.children.map((row) => (row.id === child.id ? { ...row, work: { ...row.work!, subagent: { ...row.work!.subagent!, cwd } } } : row)),
      }))
      return
    }
    const session = input.conversations.find(taskId)
    if (!session) throw new Error('Workspace requires an existing Session')
    await input.conversations.update(session.id, (saved) => ({ ...saved, cwd }))
  }
}

const workspaceSaveImageForProfile = (
  input: ProfileWorkspaceInput,
): ((
  projectId: string,
  target: import('@workspace/shared/resources').WorkspaceTarget,
  bytes: Buffer,
  mediaType: import('../resources/attachments/chat-image.ts').ChatImageType,
) => Promise<ImageAttachmentRef>) => {
  return async (projectId, target, bytes, mediaType): Promise<ImageAttachmentRef> => {
    const row = input.readProject(projectId)
    if (!row.permissions.fileAccess || !row.grants.some((grant) => grant.id === target.grantId && grant.active)) throw new Error('Workspace image authorization revoked')
    return (await input.resources().importChatImages({ ...input.scope, projectId }, [{ name: basename(target.path).slice(0, 160), data: bytes, mediaType }]))[0]!.image!
  }
}

const createProfileWorkspaceHost = (input: ProfileWorkspaceInput): WorkspaceHost => ({
  searchOutputDirectory: join(input.directory, 'cache', 'search-output'),
  project: (id) => {
    input.guard(input.scope)
    return input.readProject(id)
  },
  cwd: workspaceCwdForProfile(input),
  setCwd: workspaceSetCwdForProfile(input),
  grantIds: (taskId, sessionId) =>
    input
      .resources()
      .readTask(taskId)
      .children.find((row) => row.work?.agent.sessionId === sessionId)?.work?.subagent?.grantIds,
  preset: (taskId, sessionId) => operationApprovals(input.resources()).policy(taskId, sessionId)?.preset ?? 'workspace-write',
  artifact: (projectId, bytes) => input.resources().writeArtifact({ ...input.scope, projectId }, bytes),
  attachment: (projectId, path) => {
    const ref = input.imagePaths.get(`${projectId}/${path}`)
    return ref ? { ref, data: input.resources().readImageAttachment(projectId, ref).data } : undefined
  },
  saveImage: workspaceSaveImageForProfile(input),
})

/** Create workspace file tools and Pi lifecycle observers wired to the profile resource set. */
export const createProfileWorkspaceBundle = (input: ProfileWorkspaceInput): ProfileWorkspaceBundle => {
  const workspace = createWorkspaceFiles(createProfileWorkspaceHost(input))
  const lifecycle = createPiLifecycle(input.journal)
  lifecycle.on('afterExecute', async ({ name, result }): Promise<void> => {
    if (['write', 'edit'].includes(name) && !result.error) input.skills.filesystem.invalidate()
  })
  lifecycle.on('prepareRequest', async (lifecycleInput): Promise<void> => {
    if (lifecycleInput.state.agent?.mode === 'real') await input.models.prepare(lifecycleInput.state.agent.model)
  })
  lifecycle.on('beforeExecute', async (lifecycleInput): Promise<void> => lifecycleInput.tool.workspace?.beforeExecute())
  lifecycle.on('afterExecute', async (lifecycleInput): Promise<void> => lifecycleInput.tool.workspace?.afterExecute(lifecycleInput.result))
  return { workspace, lifecycle }
}
