/**
 * MCP service facade coordinating settings, live connections, resource entry tools and catalog pins.
 * Settings, live connections and tool broker execution records have separate owners.
 */
import { type JsonValue, waitWithAbort, canonicalJson } from '@workspace/shared/common'
import type { ToolCapabilityPin } from '@workspace/shared/capabilities'
import type { McpInput, McpResourceRequest, McpServer, McpSettings } from '@workspace/shared/capabilities'
import type { ProcessHost } from '../../platform/process/process-host.ts'
import { registryToolPin, ToolExecutionError, type ToolDefinition, type ToolRegistry } from '../../execution/tools/tool-registry.ts'
import type { McpCatalogStore } from './mcp-catalog.ts'
import type { McpSettingsStore } from './mcp-settings.ts'
import { startConnection, type McpLiveConnection } from './mcp-connection.ts'
import { notifyNotificationListeners, type McpNotificationEvent, type McpNotificationListener } from './mcp-connection-state.ts'
import { buildMcpResourceDefinitions } from './mcp-resource-tools.ts'

/** Public MCP capability surface for one Profile. */
export interface McpService {
  view: () => McpSettings
  pluginServers: () => McpServer[]
  readOAuth: (serverName: string, binding?: string) => Promise<import('./mcp-settings.ts').McpOAuthState | null>
  writeOAuth: (
    serverName: string,
    state: import('./mcp-settings.ts').McpOAuthState | null,
    persistence?: 'protected' | 'memory',
    options?: import('./mcp-settings.ts').McpOAuthWriteOptions,
  ) => Promise<void>
  oauthEpoch?: (serverName: string) => number
  clearOAuth?: (serverName: string, options?: import('./mcp-settings.ts').McpOAuthWriteOptions) => Promise<void>
  pluginToolPins: (serverNames: readonly string[]) => ToolCapabilityPin[]
  setWithdrawnTools: (pins: readonly ToolCapabilityPin[]) => void
  setPluginServers: (servers: McpServer[], secrets?: Record<string, string | null>, persistence?: 'protected' | 'memory', retainedSecrets?: readonly string[]) => Promise<void>
  /** Subscribe to bounded, lossless notifications from all enabled ready connections; returns an idempotent unsubscribe. */
  onNotification: (listener: McpNotificationListener) => () => void
  ready: (signal?: AbortSignal) => Promise<void>
  previewSecrets: (refs: string[]) => Promise<Record<string, string>>
  save: (input: McpInput<'saveMcpSettings'>) => Promise<McpSettings>
  reconnect: (serverName: string) => Promise<McpSettings>
  resource: (request: McpResourceRequest, signal: AbortSignal) => Promise<JsonValue>
  callTool: (serverName: string, toolName: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<{ texts: string[]; isError: boolean }>
  instructions: () => { serverName: string; text: string }[]
  close: () => Promise<void>
}

export type { McpNotificationEvent, McpNotificationListener } from './mcp-connection-state.ts'

/** Closed-aware notification fan-out shared by the service facade and connection bridges. */
export class McpNotificationHub {
  private readonly listeners = new Set<McpNotificationListener>()
  private closed = false

  subscribe(listener: McpNotificationListener): () => void {
    if (this.closed) return (): void => {}
    this.listeners.add(listener)
    return (): void => {
      this.listeners.delete(listener)
    }
  }

  emit(event: McpNotificationEvent): void {
    if (this.closed) return
    notifyNotificationListeners(this.listeners, event)
  }

