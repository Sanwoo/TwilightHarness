import { Client, UriTemplate, SdkError, SdkErrorCode, type Tool, type Transport, type CallToolResult } from '@modelcontextprotocol/client'
import { Type } from 'typebox'
import { canonicalJson, JsonValueSchema, snapshotJsonValue, type McpConnection, type McpInput, type McpResourceRequest, type McpServer, type McpSettings, type JsonValue } from '@workspace/shared'
import { createMcpTransport, mcpMaxBytes } from './mcp-transport.ts'
import { createMcpTool, mcpApproval, renderMcpResource } from './mcp-tools.ts'
import { ToolExecutionError, registryToolPin, type ToolDefinition, type ToolRegistry, type ToolContext } from '../tools/tool-registry.ts'
import type { McpCatalogStore } from './mcp-catalog.ts'
import type { McpSettingsStore } from './mcp-settings.ts'
import type { ProcessHost } from '../process/process-host.ts'

interface Connection {
  config: McpServer
  view: McpConnection
  definitions: ToolDefinition[]
  instructions: string
  ready: Promise<void>
  dispose: () => Promise<void>
  refresh: () => Promise<void>
  resource: (request: McpResourceRequest, signal: AbortSignal) => Promise<JsonValue>
}
export interface McpService {
  view: () => McpSettings
  ready: (signal?: AbortSignal) => Promise<void>
  save: (input: McpInput<'save'>) => Promise<McpSettings>
  reconnect: (serverName: string) => Promise<McpSettings>
  resource: (request: McpResourceRequest, signal: AbortSignal) => Promise<JsonValue>
  instructions: () => { serverName: string; text: string }[]
  close: () => Promise<void>
}

/** Settings, live connections and B07 execution records have separate owners. */
export const createMcpService = (settings: McpSettingsStore, host: ProcessHost, registry: ToolRegistry, catalog: McpCatalogStore): McpService => {
  registry.rememberRetired(catalog.pins())
  const connections = new Map<string, Connection>()
  let closed = false
  let resourceDefinitions: ToolDefinition[] = []
  let resourceDiagnostic: string | null = null
  const resource = async (request: McpResourceRequest, signal: AbortSignal): Promise<JsonValue> => {
    signal.throwIfAborted()
    if (closed) throw new ToolExecutionError('MCP_UNAVAILABLE', 'MCP 服务已关闭。')
    const connection = connections.get(request.serverName)
    if (!connection) throw new ToolExecutionError('MCP_UNAVAILABLE', 'MCP 服务未启用。')
    return connection.resource(request, signal)
  }
  const sync = async (restart?: string): Promise<void> => {
    const servers = settings.view().servers.filter((server) => server.enabled)
    for (const [name, connection] of connections) {
      const next = servers.find((server) => server.serverName === name)
      if (restart === name || !next || canonicalJson(next) !== canonicalJson(connection.config)) {
        await connection.dispose()
        connections.delete(name)
      }
    }
    if (closed) return
    servers.forEach((server) => {
      if (!connections.has(server.serverName)) connections.set(server.serverName, startConnection(server, settings, host, registry, catalog))
    })
    const server = Type.Enum(servers.map((server) => server.serverName))
    try {
      const definitions = servers.length
        ? [
            {
              name: 'list_mcp_resources',
              method: 'resources/list',
              description: 'List shared resources of an enabled MCP server, across all pages.',
              parameters: Type.Object({ serverName: server }, { additionalProperties: false }),
            },
            {
              name: 'list_mcp_resource_templates',
              method: 'resources/templates/list',
              description: 'List URI templates of an enabled MCP server, across all pages.',
              parameters: Type.Object({ serverName: server }, { additionalProperties: false }),
            },
            {
              name: 'read_mcp_resource',
              method: 'resources/read',
              description: 'Read a listed resource URI or a URI matching a listed MCP resource template. Maximum 8 MiB.',
              parameters: Type.Object({ serverName: server, uri: Type.String({ minLength: 1, maxLength: 8192 }) }, { additionalProperties: false }),
            },
          ].map((entry): ToolDefinition => ({
            name: entry.name,
            version: '1.0.0',
            description: entry.description,
            parameters: entry.parameters,
            roles: ['main', 'agent'],
            approval: (args, context) => mcpApproval((args as { serverName: string }).serverName, entry.method, context),
            execute: (args, context) => resource({ ...(args as { serverName: string; uri: string }), method: entry.method } as McpResourceRequest, context.signal),
            output: { schema: JsonValueSchema, render: (_args, value) => renderMcpResource(value) },
          }))
        : []
      registry.validateReplacement(resourceDefinitions, definitions)
      await catalog.remember(definitions.map(registryToolPin))
      if (closed) return
      resourceDefinitions = registry.replace(resourceDefinitions, definitions)
      resourceDiagnostic = null
    } catch (error: unknown) {
      resourceDiagnostic = 'MCP 共享资源入口注册失败：工具名冲突或目录容量不足。'
      throw error
    }
  }
  const view = (): McpSettings => ({
    ...settings.view(),
    connections: settings.view().servers.map((server) => {
      const connection = connections.get(server.serverName)?.view ?? { serverName: server.serverName, phase: 'disabled' as const, attempt: 0, retryAt: null, diagnostic: null, tools: [] }
      return { ...connection, diagnostic: connection.diagnostic ?? (server.enabled ? resourceDiagnostic : null) }
    }),
  })
  const starting = sync().catch((): void => {})
  return {
    view,
    ready: async (signal) => {
      signal?.throwIfAborted()
      const pending = Promise.all([starting, ...[...connections.values()].map((connection) => connection.ready)])
      if (!signal) {
        await pending
        return
      }
      let abort = (): void => {}
      try {
        await Promise.race([
          pending,
          new Promise<never>((_resolve, reject) => {
            abort = (): void => reject(signal.reason)
            signal.addEventListener('abort', abort, { once: true })
          }),
        ])
      } finally {
        signal.removeEventListener('abort', abort)
      }
    },
    save: async (input) => {
      await settings.save(input)
      // Secret changes retire transports even when their public configuration did not change.
      if (Object.keys(input.secrets).length) {
        for (const connection of connections.values()) await connection.dispose()
        connections.clear()
      }
      await sync()
      return view()
    },
    reconnect: async (serverName) => {
      await sync(serverName)
      return view()
    },
    resource,
    instructions: () => [...connections.values()].filter((connection) => !!connection.instructions).map((connection) => ({ serverName: connection.config.serverName, text: connection.instructions })),
    close: async () => {
      closed = true
      await Promise.all([...connections.values()].map((connection) => connection.dispose()))
      await starting
      connections.clear()
      resourceDefinitions = registry.replace(resourceDefinitions, [])
    },
  }
}

