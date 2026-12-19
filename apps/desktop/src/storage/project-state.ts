import type { LocalCommitInput, LocalFile, LocalInput, LocalOutput, LocalProject, LocalScopeInput, LocalSnapshot } from '@workspace/shared/shell'
import { canonicalJson } from '@workspace/shared/common'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { CapabilityResources, ConversationResources, ExecutionResources, ProfileScopeResources, ProjectResources, TaskApi, WorkspaceResources } from '../kernel/contracts/profile.ts'
import { operationApprovals } from '../execution/approvals/operation-approvals.ts'
import { type ReadonlyState } from './durable-store.ts'
import { grantDirectory, importGrant, readBlob, writeBlob, type DirectoryGrantTarget } from './local-files.ts'
import type { ProjectState, ProjectsState } from './profile-storage-schema.ts'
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

/** Create owned project metadata with no external permissions or imported authority. */
export const newLocalProject = (name: string, id: string = randomUUID()): ProjectState => ({
  id,
  name,
  permissions: { fileAccess: false, modelSend: false, browserAccess: false },
  grants: [],
  files: [],
  draft: null,
})

const loadProjectDraft = (ctx: ProjectOperationsContext, input: LocalInput<'loadDraft'>): LocalOutput<'loadDraft'> => {
  ctx.guard(input)
  const row = ctx.readProject(input.projectId)
  return { revision: ctx.owner().revision(), draftId: row.draft?.id ?? null, text: row.draft ? readBlob(join(ctx.artifacts, row.id), row.draft).toString('utf8') : '' }
}

/** Create a locally owned project with a main-generated ID and all external permissions off. */
const createLocalProject = (ctx: ProjectOperationsContext, input: LocalInput<'createLocalProject'>): Promise<LocalSnapshot> =>
  ctx.change(input, (state: ProjectsState): void => {
    state.projects.push(newLocalProject(input.name))
  })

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
  await Promise.all([
    ctx.owner().ptc?.invalidate({ projectId: input.projectId }),
    operationApprovals(ctx.owner()).cancel(undefined, 'cancelled', input.projectId),
    ctx.owner().processes?.cancel(input.projectId),
    ctx.owner().workspace?.cancelSearches(input.projectId),
  ])
  return snapshot
}

/** Store four independent permissions without performing network or browser operations. */
const setProjectPermissions = async (ctx: ProjectOperationsContext, input: LocalInput<'setLocalPermissions'>): Promise<LocalSnapshot> => {
  const previous = ctx.readProject(input.projectId).permissions
  const snapshot = await ctx.change(input, (state: ProjectsState): void => {
    ctx.project(state, input.projectId).permissions = input.permissions
  })
  await Promise.all([
    canonicalJson(previous) !== canonicalJson(input.permissions) ? ctx.owner().ptc?.invalidate({ projectId: input.projectId }) : undefined,
    Object.keys(previous).some((key) => previous[key as keyof typeof previous] && !input.permissions[key as keyof typeof previous])
      ? operationApprovals(ctx.owner()).cancel(undefined, 'cancelled', input.projectId)
      : undefined,
    previous.fileAccess && !input.permissions.fileAccess ? ctx.owner().processes?.cancel(input.projectId) : undefined,
    previous.fileAccess && !input.permissions.fileAccess ? ctx.owner().workspace?.cancelSearches(input.projectId) : undefined,
  ])
  return snapshot
}

/** Save long draft bytes first, then reference them only from the project store. */
const saveProjectDraft = (ctx: ProjectOperationsContext, input: LocalInput<'saveDraft'>): Promise<LocalSnapshot> =>
  ctx.change(input, (state: ProjectsState): void => {
    const row = ctx.project(state, input.projectId)
    row.draft = writeBlob(join(ctx.artifacts, input.projectId), Buffer.from(input.text, 'utf8'))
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
}): Pick<ProjectResources, 'createProject' | 'chooseDirectory' | 'importDirectory' | 'revokeDirectory' | 'permissions' | 'loadDraft' | 'saveDraft'> => {
  const ctx: ProjectOperationsContext = { artifacts, guard, readProject, project, change, snapshot, owner }
  return {
    loadDraft: (input) => loadProjectDraft(ctx, input),
    createProject: (input) => createLocalProject(ctx, input),
    chooseDirectory: (input, choose, expected) => chooseProjectDirectory(ctx, input, choose, expected),
    importDirectory: (input) => importProjectDirectory(ctx, input),
    revokeDirectory: (input) => revokeProjectDirectory(ctx, input),
    permissions: (input) => setProjectPermissions(ctx, input),
    saveDraft: (input) => saveProjectDraft(ctx, input),
  }
}

/** Project one validated local project without exposing native paths or blob references. */
export const projectSnapshot = (row: ReadonlyState<ProjectState>): LocalProject => {
  const activeGrants = new Set(row.grants.filter((grant) => grant.active).map((grant) => grant.id))
  return {
    id: row.id,
    name: row.name,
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
