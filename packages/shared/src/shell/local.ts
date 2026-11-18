import { Type, type Static } from 'typebox'
import { Value } from 'typebox/value'
import { ModelSettingsSchema } from '../capabilities/models.js'
import { normalizeResourceLayout, SessionResourceLayoutSchema, StoredSessionResourceLayoutSchema } from '../resources/resource-layout.js'
import { ExecutionSettingsSchema, ExecutionSettingsStateSchema } from '../tasks/execution-settings.js'
import { Sha256Schema } from '../common/hash.js'
import { LocalId, LocalName, Revision } from '../common/identity.js'
import { CommitInput, ScopeInput, type IpcMethod, type IpcMethodsBridge } from '../common/ipc-contract.js'

const exact = { additionalProperties: false }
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
    theme: Type.Optional(Type.Union([Type.Literal('light'), Type.Literal('dark'), Type.Literal('system')])),
    resources: Type.Optional(Type.Array(SessionResourceLayoutSchema, { maxItems: 30 })),
    reading: Type.Optional(Type.Array(ReadingAnchorSchema, { maxItems: 100 })),
  },
  exact,
)
export const StoredUiPreferencesSchema = Type.Object({ ...UiPreferencesSchema.properties, resources: Type.Optional(Type.Array(StoredSessionResourceLayoutSchema, { maxItems: 30 })) }, exact)
export const UiPreferencesViewSchema = Type.Object({ ...ScopeInput.properties, revision: Revision, preferences: UiPreferencesSchema }, exact)
export const PermissionsSchema = Type.Object({ fileAccess: Type.Boolean(), modelSend: Type.Boolean(), browserAccess: Type.Boolean() }, exact)
export const LocalFileSchema = Type.Object(
  {
    id: LocalId,
    grantId: LocalId,
    name: LocalName,
    bytes: Revision,
    hash: Sha256Schema,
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

export type LocalSnapshot = Static<typeof LocalSnapshotSchema>
export type LocalEvent = Static<typeof LocalEventSchema>
export type LocalEvents = Static<typeof LocalEventsSchema>
export type LocalNotice = Static<typeof LocalNoticeSchema>
export type LocalProject = Static<typeof LocalProjectSchema>
export type LocalFile = Static<typeof LocalFileSchema>
export type LocalScopeInput = Static<typeof ScopeInput>
export type LocalCommitInput = Static<typeof CommitInput>
export type UiPreferencesView = Static<typeof UiPreferencesViewSchema>
export type LocalInput<K extends keyof typeof localMethods> = Static<(typeof localMethods)[K]['input']>
export type LocalOutput<M extends keyof typeof localMethods> = Static<(typeof localMethods)[M]['output']>
export const windowVisibilityChannels = { read: 'harness:window:visibility', changed: 'harness:window:visibility-changed' } as const
export const localMethods = {
  getLocalSnapshot: { channel: 'local:snapshot', input: Type.Object({}, exact), output: LocalSnapshotSchema, noInput: true },
  getLocalEvents: { channel: 'local:events', input: Type.Object({ ...ScopeInput.properties, after: Revision }, exact), output: LocalEventsSchema },
  createLocalProject: { channel: 'local:create-project', input: Type.Object({ ...CommitInput.properties, name: LocalName }, exact), output: LocalSnapshotSchema },
  chooseDirectory: { channel: 'local:choose-directory', input: ProjectCommitInput, output: LocalSnapshotSchema },
  importDirectory: { channel: 'local:import-directory', input: Type.Object({ ...ProjectCommitInput.properties, grantId: LocalId }, exact), output: LocalSnapshotSchema },
  revokeDirectory: { channel: 'local:revoke-directory', input: Type.Object({ ...ProjectCommitInput.properties, grantId: LocalId }, exact), output: LocalSnapshotSchema },
  setLocalPermissions: { channel: 'local:permissions', input: Type.Object({ ...ProjectCommitInput.properties, permissions: PermissionsSchema }, exact), output: LocalSnapshotSchema },
  saveDraft: { channel: 'local:draft', input: Type.Object({ ...ProjectCommitInput.properties, text: Type.String({ maxLength: 1_000_000 }) }, exact), output: LocalSnapshotSchema },
  loadDraft: {
    channel: 'local:load-draft',
    input: Type.Object({ ...ScopeInput.properties, projectId: LocalId }, exact),
    output: Type.Object({ revision: Revision, draftId: Type.Union([LocalId, Type.Null()]), text: Type.String({ maxLength: 1_000_000 }) }, exact),
  },
  saveExecutionSettings: { channel: 'local:execution-settings', input: Type.Object({ ...CommitInput.properties, settings: ExecutionSettingsSchema }, exact), output: ExecutionSettingsStateSchema },
  loadUiPreferences: { channel: 'local:load-ui-preferences', input: ScopeInput, output: UiPreferencesViewSchema },
  saveUiPreferences: { channel: 'local:save-ui-preferences', input: Type.Object({ ...CommitInput.properties, preferences: UiPreferencesSchema }, exact), output: UiPreferencesViewSchema },
  resetUiPreferences: { channel: 'local:reset-ui-preferences', input: CommitInput, output: UiPreferencesViewSchema },
  recoverLocalStorage: { channel: 'local:recover', input: ScopeInput, output: LocalSnapshotSchema },
} as const satisfies Record<string, IpcMethod>
export const localChannels = { changed: 'local:changed' } as const

export type LocalBridge = IpcMethodsBridge<typeof localMethods> & {
  getWindowVisible: () => Promise<boolean>
  onWindowVisibility: (listener: (visible: boolean) => void) => () => void
  onLocalChange: (listener: (notice: LocalNotice) => void) => () => void
}

/** @deprecated Use UiPreferencesSchema. Retained for existing contract consumers. */
export const PreferencesSchema = UiPreferencesSchema
export type Preferences = Static<typeof UiPreferencesSchema>

export const projectPreferences = (value: Static<typeof StoredUiPreferencesSchema>): Preferences => ({
  density: value.density,
  showRuntimeDetails: value.showRuntimeDetails,
  ...(value.theme ? { theme: value.theme } : {}),
  ...(value.resources ? { resources: value.resources.map((row) => ({ ...row, layout: normalizeResourceLayout(row.layout) })) } : {}),
  ...(value.reading ? { reading: value.reading } : {}),
})

/** Validate a finite preference DTO; reject extra keys and executable/path input. */
export const parsePreferences = (value: unknown): Preferences => {
  if (!Value.Check(UiPreferencesSchema, value)) throw new Error('Invalid preferences')
  return projectPreferences(value)
}

/** Create fresh default preferences without sharing mutable objects. */
export const defaultPreferences = (): Preferences => ({ density: 'comfortable', showRuntimeDetails: false, theme: 'system' })

/** File authority and content fields used to invalidate readable resource views. */
export const projectFileAccessFields = (project: LocalProject | undefined): [boolean, LocalProject['grants'], LocalProject['files']] | null =>
  project ? [project.permissions.fileAccess, project.grants, project.files] : null
