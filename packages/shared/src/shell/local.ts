import { Type, type Static } from 'typebox'
import { Value } from 'typebox/value'
import { ModelSettingsSchema } from '../capabilities/models.js'
import { normalizeResourceLayout, SessionResourceLayoutSchema } from '../resources/resource-layout.js'
import { ExecutionSettingsSchema, ExecutionSettingsStateSchema } from '../tasks/execution-settings.js'
import { Sha256Schema } from '../common/hash.js'
import { exact, LocalId, LocalName, Revision } from '../common/identity.js'
import { CommitInput, ScopeInput, type IpcMethod, type IpcMethodsBridge } from '../common/ipc-contract.js'
import { AutomationApiSaveInput, AutomationApiSaveResultSchema, AutomationApiViewSchema } from './automation-api.js'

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
    showRuntimeDetails: Type.Boolean(),
    theme: Type.Optional(Type.Union([Type.Literal('light'), Type.Literal('dark'), Type.Literal('system')])),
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
    hash: Sha256Schema,
    version: Type.Literal(1),
    source: Type.Union([Type.Literal('directory-import'), Type.Literal('browser-download'), Type.Literal('chat-image')]),
    mediaType: Type.Optional(Type.Union([Type.Literal('image/png'), Type.Literal('image/jpeg')])),
    readable: Type.Boolean(),
  },
  exact,
)
export const ProjectFolderSchema = Type.Object(
  {
    grantId: LocalId,
    name: LocalName,
    path: Type.String({ minLength: 1, maxLength: 32768 }),
  },
  exact,
)
export const LocalProjectSchema = Type.Object(
  {
    id: LocalId,
    name: LocalName,
    folder: Type.Union([ProjectFolderSchema, Type.Null()]),
    permissions: PermissionsSchema,
    files: Type.Array(LocalFileSchema, { maxItems: 100 }),
    grants: Type.Array(Type.Object({ id: LocalId, name: LocalName, active: Type.Boolean() }, exact), { maxItems: 100 }),
    draftId: Type.Union([LocalId, Type.Null()]),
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
export const LocalSequenceSchema = Type.Object({ ...ScopeInput.properties, version: Type.Literal(1), sequence: Revision, resyncRequired: Type.Boolean() }, exact)
export const OpenLocalProjectResultSchema = Type.Object(
  {
    outcome: Type.Union([Type.Literal('created'), Type.Literal('existing'), Type.Literal('cancelled')]),
    snapshot: LocalSnapshotSchema,
    projectId: Type.Optional(LocalId),
    notice: Type.Optional(Type.String({ maxLength: 300 })),
  },
  exact,
)
export const LocalNoticeSchema = Type.Union([
  Type.Object({ ...ScopeInput.properties, version: Type.Literal(1), domain: Type.Enum(['jobs', 'workflows']), projectId: LocalId, conversationId: LocalId }, exact),
  Type.Object({ ...ScopeInput.properties, version: Type.Literal(1), taskId: LocalId, sequence: Revision, revision: Revision }, exact),
  Type.Object({ ...ScopeInput.properties, sequence: Revision, version: Type.Literal(1) }, exact),
  Type.Object({ version: Type.Literal(1), cleared: Type.Literal(true) }, exact),
])

export type LocalSnapshot = Static<typeof LocalSnapshotSchema>
export type LocalSequence = Static<typeof LocalSequenceSchema>
export type OpenLocalProjectResult = Static<typeof OpenLocalProjectResultSchema>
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
  checkLocalSequence: { channel: 'local:sequence', input: Type.Object({ ...ScopeInput.properties, after: Revision }, exact), output: LocalSequenceSchema },
  openProjectFolder: { channel: 'local:open-project-folder', input: CommitInput, output: OpenLocalProjectResultSchema },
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
  recoverLocalStorage: { channel: 'local:recover', input: ScopeInput, output: LocalSnapshotSchema },
  removeProject: { channel: 'local:remove-project', input: ProjectCommitInput, output: LocalSnapshotSchema },
  getAutomationApi: { channel: 'automation-api:get', input: ScopeInput, output: AutomationApiViewSchema },
  saveAutomationApi: { channel: 'automation-api:save', input: AutomationApiSaveInput, output: AutomationApiSaveResultSchema },
} as const satisfies Record<string, IpcMethod>
export const localChannels = { changed: 'local:changed' } as const

export type LocalBridge = IpcMethodsBridge<typeof localMethods> & {
  getWindowVisible: () => Promise<boolean>
  onWindowVisibility: (listener: (visible: boolean) => void) => () => void
  onLocalChange: (listener: (notice: LocalNotice) => void) => () => void
}

export type Preferences = Static<typeof UiPreferencesSchema>

export const projectPreferences = (value: Preferences): Preferences => ({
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

/** Normalize persisted preferences from older profiles by dropping the retired layout density field. */
export const normalizePreferences = (value: unknown): Preferences => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid preferences')
  const rest = { ...(value as Record<string, unknown>) }
  delete rest.density
  return parsePreferences(rest)
}

/** Create fresh default preferences without sharing mutable objects. */
export const defaultPreferences = (): Preferences => ({ showRuntimeDetails: false, theme: 'system' })

/** File authority and content fields used to invalidate readable resource views. */
export const projectFileAccessFields = (project: LocalProject | undefined): [boolean, LocalProject['grants'], LocalProject['files']] | null =>
  project ? [project.permissions.fileAccess, project.grants, project.files] : null
