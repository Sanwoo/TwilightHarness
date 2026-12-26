import { Type, type Static } from 'typebox'
import { exact, Revision } from '../common/identity.js'
import type { IpcMethod, IpcMethodsBridge } from '../common/ipc-contract.js'
import { ScopeInput } from '../common/ipc-contract.js'
import { JsonValueSchema } from '../common/json.js'
import { McpOAuthConfigSchema, McpSettingsSchema } from './mcp.js'
import { CapabilityPinSchema, ToolCapabilityPinSchema } from './capability-state.js'

const id = Type.String({ pattern: '^[a-z][a-z0-9_-]{0,63}$' })
const pluginId = Type.String({ minLength: 1, maxLength: 200 })
const pluginNamePattern = '^(?!.*(?:--|\\.\\.))[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$'

/** Component-level compatibility report shared by inspection, records and the plugin UI. */
export const PluginCompatibilityIssueSchema = Type.Object(
  {
    component: Type.String({ minLength: 1, maxLength: 120 }),
    status: Type.Enum(['ignored', 'unsupported', 'conflict']),
    message: Type.String({ maxLength: 2000 }),
  },
  exact,
)
export type PluginCompatibilityIssue = Static<typeof PluginCompatibilityIssueSchema>

/** Plugin-scoped MCP server definition as packaged. Literal headers/env are public package data. */
export const PluginMcpServerSchema = Type.Object(
  {
    serverName: Type.String({ minLength: 1, maxLength: 80, pattern: '\\S' }),
    transport: Type.Enum(['stdio', 'streamable-http']),
    command: Type.Optional(Type.String({ minLength: 1, maxLength: 32768 })),
    args: Type.Optional(Type.Array(Type.String({ maxLength: 8192 }), { maxItems: 128 })),
    cwd: Type.Optional(Type.String({ minLength: 1, maxLength: 32768 })),
    env: Type.Optional(Type.Record(Type.String({ minLength: 1, maxLength: 160 }), Type.String({ maxLength: 8192 }), { maxProperties: 64 })),
    url: Type.Optional(Type.String({ minLength: 1, maxLength: 2048 })),
    headers: Type.Optional(Type.Record(Type.String({ minLength: 1, maxLength: 160 }), Type.String({ maxLength: 8192 }), { maxProperties: 64 })),
    oauth: Type.Optional(McpOAuthConfigSchema),
  },
  exact,
)
export type PluginMcpServer = Static<typeof PluginMcpServerSchema>

export const PluginHookHandlerSchema = Type.Object(
  {
    event: Type.String({ minLength: 1, maxLength: 64 }),
    type: Type.Enum(['command', 'mcp_tool']),
    matcher: Type.Optional(Type.String({ maxLength: 200 })),
    command: Type.Optional(Type.String({ minLength: 1, maxLength: 4096 })),
    args: Type.Optional(Type.Array(Type.String({ maxLength: 8192 }), { maxItems: 128 })),
    commandWindows: Type.Optional(
      Type.Object(
        {
          command: Type.String({ minLength: 1, maxLength: 4096 }),
          args: Type.Optional(Type.Array(Type.String({ maxLength: 8192 }), { maxItems: 128 })),
        },
        exact,
      ),
    ),
    async: Type.Optional(Type.Boolean()),
    server: Type.Optional(Type.String({ minLength: 1, maxLength: 80, pattern: '\\S' })),
    tool: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
    input: Type.Optional(JsonValueSchema),
    timeoutSeconds: Type.Optional(Type.Number({ minimum: 0.1, maximum: 3600 })),
    statusMessage: Type.Optional(Type.String({ maxLength: 500 })),
  },
  exact,
)
export type PluginHookHandler = Static<typeof PluginHookHandlerSchema>
export const PluginHookSummarySchema = Type.Object(
  {
    present: Type.Literal(true),
    files: Type.Array(Type.String(), { maxItems: 16 }),
    events: Type.Array(Type.String({ maxLength: 64 }), { maxItems: 32 }),
    configHash: Type.Optional(Type.String({ pattern: '^[0-9a-f]{64}$' })),
    entries: Type.Optional(Type.Array(PluginHookHandlerSchema, { maxItems: 64 })),
  },
  exact,
)
export type PluginHookSummary = Static<typeof PluginHookSummarySchema>

