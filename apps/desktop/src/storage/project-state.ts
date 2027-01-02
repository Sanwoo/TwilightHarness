import type { LocalCommitInput, LocalFile, LocalInput, LocalOutput, LocalProject, LocalScopeInput, LocalSnapshot } from '@workspace/shared/shell'
import { canonicalJson } from '@workspace/shared/common'
import { normalizeNetworkAllowlist } from '@workspace/shared/tasks'
import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { containsPath } from './path-containment.ts'
import { LocalOperationError } from '../kernel/errors/domain-error.ts'
import type { CapabilityResources, ConversationResources, ExecutionResources, ProfileScopeResources, ProjectResources, TaskApi, WorkspaceResources } from '../kernel/contracts/profile.ts'
import { operationApprovals } from '../execution/approvals/operation-approvals.ts'
import type { WorkflowHost } from '../automation/workflows/workflow-host.ts'
import { type ReadonlyState } from './durable-store.ts'
import { deleteBlob, grantDirectory, projectFolderName, resolveDirectoryGrant, type DirectoryGrantTarget } from './local-files.ts'
import type { DirectoryGrant, ProjectState, ProjectsState } from './profile-storage-schema.ts'
type ProjectStateOwner = Pick<ProfileScopeResources, 'scope' | 'projectSnapshot' | 'revision'> &
  Pick<ConversationResources, 'conversations'> &
  Pick<TaskApi, 'readTask'> &
  Pick<ExecutionResources, 'executionSettings'> &
  Pick<CapabilityResources, 'ptc' | 'processes'> & { workflow?: Pick<WorkflowHost, 'cancel'> | undefined } & Pick<WorkspaceResources, 'workspace'>
interface ProjectOperationsContext {
  artifacts: string
  guard: (input: LocalScopeInput) => void
  readProject: (id: string) => ProjectState
  project: (state: ProjectsState, id: string) => ProjectState
  change: (input: LocalCommitInput, update: (state: ProjectsState) => void) => Promise<LocalSnapshot>
  snapshot: () => LocalSnapshot
  owner: () => ProjectStateOwner
}

/** Apply a domain change to the caller's single durable-store candidate. */
export const changeProjectState = (state: ProjectsState, update: (state: ProjectsState) => void): ProjectsState => {
  update(state)
  state.revision++
  state.sequence++
  return state
}

/** Create project metadata; folder-backed projects start with their root directory grant. */
export const newLocalProject = (name: string, id: string = randomUUID(), grant?: DirectoryGrant): ProjectState => ({
  id,
  name,
  permissions: { fileAccess: !!grant },
  networkAllowlist: [],
  grants: grant ? [grant] : [],
  files: [],
})

/** Reuse a project already anchored to the same canonical folder. */
export const existingProjectFolderResult = (snapshot: LocalSnapshot, root: string): LocalOutput<'openProjectFolder'> | undefined => {
  const project = snapshot.projects.find((row): boolean => row.folder?.path === root)
  if (!project) return undefined
  return { outcome: 'existing', snapshot, projectId: project.id }
}

/** Open a folder as a project, reusing an existing project or atomically creating one with its root grant. */
const openProjectFolder = async (
  ctx: ProjectOperationsContext,
  input: LocalInput<'openProjectFolder'>,
  choose: () => Promise<string | undefined>,
  expected?: DirectoryGrantTarget,
): Promise<LocalOutput<'openProjectFolder'>> => {
  ctx.guard(input)
  const selected = await choose()
  if (!selected) return { outcome: 'cancelled', snapshot: ctx.snapshot() }
  const target = resolveDirectoryGrant(selected)
  if (expected && (target.root !== expected.root || target.device !== expected.device || target.inode !== expected.inode)) throw new LocalOperationError('所选文件夹在授权完成前发生变化，请重新选择。')
  const existing = existingProjectFolderResult(ctx.snapshot(), target.root)
  if (existing) return existing
  const name = projectFolderName(target.root)
  const grant = grantDirectory(target.root, target)
  const id = randomUUID()
  const snapshot = await ctx.change(input, (state: ProjectsState): void => {
    state.projects.push(newLocalProject(name, id, grant))
  })
  return { outcome: 'created', snapshot, projectId: id }
}

