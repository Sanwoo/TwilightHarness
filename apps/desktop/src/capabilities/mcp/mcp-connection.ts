/**
 * MCP connection generation lifecycle: discovery refresh, retries, heartbeats and handshake negotiation.
 * A generation must close before its successor starts; one outage owns a bounded retry budget.
 */
import { Client, SdkError, SdkErrorCode, type CallToolResult, type ClientOptions, type JSONRPCNotification, type MessageExtraInfo, type Tool } from '@modelcontextprotocol/client'
import { mcpLimits, type McpServer } from '@workspace/shared/capabilities'
import type { ProcessHost } from '../../platform/process/process-host.ts'
import { registryToolPin, ToolExecutionError, type ToolContext, type ToolRegistry } from '../../execution/tools/tool-registry.ts'
import type { McpCatalogStore } from './mcp-catalog.ts'
import { manualMcpOAuthBinding, type McpSettingsStore } from './mcp-settings.ts'
import { createMcpTool } from './mcp-tools.ts'
import { createMcpOAuthProvider } from './mcp-oauth.ts'
import { createMcpTransport } from './mcp-transport.ts'
import {
  boundedJson,
  createConnectionSurface,
  forwardGenerationNotification,
  requireActiveGeneration,
  sanitizeConnectionError,
  type ConnectionState,
  type Generation,
  type McpLiveConnection,
} from './mcp-connection-state.ts'

/** Live MCP connection surface consumed by the service facade. */
export type { McpLiveConnection } from './mcp-connection-state.ts'

const refreshGeneration = (state: ConnectionState, generation: Generation): Promise<void> => {
  const work = state.syncChain.then(async (): Promise<void> => {
    if (state.disposed || state.active !== generation) return
    const response = generation.client.getServerCapabilities()?.tools
      ? await generation.client.listTools(undefined, { signal: generation.abort.signal, timeout: 60000, cacheMode: 'refresh' })
      : { tools: [] }
    boundedJson(response)
    const tools: Tool[] = response.tools
    if (tools.length > mcpLimits.serverTools || new Set(tools.map((tool) => tool.name)).size !== tools.length)
      throw new Error(`MCP tool catalog contains duplicate names or exceeds ${mcpLimits.serverTools} tools`)
    const definitions = tools.map((tool) =>
      createMcpTool(state.config.serverName, tool, async (args: Record<string, unknown>, context: ToolContext): Promise<CallToolResult> => {
        const current = requireActiveGeneration(state)
        try {
          const result = await current.client.callTool({ name: tool.name, arguments: args }, { signal: AbortSignal.any([context.signal, current.abort.signal]), timeout: 60000, toolDefinition: tool })
          boundedJson(result)
          if (result.content.length > 100) throw new Error('MCP tool content exceeds 100 blocks')
          return result
        } catch (error: unknown) {
          if (context.signal.aborted) throw new ToolExecutionError('ABORTED', 'MCP 调用已取消。')
          if (current.abort.signal.aborted) throw new ToolExecutionError('MCP_UNAVAILABLE', 'MCP 连接已关闭。')
          throw sanitizeConnectionError(state, error)
        }
      }),
    )
    if (state.disposed || state.active !== generation || generation.closed || generation.abort.signal.aborted) return
    state.registry.validateReplacement(state.definitions, definitions)
    await state.catalog.remember(definitions.map(registryToolPin))
    if (state.disposed || state.active !== generation || generation.closed || generation.abort.signal.aborted) return
    state.definitions = state.registry.replace(state.definitions, definitions)
    state.view.tools = tools.map((tool, index) => ({ name: definitions[index]!.name, wireName: tool.name }))
    state.view.diagnostic = null
  })
  state.syncChain = work.catch((error: unknown): void => {
    if (!state.disposed && state.active === generation) state.view.diagnostic = sanitizeConnectionError(state, error).message
  })
  return work
}

