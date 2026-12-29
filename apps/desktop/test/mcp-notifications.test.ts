import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { McpServer } from '@workspace/shared/capabilities'
import { openMcpCatalog } from '../src/capabilities/mcp/mcp-catalog.ts'
import {
  forwardGenerationNotification,
  projectNotification,
  type McpNotificationEvent,
  type McpNotificationListener,
  type NotificationConnectionState,
  type NotificationGeneration,
} from '../src/capabilities/mcp/mcp-connection-state.ts'
import { createMcpService, McpNotificationHub, type McpService } from '../src/capabilities/mcp/mcp-service.ts'
import { openMcpSettings } from '../src/capabilities/mcp/mcp-settings.ts'
import { createToolRegistry } from '../src/execution/tools/tool-registry.ts'
import type { ProcessHost } from '../src/platform/process/process-host.ts'

const memoryCrypto = {
  isAsyncEncryptionAvailable: async (): Promise<boolean> => false,
  getSelectedStorageBackend: (): string => 'basic_text',
  encryptStringAsync: async (): Promise<never> => {
    throw new Error('Not used')
  },
  decryptStringAsync: async (): Promise<never> => {
    throw new Error('Not used')
  },
}

const unusedHost = {} as unknown as ProcessHost

interface TestSession {
  id: string
  label: string
  response: ServerResponse | undefined
  ended: boolean
}

interface TestMcpServer {
  url: string
  sessions: TestSession[]
  handshakeNotification: { method: string; params?: unknown } | undefined
  failNextToolsList: boolean
  push: (session: TestSession, method: string, params?: unknown) => boolean
  end: (session: TestSession) => void
  latestOpenSession: (label?: string) => TestSession | undefined
  close: () => Promise<void>
}

const readBody = (request: IncomingMessage): Promise<string> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    request.on('error', reject)
  })

const createTestMcpServer = async (): Promise<TestMcpServer> => {
  const sessions: TestSession[] = []
  const byId = new Map<string, TestSession>()
  let sessionCounter = 0
  let handshakeNotification: { method: string; params?: unknown } | undefined
  let failNextToolsList = false
  const sseWrite = (session: TestSession, message: Record<string, unknown>): boolean => {
    const response = session.response
    if (!response || session.ended || response.writableEnded || response.destroyed) return false
    response.write(`data: ${JSON.stringify(message)}\n\n`)
    return true
  }
  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const label = new URL(request.url ?? '/', 'http://127.0.0.1').pathname.split('/').filter(Boolean).at(-1) ?? ''
    const rawSession = request.headers['mcp-session-id']
    const sessionId = Array.isArray(rawSession) ? rawSession[0] : rawSession
    const session = sessionId ? byId.get(sessionId) : undefined
    if (request.method === 'GET') {
      if (!session) {
        response.writeHead(404).end()
        return
      }
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
      response.flushHeaders()
      session.response = response
      session.ended = false
      response.on('close', () => {
        if (session.response === response) {
          session.response = undefined
          session.ended = true
        }
      })
      return
    }
    if (request.method === 'DELETE') {
      response.writeHead(200).end()
      return
    }
    if (request.method !== 'POST') {
      response.writeHead(405).end()
      return
    }
    const message = JSON.parse(await readBody(request)) as {
      id?: string | number
      method?: string
      params?: { protocolVersion?: unknown }
    }
    if (message.method === 'server/discover') {
      response.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } }))
      return
    }
    if (message.method === 'initialize') {
      const id = `session-${++sessionCounter}`
      const created: TestSession = { id, label, response: undefined, ended: false }
      byId.set(id, created)
      sessions.push(created)
      const protocolVersion = typeof message.params?.protocolVersion === 'string' ? message.params.protocolVersion : '2025-06-18'
      response.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': id }).end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: message.id,
          result: {
            protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: 'notification-test', version: '1.0.0' },
          },
        }),
      )
      return
    }
    if (message.id === undefined) {
      response.writeHead(202).end()
      return
    }
    if (message.method === 'tools/list') {
      if (failNextToolsList) {
        failNextToolsList = false
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        response.write(`data: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/failed_reconnect', params: { phase: 'discovery' } })}\n\n`)
        response.write(`data: ${JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: 'tools discovery failed' } })}\n\n`)
        response.end()
        return
      }
      if (handshakeNotification) {
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        response.write(
          `data: ${JSON.stringify({
            jsonrpc: '2.0',
            method: handshakeNotification.method,
            ...(handshakeNotification.params !== undefined ? { params: handshakeNotification.params } : {}),
          })}\n\n`,
        )
        response.write(`data: ${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { tools: [] } })}\n\n`)
        response.end()
        return
      }
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { tools: [] } }))
      return
    }
    if (message.method === 'ping') {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: {} }))
      return
    }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } }))
  }
  const httpServer: Server = createServer((request, response) => {
    void handle(request, response).catch(() => {
      if (!response.headersSent) response.writeHead(500)
      response.end()
    })
  })
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()))
  const port = (httpServer.address() as AddressInfo).port
  const end = (session: TestSession): void => {
    session.ended = true
    if (session.response && !session.response.writableEnded) session.response.end()
    session.response = undefined
  }
  let serverClosed = false
  const server: TestMcpServer = {
    url: `http://127.0.0.1:${port}/mcp`,
    sessions,
    get handshakeNotification() {
      return handshakeNotification
    },
    set handshakeNotification(value) {
      handshakeNotification = value
    },
    get failNextToolsList() {
      return failNextToolsList
    },
    set failNextToolsList(value) {
      failNextToolsList = value
    },
    push: (session, method, params) => sseWrite(session, params === undefined ? { jsonrpc: '2.0', method } : { jsonrpc: '2.0', method, params }),
    end,
    latestOpenSession: (label) => [...sessions].reverse().find((session) => session.response !== undefined && !session.ended && (label === undefined || session.label === label)),
    close: async () => {
      if (serverClosed) return
      serverClosed = true
      sessions.forEach(end)
      await new Promise<void>((resolve) => {
        httpServer.close(() => resolve())
        httpServer.closeAllConnections()
      })
    },
  }
  return server
}

