import { type IpcMethod, type IpcMethodsBridge, ScopeInput } from '../common/ipc-contract.js'
import { Type, type Static } from 'typebox'

import { Revision } from '../common/identity.js'
import { JsonValueSchema } from '../common/json.js'

const exact = { additionalProperties: false }
const serverName = Type.String({ minLength: 1, maxLength: 80, pattern: '\\S' })
export const McpSecretRefSchema = Type.String({ pattern: '^[A-Za-z][A-Za-z0-9_-]{0,79}$' })
const binding = Type.Union([Type.Object({ value: Type.String({ maxLength: 8192 }) }, exact), Type.Object({ secretRef: McpSecretRefSchema }, exact)])
const values = Type.Record(Type.String({ minLength: 1, maxLength: 160 }), binding, { maxProperties: 64 })
const common = { serverName, enabled: Type.Boolean() }
export const McpServerSchema = Type.Union([
  Type.Object(
    {
      ...common,
      transport: Type.Literal('stdio'),
      command: Type.String({ minLength: 1, maxLength: 32768 }),
      args: Type.Array(Type.String({ maxLength: 8192 }), { maxItems: 128 }),
      env: values,
      cwd: Type.Optional(Type.String({ minLength: 1, maxLength: 32768 })),
    },
    exact,
  ),
  Type.Object({ ...common, transport: Type.Literal('streamable-http'), url: Type.String({ minLength: 1, maxLength: 2048 }), headers: values }, exact),
])
export type McpServer = Static<typeof McpServerSchema>
export const McpConnectionSchema = Type.Object(
  {
    serverName,
    phase: Type.Enum(['disabled', 'connecting', 'connected', 'reconnecting', 'failed', 'closing']),
    attempt: Revision,
    retryAt: Type.Union([Revision, Type.Null()]),
    diagnostic: Type.Union([Type.String({ maxLength: 500 }), Type.Null()]),
    tools: Type.Array(Type.Object({ name: Type.String(), wireName: Type.String() }, exact), { maxItems: 64 }),
  },
  exact,
)
export type McpConnection = Static<typeof McpConnectionSchema>
export const McpSettingsSchema = Type.Object(
  {
    revision: Revision,
    servers: Type.Array(McpServerSchema, { maxItems: 16 }),
    secretRefs: Type.Array(McpSecretRefSchema, { maxItems: 64 }),
    protectedStorage: Type.Boolean(),
    connections: Type.Array(McpConnectionSchema, { maxItems: 16 }),
  },
  exact,
)
export type McpSettings = Static<typeof McpSettingsSchema>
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
        servers: Type.Array(McpServerSchema, { maxItems: 16 }),
        secrets: Type.Record(McpSecretRefSchema, Type.Union([Type.String({ minLength: 1, maxLength: 8192 }), Type.Null()]), { maxProperties: 64 }),
        persistence: Type.Enum(['protected', 'memory']),
      },
      exact,
    ),
    output: McpSettingsSchema,
  },
  reconnectMcp: { channel: 'mcp:reconnect', input: Type.Object({ ...ScopeInput.properties, serverName }, exact), output: McpSettingsSchema },
  requestMcpResource: {
    channel: 'mcp:resources',
    input: Type.Object({ ...ScopeInput.properties, requestId: Type.String({ minLength: 1, maxLength: 80 }), request: McpResourceRequestSchema }, exact),
    output: JsonValueSchema,
  },
  cancelMcpResource: { channel: 'mcp:cancel', input: Type.Object({ ...ScopeInput.properties, requestId: Type.String({ minLength: 1, maxLength: 80 }) }, exact), output: Type.Boolean() },
} as const satisfies Record<string, IpcMethod>
export type McpBridge = IpcMethodsBridge<typeof mcpMethods>
