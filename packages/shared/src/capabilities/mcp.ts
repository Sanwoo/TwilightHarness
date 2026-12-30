import { type IpcMethod, type IpcMethodsBridge, ScopeInput } from '../common/ipc-contract.js'
import { Type, type Static } from 'typebox'

import { exact, Revision } from '../common/identity.js'
import { JsonValueSchema } from '../common/json.js'

export const mcpLimits = { manualServers: 16, pluginServers: 32, totalServers: 48, serverTools: 64, secretRefs: 64, maxMessageBytes: 8 * 1024 * 1024 } as const
const serverName = Type.String({ minLength: 1, maxLength: 80, pattern: '\\S' })
export const McpSecretRefSchema = Type.String({ pattern: '^[A-Za-z][A-Za-z0-9_-]{0,79}$' })
const binding = Type.Union([Type.Object({ value: Type.String({ maxLength: 8192 }) }, exact), Type.Object({ secretRef: McpSecretRefSchema }, exact)])
const values = Type.Record(Type.String({ minLength: 1, maxLength: 160 }), binding, { maxProperties: 64 })
const common = { serverName, enabled: Type.Boolean() }
export const McpOAuthClientSchema = Type.Object(
  {
    mode: Type.Enum(['provided', 'dcr', 'cimd']),
    clientId: Type.Optional(Type.String({ minLength: 1, maxLength: 2048 })),
    tokenEndpointAuthMethod: Type.Optional(Type.Enum(['none', 'client_secret_basic', 'client_secret_post'])),
  },
  { additionalProperties: false },
)
export const McpOAuthConfigSchema = Type.Object(
  {
    type: Type.Optional(Type.Enum(['oauth', 'mixed'])),
    authorizationUrl: Type.Optional(Type.String({ minLength: 1, maxLength: 2048 })),
    tokenUrl: Type.Optional(Type.String({ minLength: 1, maxLength: 2048 })),
    registrationUrl: Type.Optional(Type.String({ minLength: 1, maxLength: 2048 })),
    discovery: Type.Optional(Type.Boolean()),
    client: McpOAuthClientSchema,
    baseScopes: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 200 }), { maxItems: 32 })),
    defaultScopes: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 200 }), { maxItems: 32 })),
    resource: Type.Optional(Type.String({ minLength: 1, maxLength: 2048 })),
  },
  { additionalProperties: true },
)
export type McpOAuthConfig = Static<typeof McpOAuthConfigSchema>
/** Manual servers use the same OAuth fields but reject plugin-only extras with an exact object. */
export const ManualMcpOAuthConfigSchema = Type.Object(
  {
    type: Type.Optional(Type.Enum(['oauth', 'mixed'])),
    authorizationUrl: Type.Optional(Type.String({ minLength: 1, maxLength: 2048 })),
    tokenUrl: Type.Optional(Type.String({ minLength: 1, maxLength: 2048 })),
    registrationUrl: Type.Optional(Type.String({ minLength: 1, maxLength: 2048 })),
    discovery: Type.Optional(Type.Boolean()),
    client: McpOAuthClientSchema,
    baseScopes: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 200 }), { maxItems: 32 })),
    defaultScopes: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 200 }), { maxItems: 32 })),
    resource: Type.Optional(Type.String({ minLength: 1, maxLength: 2048 })),
  },
  exact,
)
export type ManualMcpOAuthConfig = Static<typeof ManualMcpOAuthConfigSchema>
const stdioServerSchema = Type.Object(
  {
    ...common,
    transport: Type.Literal('stdio'),
    command: Type.String({ minLength: 1, maxLength: 32768 }),
    args: Type.Array(Type.String({ maxLength: 8192 }), { maxItems: 128 }),
    env: values,
    cwd: Type.Optional(Type.String({ minLength: 1, maxLength: 32768 })),
  },
  exact,
)
const manualHttpServerSchema = Type.Object(
  {
    ...common,
    transport: Type.Literal('streamable-http'),
    url: Type.String({ minLength: 1, maxLength: 2048 }),
    headers: values,
    oauth: Type.Optional(ManualMcpOAuthConfigSchema),
  },
  exact,
)
const pluginHttpServerSchema = Type.Object(
  {
    ...common,
    transport: Type.Literal('streamable-http'),
    url: Type.String({ minLength: 1, maxLength: 2048 }),
    headers: values,
    oauth: Type.Optional(McpOAuthConfigSchema),
    authScope: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
  },
  exact,
)
export const ManualMcpServerSchema = Type.Union([stdioServerSchema, manualHttpServerSchema])
export type ManualMcpServer = Static<typeof ManualMcpServerSchema>
export const McpServerSchema = Type.Union([stdioServerSchema, pluginHttpServerSchema])
export type McpServer = Static<typeof McpServerSchema>
export const McpConnectionSchema = Type.Object(
  {
    serverName,
    phase: Type.Enum(['disabled', 'connecting', 'connected', 'reconnecting', 'failed', 'closing']),
    attempt: Revision,
    retryAt: Type.Union([Revision, Type.Null()]),
    diagnostic: Type.Union([Type.String({ maxLength: 500 }), Type.Null()]),
    tools: Type.Array(Type.Object({ name: Type.String(), wireName: Type.String() }, exact), { maxItems: mcpLimits.serverTools }),
  },
  exact,
)
export type McpConnection = Static<typeof McpConnectionSchema>
export const McpSettingsSchema = Type.Object(
  {
    revision: Revision,
    servers: Type.Array(McpServerSchema, { maxItems: mcpLimits.manualServers }),
    secretRefs: Type.Array(McpSecretRefSchema, { maxItems: mcpLimits.secretRefs }),
    protectedStorage: Type.Boolean(),
    connections: Type.Array(McpConnectionSchema, { maxItems: mcpLimits.manualServers }),
    pluginServers: Type.Optional(Type.Array(McpServerSchema, { maxItems: mcpLimits.pluginServers })),
    pluginConnections: Type.Optional(Type.Array(McpConnectionSchema, { maxItems: mcpLimits.pluginServers })),
  },
  exact,
)
export type McpSettings = Static<typeof McpSettingsSchema>
export const McpOAuthStatusSchema = Type.Object({ authorized: Type.Boolean() }, exact)
export type McpOAuthStatus = Static<typeof McpOAuthStatusSchema>
export const McpResourceRequestSchema = Type.Union([
  Type.Object({ method: Type.Literal('resources/list'), serverName }, exact),
  Type.Object({ method: Type.Literal('resources/templates/list'), serverName }, exact),
  Type.Object({ method: Type.Literal('resources/read'), serverName, uri: Type.String({ minLength: 1, maxLength: 8192 }) }, exact),
])
export type McpResourceRequest = Static<typeof McpResourceRequestSchema>