const waitTimeoutMs = 10_000

const waitFor = async (predicate: () => boolean, description: string, timeoutMs = waitTimeoutMs): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${description}`)
    await new Promise<void>((resolve) => setTimeout(resolve, 10))
  }
}

const waitForReadySession = async (
  service: McpService,
  server: TestMcpServer,
  label: string,
  kind: 'connections' | 'pluginConnections' = 'connections',
  serverName = 'events',
): Promise<TestSession> => {
  await waitFor(
    () => service.view()[kind]?.some((connection) => connection.serverName === serverName && connection.phase === 'connected') === true && server.latestOpenSession(label) !== undefined,
    `ready SSE session ${label}`,
  )
  return server.latestOpenSession(label)!
}

const openTestService = async (context: TestContext, server: TestMcpServer, label = 'manual-1', serverName = 'events') => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-mcp-notifications-'))
  const settings = await openMcpSettings(directory, memoryCrypto, 'linux', () => {})
  const catalog = await openMcpCatalog(directory, () => {})
  const registry = createToolRegistry()
  const config: McpServer = { serverName, enabled: true, transport: 'streamable-http', url: `${server.url}/${label}`, headers: {} }
  await settings.save({ scopeId: 'scope', generation: 'generation', expectedRevision: 0, servers: [config], secrets: {}, persistence: 'memory' })
  const service = createMcpService(settings, unusedHost, registry, catalog)
  let closed = false
  const close = async (): Promise<void> => {
    if (closed) return
    closed = true
    await service.close()
    await catalog.close()
    await settings.close()
    await server.close()
    await rm(directory, { recursive: true, force: true })
  }
  context.after(close)
  return { service, settings, catalog, registry, config, close }
}

test('MCP notification projection bounds method names and rejects non-JSON or oversized params', (): void => {
  const circular: Record<string, unknown> = {}
  circular.self = circular
  const accessor = {}
  Object.defineProperty(accessor, 'value', { enumerable: true, get: () => 1 })
  assert.equal(projectNotification('events', '', {}), undefined)
  assert.equal(projectNotification('events', 42, {}), undefined)
  assert.equal(projectNotification('events', 'x'.repeat(201), {}), undefined)
  assert.equal(projectNotification('events', 'notifications/ok', circular), undefined)
  assert.equal(projectNotification('events', 'notifications/ok', accessor), undefined)
  assert.equal(projectNotification('events', 'notifications/ok', { value: Number.NaN }), undefined)
  assert.equal(projectNotification('events', 'notifications/ok', { big: 'x'.repeat(70_000) }), undefined)
  const event = projectNotification('events', 'notifications/ok', { nested: [1, true, null] })
  assert.deepEqual(event, { serverName: 'events', method: 'notifications/ok', params: { nested: [1, true, null] } })
  assert.equal(projectNotification('events', 'notifications/empty', undefined)?.params, null)
  assert.ok(event && Object.isFrozen(event.params))
})

test('MCP notification forwarding rejects old, not-ready, closed, aborted, disabled and disposed generations', (): void => {
  const received: McpNotificationEvent[] = []
  const listener: McpNotificationListener = (event) => received.push(event)
  const active: NotificationGeneration = { ready: true, closed: false, abort: new AbortController() }
  const old: NotificationGeneration = { ready: true, closed: false, abort: new AbortController() }
  const state: NotificationConnectionState = {
    disposed: false,
    config: { enabled: true, serverName: 'events' },
    active,
    notifications: new Set([listener]),
  }
  forwardGenerationNotification(state, old, 'notifications/old_generation', { generation: 1 })
  assert.equal(received.length, 0)
  forwardGenerationNotification(state, active, 'notifications/active_generation', { generation: 2 })
  assert.deepEqual(received, [{ serverName: 'events', method: 'notifications/active_generation', params: { generation: 2 } }])
  state.disposed = true
  forwardGenerationNotification(state, active, 'notifications/disposed', {})
  state.disposed = false
  state.config.enabled = false
  forwardGenerationNotification(state, active, 'notifications/disabled', {})
  state.config.enabled = true
  active.ready = false
  forwardGenerationNotification(state, active, 'notifications/not_ready', {})
  active.ready = true
  active.closed = true
  forwardGenerationNotification(state, active, 'notifications/closed', {})
  active.closed = false
  const aborted: NotificationGeneration = { ready: true, closed: false, abort: new AbortController() }
  aborted.abort.abort()
  state.active = aborted
  forwardGenerationNotification(state, aborted, 'notifications/aborted', {})
  state.active = undefined
  forwardGenerationNotification(state, active, 'notifications/no_active', {})
  assert.equal(received.length, 1)
})

test('MCP notification hub clears listeners on close and ignores subscriptions after close', (): void => {
  const hub = new McpNotificationHub()
  const before: McpNotificationEvent[] = []
  const after: McpNotificationEvent[] = []
  hub.subscribe((event) => before.push(event))
  const first: McpNotificationEvent = { serverName: 'events', method: 'notifications/before_close', params: null }
  hub.emit(first)
  assert.deepEqual(before, [first])
  hub.close()
  hub.emit({ serverName: 'events', method: 'notifications/after_close', params: null })
  assert.deepEqual(before, [first])
  const unsubscribe = hub.subscribe((event) => after.push(event))
  hub.emit({ serverName: 'events', method: 'notifications/after_close_subscribe', params: null })
  assert.deepEqual(after, [])
  unsubscribe()
})

test('MCP service forwards bounded ready notifications to all subscribers and isolates listener failures', async (context): Promise<void> => {
  const server = await createTestMcpServer()
  server.handshakeNotification = { method: 'notifications/handshake', params: { phase: 'discovery' } }
  const { service } = await openTestService(context, server)
  const received: McpNotificationEvent[] = []
  const second: McpNotificationEvent[] = []
  const unsubscribeThrower = service.onNotification(() => {
    throw new Error('listener failed')
  })
  const unsubscribeRejecter = service.onNotification(async () => {
    await Promise.resolve()
    throw new Error('async listener failed')
  })
  const unsubscribeFirst = service.onNotification((event) => received.push(event))
  const unsubscribeSecond = service.onNotification((event) => second.push(event))
  await service.ready()
  const session = await waitForReadySession(service, server, 'manual-1')
  assert.equal(received.length, 0)
  assert.equal(second.length, 0)
  server.push(session, 'notifications/schedule_event', { event: 'ready', nested: [1, true, null] })
  await waitFor(() => received.length === 1, 'ready notification')
  assert.deepEqual(received[0], { serverName: 'events', method: 'notifications/schedule_event', params: { event: 'ready', nested: [1, true, null] } })
  assert.deepEqual(second, received)
  server.push(session, 'notifications/oversized', { data: 'x'.repeat(100_000) })
  server.push(session, `notifications/${'x'.repeat(300)}`, {})
  server.push(session, 'notifications/without_params')
  server.push(session, 'notifications/after_drops', { ok: true })
  await waitFor(() => received.length === 3, 'after-drops marker')
  assert.deepEqual(
    received.map((event) => event.method),
    ['notifications/schedule_event', 'notifications/without_params', 'notifications/after_drops'],
  )
  assert.equal(received[1]?.params, null)
  assert.equal(second.length, 3)
  assert.equal(service.view().connections[0]?.phase, 'connected')
  unsubscribeFirst()
  server.push(session, 'notifications/after_unsubscribe', {})
  await waitFor(() => second.length === 4, 'second listener after first unsubscribe')
  assert.equal(second[3]?.method, 'notifications/after_unsubscribe')
  assert.equal(received.length, 3)
  unsubscribeSecond()
  unsubscribeThrower()
  unsubscribeRejecter()
  server.push(session, 'notifications/after_all_unsubscribed', {})
  await new Promise<void>((resolve) => setTimeout(resolve, 50))
  assert.equal(second.length, 4)
  assert.equal(received.length, 3)
})

test('MCP notifications skip pre-ready, failed reconnect, old generation and closed connections while listeners persist', async (context): Promise<void> => {
  const server = await createTestMcpServer()
  const { service } = await openTestService(context, server)
  const received: McpNotificationEvent[] = []
  service.onNotification((event) => received.push(event))
  await service.ready()
  const first = await waitForReadySession(service, server, 'manual-1')
  assert.equal(server.push(first, 'notifications/first', { generation: 1 }), true)
  await waitFor(() => received.length === 1, 'first generation notification')
  server.failNextToolsList = true
  await service.reconnect('events')
  await waitFor(() => server.sessions.length >= 2 && service.view().connections[0]?.phase === 'reconnecting', 'reconnecting generation')
  await waitFor(() => first.response === undefined, 'old generation SSE closed')
  assert.equal(server.push(first, 'notifications/old_generation', { old: true }), false)
  await waitFor(() => service.view().connections[0]?.phase === 'connected', 'retried generation')
  await waitFor(() => server.sessions.length >= 3, 'retry generation session')
  const retried = server.sessions.at(-1)!
  await waitFor(() => retried.response !== undefined && !retried.ended, 'retried SSE session')
  assert.notEqual(retried.id, first.id)
  assert.equal(server.push(retried, 'notifications/after_reconnect', { generation: 3 }), true)
  await waitFor(() => received.length === 2, 'post-reconnect notification')
  assert.deepEqual(
    received.map((event) => event.method),
    ['notifications/first', 'notifications/after_reconnect'],
  )
  await service.close()
  assert.equal(service.view().connections[0]?.phase, 'disabled')
  await waitFor(() => retried.response === undefined, 'closed generation SSE closed')
  assert.equal(server.push(retried, 'notifications/after_close', {}), false)
  await new Promise<void>((resolve) => setTimeout(resolve, 50))
  assert.equal(received.length, 2)
  const stale: McpNotificationEvent[] = []
  const unsubscribeAfterClose = service.onNotification((event) => stale.push(event))
  unsubscribeAfterClose()
  assert.deepEqual(stale, [])
})

test('MCP service notification listeners survive save and plugin server connection rebuilds', async (context): Promise<void> => {
  const server = await createTestMcpServer()
  const { service, settings, config } = await openTestService(context, server)
  const received: McpNotificationEvent[] = []
  service.onNotification((event) => received.push(event))
  await service.ready()
  await waitForReadySession(service, server, 'manual-1')
  await service.save({
    scopeId: 'scope',
    generation: 'generation',
    expectedRevision: settings.view().revision,
    servers: [{ ...config, url: `${server.url}/manual-2` }],
    secrets: {},
    persistence: 'memory',
  })
  const manual = await waitForReadySession(service, server, 'manual-2')
  server.push(manual, 'notifications/after_save', { generation: 2 })
  await waitFor(() => received.length === 1, 'notification after save')
  assert.deepEqual(received[0], { serverName: 'events', method: 'notifications/after_save', params: { generation: 2 } })
  const pluginServer: McpServer = {
    serverName: 'plugin-events',
    enabled: true,
    transport: 'streamable-http',
    url: `${server.url}/plugin-1`,
    headers: {},
  }
  await service.setPluginServers([pluginServer])
  const plugin = await waitForReadySession(service, server, 'plugin-1', 'pluginConnections', 'plugin-events')
  server.push(plugin, 'notifications/plugin_event', { source: 'plugin' })
  await waitFor(() => received.length === 2, 'plugin notification')
  assert.deepEqual(received[1], { serverName: 'plugin-events', method: 'notifications/plugin_event', params: { source: 'plugin' } })
  await service.setPluginServers([])
  await waitFor(() => plugin.response === undefined, 'removed plugin SSE closed')
  server.push(plugin, 'notifications/removed_plugin', {})
  server.push(manual, 'notifications/after_plugin_removed', {})
  await waitFor(() => received.length === 3, 'notification after plugin removal')
  assert.deepEqual(
    received.map((event) => event.serverName),
    ['events', 'plugin-events', 'events'],
  )
  assert.equal(received[2]?.method, 'notifications/after_plugin_removed')
})
