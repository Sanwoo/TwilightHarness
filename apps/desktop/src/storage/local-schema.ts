import { Type, type Static } from 'typebox'
import { LocalId, BlobRefSchema, LocalName, LocalFileSchema, LocalEventSchema, PermissionsSchema, Revision, UiPreferencesSchema } from '@workspace/shared'

const exact = { additionalProperties: false }
export { BlobRefSchema, type BlobRef } from '@workspace/shared'
const GrantSchema = Type.Object(
  {
    id: LocalId,
    name: LocalName,
    root: Type.String({ minLength: 1, maxLength: 32768 }),
    device: Type.String(),
    inode: Type.String(),
    active: Type.Boolean(),
    kind: Type.Optional(Type.Union([Type.Literal('browser-download'), Type.Literal('chat-image')])),
  },
  exact,
)
const ImportedFileSchema = Type.Object({ ...LocalFileSchema.properties, blob: BlobRefSchema, relativeSource: Type.String({ minLength: 1, maxLength: 4096 }) }, exact)
const ProjectStateSchema = Type.Object(
  {
    id: LocalId,
    name: LocalName,
    permissions: PermissionsSchema,
    grants: Type.Array(GrantSchema, { maxItems: 100 }),
    files: Type.Array(ImportedFileSchema, { maxItems: 100 }),
    draft: Type.Union([BlobRefSchema, Type.Null()]),
  },
  exact,
)
export const ProjectsStateSchema = Type.Object(
  {
    revision: Revision,
    sequence: Revision,
    projects: Type.Array(ProjectStateSchema, { maxItems: 100 }),
    events: Type.Array(LocalEventSchema, { maxItems: 128 }),
  },
  exact,
)
export const PreferencesStateSchema = Type.Object({ revision: Revision, preferences: UiPreferencesSchema }, exact)
export { TaskStateSchema, type TaskState } from '@workspace/shared'
export type DirectoryGrant = Static<typeof GrantSchema>
export type ImportedFile = Static<typeof ImportedFileSchema>
export type ProjectState = Static<typeof ProjectStateSchema>
export type ProjectsState = Static<typeof ProjectsStateSchema>
export type PreferencesState = Static<typeof PreferencesStateSchema>