/** Grant only a native dialog selection and recheck scope/revision after the dialog returns. */
const chooseProjectDirectory = async (
  ctx: ProjectOperationsContext,
  input: LocalInput<'chooseDirectory'>,
  choose: () => Promise<string | undefined>,
  expected?: DirectoryGrantTarget,
): Promise<LocalSnapshot> => {
  ctx.guard(input)
  ctx.readProject(input.projectId)
  const selected = await choose()
  ctx.guard(input)
  if (!selected) return ctx.snapshot()
  const grant = grantDirectory(selected, expected)
  return ctx.change(input, (state: ProjectsState): void => {
    const row = ctx.project(state, input.projectId)
    row.grants.push(grant)
    row.permissions.fileAccess = true
  })
}

/** Revoke a grant durably; retained immutable copies cannot be accessed or sent afterward. */
const revokeProjectDirectory = async (ctx: ProjectOperationsContext, input: LocalInput<'revokeDirectory'>): Promise<LocalSnapshot> => {
  const snapshot = await ctx.change(input, (state: ProjectsState): void => {
    const row = ctx.project(state, input.projectId)
    const grant = row.grants.find((value): boolean => value.id === input.grantId)
    if (!grant) throw new LocalOperationError('目录授权不存在或已移除，请刷新后重试。')
    grant.active = false
    for (const file of row.files) if (file.grantId === grant.id) file.readable = false
  })
  const owner = ctx.owner()
  await Promise.all([
    owner.ptc?.invalidate({ projectId: input.projectId }),
    operationApprovals(owner).cancel(undefined, 'cancelled', input.projectId),
    owner.processes?.cancel(input.projectId),
    owner.workspace?.cancelSearches(input.projectId),
  ])
  return snapshot
}

/** Store project permissions without performing network or browser operations. */
const setProjectPermissions = async (ctx: ProjectOperationsContext, input: LocalInput<'setLocalPermissions'>): Promise<LocalSnapshot> => {
  const previous = ctx.readProject(input.projectId).permissions
  const snapshot = await ctx.change(input, (state: ProjectsState): void => {
    ctx.project(state, input.projectId).permissions = input.permissions
  })
  const owner = ctx.owner()
  const fileAccessRevoked = previous.fileAccess && !input.permissions.fileAccess
  await Promise.all([
    canonicalJson(previous) !== canonicalJson(input.permissions) ? owner.ptc?.invalidate({ projectId: input.projectId }) : undefined,
    Object.keys(previous).some((key) => previous[key as keyof typeof previous] && !input.permissions[key as keyof typeof previous])
      ? operationApprovals(owner).cancel(undefined, 'cancelled', input.projectId)
      : undefined,
    fileAccessRevoked ? owner.processes?.cancel(input.projectId) : undefined,
    fileAccessRevoked ? owner.workspace?.cancelSearches(input.projectId) : undefined,
  ])
  return snapshot
}

/** Persist a normalized project allowlist and stop running project processes whose sandbox no longer matches. */
const setProjectNetworkAllowlist = async (ctx: ProjectOperationsContext, input: LocalInput<'setProjectNetworkAllowlist'>): Promise<LocalSnapshot> => {
  const next = normalizeNetworkAllowlist(input.allowlist)
  const previous = normalizeNetworkAllowlist(ctx.readProject(input.projectId).networkAllowlist)
  const snapshot = await ctx.change(input, (state: ProjectsState): void => {
    ctx.project(state, input.projectId).networkAllowlist = next
  })
  if (canonicalJson(previous) !== canonicalJson(next)) {
    const owner = ctx.owner()
    await Promise.all([
      owner.processes?.cancel(input.projectId),
      owner.ptc?.invalidate({ projectId: input.projectId }),
      operationApprovals(owner).cancel(undefined, 'cancelled', input.projectId),
      owner.workflow?.cancel?.({ projectId: input.projectId }, '项目网络白名单已变化，已取消运行中的工作流。'),
    ])
  }
  return snapshot
}