const retryConnection = (state: ConnectionState): void => {
  if (state.disposed) return
  if (state.connectedAt !== undefined && Date.now() - state.connectedAt >= 30000) state.attempts = 0
  state.connectedAt = undefined
  state.attempts++
  if (state.attempts > 10) {
    state.definitions = state.registry.replace(state.definitions, [])
    state.instructions = ''
    state.view = { ...state.view, phase: 'failed', attempt: 10, retryAt: null, tools: [], diagnostic: 'MCP 重连已耗尽 10 次尝试；工具已撤下，请手动重连。' }
    return
  }
  const delay = Math.min(30000, 500 * 2 ** (state.attempts - 1))
  state.view = { ...state.view, phase: 'reconnecting', attempt: state.attempts, retryAt: Date.now() + delay }
  state.timer = setTimeout(() => {
    state.timer = undefined
    state.settling = connectGeneration(state)
  }, delay)
  state.timer.unref()
}

const downGeneration = async (state: ConnectionState, generation: Generation): Promise<void> => {
  if (state.disposed || state.active !== generation) return
  state.active = undefined
  generation.ready = false
  generation.abort.abort()
  if (state.heartbeat) clearTimeout(state.heartbeat)
  try {
    await generation.transport.close()
  } catch {
    state.view = { ...state.view, phase: 'failed', diagnostic: 'MCP transport 关闭未确认，已停止重连。', retryAt: null }
    return
  }
  await state.syncChain
  retryConnection(state)
}

const startHeartbeat = (state: ConnectionState, current: Generation): void => {
  const probe = (): void => {
    state.heartbeat = setTimeout(() => {
      if (state.disposed || state.active !== current) return
      void current.client.ping({ signal: current.abort.signal, timeout: 10000 }).then(probe, (error: unknown): void => {
        if (state.active !== current || state.disposed) return
        state.view.diagnostic = sanitizeConnectionError(state, error).message
        state.settling = downGeneration(state, current)
      })
    }, 10000)
    state.heartbeat.unref()
  }
  probe()
}

const completeHandshake = async (state: ConnectionState, current: Generation): Promise<void> => {
  if (state.disposed || state.active !== current) {
    await current.transport.close()
    return
  }
  if (current.closed) throw new Error('MCP transport closed during handshake')
  const instructions = current.client.getInstructions()?.trimEnd() ?? ''
  if (Buffer.byteLength(instructions) > 32768) throw new Error('MCP server instructions exceed 32 KiB')
  await refreshGeneration(state, current)
  if (state.disposed || state.active !== current) return
  if (current.closed) throw new Error('MCP transport closed during discovery')
  current.ready = true
  state.connectedAt = Date.now()
  state.instructions = instructions
  state.view = { ...state.view, phase: 'connected', retryAt: null, diagnostic: null }
  startHeartbeat(state, current)
}

const isLegacyProbeFailure = (config: McpServer, legacy: boolean, error: unknown): boolean =>
  config.transport === 'stdio' &&
  !legacy &&
  error instanceof SdkError &&
  error.code === SdkErrorCode.EraNegotiationFailed &&
  error.message.includes('the connection closed during the server/discover probe')

const handleConnectFailure = async (state: ConnectionState, legacy: boolean, generation: Generation | undefined, error: unknown): Promise<void> => {
  if (state.disposed) return
  // SDK 2.2.0 custom stdio probes run in place. Its closed-probe legacy verdict
  // needs a fresh supervised process, after the consumed generation is reaped.
  if (generation && isLegacyProbeFailure(state.config, legacy, error)) {
    try {
      await generation.transport.close()
    } catch {
      await downGeneration(state, generation)
      return
    }
    if (state.disposed || state.active !== generation) return
    state.active = undefined
    await connectGeneration(state, true)
    return
  }
  state.view.diagnostic = sanitizeConnectionError(state, error).message
  if (generation) await downGeneration(state, generation)
  else retryConnection(state)
}

