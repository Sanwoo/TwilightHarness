import { exact, parseDto, BlobRefSchema, LocalId, LocalName, Revision } from '@workspace/shared/common'
import { LocalFileSchema, PermissionsSchema, UiPreferencesSchema } from '@workspace/shared/shell'
import { ExecutionSettingsStateSchema, NetworkAllowlistSchema, type ExecutionSettingsState } from '@workspace/shared/tasks'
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
    networkAllowlist: NetworkAllowlistSchema,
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
export type DirectoryGrant = Static<typeof GrantSchema>
export type ImportedFile = Static<typeof ImportedFileSchema>
export type ProjectState = Static<typeof ProjectStateSchema>
export type ProjectsState = Static<typeof ProjectsStateSchema>

/** Validate the exact current project state without legacy field or allowlist normalization. */
export const parseProjectsState = (value: unknown): ProjectsState => parseDto(ProjectsStateSchema, value)

const PreferencesStateSchema = Type.Object({ revision: Revision, preferences: UiPreferencesSchema }, exact)
export type PreferencesState = Static<typeof PreferencesStateSchema>
export const parsePreferencesState = (value: unknown): PreferencesState => parseDto(PreferencesStateSchema, value)

export type { ExecutionSettingsState }
export const parseExecutionSettingsState = (value: unknown): ExecutionSettingsState => parseDto(ExecutionSettingsStateSchema, value)