/** Remove only the private immutable artifact namespace for one project; rechecked paths stay contained. */
const removeProjectArtifacts = (ctx: ProjectOperationsContext, projectId: string): void => {
  const row = ctx.readProject(projectId)
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(row.id)) throw new Error('Invalid local project id')
  if (!existsSync(ctx.artifacts)) return
  if (lstatSync(ctx.artifacts).isSymbolicLink() || realpathSync.native(ctx.artifacts) !== ctx.artifacts) throw new Error('Invalid private artifact directory')
  const directory = join(ctx.artifacts, row.id)
  if (!containsPath(ctx.artifacts, directory)) throw new Error('Artifact path escapes profile')
  for (const id of row.files.map((file): string => file.blob.id)) deleteBlob(directory, id)
  if (!existsSync(directory)) return
  if (lstatSync(directory).isSymbolicLink() || !lstatSync(directory).isDirectory()) throw new Error('Invalid private artifact directory')
  rmSync(directory, { recursive: true, force: true })
}

/** Remove the project row only after all dependent project-owned data has been cleaned. */
const removeProjectRow = (ctx: ProjectOperationsContext, input: LocalInput<'removeProject'>): Promise<LocalSnapshot> =>
  ctx.change(input, (state: ProjectsState): void => {
    const index = state.projects.findIndex((row): boolean => row.id === input.projectId)
    if (index < 0) throw new LocalOperationError('项目不存在或已删除，请刷新工作区后重试。')
    state.projects.splice(index, 1)
  })

/** Bind profile-owned project changes while checking current authority at each operation. */
export const createProjectOperations = ({
  artifacts,
  guard,
  readProject,
  project,
  change,
  snapshot,
  owner,
}: {
  artifacts: string
  guard: (input: LocalScopeInput) => void
  readProject: (id: string) => ProjectState
  project: (state: ProjectsState, id: string) => ProjectState
  change: (input: LocalCommitInput, update: (state: ProjectsState) => void) => Promise<LocalSnapshot>
  snapshot: () => LocalSnapshot
  owner: () => ProjectStateOwner
}): Pick<ProjectResources, 'artifactIds' | 'openProjectFolder' | 'chooseDirectory' | 'revokeDirectory' | 'permissions' | 'setProjectNetworkAllowlist' | 'removeProjectArtifacts' | 'removeProject'> => {
  const ctx: ProjectOperationsContext = { artifacts, guard, readProject, project, change, snapshot, owner }
  return {
    artifactIds: (projectId) => ctx.readProject(projectId).files.map((file): string => file.blob.id),
    openProjectFolder: (input, choose, expected) => openProjectFolder(ctx, input, choose, expected),
    chooseDirectory: (input, choose, expected) => chooseProjectDirectory(ctx, input, choose, expected),
    revokeDirectory: (input) => revokeProjectDirectory(ctx, input),
    permissions: (input) => setProjectPermissions(ctx, input),
    setProjectNetworkAllowlist: (input) => setProjectNetworkAllowlist(ctx, input),
    removeProjectArtifacts: (projectId) => removeProjectArtifacts(ctx, projectId),
    removeProject: (input) => removeProjectRow(ctx, input),
  }
}

/** Project one validated local project; the folder path is display-only and never accepted as authority. */
export const projectSnapshot = (row: ReadonlyState<ProjectState>): LocalProject => {
  const activeGrants = new Set(row.grants.filter((grant) => grant.active).map((grant) => grant.id))
  const folder = row.grants.find((grant): boolean => grant.active && grant.kind === undefined)
  return {
    id: row.id,
    name: row.name,
    folder: folder ? { grantId: folder.id, name: folder.name, path: folder.root } : null,
    permissions: row.permissions,
    networkAllowlist: [...row.networkAllowlist],
    grants: row.grants.map((grant): LocalProject['grants'][number] => ({ id: grant.id, name: grant.name, active: grant.active })),
    files: row.files.map((file): LocalFile => ({
      id: file.id,
      name: file.name,
      grantId: file.grantId,
      bytes: file.bytes,
      hash: file.hash,
      version: file.version,
      source: file.source,
      ...(file.mediaType ? { mediaType: file.mediaType } : {}),
      readable: file.readable && row.permissions.fileAccess && activeGrants.has(file.grantId),
    })),
  }
}
