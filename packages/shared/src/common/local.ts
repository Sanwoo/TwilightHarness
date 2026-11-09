import { Value } from 'typebox/value'
import type { IpcBridge } from './ipc-contract.js'
import { ExecutionSettingsSchema, ExecutionSettingsStateSchema } from './execution.js'
import { ModelSettingsSchema } from '../capabilities/models.js'
import { Type, type Static } from 'typebox'
import { SessionResourceLayoutSchema } from '../resources/resource-layout.js'

const exact = { additionalProperties: false }
export const LocalId = Type.String({ pattern: '^[a-zA-Z0-9_-]{1,128}$' })
export const Revision = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })
export const LocalName = Type.String({ minLength: 1, maxLength: 160, pattern: '^[^\\x00-\\x1f\\x7f/\\\\]+$' })
export const ScopeInput = Type.Object({ scopeId: LocalId, generation: LocalId }, exact)
export const CommitInput = Type.Object({ ...ScopeInput.properties, expectedRevision: Revision }, exact)
export const ProjectCommitInput = Type.Object({ ...CommitInput.properties, projectId: LocalId }, exact)
export const ReadingAnchorSchema = Type.Object(
  {
    projectId: LocalId,
    conversationId: LocalId,
    taskId: LocalId,
    messageId: Type.String({ maxLength: 160 }),
    offset: Type.Number({ minimum: -1000000, maximum: 1000000 }),
    following: Type.Boolean(),
    expanded: Type.Optional(Type.Boolean()),
  },
  exact,
)
export type ReadingAnchor = Static<typeof ReadingAnchorSchema>
export const UiPreferencesSchema = Type.Object(
  {
    density: Type.Union([Type.Literal('comfortable'), Type.Literal('compact')]),
    showRuntimeDetails: Type.Boolean(),
    resources: Type.Optional(Type.Array(SessionResourceLayoutSchema, { maxItems: 30 })),
    reading: Type.Optional(Type.Array(ReadingAnchorSchema, { maxItems: 100 })),
  },
  exact,
)
export const UiPreferencesViewSchema = Type.Object({ ...ScopeInput.properties, revision: Revision, preferences: UiPreferencesSchema }, exact)
export const PermissionsSchema = Type.Object({ fileAccess: Type.Boolean(), modelSend: Type.Boolean(), browserAccess: Type.Boolean() }, exact)
export const LocalFileSchema = Type.Object(
  {
    id: LocalId,
    grantId: LocalId,
    name: LocalName,
    bytes: Revision,
    hash: Type.String({ pattern: '^[a-f0-9]{64}$' }),
    version: Type.Literal(1),
    source: Type.Union([Type.Literal('directory-import'), Type.Literal('browser-download'), Type.Literal('chat-image')]),
    mediaType: Type.Optional(Type.Union([Type.Literal('image/png'), Type.Literal('image/jpeg')])),
    readable: Type.Boolean(),
  },
  exact,
)
export const LocalProjectSchema = Type.Object(
  {
    id: LocalId,
    name: LocalName,
    permissions: PermissionsSchema,
    files: Type.Array(LocalFileSchema, { maxItems: 100 }),
    grants: Type.Array(Type.Object({ id: LocalId, name: LocalName, active: Type.Boolean() }, exact), { maxItems: 100 }),
    draftId: Type.Union([LocalId, Type.Null()]),
  },
  exact,
)
export const LocalEventSchema = Type.Object(
  {
    version: Type.Literal(1),
    sequence: Revision,
    revision: Revision,
    kind: Type.Union([Type.Literal('project'), Type.Literal('grant'), Type.Literal('import'), Type.Literal('permissions'), Type.Literal('draft'), Type.Literal('sealed')]),
    projectId: Type.Union([LocalId, Type.Null()]),
  },
  exact,
)
export const LocalSnapshotSchema = Type.Object(
  {
    models: ModelSettingsSchema,
    executionSettings: ExecutionSettingsStateSchema,
    ...ScopeInput.properties,
    version: Type.Literal(1),
    revision: Revision,
    sequence: Revision,
    projects: Type.Array(LocalProjectSchema, { maxItems: 100 }),
    protectedStorage: Type.Boolean(),
  },
  exact,
)
export const LocalEventsSchema = Type.Object(
  { ...ScopeInput.properties, version: Type.Literal(1), sequence: Revision, resyncRequired: Type.Boolean(), events: Type.Array(LocalEventSchema, { maxItems: 128 }) },
  exact,
)
export const LocalNoticeSchema = Type.Union([
  Type.Object({ ...ScopeInput.properties, version: Type.Literal(1), domain: Type.Enum(['jobs', 'workflows']), projectId: LocalId, conversationId: LocalId }, exact),
  Type.Object({ ...ScopeInput.properties, version: Type.Literal(1), taskId: LocalId, sequence: Revision, revision: Revision }, exact),
  Type.Object({ ...ScopeInput.properties, sequence: Revision, version: Type.Literal(1) }, exact),
  Type.Object({ version: Type.Literal(1), cleared: Type.Literal(true) }, exact),
])
export const localInputs = {
  getLocalSnapshot: Type.Object({}, exact),
  getLocalEvents: Type.Object({ ...ScopeInput.properties, after: Revision }, exact),
  createLocalProject: Type.Object({ ...CommitInput.properties, name: LocalName }, exact),
  chooseDirectory: ProjectCommitInput,
  importDirectory: Type.Object({ ...ProjectCommitInput.properties, grantId: LocalId }, exact),
  revokeDirectory: Type.Object({ ...ProjectCommitInput.properties, grantId: LocalId }, exact),
  setLocalPermissions: Type.Object({ ...ProjectCommitInput.properties, permissions: PermissionsSchema }, exact),
  saveDraft: Type.Object({ ...ProjectCommitInput.properties, text: Type.String({ maxLength: 1_000_000 }) }, exact),
  saveExecutionSettings: Type.Object({ ...CommitInput.properties, settings: ExecutionSettingsSchema }, exact),
  loadUiPreferences: ScopeInput,
  saveUiPreferences: Type.Object({ ...CommitInput.properties, preferences: UiPreferencesSchema }, exact),
  resetUiPreferences: CommitInput,
  recoverLocalStorage: ScopeInput,
} as const
export const localChannels = {
  getLocalSnapshot: 'local:snapshot',
  getLocalEvents: 'local:events',
  createLocalProject: 'local:create-project',
  chooseDirectory: 'local:choose-directory',
  importDirectory: 'local:import-directory',
  revokeDirectory: 'local:revoke-directory',
  setLocalPermissions: 'local:permissions',
  saveDraft: 'local:draft',
  saveExecutionSettings: 'local:execution-settings',
  loadUiPreferences: 'local:load-ui-preferences',
  saveUiPreferences: 'local:save-ui-preferences',
  resetUiPreferences: 'local:reset-ui-preferences',
  recoverLocalStorage: 'local:recover',
  changed: 'local:changed',
} as const
export type LocalSnapshot = Static<typeof LocalSnapshotSchema>
export type LocalEvent = Static<typeof LocalEventSchema>
export type LocalEvents = Static<typeof LocalEventsSchema>
export type LocalNotice = Static<typeof LocalNoticeSchema>
export type LocalProject = Static<typeof LocalProjectSchema>
export type LocalFile = Static<typeof LocalFileSchema>
export type LocalScopeInput = Static<typeof ScopeInput>
export type LocalCommitInput = Static<typeof CommitInput>
export type UiPreferencesView = Static<typeof UiPreferencesViewSchema>
export type LocalInput<K extends keyof typeof localInputs> = Static<(typeof localInputs)[K]>
export const windowVisibilityChannels = { read: 'harness:window:visibility', changed: 'harness:window:visibility-changed' } as const
export const localOutputs = {
  getLocalSnapshot: LocalSnapshotSchema,
  getLocalEvents: LocalEventsSchema,
  createLocalProject: LocalSnapshotSchema,
  chooseDirectory: LocalSnapshotSchema,
  importDirectory: LocalSnapshotSchema,
  revokeDirectory: LocalSnapshotSchema,
  setLocalPermissions: LocalSnapshotSchema,
  saveDraft: LocalSnapshotSchema,
  saveExecutionSettings: ExecutionSettingsStateSchema,
  loadUiPreferences: UiPreferencesViewSchema,
  saveUiPreferences: UiPreferencesViewSchema,
  resetUiPreferences: UiPreferencesViewSchema,
  recoverLocalStorage: LocalSnapshotSchema,
} as const
export type LocalBridge = IpcBridge<typeof localInputs, typeof localOutputs, 'getLocalSnapshot'> & {
  getWindowVisible: () => Promise<boolean>
  onWindowVisibility: (listener: (visible: boolean) => void) => () => void
  onLocalChange: (listener: (notice: LocalNotice) => void) => () => void
}

/** @deprecated Use UiPreferencesSchema. Retained for existing contract consumers. */
export const PreferencesSchema = UiPreferencesSchema
export type Preferences = Static<typeof UiPreferencesSchema>

export const projectPreferences = (value: Preferences): Preferences => ({
  density: value.density,
  showRuntimeDetails: value.showRuntimeDetails,
  ...(value.resources ? { resources: value.resources } : {}),
  ...(value.reading ? { reading: value.reading } : {}),
})

/** Validate a finite preference DTO; reject extra keys and executable/path input. */
export const parsePreferences = (value: unknown): Preferences => {
  if (!Value.Check(UiPreferencesSchema, value)) throw new Error('Invalid preferences')
  return projectPreferences(value)
}

/** Create fresh default preferences without sharing mutable objects. */
export const defaultPreferences = (): Preferences => ({ density: 'comfortable', showRuntimeDetails: false })

/** File authority and content fields used to invalidate readable resource views. */
export const projectFileAccessFields = (project: LocalProject | undefined): [boolean, LocalProject['grants'], LocalProject['files']] | null =>
  project ? [project.permissions.fileAccess, project.grants, project.files] : null
