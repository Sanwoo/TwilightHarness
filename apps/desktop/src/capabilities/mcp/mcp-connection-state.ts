/**
 * MCP live connection state, resource reads and surface accessors.
 * Generations close before replacement; resource reads are bounded and sanitized against secret values.
 */
import { UriTemplate } from '@modelcontextprotocol/client'
import type { Client, Transport } from '@modelcontextprotocol/client'
import { type JsonValue, snapshotJsonValue } from '@workspace/shared/common'
import type { McpConnection, McpResourceRequest, McpServer, ToolCapabilityPin } from '@workspace/shared/capabilities'
import type { ProcessHost } from '../../platform/process/process-host.ts'
import { registryToolPin, ToolExecutionError, type ToolDefinition, type ToolRegistry } from '../../execution/tools/tool-registry.ts'
import type { McpCatalogStore } from './mcp-catalog.ts'
import type { McpSettingsStore } from './mcp-settings.ts'
import { mcpMaxBytes } from './mcp-transport.ts'

/** Bounded, lossless notification event projected from one ready MCP generation. */
export interface McpNotificationEvent {
  readonly serverName: string
  readonly method: string
  readonly params: JsonValue
}
export type McpNotificationListener = (event: McpNotificationEvent) => void

export const mcpNotificationLimits = { methodLength: 200, paramsBytes: 64 * 1024 } as const

/** Keep server-pushed notifications as immutable JSON data; malformed or oversized payloads are dropped. */
export const projectNotification = (serverName: string, method: unknown, params: unknown): McpNotificationEvent | undefined => {
  if (typeof method !== 'string' || method.length === 0 || method.length > mcpNotificationLimits.methodLength) return undefined
  try {
    const snapshot = params === undefined ? null : snapshotJsonValue(params)
    if (Buffer.byteLength(JSON.stringify(snapshot)) > mcpNotificationLimits.paramsBytes) return undefined
    return { serverName, method, params: snapshot }
  } catch {
    return undefined
  }
}

export interface NotificationGeneration {
  ready: boolean
  closed: boolean
  abort: AbortController
}

export interface NotificationConnectionState {
  disposed: boolean
  config: { enabled: boolean; serverName: string }
  active: NotificationGeneration | undefined
  notifications: ReadonlySet<McpNotificationListener>
}

/** Project a generation notification only while it is the active, enabled, ready, open generation. */
export const forwardGenerationNotification = (state: NotificationConnectionState, generation: NotificationGeneration, method: unknown, params: unknown): void => {
  if (state.disposed || !state.config.enabled || state.active !== generation || !generation.ready || generation.closed || generation.abort.signal.aborted) return
  const event = projectNotification(state.config.serverName, method, params)
  if (event) notifyNotificationListeners(state.notifications, event)
}

/** Fan out one notification while isolating subscriber failures from the connection and other listeners. */
export const notifyNotificationListeners = (listeners: ReadonlySet<McpNotificationListener>, event: McpNotificationEvent): void => {
  const recipients = [...listeners]
  recipients.forEach((listener) => {
    try {
      void Promise.resolve(listener(event)).catch((): void => {})
    } catch {
      return
    }
  })
}