/** A generation must close before its successor starts; one outage owns a bounded retry budget. */
const startConnection = (config: McpServer, settings: McpSettingsStore, host: ProcessHost, registry: ToolRegistry, catalog: McpCatalogStore): Connection => {
  let disposed = false
  let active: { client: Client; transport: Transport; abort: AbortController; ready: boolean; closed: boolean } | undefined
  let timer: NodeJS.Timeout | undefined
  let heartbeat: NodeJS.Timeout | undefined
  let connectedAt: number | undefined
  let attempts = 0
  let syncChain = Promise.resolve()
  let settling = Promise.resolve()
  let values: Record<string, string> = {}
  const connection: Connection = {
    config,
    view: { serverName: config.serverName, phase: 'connecting', attempt: 0, retryAt: null, diagnostic: null, tools: [] },
    definitions: [],
    instructions: '',
    ready: Promise.resolve(),
    refresh: async () => {
      if (active?.ready) await refresh(active)
    },
    resource: async (request, signal) => {
      const generation = requireConnection()
      const options = { signal: AbortSignal.any([signal, generation.abort.signal]), timeout: 60000, cacheMode: 'refresh' as const }
      try {
        if (!generation.client.getServerCapabilities()?.resources) {
          if (request.method === 'resources/read') throw new Error('Server does not advertise resources')
          return request.method === 'resources/list' ? { resources: [] } : { resourceTemplates: [] }
        }
        if (request.method === 'resources/list') return bounded(await generation.client.listResources(undefined, options))
        if (request.method === 'resources/templates/list') return bounded(await generation.client.listResourceTemplates(undefined, options))
        const [listed, templates] = await Promise.all([generation.client.listResources(undefined, options), generation.client.listResourceTemplates(undefined, options)])
        if (!listed.resources.some((item) => item.uri === request.uri) && !templates.resourceTemplates.some((item) => new UriTemplate(item.uriTemplate).match(request.uri) !== null))
          throw new ToolExecutionError('MCP_RESOURCE_SCOPE', 'URI 不属于此服务公开的资源或模板。')
        const result = bounded(await generation.client.readResource({ uri: request.uri }, options))
        if (disposed || active !== generation || !generation.ready) throw new Error('MCP connection changed during resource read')
        signal.throwIfAborted()
        return result
      } catch (error: unknown) {
        if (signal.aborted) throw new ToolExecutionError('ABORTED', 'MCP 资源读取已取消。')
        throw sanitized(error)
      }
    },
    dispose: async () => {
      disposed = true
      connection.view.phase = 'closing'
      connection.instructions = ''
      if (timer) clearTimeout(timer)
      if (heartbeat) clearTimeout(heartbeat)
      const generation = active
      active = undefined
      generation?.abort.abort()
      await generation?.transport.close()
      await settling
      await syncChain
      connection.definitions = registry.replace(connection.definitions, [])
      connection.view = { ...connection.view, phase: 'disabled', retryAt: null, tools: [] }
    },
  }
  const bounded = (value: unknown): JsonValue => {
    const result = snapshotJsonValue(value)
    if (Buffer.byteLength(JSON.stringify(result)) > mcpMaxBytes) throw new ToolExecutionError('MCP_SIZE_LIMIT', 'MCP 结果超过 8 MiB。')
    return result
  }
  const sanitized = (error: unknown): ToolExecutionError => {
    let message = error instanceof Error ? error.message : 'MCP request failed'
    Object.values(values)
      .filter((value) => value.length > 0)
      .forEach((value) => {
        message = message.replaceAll(value, '[redacted]')
      })
    return new ToolExecutionError(error instanceof ToolExecutionError ? error.code : 'MCP_PROTOCOL_ERROR', message.slice(0, 500))
  }
  const requireConnection = (): NonNullable<typeof active> => {
    if (disposed || !active?.ready) throw new ToolExecutionError('MCP_UNAVAILABLE', 'MCP 服务暂不可用，请查看连接诊断。')
    return active
  }
  const refresh = (generation: NonNullable<typeof active>): Promise<void> => {
    const work = syncChain.then(async (): Promise<void> => {
      if (disposed || active !== generation) return
      const response = generation.client.getServerCapabilities()?.tools
        ? await generation.client.listTools(undefined, { signal: generation.abort.signal, timeout: 60000, cacheMode: 'refresh' })
        : { tools: [] }
      bounded(response)
      const tools: Tool[] = response.tools
      if (tools.length > 64 || new Set(tools.map((tool) => tool.name)).size !== tools.length) throw new Error('MCP tool catalog contains duplicate names or exceeds 64 tools')
      const definitions = tools.map((tool) =>
        createMcpTool(config.serverName, tool, async (args: Record<string, unknown>, context: ToolContext): Promise<CallToolResult> => {
          const current = requireConnection()
          try {
            const result = await current.client.callTool(
              { name: tool.name, arguments: args },
              { signal: AbortSignal.any([context.signal, current.abort.signal]), timeout: 60000, toolDefinition: tool },
            )
            bounded(result)
            if (result.content.length > 100) throw new Error('MCP tool content exceeds 100 blocks')
            return result
          } catch (error: unknown) {
            if (context.signal.aborted) throw new ToolExecutionError('ABORTED', 'MCP 调用已取消。')
            if (current.abort.signal.aborted) throw new ToolExecutionError('MCP_UNAVAILABLE', 'MCP 连接已关闭。')
            throw sanitized(error)
          }
        }),
      )
      if (disposed || active !== generation || generation.closed || generation.abort.signal.aborted) return
      registry.validateReplacement(connection.definitions, definitions)
      await catalog.remember(definitions.map(registryToolPin))
      if (disposed || active !== generation || generation.closed || generation.abort.signal.aborted) return
      connection.definitions = registry.replace(connection.definitions, definitions)
      connection.view.tools = tools.map((tool, index) => ({ name: definitions[index]!.name, wireName: tool.name }))
      connection.view.diagnostic = null
    })
    syncChain = work.catch((error: unknown): void => {
      if (!disposed && active === generation) connection.view.diagnostic = sanitized(error).message
    })
    return work
  }
  const retry = (): void => {
    if (disposed) return
    if (connectedAt !== undefined && Date.now() - connectedAt >= 30000) attempts = 0
    connectedAt = undefined
    attempts++
    if (attempts > 10) {
      connection.definitions = registry.replace(connection.definitions, [])
      connection.instructions = ''
      connection.view = { ...connection.view, phase: 'failed', attempt: 10, retryAt: null, tools: [], diagnostic: 'MCP 重连已耗尽 10 次尝试；工具已撤下，请手动重连。' }
      return
    }
    const delay = Math.min(30000, 500 * 2 ** (attempts - 1))
    connection.view = { ...connection.view, phase: 'reconnecting', attempt: attempts, retryAt: Date.now() + delay }
    timer = setTimeout(() => {
      timer = undefined
      settling = connect()
    }, delay)
    timer.unref()
  }
  const down = async (generation: NonNullable<typeof active>): Promise<void> => {
    if (disposed || active !== generation) return
    active = undefined
    generation.ready = false
    generation.abort.abort()
    if (heartbeat) clearTimeout(heartbeat)
    try {
      await generation.transport.close()
    } catch {
      connection.view = { ...connection.view, phase: 'failed', diagnostic: 'MCP transport 关闭未确认，已停止重连。', retryAt: null }
      return
    }
    await syncChain
    retry()
  }
  const connect = async (legacy = false): Promise<void> => {
    if (disposed) return
    connection.view = { ...connection.view, phase: attempts ? 'reconnecting' : 'connecting', retryAt: null }
    let generation: NonNullable<typeof active> | undefined
    try {
      values = settings.resolve(config)
      const client = new Client(
        { name: 'TwilightHarness', version: '0.0.1' },
        {
          capabilities: {},
          versionNegotiation: { mode: legacy ? 'legacy' : 'auto', probe: { timeoutMs: 2000 } },
          listMaxPages: 64,
          listChanged: {
            tools: {
              autoRefresh: false,
              debounceMs: 0,
              onChanged: () => {
                if (generation && !disposed && active === generation) void refresh(generation).catch((): void => {})
              },
            },
          },
        },
      )
      const transport = createMcpTransport(config, values, host)
      generation = { client, transport, abort: new AbortController(), ready: false, closed: false }
      active = generation
      const current = generation
      client.onerror = (error): void => {
        if (active === current && !disposed) connection.view.diagnostic = sanitized(error).message
      }
      client.onclose = (): void => {
        current.closed = true
        if (current.ready) settling = down(current)
      }
      await client.connect(transport, { signal: current.abort.signal, timeout: 10000 })
      if (disposed || active !== current) {
        await transport.close()
        return
      }
      if (current.closed) throw new Error('MCP transport closed during handshake')
      const instructions = client.getInstructions()?.trimEnd() ?? ''
      if (Buffer.byteLength(instructions) > 32768) throw new Error('MCP server instructions exceed 32 KiB')
      await refresh(current)
      if (disposed || active !== current) return
      if (current.closed) throw new Error('MCP transport closed during discovery')
      current.ready = true
      connectedAt = Date.now()
      connection.instructions = instructions
      connection.view = { ...connection.view, phase: 'connected', retryAt: null, diagnostic: null }
      const probe = (): void => {
        heartbeat = setTimeout(() => {
          if (disposed || active !== current) return
          void client.ping({ signal: current.abort.signal, timeout: 10000 }).then(probe, (error: unknown): void => {
            if (active !== current || disposed) return
            connection.view.diagnostic = sanitized(error).message
            settling = down(current)
          })
        }, 10000)
        heartbeat.unref()
      }
      probe()
    } catch (error: unknown) {
      if (disposed) return
      // SDK 2.2.0 custom stdio probes run in place. Its closed-probe legacy verdict
      // needs a fresh B12-owned process, after the consumed generation is reaped.
      if (
        config.transport === 'stdio' &&
        !legacy &&
        generation &&
        error instanceof SdkError &&
        error.code === SdkErrorCode.EraNegotiationFailed &&
        error.message.includes('the connection closed during the server/discover probe')
      ) {
        try {
          await generation.transport.close()
        } catch {
          await down(generation)
          return
        }
        if (disposed || active !== generation) return
        active = undefined
        await connect(true)
        return
      }
      connection.view.diagnostic = sanitized(error).message
      if (generation) await down(generation)
      else retry()
    }
  }
  settling = connect()
  connection.ready = settling
  return connection
}
