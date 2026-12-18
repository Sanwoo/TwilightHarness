import { Type, type Static } from 'typebox'
import { Revision } from '../common/identity.js'
import type { IpcMethod, IpcMethodsBridge } from '../common/ipc-contract.js'
import { ScopeInput } from '../common/ipc-contract.js'
import { JsonValueSchema } from '../common/json.js'
import { CapabilityPinSchema, ToolCapabilityPinSchema } from './capability-state.js'

const exact = { additionalProperties: false }
const id = Type.String({ pattern: '^[a-z][a-z0-9_-]{0,63}$' })
const entries = Type.Array(id, { maxItems: 24, uniqueItems: true })
const entry = Type.String({ pattern: '^[a-zA-Z0-9_-]+(?:/[a-zA-Z0-9_-]+)*\\.m?js$', maxLength: 256 })
export const pluginAbiVersion = 1
/** Precompiled entries are relative to an installation-owned package, never model text or URLs. */
export const PluginManifestSchema = Type.Object(
  {
    manifestVersion: Type.Literal(1),
    abiVersion: Type.Integer({ minimum: 1 }),
    id,
    version: Type.String({ minLength: 1, maxLength: 40 }),
    platforms: Type.Array(Type.Enum(['darwin', 'win32', 'linux']), { minItems: 1, maxItems: 3, uniqueItems: true }),
    hostEntry: entry,
    clientEntry: Type.Optional(entry),
    hotReload: Type.Optional(Type.Boolean()),
    tools: Type.Array(id, { maxItems: 64, uniqueItems: true }),
    skills: entries,
    settings: entries,
    resources: entries,
  },
  exact,
)
export type PluginManifest = Static<typeof PluginManifestSchema>
export const PluginCatalogSchema = Type.Array(
  Type.Object(
    {
      id,
      version: Type.String(),
      clientEntry: Type.Optional(Type.String()),
      settings: entries,
      resources: entries,
      settingSchemas: Type.Optional(Type.Array(Type.Object({ id, schema: JsonValueSchema }, exact), { maxItems: 24 })),
    },
    exact,
  ),
  { maxItems: 16 },
)
export type PluginCatalog = Static<typeof PluginCatalogSchema>
export const PluginReadInput = Type.Object({ ...ScopeInput.properties, pluginId: id, slot: Type.Enum(['settings', 'resources']), id }, exact)
export const PluginWriteInput = Type.Object({ ...ScopeInput.properties, pluginId: id, id, expectedRevision: Revision, value: JsonValueSchema }, exact)
const source = Type.String({ minLength: 1, maxLength: 2048 })
export const PluginActionSchema = Type.Object(
  {
    action: Type.Enum(['inspect', 'list', 'install', 'enable', 'disable', 'remove', 'update', 'approve-builds']),
    source: Type.Optional(source),
    pluginId: Type.Optional(id),
    builds: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 256 }), { maxItems: 64, uniqueItems: true })),
  },
  exact,
)
export type PluginAction = Static<typeof PluginActionSchema>
export const PluginManageInput = Type.Object({ ...ScopeInput.properties, operationId: Type.String({ format: 'uuid' }), ...PluginActionSchema.properties }, exact)
export const PluginCancelInput = Type.Object({ ...ScopeInput.properties, operationId: Type.String({ format: 'uuid' }) }, exact)
export const PluginPackageResultSchema = Type.Object(
  { exitCode: Type.Union([Type.Integer(), Type.Null()]), status: Type.String(), output: Type.String({ maxLength: 131072 }), truncated: Type.Boolean() },
  exact,
)
export const PluginInspectionSchema = Type.Object(
  {
    source,
    kind: Type.Enum(['local', 'registry']),
    packageName: Type.String(),
    manifest: PluginManifestSchema,
    contentDigest: Type.Optional(Type.String({ pattern: '^[0-9a-f]{64}$' })),
    compatible: Type.Boolean(),
    reason: Type.Union([Type.String(), Type.Null()]),
  },
  exact,
)
export type PluginInspection = Static<typeof PluginInspectionSchema>
export const PluginRecordSchema = Type.Object(
  {
    packageName: Type.String(),
    source,
    manifest: PluginManifestSchema,
    enabled: Type.Boolean(),
    compatible: Type.Boolean(),
    reason: Type.Union([Type.String(), Type.Null()]),
    pendingBuilds: Type.Array(Type.String(), { maxItems: 256 }),
  },
  exact,
)
export type PluginRecord = Static<typeof PluginRecordSchema>
export const PluginReceiptSchema = Type.Object(
  {
    operationId: Type.String({ format: 'uuid' }),
    request: PluginActionSchema,
    phase: Type.Enum(['started', 'settled', 'unknown']),
    startedAt: Type.Number(),
    finishedAt: Type.Optional(Type.Number()),
    changed: Type.Boolean(),
    application: Type.Enum(['unchanged', 'applied', 'restart-required', 'failed', 'unknown']),
    stage: Type.Enum(['check', 'inspect', 'list', 'install', 'enable', 'disable', 'remove', 'update', 'build', 'activate', 'dispose', 'restore', 'complete']),
    error: Type.Union([Type.Object({ code: Type.String(), message: Type.String({ maxLength: 4000 }) }, exact), Type.Null()]),
    packageResult: Type.Union([PluginPackageResultSchema, Type.Null()]),
    pendingBuilds: Type.Array(Type.String(), { maxItems: 256 }),
    inspection: Type.Optional(PluginInspectionSchema),
    plugins: Type.Optional(Type.Array(PluginRecordSchema, { maxItems: 15 })),
    active: Type.Optional(PluginCatalogSchema),
  },
  exact,
)
export type PluginReceipt = Static<typeof PluginReceiptSchema>
export const PluginWithdrawalSchema = Type.Object({ pluginId: id, tools: Type.Array(ToolCapabilityPinSchema, { maxItems: 64 }), skills: Type.Array(CapabilityPinSchema, { maxItems: 24 }) }, exact)
export type PluginWithdrawal = Static<typeof PluginWithdrawalSchema>
export const PluginStateSchema = Type.Object(
  {
    revision: Revision,
    plugins: Type.Array(PluginRecordSchema, { maxItems: 15 }),
    operations: Type.Array(PluginReceiptSchema, { maxItems: 100 }),
    withdrawnCapabilities: Type.Optional(Type.Array(PluginWithdrawalSchema, { maxItems: 1024 })),
  },
  exact,
)
export type PluginState = Static<typeof PluginStateSchema>
export const PluginManagerViewSchema = Type.Object({ ...PluginStateSchema.properties, active: PluginCatalogSchema, protectedIds: Type.Array(id), restartRequired: Type.Array(id) }, exact)
export type PluginManagerView = Static<typeof PluginManagerViewSchema>
export const pluginChannels = {
  catalog: 'plugins:catalog',
  read: 'plugins:read',
  write: 'plugins:write',
  changed: 'plugins:changed',
  state: 'plugins:state',
  manage: 'plugins:manage',
  cancel: 'plugins:cancel',
  managerChanged: 'plugins:manager-changed',
} as const
export interface PluginBridge extends Omit<IpcMethodsBridge<typeof pluginMethods>, 'readPluginSlot' | 'writePluginSetting'> {
  onPluginsChanged: (listener: () => void) => () => void
  readPluginSlot: (input: Static<typeof PluginReadInput>) => Promise<unknown>
  writePluginSetting: (input: Static<typeof PluginWriteInput>) => Promise<unknown>
  onPluginManagerChanged: (listener: () => void) => () => void
}

export const pluginMethods = {
  getPlugins: { channel: pluginChannels.catalog, input: ScopeInput, output: PluginCatalogSchema },
  getPluginManager: { channel: pluginChannels.state, input: ScopeInput, output: PluginManagerViewSchema },
  managePlugin: { channel: pluginChannels.manage, input: PluginManageInput, output: PluginReceiptSchema },
  cancelPluginOperation: { channel: pluginChannels.cancel, input: PluginCancelInput, output: Type.Void(), voidOutput: true },
  readPluginSlot: { channel: pluginChannels.read, input: PluginReadInput, output: JsonValueSchema },
  writePluginSetting: { channel: pluginChannels.write, input: PluginWriteInput, output: JsonValueSchema },
} as const satisfies Record<string, IpcMethod>
