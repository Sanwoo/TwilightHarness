/**
 * MCP service facade coordinating settings, live connections, resource entry tools and catalog pins.
 * Settings, live connections and tool broker execution records have separate owners.
 */
import { type JsonValue, waitWithAbort, canonicalJson } from '@workspace/shared/common'
import type { McpInput, McpResourceRequest, McpSettings } from '@workspace/shared/capabilities'
import type { ProcessHost } from '../../platform/process/process-host.ts'
import { registryToolPin, ToolExecutionError, type ToolDefinition, type ToolRegistry } from '../../execution/tools/tool-registry.ts'
import type { McpCatalogStore } from './mcp-catalog.ts'
import type { McpSettingsStore } from './mcp-settings.ts'
import { startConnection, type McpLiveConnection } from './mcp-connection.ts'
import { buildMcpResourceDefinitions } from './mcp-resource-tools.ts'

/** Public MCP capability surface for one Profile. */
export interface McpService {
  view: () => McpSettings
  ready: (signal?: AbortSignal) => Promise<void>
  previewSecrets: (refs: string[]) => Promise<Record<string, string>>
  save: (input: McpInput<'saveMcpSettings'>) => Promise<McpSettings>
  reconnect: (serverName: string) => Promise<McpSettings>
  resource: (request: McpResourceRequest, signal: AbortSignal) => Promise<JsonValue>
  instructions: () => { serverName: string; text: string }[]
  close: () => Promise<void>
}

interface McpServiceState {
  connections: Map<string, McpLiveConnection>
  closed: boolean
  resourceDefinitions: ToolDefinition[]
  resourceDiagnostic: string | null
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
  const servers = settings.view().servers.filter((server) => server.enabled)
  for (const [name, connection] of state.connections) {
    const next = servers.find((server) => server.serverName === name)
    if (restart === name || !next || canonicalJson(next) !== canonicalJson(connection.config)) {
      await connection.dispose()
      state.connections.delete(name)
    }
  }
  if (state.closed) return
  servers.forEach((server) => {
    if (!state.connections.has(server.serverName)) state.connections.set(server.serverName, startConnection(server, settings, host, registry, catalog))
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

const buildMcpView = (deps: McpServiceDeps): McpSettings => {
  const view = deps.settings.view()
  return {
    ...view,
    connections: view.servers.map((server) => {
      const connection = deps.state.connections.get(server.serverName)?.view ?? { serverName: server.serverName, phase: 'disabled' as const, attempt: 0, retryAt: null, diagnostic: null, tools: [] }
      return { ...connection, diagnostic: connection.diagnostic ?? (server.enabled ? deps.state.resourceDiagnostic : null) }
    }),
  }
}

const createMcpServiceView = (deps: McpServiceDeps, starting: Promise<void>): McpService => {
  const { settings, registry, state } = deps
  return {
    view: () => buildMcpView(deps),
    previewSecrets: (refs) => settings.previewSecrets(refs),
    ready: async (signal) => {
      signal?.throwIfAborted()
      const pending = Promise.all([starting, ...[...state.connections.values()].map((connection) => connection.ready)])
      await waitWithAbort(pending, signal)
    },
    save: async (input) => {
      await settings.save(input)
      // Secret changes retire transports even when their public configuration did not change.
      if (Object.keys(input.secrets).length) {
        for (const connection of state.connections.values()) await connection.dispose()
        state.connections.clear()
      }
      await syncMcpConnections(deps)
      return buildMcpView(deps)
    },
    reconnect: async (serverName) => {
      await syncMcpConnections(deps, serverName)
      return buildMcpView(deps)
    },
    resource: (request, signal) => readMcpResource(deps, request, signal),
    instructions: () =>
      [...state.connections.values()].filter((connection) => !!connection.instructions).map((connection) => ({ serverName: connection.config.serverName, text: connection.instructions })),
    close: async () => {
      state.closed = true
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
  const state: McpServiceState = { connections: new Map(), closed: false, resourceDefinitions: [], resourceDiagnostic: null }
  const deps: McpServiceDeps = { settings, host, registry, catalog, state }
  const starting = syncMcpConnections(deps).catch((): void => {})
  return createMcpServiceView(deps, starting)
}
