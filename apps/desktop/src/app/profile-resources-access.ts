/**
 * Module: app/profile-resources-access
 * Responsibility: scope admission guard, project accessors, snapshots/commits and image authorization.
 * Boundary: enforces scope/generation and recovery admission before every profile read or commit.
 */
import {
  LocalSequenceSchema,
  LocalSnapshotSchema,
  type LocalCommitInput,
  type LocalInput,
  type LocalProject,
  type LocalScopeInput,
  type LocalSequence,
  type LocalSnapshot,
} from '@workspace/shared/shell'
import type { ImageAttachmentRef } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'
import { join } from 'node:path'
import type { DurableStore } from '../storage/durable-store.ts'
import { LocalOperationError, PROFILE_SCOPE_EXPIRED_MESSAGE, StorageRecoveryError } from '../kernel/errors/domain-error.ts'
import { changeProjectState, projectSnapshot } from '../storage/project-state.ts'
import type { ProjectsState, ProjectState } from '../storage/profile-storage-schema.ts'
import { createImageAttachments, type ImageAttachments } from '../resources/attachments/image-attachments.ts'
import type { ProfileCapabilityStores, ProfilePreferenceStores } from './profile-resources-stores.ts'
import type { ProfileResourceHost, ProfileResourceScope, ProfileResourceState, ProfileScopeGuard } from './profile-resources-types.ts'

/** Inputs used to build profile snapshot and revision readers. */
export interface ProfileSnapshotDeps {
  scope: ProfileResourceScope
  guard: ProfileScopeGuard
  projects: DurableStore<ProjectsState>
  models: ProfileCapabilityStores['models']
  execution: ProfilePreferenceStores['execution']
  protectedStorage: boolean
}

/** Image attachment storage and per-profile attachment reference map with authorization check. */
export interface ProfileImageAccess {
  images: ImageAttachments
  imagePaths: Map<string, ImageAttachmentRef>
  authorizeImage: (projectId: string, ref: ImageAttachmentRef) => void
}

/** Build the profile scope/generation and recovery admission guard. */
export const createProfileScopeGuard = (scope: ProfileResourceScope, state: ProfileResourceState): ProfileScopeGuard => {
  return (input: LocalScopeInput, allowSuspended = false): void => {
    if (state.disposed || input.scopeId !== scope.scopeId || input.generation !== scope.generation) throw new LocalOperationError(PROFILE_SCOPE_EXPIRED_MESSAGE)
    if (!allowSuspended && state.recoveryRequired) throw new StorageRecoveryError('本机存储写入未确认，请重新加载本机数据。')
    if (!state.active && !allowSuspended) throw new LocalOperationError(PROFILE_SCOPE_EXPIRED_MESSAGE)
  }
}

/** Resolve project ownership inside this profile store, never by name or external path. */
export const createProjectAccessors = (
  projects: DurableStore<ProjectsState>,
): {
  project: (state: ProjectsState, id: string) => ProjectState
  readProject: (id: string) => ProjectState
} => {
  const project = (state: ProjectsState, id: string): ProjectState => {
    const value = state.projects.find((row: ProjectState): boolean => row.id === id)
    if (!value) throw new Error('Project does not belong to this scope')
    return value
  }
  const readProject = (id: string): ProjectState => {
    const row = projects.select((state) => state.projects.find((row): boolean => row.id === id))
    if (!row) throw new Error('Project does not belong to this scope')
    return row
  }
  return { project, readProject }
}

/** Read current project metadata for one internal operation without caching permission state. */
export const createReadProjectSnapshotAction = (scope: ProfileResourceScope, guard: ProfileScopeGuard, projects: DurableStore<ProjectsState>): ((id: string) => LocalProject | undefined) => {
  return (id: string): LocalProject | undefined => {
    guard(scope)
    return projects.select((state) => {
      const row = state.projects.find((row): boolean => row.id === id)
      return row ? projectSnapshot(row) : undefined
    })
  }
}

/** Build the read-only profile snapshot reader; secrets stay main-only and folder paths are display-only. */
export const createProfileSnapshotAction = (deps: ProfileSnapshotDeps): (() => LocalSnapshot) => {
  return (): LocalSnapshot => {
    deps.guard(deps.scope)
    const state = deps.projects.read()
    return parseDto(LocalSnapshotSchema, {
      ...deps.scope,
      version: 1,
      revision: state.revision,
      sequence: state.sequence,
      projects: state.projects.map(projectSnapshot),
      models: deps.models.view(),
      executionSettings: deps.execution.read(),
      protectedStorage: deps.protectedStorage,
    })
  }
}

/** Build the project state commit action publishing its new sequence. */
export const createProfileChangeAction = (
  deps: Pick<ProfileSnapshotDeps, 'scope' | 'guard' | 'projects'> & {
    publish: ProfileResourceHost['publish']
    snapshot: () => LocalSnapshot
  },
): ((input: LocalCommitInput, update: (state: ProjectsState) => void) => Promise<LocalSnapshot>) => {
  return async (input: LocalCommitInput, update: (state: ProjectsState) => void): Promise<LocalSnapshot> => {
    const { scope, guard, projects } = deps
    const next = await projects.commit(
      input.expectedRevision,
      (): void => guard(input),
      (state: ProjectsState): ProjectsState => changeProjectState(state, update),
    )
    deps.publish({ ...scope, version: 1, sequence: next.sequence })
    return deps.snapshot()
  }
}

/** Build a lightweight committed-revision reader under the current scope guard. */
export const createProfileRevisionAction = (scope: ProfileResourceScope, guard: ProfileScopeGuard, projects: DurableStore<ProjectsState>): (() => number) => {
  return (): number => {
    guard(scope)
    return projects.revision()
  }
}

/** Build the sequence check requiring a fresh snapshot when the caller has not observed the current sequence. */
export const createProfileCheckSequenceAction = (
  scope: ProfileResourceScope,
  guard: ProfileScopeGuard,
  projects: DurableStore<ProjectsState>,
): ((input: LocalInput<'checkLocalSequence'>) => LocalSequence) => {
  return (input: LocalInput<'checkLocalSequence'>): LocalSequence => {
    guard(input)
    const state = projects.read()
    return parseDto(LocalSequenceSchema, {
      ...scope,
      version: 1,
      sequence: state.sequence,
      resyncRequired: input.after !== state.sequence,
    })
  }
}

/** Create image attachment storage and the scope-authorized reference lookup. */
export const createProfileImageAccess = (directory: string, scope: ProfileResourceScope, guard: ProfileScopeGuard, readProject: (id: string) => ProjectState): ProfileImageAccess => {
  const images = createImageAttachments(join(directory, 'attachments', 'v1'), join(directory, 'cache', 'attachments'))
  const imagePaths = new Map<string, ImageAttachmentRef>()
  const authorizeImage = (projectId: string, ref: ImageAttachmentRef): void => {
    guard(scope)
    if (ref.projectId !== projectId || !readProject(projectId).permissions.fileAccess) throw new LocalOperationError('图片所属项目或文件授权已改变。')
  }
  return { images, imagePaths, authorizeImage }
}
