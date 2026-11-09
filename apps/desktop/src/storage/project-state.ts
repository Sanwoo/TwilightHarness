import { type LocalEvent, canonicalJson, type LocalSnapshot, type LocalInput, type LocalScopeInput, type LocalCommitInput } from '@workspace/shared'
import { randomUUID } from 'node:crypto'
import type { ProjectState, ProjectsState } from './local-schema.ts'
import { operationApprovals } from '../approvals/operation-approvals.ts'
import { join } from 'node:path'
import { grantDirectory, importGrant, writeBlob } from './local-files.ts'
import type { ProfileResources } from '../app/profile-services.ts'
/** Apply a domain change and its bounded event to the caller's single durable-store candidate. */
export const changeProjectState = (state: ProjectsState, event: Pick<LocalEvent, 'kind' | 'projectId'>, update: (state: ProjectsState) => void): ProjectsState => {
  update(state)
  state.revision++
  state.sequence++
  state.events.push({ ...event, version: 1, revision: state.revision, sequence: state.sequence })
  state.events = state.events.slice(-128)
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
  change: (input: LocalCommitInput, kind: LocalEvent['kind'], projectId: string | null, update: (state: ProjectsState) => void) => Promise<LocalSnapshot>
  snapshot: () => LocalSnapshot
  owner: () => ProfileResources
}): Pick<ProfileResources, 'createProject' | 'chooseDirectory' | 'importDirectory' | 'revokeDirectory' | 'permissions' | 'saveDraft'> => ({
  /** Create a locally owned project with a main-generated ID and all external permissions off. */
  createProject: (input: LocalInput<'createLocalProject'>): Promise<LocalSnapshot> =>
    change(input, 'project', null, (state: ProjectsState): void => {
      state.projects.push(newLocalProject(input.name))
    }),
  /** Grant only a native dialog selection and recheck scope/revision after the dialog returns. */
  chooseDirectory: async (input: LocalInput<'chooseDirectory'>, choose: () => Promise<string | undefined>): Promise<LocalSnapshot> => {
    guard(input)
    readProject(input.projectId)
    const selected = await choose()
    guard(input)
    if (!selected) return snapshot()
    const grant = grantDirectory(selected)
    return change(input, 'grant', input.projectId, (state: ProjectsState): void => {
      const row = project(state, input.projectId)
      row.grants.push(grant)
      row.permissions.fileAccess = true
    })
  },
  /** Import only an owned active grant; completed artifact writes precede the snapshot reference. */
  importDirectory: (input: LocalInput<'importDirectory'>): Promise<LocalSnapshot> =>
    change(input, 'import', input.projectId, (state: ProjectsState): void => {
      const row = project(state, input.projectId)
      const grant = row.grants.find((value): boolean => value.id === input.grantId && value.active)
      if (!grant || grant.kind !== undefined || !row.permissions.fileAccess) throw new Error('File access is not authorized')
      row.files.push(...importGrant(grant, join(artifacts, row.id), row.files))
    }),
  /** Revoke a grant durably; retained immutable copies cannot be accessed or sent afterward. */
  revokeDirectory: async (input: LocalInput<'revokeDirectory'>): Promise<LocalSnapshot> => {
    const snapshot = await change(input, 'grant', input.projectId, (state: ProjectsState): void => {
      const row = project(state, input.projectId)
      const grant = row.grants.find((value): boolean => value.id === input.grantId)
      if (!grant) throw new Error('Unknown directory grant')
      grant.active = false
      for (const file of row.files) if (file.grantId === grant.id) file.readable = false
    })
    await Promise.all([
      owner().ptc?.invalidate({ projectId: input.projectId }),
      operationApprovals(owner()).cancel(undefined, 'cancelled', input.projectId),
      owner().processes?.cancel(input.projectId),
    ])
    return snapshot
  },
  /** Store four independent permissions without performing network or browser operations. */
  permissions: async (input: LocalInput<'setLocalPermissions'>): Promise<LocalSnapshot> => {
    const previous = readProject(input.projectId).permissions
    const snapshot = await change(input, 'permissions', input.projectId, (state: ProjectsState): void => {
      project(state, input.projectId).permissions = input.permissions
    })
    await Promise.all([
      canonicalJson(previous) !== canonicalJson(input.permissions) ? owner().ptc?.invalidate({ projectId: input.projectId }) : undefined,
      Object.keys(previous).some((key) => previous[key as keyof typeof previous] && !input.permissions[key as keyof typeof previous])
        ? operationApprovals(owner()).cancel(undefined, 'cancelled', input.projectId)
        : undefined,
      previous.fileAccess && !input.permissions.fileAccess ? owner().processes?.cancel(input.projectId) : undefined,
    ])
    return snapshot
  },
  /** Save long draft bytes first, then reference them only from the project store. */
  saveDraft: (input: LocalInput<'saveDraft'>): Promise<LocalSnapshot> =>
    change(input, 'draft', input.projectId, (state: ProjectsState): void => {
      const owner = project(state, input.projectId)
      owner.draft = writeBlob(join(artifacts, input.projectId), Buffer.from(input.text, 'utf8'))
    }),
})
