import { exact, parseDto, BlobRefSchema, LocalId, LocalName, Revision } from '@workspace/shared/common'
import { LocalFileSchema, PermissionsSchema, UiPreferencesSchema, normalizePreferences } from '@workspace/shared/shell'
import { ExecutionSettingsStateSchema, NetworkAllowlistSchema, normalizeExecutionSettings, normalizeNetworkAllowlist, type ExecutionSettingsState } from '@workspace/shared/tasks'
import { Type, type Static } from 'typebox'

const GrantSchema = Type.Object(
  {
    id: LocalId,
    name: LocalName,
    root: Type.String({ minLength: 1, maxLength: 32768 }),
    device: Type.String(),
    inode: Type.String(),
    active: Type.Boolean(),
    kind: Type.Optional(Type.Enum(['browser-download', 'chat-image'])),
  },
  exact,
)
const ImportedFileSchema = Type.Object({ ...LocalFileSchema.properties, blob: BlobRefSchema, relativeSource: Type.String({ minLength: 1, maxLength: 4096 }) }, exact)
const ProjectStateSchema = Type.Object(
  {
    id: LocalId,
    name: LocalName,
    permissions: PermissionsSchema,
    networkAllowlist: Type.Optional(NetworkAllowlistSchema),
    grants: Type.Array(GrantSchema, { maxItems: 100 }),
    files: Type.Array(ImportedFileSchema, { maxItems: 100 }),
  },
  exact,
)
export const ProjectsStateSchema = Type.Object(
  {
    revision: Revision,
    sequence: Revision,
    projects: Type.Array(ProjectStateSchema, { maxItems: 100 }),
  },
  exact,
)
/** Read legacy project states by defaulting missing network allowlists and normalizing stored entries. */
export const normalizeProjectsState = (value: unknown): ProjectsState => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid projects state')
  const state = { ...(value as Record<string, unknown>) }
  if (!Array.isArray(state.projects)) throw new Error('Invalid projects state')
  state.projects = state.projects.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry
    const project = { ...(entry as Record<string, unknown>) }
    project.networkAllowlist = project.networkAllowlist === undefined ? [] : normalizeNetworkAllowlist(project.networkAllowlist)
    return project
  })
  return parseDto(ProjectsStateSchema, state)
}

const PreferencesStateSchema = Type.Object({ revision: Revision, preferences: UiPreferencesSchema }, exact)
/** Read legacy preferences states after dropping the retired density field; reject all other extra keys. */
export const normalizePreferencesState = (value: unknown): PreferencesState => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid preferences state')
  const state = { ...(value as Record<string, unknown>) }
  state.preferences = normalizePreferences(state.preferences)
  return parseDto(PreferencesStateSchema, state)
}
/** Read legacy execution settings after dropping retired fields and bounding subagent limits. */
export const normalizeExecutionSettingsState = (value: unknown): ExecutionSettingsState => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid execution settings state')
  const state = { ...(value as Record<string, unknown>) }
  state.settings = normalizeExecutionSettings(state.settings)
  return parseDto(ExecutionSettingsStateSchema, state)
}
export type DirectoryGrant = Static<typeof GrantSchema>
export type ImportedFile = Static<typeof ImportedFileSchema>
export type ProjectState = Static<typeof ProjectStateSchema>
export type ProjectsState = Static<typeof ProjectsStateSchema>
export type PreferencesState = Static<typeof PreferencesStateSchema>