export const PluginInterfaceSchema = Type.Object(
  {
    displayName: Type.Optional(Type.String({ maxLength: 200 })),
    shortDescription: Type.Optional(Type.String({ maxLength: 500 })),
    longDescription: Type.Optional(Type.String({ maxLength: 4000 })),
    category: Type.Optional(Type.String({ maxLength: 120 })),
    developerName: Type.Optional(Type.String({ maxLength: 200 })),
    composerIcon: Type.Optional(Type.String({ maxLength: 4096 })),
    logo: Type.Optional(Type.String({ maxLength: 4096 })),
    composerIconDataUrl: Type.Optional(Type.String({ maxLength: 100000 })),
    logoDataUrl: Type.Optional(Type.String({ maxLength: 100000 })),
  },
  { additionalProperties: true },
)
export type PluginInterface = Static<typeof PluginInterfaceSchema>

/** Manifest exchanged with the UI. Portable manifests carry fixed components and no in-process entry. */
export const PluginManifestSchema = Type.Object(
  {
    manifestVersion: Type.Literal(2),
    id: Type.String({ pattern: pluginNamePattern, maxLength: 64 }),
    name: Type.Optional(Type.String({ maxLength: 64 })),
    version: Type.String({ minLength: 1, maxLength: 80 }),
    description: Type.Optional(Type.String({ maxLength: 4000 })),
    author: Type.Optional(
      Type.Object(
        {
          name: Type.Optional(Type.String({ maxLength: 120 })),
          email: Type.Optional(Type.String({ maxLength: 320 })),
          url: Type.Optional(Type.String({ maxLength: 2048 })),
        },
        { additionalProperties: true },
      ),
    ),
    homepage: Type.Optional(Type.String({ maxLength: 2048 })),
    repository: Type.Optional(Type.String({ maxLength: 2048 })),
    license: Type.Optional(Type.String({ maxLength: 120 })),
    keywords: Type.Optional(Type.Array(Type.String({ maxLength: 80 }), { maxItems: 25 })),
    format: Type.Enum(['portable', 'legacy-codex']),
    skills: Type.Array(Type.String({ minLength: 1, maxLength: 64 }), { maxItems: 64 }),
    mcpServers: Type.Optional(Type.Array(PluginMcpServerSchema, { maxItems: 32 })),
    hooks: Type.Optional(PluginHookSummarySchema),
    interface: Type.Optional(PluginInterfaceSchema),
    compatibility: Type.Optional(Type.Array(PluginCompatibilityIssueSchema, { maxItems: 64 })),
    legacy: Type.Optional(Type.Boolean()),
  },
  exact,
)
export type PluginManifest = Static<typeof PluginManifestSchema>
export const PluginCatalogSchema = Type.Array(
  Type.Object(
    {
      id: pluginId,
      version: Type.String(),
    },
    exact,
  ),
  { maxItems: 32 },
)
export type PluginCatalog = Static<typeof PluginCatalogSchema>
const builtinSettingId = Type.Enum(['skills', 'browser', 'ptc'])
const builtinResourceId = Type.Literal('skills')
export const BuiltinCatalogSchema = Type.Array(
  Type.Object(
    {
      id: Type.Literal('general'),
      version: Type.String(),
      clientEntry: Type.Literal('general/client.js'),
      settings: Type.Array(Type.String(), { maxItems: 8 }),
      resources: Type.Array(Type.String(), { maxItems: 8 }),
      settingSchemas: Type.Array(Type.Object({ id, schema: JsonValueSchema }, exact), { maxItems: 8 }),
    },
    exact,
  ),
  { maxItems: 1 },
)
export type BuiltinCatalog = Static<typeof BuiltinCatalogSchema>
export const BuiltinSettingReadInput = Type.Object({ ...ScopeInput.properties, id: builtinSettingId }, exact)
export const BuiltinSettingWriteInput = Type.Object({ ...ScopeInput.properties, id: builtinSettingId, expectedRevision: Revision, value: JsonValueSchema }, exact)
export const BuiltinResourceReadInput = Type.Object({ ...ScopeInput.properties, id: builtinResourceId }, exact)
const source = Type.String({ minLength: 1, maxLength: 2048 })
export const PluginActionSchema = Type.Object(
  {
    action: Type.Enum(['inspect', 'list', 'install', 'enable', 'disable', 'remove', 'update', 'trust-hooks', 'revoke-hooks', 'clear-retained-credentials']),
    source: Type.Optional(source),
    pluginId: Type.Optional(pluginId),
    removeData: Type.Optional(Type.Boolean()),
    retainCredentials: Type.Optional(Type.Boolean()),
  },
  exact,
)
export type PluginAction = Static<typeof PluginActionSchema>
export const PluginRetainedCredentialSchema = Type.Object({ pluginId, secretRefCount: Type.Integer({ minimum: 0 }), oauthKeyCount: Type.Integer({ minimum: 0 }) }, exact)
export type PluginRetainedCredential = Static<typeof PluginRetainedCredentialSchema>
export const PluginHookDiagnosticSchema = Type.Object(
  {
    pluginId,
    event: Type.String({ minLength: 1, maxLength: 64 }),
    count: Type.Integer({ minimum: 1 }),
    at: Type.Number(),
    message: Type.String({ maxLength: 500 }),
  },
  exact,
)
export type PluginHookDiagnostic = Static<typeof PluginHookDiagnosticSchema>
export const PluginManageInput = Type.Object({ ...ScopeInput.properties, operationId: Type.String({ format: 'uuid' }), ...PluginActionSchema.properties }, exact)
export const PluginCancelInput = Type.Object({ ...ScopeInput.properties, operationId: Type.String({ format: 'uuid' }) }, exact)
export const PluginInspectionSchema = Type.Object(
  {
    id: pluginId,
    marketplace: Type.Optional(Type.String({ maxLength: 120 })),
    source,
    kind: Type.Enum(['local', 'registry', 'marketplace']),
    packageName: Type.String(),
    manifest: PluginManifestSchema,
    contentDigest: Type.Optional(Type.String({ pattern: '^[0-9a-f]{64}$' })),
    gitSha: Type.Optional(Type.String({ pattern: '^[0-9a-f]{40}$' })),
    compatible: Type.Boolean(),
    reason: Type.Union([Type.String(), Type.Null()]),
    compatibility: Type.Optional(Type.Array(PluginCompatibilityIssueSchema, { maxItems: 64 })),
  },
  exact,
)
export type PluginInspection = Static<typeof PluginInspectionSchema>
export const PluginRecordSchema = Type.Object(
  {
    id: pluginId,
    marketplace: Type.Optional(Type.String({ maxLength: 120 })),
    packageName: Type.String(),
    source,
    manifest: PluginManifestSchema,
    enabled: Type.Boolean(),
    compatible: Type.Boolean(),
    reason: Type.Union([Type.String(), Type.Null()]),
    contentDigest: Type.Optional(Type.String({ pattern: '^[0-9a-f]{64}$' })),
    gitSha: Type.Optional(Type.String({ pattern: '^[0-9a-f]{40}$' })),
    compatibility: Type.Optional(Type.Array(PluginCompatibilityIssueSchema, { maxItems: 64 })),
    mcpSecretKeys: Type.Optional(Type.Array(Type.String({ minLength: 3, maxLength: 300 }), { maxItems: 64 })),
    hookTrust: Type.Optional(
      Type.Object(
        {
          digest: Type.String({ pattern: '^[0-9a-f]{64}$' }),
          configHash: Type.String({ pattern: '^[0-9a-f]{64}$' }),
          trustedAt: Type.Number(),
        },
        exact,
      ),
    ),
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
    stage: Type.Enum(['check', 'inspect', 'list', 'install', 'enable', 'disable', 'remove', 'update', 'activate', 'dispose', 'restore', 'complete']),
    error: Type.Union([Type.Object({ code: Type.String(), message: Type.String({ maxLength: 4000 }) }, exact), Type.Null()]),
    inspection: Type.Optional(PluginInspectionSchema),
    plugins: Type.Optional(Type.Array(PluginRecordSchema, { maxItems: 32 })),
    active: Type.Optional(PluginCatalogSchema),
  },
  exact,
)
export type PluginReceipt = Static<typeof PluginReceiptSchema>
export const PluginWithdrawalSchema = Type.Object(
  { pluginId: pluginId, tools: Type.Array(ToolCapabilityPinSchema, { maxItems: 64 }), skills: Type.Array(CapabilityPinSchema, { maxItems: 64 }) },
  exact,
)
export type PluginWithdrawal = Static<typeof PluginWithdrawalSchema>
export const PluginStateSchema = Type.Object(
  {
    revision: Revision,
    schemaVersion: Type.Optional(Type.Literal(2)),
    marketplaces: Type.Optional(Type.Record(Type.String({ minLength: 1, maxLength: 120 }), Type.String({ minLength: 1, maxLength: 2048 }), { maxProperties: 32 })),
    plugins: Type.Array(PluginRecordSchema, { maxItems: 32 }),
    operations: Type.Array(PluginReceiptSchema, { maxItems: 100 }),
    withdrawnCapabilities: Type.Optional(Type.Array(PluginWithdrawalSchema, { maxItems: 1024 })),
    retainedSecrets: Type.Optional(Type.Array(Type.String({ minLength: 3, maxLength: 300 }), { maxItems: 256 })),
    retainedSecretOwners: Type.Optional(Type.Record(Type.String({ minLength: 3, maxLength: 300 }), Type.String({ minLength: 1, maxLength: 200 }), { maxProperties: 256 })),
    retainedOAuthOwners: Type.Optional(Type.Record(Type.String({ minLength: 3, maxLength: 300 }), Type.String({ minLength: 1, maxLength: 200 }), { maxProperties: 256 })),
    hookDiagnostics: Type.Optional(Type.Array(PluginHookDiagnosticSchema, { maxItems: 64 })),
  },
  exact,
)
export type PluginState = Static<typeof PluginStateSchema>
export const PluginManagerViewSchema = Type.Object(
  {
    ...PluginStateSchema.properties,
    active: PluginCatalogSchema,
    protectedIds: Type.Array(pluginId),
    restartRequired: Type.Array(pluginId),
    retainedCredentials: Type.Optional(Type.Array(PluginRetainedCredentialSchema, { maxItems: 256 })),
  },
  exact,
)
export type PluginManagerView = Static<typeof PluginManagerViewSchema>
export const builtinChannels = {
  catalog: 'builtin:catalog',
  settingRead: 'builtin:setting:read',
  settingWrite: 'builtin:setting:write',
  resourceRead: 'builtin:resource:read',
  changed: 'builtin:changed',
} as const
export const pluginChannels = {
  state: 'plugins:state',
  manage: 'plugins:manage',
  cancel: 'plugins:cancel',
  managerChanged: 'plugins:manager-changed',
  secret: 'plugins:secret',
  oauth: 'plugins:oauth',
  oauthClear: 'plugins:oauth:clear',
} as const
export const builtinMethods = {
  getBuiltinCatalog: { channel: builtinChannels.catalog, input: ScopeInput, output: BuiltinCatalogSchema },
  readBuiltinSetting: { channel: builtinChannels.settingRead, input: BuiltinSettingReadInput, output: JsonValueSchema },
  writeBuiltinSetting: { channel: builtinChannels.settingWrite, input: BuiltinSettingWriteInput, output: JsonValueSchema },
  readBuiltinResource: { channel: builtinChannels.resourceRead, input: BuiltinResourceReadInput, output: JsonValueSchema },
} as const satisfies Record<string, IpcMethod>