export type McpInput<M extends keyof typeof mcpMethods> = Static<(typeof mcpMethods)[M]['input']>

export const mcpMethods = {
  getMcpSettings: { channel: 'mcp:settings', input: ScopeInput, output: McpSettingsSchema },
  saveMcpSettings: {
    channel: 'mcp:save',
    input: Type.Object(
      {
        ...ScopeInput.properties,
        expectedRevision: Revision,
        servers: Type.Array(ManualMcpServerSchema, { maxItems: mcpLimits.manualServers }),
        secrets: Type.Record(McpSecretRefSchema, Type.Union([Type.String({ minLength: 1, maxLength: 8192 }), Type.Null()]), { maxProperties: mcpLimits.secretRefs }),
        persistence: Type.Enum(['protected', 'memory']),
      },
      exact,
    ),
    output: McpSettingsSchema,
  },
  reconnectMcp: { channel: 'mcp:reconnect', input: Type.Object({ ...ScopeInput.properties, serverName }, exact), output: McpSettingsSchema },
  getMcpOAuthStatus: {
    channel: 'mcp:oauth:status',
    input: Type.Object({ ...ScopeInput.properties, serverName }, exact),
    output: McpOAuthStatusSchema,
  },
  authorizeMcpOAuth: {
    channel: 'mcp:oauth:authorize',
    input: Type.Object({ ...ScopeInput.properties, serverName }, exact),
    output: McpSettingsSchema,
  },
  clearMcpOAuth: {
    channel: 'mcp:oauth:clear',
    input: Type.Object({ ...ScopeInput.properties, serverName }, exact),
    output: McpSettingsSchema,
  },
  requestMcpResource: {
    channel: 'mcp:resources',
    input: Type.Object({ ...ScopeInput.properties, requestId: Type.String({ minLength: 1, maxLength: 80 }), request: McpResourceRequestSchema }, exact),
    output: JsonValueSchema,
  },
  cancelMcpResource: { channel: 'mcp:cancel', input: Type.Object({ ...ScopeInput.properties, requestId: Type.String({ minLength: 1, maxLength: 80 }) }, exact), output: Type.Boolean() },
} as const satisfies Record<string, IpcMethod>
export type McpBridge = IpcMethodsBridge<typeof mcpMethods>