  close(): void {
    this.closed = true
    this.listeners.clear()
  }
}

interface McpServiceState {
  connections: Map<string, McpLiveConnection>
  closed: boolean
  resourceDefinitions: ToolDefinition[]
  resourceDiagnostic: string | null
  notifications: McpNotificationHub
}

interface McpServiceDeps {
  settings: McpSettingsStore
  host: ProcessHost
  registry: ToolRegistry
  catalog: McpCatalogStore
  state: McpServiceState
}

const readMcpResource = async (deps: McpServiceDeps, request: McpResourceRequest, signal: AbortSignal): Promise<JsonValue> => {
  signal.throwIfAborted()
  if (deps.state.closed) throw new ToolExecutionError('MCP_UNAVAILABLE', 'MCP 服务已关闭。')
  const connection = deps.state.connections.get(request.serverName)
  if (!connection) throw new ToolExecutionError('MCP_UNAVAILABLE', 'MCP 服务未启用。')
  return connection.resource(request, signal)
}

const syncMcpConnections = async (deps: McpServiceDeps, restart?: string): Promise<void> => {
  const { settings, host, registry, catalog, state } = deps
  const servers = [...settings.view().servers, ...settings.pluginServers()].filter((server) => server.enabled)
  for (const [name, connection] of state.connections) {
    const next = servers.find((server) => server.serverName === name)
    if (restart === name || !next || canonicalJson(next) !== canonicalJson(connection.config)) {
      await connection.dispose()
      state.connections.delete(name)
    }
  }
  if (state.closed) return
  servers.forEach((server) => {
    if (state.connections.has(server.serverName)) return
    const connection = startConnection(server, settings, host, registry, catalog)
    connection.onNotification((event) => state.notifications.emit(event))
    state.connections.set(server.serverName, connection)
  })
  try {
    const definitions = buildMcpResourceDefinitions(servers, (request, signal) => readMcpResource(deps, request, signal))
    registry.validateReplacement(state.resourceDefinitions, definitions)
    await catalog.remember(definitions.map(registryToolPin))
    if (state.closed) return
    state.resourceDefinitions = registry.replace(state.resourceDefinitions, definitions)
    state.resourceDiagnostic = null
  } catch (error: unknown) {
    state.resourceDiagnostic = 'MCP 共享资源入口注册失败：工具名冲突或目录容量不足。'
    throw error
  }
}

const connectionView = (deps: McpServiceDeps, server: McpServer) => {
  const connection = deps.state.connections.get(server.serverName)?.view ?? { serverName: server.serverName, phase: 'disabled' as const, attempt: 0, retryAt: null, diagnostic: null, tools: [] }
  return { ...connection, diagnostic: connection.diagnostic ?? (server.enabled ? deps.state.resourceDiagnostic : null) }
}

const buildMcpView = (deps: McpServiceDeps): McpSettings => {
  const view = deps.settings.view()
  const pluginServers = deps.settings.pluginServers()
  return {
    ...view,
    connections: view.servers.map((server) => connectionView(deps, server)),
    pluginServers,
    pluginConnections: pluginServers.map((server) => connectionView(deps, server)),
  }
}

const affectedSecretServers = (servers: readonly McpServer[], secrets: Readonly<Record<string, string | null>> | undefined): Set<string> => {
  const refs = new Set(Object.keys(secrets ?? {}))
  return new Set(
    servers
      .filter((server) => Object.values(server.transport === 'stdio' ? server.env : server.headers).some((binding) => 'secretRef' in binding && refs.has(binding.secretRef)))
      .map((server) => server.serverName),
  )
}

const disposePluginConnectionChanges = async (deps: McpServiceDeps, next: readonly McpServer[], restartNames: ReadonlySet<string>): Promise<void> => {
  const { settings, state } = deps
  const manual = new Set(settings.view().servers.map((server) => server.serverName))
  for (const [name, connection] of state.connections) {
    if (manual.has(name)) continue
    const replacement = next.find((server) => server.serverName === name)
    if (restartNames.has(name) || !replacement || canonicalJson(replacement) !== canonicalJson(connection.config)) {
      await connection.dispose()
      state.connections.delete(name)
    }
  }
}

const createMcpServiceView = (deps: McpServiceDeps, starting: Promise<void>): McpService => {
  const { settings, registry, state } = deps
  return {
    view: () => buildMcpView(deps),
    pluginServers: () => settings.pluginServers(),
    readOAuth: (serverName, binding) => settings.readOAuth(serverName, binding),
    writeOAuth: (serverName, state, persistence, options) => settings.writeOAuth(serverName, state, persistence, options),
    oauthEpoch: (serverName) => settings.oauthEpoch?.(serverName) ?? 0,
    clearOAuth: (serverName, options) => settings.writeOAuth(serverName, null, 'protected', options),
    onNotification: (listener) => state.notifications.subscribe(listener),
    pluginToolPins: (serverNames) => {
      const names = new Set(serverNames)
      return [...state.connections.entries()].filter(([name]) => names.has(name)).flatMap(([, connection]) => connection.toolPins)
    },
    setWithdrawnTools: (pins) => {
      registry.setWithdrawn(pins)
    },
    setPluginServers: async (servers, secrets, persistence, retainedSecrets) => {
      await settings.replacePluginServers(servers, secrets, persistence, retainedSecrets)
      // Secret rotation restarts only transports whose bindings reference the changed secret refs.
      const enabled = servers.filter((server) => server.enabled)
      await disposePluginConnectionChanges(deps, enabled, affectedSecretServers(enabled, secrets))
      await syncMcpConnections(deps)
    },
    previewSecrets: (refs) => settings.previewSecrets(refs),
    ready: async (signal) => {
      signal?.throwIfAborted()
      const pending = Promise.all([starting, ...[...state.connections.values()].map((connection) => connection.ready)])
      await waitWithAbort(pending, signal)
    },
    save: async (input) => {
      await settings.save(input)
      // Secret changes retire only affected manual transports even when public configuration is unchanged.
      for (const name of affectedSecretServers(input.servers, input.secrets)) {
        const connection = state.connections.get(name)
        if (!connection) continue
        await connection.dispose()
        state.connections.delete(name)
      }
      await syncMcpConnections(deps)
      return buildMcpView(deps)
    },
    reconnect: async (serverName) => {
      await syncMcpConnections(deps, serverName)
      return buildMcpView(deps)
    },
    resource: (request, signal) => readMcpResource(deps, request, signal),
    callTool: async (serverName, toolName, args, signal) => {
      signal.throwIfAborted()
      if (state.closed) throw new ToolExecutionError('MCP_UNAVAILABLE', 'MCP 服务已关闭。')
      const connection = state.connections.get(serverName)
      if (!connection) throw new ToolExecutionError('MCP_UNAVAILABLE', 'MCP 服务未连接；hook 不会启动或重连 server。')
      return connection.callTool(toolName, args, signal)
    },
    instructions: () =>
      [...state.connections.values()].filter((connection) => !!connection.instructions).map((connection) => ({ serverName: connection.config.serverName, text: connection.instructions })),
    close: async () => {
      state.closed = true
      state.notifications.close()
      await Promise.all([...state.connections.values()].map((connection) => connection.dispose()))
      await starting
      state.connections.clear()
      state.resourceDefinitions = registry.replace(state.resourceDefinitions, [])
    },
  }
}

/** Create the Profile's MCP service, starting enabled connections and registering shared resource tools. */
export const createMcpService = (settings: McpSettingsStore, host: ProcessHost, registry: ToolRegistry, catalog: McpCatalogStore): McpService => {
  registry.rememberRetired(catalog.pins())
  const state: McpServiceState = { connections: new Map(), closed: false, resourceDefinitions: [], resourceDiagnostic: null, notifications: new McpNotificationHub() }
  const deps: McpServiceDeps = { settings, host, registry, catalog, state }
  const starting = syncMcpConnections(deps).catch((): void => {})
  return createMcpServiceView(deps, starting)
}