export interface PluginBridge extends IpcMethodsBridge<typeof builtinMethods & typeof pluginMethods> {
  onBuiltinChanged: (listener: () => void) => () => void
  onPluginManagerChanged: (listener: () => void) => () => void
}

export const pluginMethods = {
  getPluginManager: { channel: pluginChannels.state, input: ScopeInput, output: PluginManagerViewSchema },
  managePlugin: { channel: pluginChannels.manage, input: PluginManageInput, output: PluginReceiptSchema },
  cancelPluginOperation: { channel: pluginChannels.cancel, input: PluginCancelInput, output: Type.Void(), voidOutput: true },
  authorizePluginMcp: {
    channel: pluginChannels.oauth,
    input: Type.Object(
      {
        ...ScopeInput.properties,
        operationId: Type.String({ format: 'uuid' }),
        pluginId: pluginId,
        serverName: Type.String({ minLength: 1, maxLength: 80, pattern: '\\S' }),
        clientSecret: Type.Optional(Type.String({ minLength: 1, maxLength: 2048 })),
      },
      exact,
    ),
    output: McpSettingsSchema,
  },
  clearPluginMcpAuth: {
    channel: pluginChannels.oauthClear,
    input: Type.Object({ ...ScopeInput.properties, pluginId: pluginId, serverName: Type.String({ minLength: 1, maxLength: 80, pattern: '\\S' }) }, exact),
    output: McpSettingsSchema,
  },
  setPluginMcpSecret: {
    channel: pluginChannels.secret,
    input: Type.Object(
      {
        ...ScopeInput.properties,
        operationId: Type.String({ format: 'uuid' }),
        pluginId: pluginId,
        expectedDigest: Type.Optional(Type.String({ pattern: '^[0-9a-f]{64}$' })),
        serverName: Type.String({ minLength: 1, maxLength: 80, pattern: '\\S' }),
        key: Type.String({ minLength: 1, maxLength: 160 }),
        value: Type.Union([Type.String({ minLength: 1, maxLength: 8192 }), Type.Null()]),
        persistence: Type.Optional(Type.Enum(['protected', 'memory'])),
      },
      exact,
    ),
    output: McpSettingsSchema,
  },
} as const satisfies Record<string, IpcMethod>