/** Public live connection surface consumed by the MCP service facade. */
export interface McpLiveConnection {
  readonly config: McpServer
  readonly view: McpConnection
  readonly instructions: string
  readonly ready: Promise<void>
  readonly toolPins: ToolCapabilityPin[]
  onNotification: (listener: McpNotificationListener) => () => void
  refresh: () => Promise<void>
  resource: (request: McpResourceRequest, signal: AbortSignal) => Promise<JsonValue>
  callTool: (toolName: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<{ texts: string[]; isError: boolean }>
  dispose: () => Promise<void>
}

/** One live MCP client/transport generation. */
export interface Generation {
  client: Client
  transport: Transport
  abort: AbortController
  ready: boolean
  closed: boolean
}

/** Mutable state shared by one live MCP connection. */
export interface ConnectionState {
  config: McpServer
  settings: McpSettingsStore
  host: ProcessHost
  registry: ToolRegistry
  catalog: McpCatalogStore
  view: McpConnection
  definitions: ToolDefinition[]
  instructions: string
  ready: Promise<void>
  disposed: boolean
  active: Generation | undefined
  timer: NodeJS.Timeout | undefined
  heartbeat: NodeJS.Timeout | undefined
  connectedAt: number | undefined
  attempts: number
  syncChain: Promise<void>
  settling: Promise<void>
  values: Record<string, string>
  notifications: Set<McpNotificationListener>
}

/** Bound a JSON snapshot to the MCP size limit before projection. */
export const boundedJson = (value: unknown): JsonValue => {
  const result = snapshotJsonValue(value)
  if (Buffer.byteLength(JSON.stringify(result)) > mcpMaxBytes) throw new ToolExecutionError('MCP_SIZE_LIMIT', 'MCP 结果超过 8 MiB。')
  return result
}

/** Redact resolved secret values and carry bounded MCP error semantics. */
export const sanitizeConnectionError = (state: ConnectionState, error: unknown): ToolExecutionError => {
  let message = error instanceof Error ? error.message : 'MCP request failed'
  Object.values(state.values)
    .filter((value) => value.length > 0)
    .forEach((value) => {
      message = message.replaceAll(value, '[redacted]')
    })
  return new ToolExecutionError(error instanceof ToolExecutionError ? error.code : 'MCP_PROTOCOL_ERROR', message.slice(0, 500))
}

/** Return the active ready generation or fail with an unavailable MCP diagnostic. */
export const requireActiveGeneration = (state: ConnectionState): Generation => {
  if (state.disposed || !state.active?.ready) throw new ToolExecutionError('MCP_UNAVAILABLE', 'MCP 服务暂不可用，请查看连接诊断。')
  return state.active
}

const readConnectionResource = async (state: ConnectionState, request: McpResourceRequest, signal: AbortSignal): Promise<JsonValue> => {
  const generation = requireActiveGeneration(state)
  const options = { signal: AbortSignal.any([signal, generation.abort.signal]), timeout: 60000, cacheMode: 'refresh' as const }
  try {
    if (!generation.client.getServerCapabilities()?.resources) {
      if (request.method === 'resources/read') throw new Error('Server does not advertise resources')
      return request.method === 'resources/list' ? { resources: [] } : { resourceTemplates: [] }
    }
    if (request.method === 'resources/list') return boundedJson(await generation.client.listResources(undefined, options))
    if (request.method === 'resources/templates/list') return boundedJson(await generation.client.listResourceTemplates(undefined, options))
    const [listed, templates] = await Promise.all([generation.client.listResources(undefined, options), generation.client.listResourceTemplates(undefined, options)])
    if (!listed.resources.some((item) => item.uri === request.uri) && !templates.resourceTemplates.some((item) => new UriTemplate(item.uriTemplate).match(request.uri) !== null))
      throw new ToolExecutionError('MCP_RESOURCE_SCOPE', 'URI 不属于此服务公开的资源或模板。')
    const result = boundedJson(await generation.client.readResource({ uri: request.uri }, options))
    if (state.disposed || state.active !== generation || !generation.ready) throw new Error('MCP connection changed during resource read')
    signal.throwIfAborted()
    return result
  } catch (error: unknown) {
    if (signal.aborted) throw new ToolExecutionError('ABORTED', 'MCP 资源读取已取消。')
    throw sanitizeConnectionError(state, error)
  }
}

const callConnectionTool = async (state: ConnectionState, toolName: string, args: Record<string, unknown>, signal: AbortSignal): Promise<{ texts: string[]; isError: boolean }> => {
  const generation = requireActiveGeneration(state)
  const listed = state.view.tools.find((entry) => entry.wireName === toolName || entry.name === toolName)
  if (!listed) throw new ToolExecutionError('MCP_TOOL_NOT_FOUND', 'mcp_tool hook 目标工具不在当前连接公开目录中。')
  try {
    const result = await generation.client.callTool({ name: listed.wireName, arguments: args }, { signal: AbortSignal.any([signal, generation.abort.signal]), timeout: 60000 })
    boundedJson(result)
    const content = Array.isArray(result.content) ? result.content : []
    const texts = content.slice(0, 100).flatMap((item) => (item.type === 'text' && typeof item.text === 'string' ? [item.text] : []))
    if (texts.some((text) => text.length > mcpMaxBytes)) throw new ToolExecutionError('MCP_SIZE_LIMIT', 'MCP 结果超过 8 MiB。')
    return { texts, isError: result.isError === true }
  } catch (error: unknown) {
    if (signal.aborted) throw new ToolExecutionError('ABORTED', 'MCP 调用已取消。')
    throw sanitizeConnectionError(state, error)
  }
}

const disposeConnection = async (state: ConnectionState): Promise<void> => {
  state.disposed = true
  state.notifications.clear()
  state.view.phase = 'closing'
  state.instructions = ''
  if (state.timer) clearTimeout(state.timer)
  if (state.heartbeat) clearTimeout(state.heartbeat)
  const generation = state.active
  state.active = undefined
  generation?.abort.abort()
  await generation?.transport.close()
  await state.settling
  await state.syncChain
  state.definitions = state.registry.replace(state.definitions, [])
  state.view = { ...state.view, phase: 'disabled', retryAt: null, tools: [] }
}

/** Build the public connection surface backed by mutable state getters and a generation refresh hook. */
export const createConnectionSurface = (state: ConnectionState, refresh: () => Promise<void>): McpLiveConnection => ({
  config: state.config,
  get view() {
    return state.view
  },
  get instructions() {
    return state.instructions
  },
  get ready() {
    return state.ready
  },
  get toolPins() {
    return state.definitions.map(registryToolPin)
  },
  onNotification: (listener) => {
    if (state.disposed) return (): void => {}
    state.notifications.add(listener)
    return (): void => {
      state.notifications.delete(listener)
    }
  },
  refresh,
  resource: (request, signal) => readConnectionResource(state, request, signal),
  callTool: (toolName, args, signal) => callConnectionTool(state, toolName, args, signal),
  dispose: () => disposeConnection(state),
})
