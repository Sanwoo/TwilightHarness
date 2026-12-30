import type { LocalCommitInput, LocalFile, LocalInput, LocalOutput, LocalProject, LocalScopeInput, LocalSnapshot } from '@workspace/shared/shell'
import { canonicalJson } from '@workspace/shared/common'
import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { containsPath } from './path-containment.ts'
import type { CapabilityResources, ConversationResources, ExecutionResources, ProfileScopeResources, ProjectResources, TaskApi, WorkspaceResources } from '../kernel/contracts/profile.ts'
import { operationApprovals } from '../execution/approvals/operation-approvals.ts'
import { type ReadonlyState } from './durable-store.ts'
import { deleteBlob, grantDirectory, importGrant, projectFolderName, readBlob, resolveDirectoryGrant, writeBlob, type DirectoryGrantTarget } from './local-files.ts'
import type { DirectoryGrant, ProjectState, ProjectsState } from './profile-storage-schema.ts'
type ProjectStateOwner = Pick<ProfileScopeResources, 'scope' | 'projectSnapshot' | 'revision'> &
  Pick<ConversationResources, 'conversations'> &
  Pick<TaskApi, 'readTask'> &
  Pick<ExecutionResources, 'executionSettings'> &
  Pick<CapabilityResources, 'ptc' | 'processes'> &
  Pick<WorkspaceResources, 'workspace'>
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
  permissions: { fileAccess: !!grant, modelSend: false, browserAccess: false },
  grants: grant ? [grant] : [],
  files: [],
  draft: null,
})

const loadProjectDraft = (ctx: ProjectOperationsContext, input: LocalInput<'loadDraft'>): LocalOutput<'loadDraft'> => {
  ctx.guard(input)
  const row = ctx.readProject(input.projectId)
  return { revision: ctx.owner().revision(), draftId: row.draft?.id ?? null, text: row.draft ? readBlob(join(ctx.artifacts, row.id), row.draft).toString('utf8') : '' }
}

/** Reuse a project already anchored to the same canonical folder. */
export const existingProjectFolderResult = (snapshot: LocalSnapshot, root: string): LocalOutput<'openProjectFolder'> | undefined => {
  const project = snapshot.projects.find((row): boolean => row.folder?.path === root)
  if (!project) return undefined
  return {
    outcome: 'existing',
    snapshot,
    projectId: project.id,
    ...(project.permissions.fileAccess ? {} : { notice: '该文件夹已关联现有项目，但该项目的文件访问已关闭；请在侧边栏该项目的项目设置中重新启用。' }),
  }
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
  if (expected && (target.root !== expected.root || target.device !== expected.device || target.inode !== expected.inode)) throw new Error('Directory identity changed before authorization completed')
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

/** Import only an owned active grant; completed artifact writes precede the snapshot reference. */
const importProjectDirectory = (ctx: ProjectOperationsContext, input: LocalInput<'importDirectory'>): Promise<LocalSnapshot> =>
  ctx.change(input, (state: ProjectsState): void => {
    const row = ctx.project(state, input.projectId)
    const grant = row.grants.find((value): boolean => value.id === input.grantId && value.active)
    if (!grant || grant.kind !== undefined || !row.permissions.fileAccess) throw new Error('File access is not authorized')
    row.files.push(...importGrant(grant, join(ctx.artifacts, row.id), row.files))
  })

/** Revoke a grant durably; retained immutable copies cannot be accessed or sent afterward. */
const revokeProjectDirectory = async (ctx: ProjectOperationsContext, input: LocalInput<'revokeDirectory'>): Promise<LocalSnapshot> => {
  const snapshot = await ctx.change(input, (state: ProjectsState): void => {
    const row = ctx.project(state, input.projectId)
    const grant = row.grants.find((value): boolean => value.id === input.grantId)
    if (!grant) throw new Error('Unknown directory grant')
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

/** Store four independent permissions without performing network or browser operations. */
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

/** Save long draft bytes first, then reference them only from the project store. */
const saveProjectDraft = (ctx: ProjectOperationsContext, input: LocalInput<'saveDraft'>): Promise<LocalSnapshot> =>
  ctx.change(input, (state: ProjectsState): void => {
    const row = ctx.project(state, input.projectId)
    row.draft = writeBlob(join(ctx.artifacts, input.projectId), Buffer.from(input.text, 'utf8'))
  })

/** Remove only the private immutable artifact namespace for one project; rechecked paths stay contained. */
const removeProjectArtifacts = (ctx: ProjectOperationsContext, projectId: string): void => {
  const row = ctx.readProject(projectId)
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(row.id)) throw new Error('Invalid local project id')
  if (!existsSync(ctx.artifacts)) return
  if (lstatSync(ctx.artifacts).isSymbolicLink() || realpathSync.native(ctx.artifacts) !== ctx.artifacts) throw new Error('Invalid private artifact directory')
  const directory = join(ctx.artifacts, row.id)
  if (!containsPath(ctx.artifacts, directory)) throw new Error('Artifact path escapes profile')
  for (const id of [...(row.draft ? [row.draft.id] : []), ...row.files.map((file): string => file.blob.id)]) deleteBlob(directory, id)
  if (!existsSync(directory)) return
  if (lstatSync(directory).isSymbolicLink() || !lstatSync(directory).isDirectory()) throw new Error('Invalid private artifact directory')
  rmSync(directory, { recursive: true, force: true })
}

/** Remove the project row only after all dependent project-owned data has been cleaned. */
const removeProjectRow = (ctx: ProjectOperationsContext, input: LocalInput<'removeProject'>): Promise<LocalSnapshot> =>
  ctx.change(input, (state: ProjectsState): void => {
    const index = state.projects.findIndex((row): boolean => row.id === input.projectId)
    if (index < 0) throw new Error('Unknown local project')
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
}): Pick<
  ProjectResources,
  'artifactIds' | 'openProjectFolder' | 'chooseDirectory' | 'importDirectory' | 'revokeDirectory' | 'permissions' | 'loadDraft' | 'saveDraft' | 'removeProjectArtifacts' | 'removeProject'
> => {
  const ctx: ProjectOperationsContext = { artifacts, guard, readProject, project, change, snapshot, owner }
  return {
    loadDraft: (input) => loadProjectDraft(ctx, input),
    artifactIds: (projectId) => {
      const row = ctx.readProject(projectId)
      return [...(row.draft ? [row.draft.id] : []), ...row.files.map((file): string => file.blob.id)]
    },
    openProjectFolder: (input, choose, expected) => openProjectFolder(ctx, input, choose, expected),
    chooseDirectory: (input, choose, expected) => chooseProjectDirectory(ctx, input, choose, expected),
    importDirectory: (input) => importProjectDirectory(ctx, input),
    revokeDirectory: (input) => revokeProjectDirectory(ctx, input),
    permissions: (input) => setProjectPermissions(ctx, input),
    saveDraft: (input) => saveProjectDraft(ctx, input),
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
    draftId: row.draft?.id ?? null,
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