const attachClientHandlers = (state: ConnectionState, current: Generation): void => {
  current.client.onerror = (error): void => {
    if (state.active === current && !state.disposed) state.view.diagnostic = sanitizeConnectionError(state, error).message
  }
  current.client.onclose = (): void => {
    current.closed = true
    if (current.ready) state.settling = downGeneration(state, current)
  }
}

type NotificationObserver = (method: unknown, params: unknown) => void

/** Observe every inbound notification without altering SDK dispatch, progress or list-changed handling. */
class ObservedMcpClient extends Client {
  private readonly observe: NotificationObserver

  constructor(legacy: boolean, onToolsChanged: () => void, observe: NotificationObserver) {
    const options: ClientOptions = {
      capabilities: {},
      versionNegotiation: { mode: legacy ? 'legacy' : 'auto', probe: { timeoutMs: 2000 } },
      listMaxPages: 64,
      listChanged: {
        tools: {
          autoRefresh: false,
          debounceMs: 0,
          onChanged: onToolsChanged,
        },
      },
    }
    super({ name: 'TwilightHarness', version: '0.0.1' }, options)
    this.observe = observe
  }

  protected override _onnotification(rawNotification: JSONRPCNotification, extra?: MessageExtraInfo): void {
    this.observe(rawNotification.method, rawNotification.params)
    super._onnotification(rawNotification, extra)
  }
}

const createConnectionClient = (legacy: boolean, onToolsChanged: () => void, observe: NotificationObserver): Client => new ObservedMcpClient(legacy, onToolsChanged, observe)

const connectGeneration = async (state: ConnectionState, legacy = false): Promise<void> => {
  if (state.disposed) return
  state.view = { ...state.view, phase: state.attempts ? 'reconnecting' : 'connecting', retryAt: null }
  let generation: Generation | undefined
  try {
    state.values = await state.settings.resolve(state.config)
    if (state.disposed) return
    const client = createConnectionClient(
      legacy,
      () => {
        if (generation && !state.disposed && state.active === generation) void refreshGeneration(state, generation).catch((): void => {})
      },
      (method, params) => {
        if (generation) forwardGenerationNotification(state, generation, method, params)
      },
    )
    const authProvider =
      state.config.transport === 'streamable-http' && state.config.oauth
        ? createMcpOAuthProvider(
            state.settings,
            state.config.authScope ? `${state.config.authScope}\0${state.config.serverName}` : state.config.serverName,
            state.config.oauth,
            fetch,
            state.config.authScope ? undefined : (manualMcpOAuthBinding(state.config) ?? undefined),
          )
        : undefined
    const transport = createMcpTransport(state.config, state.values, state.host, authProvider)
    generation = { client, transport, abort: new AbortController(), ready: false, closed: false }
    state.active = generation
    const current = generation
    attachClientHandlers(state, current)
    await client.connect(transport, { signal: current.abort.signal, timeout: 10000 })
    await completeHandshake(state, current)
  } catch (error: unknown) {
    await handleConnectFailure(state, legacy, generation, error)
  }
}

/** Start one supervised MCP connection generation with bounded retries and heartbeat checks. */
export const startConnection = (config: McpServer, settings: McpSettingsStore, host: ProcessHost, registry: ToolRegistry, catalog: McpCatalogStore): McpLiveConnection => {
  const state: ConnectionState = {
    config,
    settings,
    host,
    registry,
    catalog,
    view: { serverName: config.serverName, phase: 'connecting', attempt: 0, retryAt: null, diagnostic: null, tools: [] },
    definitions: [],
    instructions: '',
    ready: Promise.resolve(),
    disposed: false,
    active: undefined,
    timer: undefined,
    heartbeat: undefined,
    connectedAt: undefined,
    attempts: 0,
    syncChain: Promise.resolve(),
    settling: Promise.resolve(),
    values: {},
    notifications: new Set(),
  }
  state.settling = connectGeneration(state)
  state.ready = state.settling
  return createConnectionSurface(state, async () => {
    if (state.active?.ready) await refreshGeneration(state, state.active)
  })
}
