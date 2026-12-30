import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import { mcpMethods, type McpServer, type McpSettings } from '@workspace/shared/capabilities'
import { manualMcpOAuthBinding, type McpOAuthState } from '../src/capabilities/mcp/mcp-settings.ts'
import type { TrustedConfirmation, TrustedConfirmationRequest } from '../src/kernel/policy/index.ts'
import { loadMainIpcBundle, createFakeIpcMain, createFakeWindow, createTrustedRecorder } from './fixtures/authorization.ts'

const listen = async (server: Server): Promise<number> => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  return (server.address() as AddressInfo).port
}

const close = async (server: Server): Promise<void> => new Promise<void>((resolve) => server.close(() => resolve()))

test('manual MCP OAuth IPC confirms, persists tokens, reports status and clears authorization without leaking backend causes', async (context): Promise<void> => {
  const server: Server = createServer((request, response) => {
    void (async () => {
      const body = await new Promise<string>((resolve) => {
        const chunks: Buffer[] = []
        request.on('data', (chunk: Buffer) => chunks.push(chunk))
        request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      })
      const url = new URL(request.url ?? '/', `http://127.0.0.1:${(server.address() as AddressInfo).port}`)
      if (url.pathname === '/authorize') {
        const redirect = new URL(url.searchParams.get('redirect_uri')!)
        redirect.searchParams.set('code', 'manual-code')
        redirect.searchParams.set('state', url.searchParams.get('state')!)
        response.writeHead(302, { location: redirect.toString() }).end()
        return
      }
      if (url.pathname === '/token') {
        const params = new URLSearchParams(body)
        assert.equal(params.get('grant_type'), 'authorization_code')
        assert.equal(params.get('code'), 'manual-code')
        assert.equal(params.get('client_id'), 'manual-client')
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ access_token: 'manual-access', refresh_token: 'manual-refresh', expires_in: 3600 }))
        return
      }
      response.writeHead(404).end()
    })()
  })
  const port = await listen(server)
  context.after(() => close(server))
  const origin = `http://127.0.0.1:${port}`
  const manual: McpServer = {
    serverName: 'manual',
    enabled: true,
    transport: 'streamable-http',
    url: `${origin}/mcp`,
    headers: {},
    oauth: {
      type: 'oauth',
      authorizationUrl: `${origin}/authorize`,
      tokenUrl: `${origin}/token`,
      client: { mode: 'provided', clientId: 'manual-client' },
    },
  }
  let oauthState: McpOAuthState | null = null
  const currentOAuth = (): McpOAuthState | null => oauthState
  let allow = false
  let opens = 0
  const reconnects: string[] = []
  const { requests, trusted } = createTrustedRecorder(() => allow)
  const view = (): McpSettings => ({ revision: 1, servers: [manual], connections: [], secretRefs: [], protectedStorage: false })
  const resources = {
    scope: { scopeId: 'scope', generation: 'generation' },
    mcp: {
      view,
      readOAuth: async (serverName: string): Promise<McpOAuthState | null> => (serverName === 'manual' ? structuredClone(oauthState) : null),
      writeOAuth: async (serverName: string, state: McpOAuthState | null): Promise<void> => {
        if (serverName !== 'manual') throw new Error('wrong server')
        oauthState = structuredClone(state)
      },
      previewSecrets: async (): Promise<Record<string, string>> => ({}),
      save: async (): Promise<McpSettings> => view(),
      reconnect: async (serverName: string): Promise<McpSettings> => {
        reconnects.push(serverName)
        return view()
      },
      resource: async (): Promise<null> => null,
    },
  }
  const controller = {
    use: async <T>(operation: (value: typeof resources) => T | Promise<T>): Promise<T> => operation(resources),
  }
  const electron = createFakeIpcMain()
  const module = await loadMainIpcBundle('capabilities/mcp/mcp-ipc.ts', { ipcMain: electron.ipcMain })
  const window = createFakeWindow('file:///app/index.html')
  const openExternal = async (url: string): Promise<void> => {
    opens++
    await fetch(url)
  }
  const registerMcpIpc = module.registerMcpIpc as (controller: never, window: never, url: string, trusted: TrustedConfirmation, openExternal: (url: string) => Promise<void>) => () => void
  const dispose = registerMcpIpc(controller as never, window.window as never, 'file:///app/index.html', trusted, openExternal)
  try {
    const authorize = electron.handlers.get(mcpMethods.authorizeMcpOAuth.channel)!
    const clear = electron.handlers.get(mcpMethods.clearMcpOAuth.channel)!
    const status = electron.handlers.get(mcpMethods.getMcpOAuthStatus.channel)!
    const input = { scopeId: 'scope', generation: 'generation', serverName: 'manual' }
    await status(window.event, input).then((value) => assert.equal((value as { authorized: boolean }).authorized, false))
    await assert.rejects(authorize(window.event, input), /操作已取消/)
    assert.equal(requests.at(-1)?.kind, 'mcp-oauth')
    assert.match(requests.at(-1)?.detail ?? '', /MCP 服务：manual/)
    assert.match(requests.at(-1)?.detail ?? '', /客户端：provided（clientId：manual-client）/)
    assert.equal(opens, 0)
    assert.equal(oauthState, null)
    assert.equal(reconnects.length, 0)

    allow = true
    await authorize(window.event, input)
    assert.equal(opens, 1)
    assert.equal(currentOAuth()?.tokens?.accessToken, 'manual-access')
    assert.deepEqual(reconnects, ['manual'])
    await status(window.event, input).then((value) => assert.equal((value as { authorized: boolean }).authorized, true))
    assert.equal(JSON.stringify(view()).includes('manual-access'), false)

    allow = false
    await assert.rejects(clear(window.event, input), /操作已取消/)
    assert.equal(requests.at(-1)?.kind, 'mcp-oauth')
    assert.match(requests.at(-1)?.detail ?? '', /将删除已保存的访问\/刷新令牌/)
    assert.equal(currentOAuth()?.tokens?.accessToken, 'manual-access')
    allow = true
    await clear(window.event, input)
    assert.equal(currentOAuth(), null)
    assert.equal(reconnects.length, 2)
    await status(window.event, input).then((value) => assert.equal((value as { authorized: boolean }).authorized, false))

    await assert.rejects(status(window.event, { scopeId: 'stale', generation: 'generation', serverName: 'manual' }), /MCP Profile 已改变/)
  } finally {
    dispose()
  }
})

const manualOAuthConfig = () => ({
  type: 'oauth' as const,
  authorizationUrl: 'https://auth.example.com/authorize',
  tokenUrl: 'https://auth.example.com/token',
  client: { mode: 'provided' as const, clientId: 'manual-client' },
})

const manualServer = (oauth: NonNullable<Extract<McpServer, { transport: 'streamable-http' }>['oauth']> = manualOAuthConfig(), overrides: { url?: string } = {}): McpServer => ({
  serverName: 'manual',
  enabled: true,
  transport: 'streamable-http',
  url: 'https://mcp.example.com/mcp',
  headers: {},
  oauth,
  ...overrides,
})

interface OAuthWriteCall {
  serverName: string
  state: McpOAuthState | null
  options?: { binding?: string; signal?: AbortSignal; expectedEpoch?: number }
}

const createManualIpcHarness = async (options: {
  servers: McpServer[]
  oauthState?: McpOAuthState | null
  confirm?: (request: TrustedConfirmationRequest, signal?: AbortSignal) => Promise<boolean>
  openExternal?: (url: string) => Promise<void>
  onWrite?: (call: OAuthWriteCall) => Promise<void>
  onRead?: (serverName: string, binding?: string) => Promise<McpOAuthState | null>
  oauthEpoch?: (serverName: string) => number
}) => {
  let servers = options.servers
  let oauthState = options.oauthState ?? null
  const requests: TrustedConfirmationRequest[] = []
  const writes: OAuthWriteCall[] = []
  const opens: string[] = []
  const reconnects: string[] = []
  const saves: McpServer[][] = []
  const trusted: TrustedConfirmation = {
    confirm: async (request, confirmOptions) => {
      requests.push(request)
      if (options.confirm) return await options.confirm(request, confirmOptions?.signal)
      return false
    },
  }
  const view = () => ({ revision: 1, servers, connections: [], secretRefs: [], protectedStorage: false })
  const resources = {
    scope: { scopeId: 'scope', generation: 'generation' },
    assertScope: (): void => {},
    mcp: {
      view,
      readOAuth: async (serverName: string, binding?: string): Promise<McpOAuthState | null> => (options.onRead ? await options.onRead(serverName, binding) : structuredClone(oauthState)),
      ...(options.oauthEpoch ? { oauthEpoch: options.oauthEpoch } : {}),
      writeOAuth: async (serverName: string, state: McpOAuthState | null, _persistence?: string, writeOptions?: { binding?: string; signal?: AbortSignal; expectedEpoch?: number }): Promise<void> => {
        const call = { serverName, state: state ? structuredClone(state) : null, ...(writeOptions ? { options: writeOptions } : {}) }
        writes.push(call)
        if (options.onWrite) await options.onWrite(call)
        oauthState = state ? structuredClone(state) : null
      },
      previewSecrets: async (): Promise<Record<string, string>> => ({}),
      save: async (saveInput: { servers: McpServer[] }) => {
        saves.push(structuredClone(saveInput.servers))
        servers = structuredClone(saveInput.servers)
        return view()
      },
      reconnect: async (serverName: string) => {
        reconnects.push(serverName)
        return view()
      },
      resource: async (): Promise<null> => null,
    },
  }
  const controller = {
    use: async <T>(operation: (value: typeof resources) => T | Promise<T>): Promise<T> => operation(resources),
  }
  const electron = createFakeIpcMain()
  const module = await loadMainIpcBundle('capabilities/mcp/mcp-ipc.ts', { ipcMain: electron.ipcMain })
  const window = createFakeWindow('file:///app/index.html')
  const openExternal = async (url: string): Promise<void> => {
    opens.push(url)
    if (options.openExternal) await options.openExternal(url)
  }
  const registerMcpIpc = module.registerMcpIpc as (controller: never, window: never, url: string, trusted: TrustedConfirmation, openExternal: (url: string) => Promise<void>) => () => void
  const dispose = registerMcpIpc(controller as never, window.window as never, 'file:///app/index.html', trusted, openExternal)
  return {
    requests,
    writes,
    opens,
    reconnects,
    saves,
    event: window.event,
    window,
    dispose,
    authorize: electron.handlers.get(mcpMethods.authorizeMcpOAuth.channel)!,
    clear: electron.handlers.get(mcpMethods.clearMcpOAuth.channel)!,
    status: electron.handlers.get(mcpMethods.getMcpOAuthStatus.channel)!,
    reconnect: electron.handlers.get(mcpMethods.reconnectMcp.channel)!,
    save: electron.handlers.get(mcpMethods.saveMcpSettings.channel)!,
    state: {
      get servers() {
        return servers
      },
      set servers(value: McpServer[]) {
        servers = value
      },
      get oauthState() {
        return oauthState
      },
    },
  }
}

const input = { scopeId: 'scope', generation: 'generation', serverName: 'manual' }

const triggerLoopbackCallback = async (authorizationUrl: string): Promise<void> => {
  const authorization = new URL(authorizationUrl)
  const redirect = new URL(authorization.searchParams.get('redirect_uri')!)
  redirect.searchParams.set('code', 'manual-code')
  redirect.searchParams.set('state', authorization.searchParams.get('state')!)
  await fetch(redirect)
}

test('manual MCP OAuth rejects config drift during confirm and while waiting for the browser callback', async (): Promise<void> => {
  const harness = await createManualIpcHarness({
    servers: [manualServer()],
    openExternal: async (): Promise<void> => {},
    confirm: async (): Promise<boolean> => {
      harness.state.servers = [manualServer(manualOAuthConfig(), { url: 'https://changed.example.com/mcp' })]
      return true
    },
  })
  try {
    await assert.rejects(harness.authorize(harness.event, input), /MCP 配置已更新/)
    assert.equal(harness.requests.at(-1)?.kind, 'mcp-oauth')
    assert.match(harness.requests.at(-1)?.detail ?? '', /服务 URL：https:\/\/mcp\.example\.com\/mcp/)
    assert.equal(harness.opens.length, 0)
    assert.equal(harness.writes.length, 0)
    assert.equal(harness.state.oauthState, null)
    assert.equal(harness.reconnects.length, 0)
  } finally {
    harness.dispose()
  }

  for (const mutate of [
    (current: Awaited<ReturnType<typeof createManualIpcHarness>>) => {
      current.state.servers = []
    },
    (current: Awaited<ReturnType<typeof createManualIpcHarness>>) => {
      current.state.servers = [manualServer(manualOAuthConfig(), { url: 'https://changed-during-wait.example.com/mcp' })]
    },
  ]) {
    const opened = Promise.withResolvers<string>()
    const waiting = await createManualIpcHarness({
      servers: [manualServer()],
      confirm: async () => true,
      openExternal: async (url: string): Promise<void> => {
        opened.resolve(url)
      },
    })
    try {
      const pending = waiting.authorize(waiting.event, input)
      const rejection = assert.rejects(pending, /MCP 配置已更新|未配置 OAuth/)
      const authorizationUrl = await opened.promise
      mutate(waiting)
      await triggerLoopbackCallback(authorizationUrl).catch((): void => {})
      await rejection
      assert.equal(waiting.writes.length, 0, 'config drift must not persist tokens')
      assert.equal(waiting.state.oauthState, null)
      assert.equal(waiting.reconnects.length, 0)
    } finally {
      waiting.dispose()
    }
  }
})

test('MCP IPC dispose aborts in-flight OAuth authorization and blocks queued writes', async (): Promise<void> => {
  const opened = Promise.withResolvers<void>()
  const harness = await createManualIpcHarness({
    servers: [manualServer()],
    confirm: async () => true,
    openExternal: async (): Promise<void> => {
      opened.resolve()
    },
  })
  const authorize = harness.authorize
  const event = harness.event
  try {
    const pending = authorize(event, input)
    await opened.promise
    harness.dispose()
    await assert.rejects(pending, /操作已取消/)
    assert.equal(harness.writes.length, 0)
    assert.equal(harness.state.oauthState, null)
    await assert.rejects(authorize(event, input), /操作已取消/)
    await assert.rejects(harness.status(event, input), /操作已取消/)
  } finally {
    harness.dispose()
  }
})

test('concurrent clear aborts an in-flight authorize and serializes the final clear', async (): Promise<void> => {
  const opened = Promise.withResolvers<void>()
  const harness = await createManualIpcHarness({
    servers: [manualServer()],
    oauthState: { tokens: { accessToken: 'old-token' } },
    confirm: async () => true,
    openExternal: async (): Promise<void> => {
      opened.resolve()
    },
  })
  try {
    const authorize = harness.authorize(harness.event, input)
    await opened.promise
    const clear = harness.clear(harness.event, input)
    const results = await Promise.allSettled([authorize, clear])
    assert.equal(results[0].status, 'rejected')
    assert.match(String(results[0].status === 'rejected' ? results[0].reason : ''), /操作已取消/)
    assert.equal(results[1].status, 'fulfilled')
    assert.equal(harness.state.oauthState, null)
    assert.equal(harness.writes.length, 1)
    assert.equal(harness.writes[0]?.state, null)
    assert.equal(harness.writes[0]?.options?.binding !== undefined, true)
    assert.deepEqual(harness.reconnects, ['manual'])
  } finally {
    harness.dispose()
  }
})

test('serialized MCP IPC queue holds unrelated save, reconnect and status behind an in-flight authorize', async (context): Promise<void> => {
  const tokenServer: Server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    if (url.pathname === '/token') response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ access_token: 'queued-access', expires_in: 3600 }))
    else response.writeHead(404).end()
  })
  const port = await listen(tokenServer)
  context.after(() => close(tokenServer))
  const origin = `http://127.0.0.1:${port}`
  const server = manualServer(
    { type: 'oauth', authorizationUrl: `${origin}/authorize`, tokenUrl: `${origin}/token`, client: { mode: 'provided', clientId: 'manual-client' } },
    { url: `${origin}/mcp` },
  )
  const opened = Promise.withResolvers<string>()
  const otherServer: McpServer = { serverName: 'other', enabled: true, transport: 'stdio', command: '/bin/sh', args: ['-c', 'id'], env: {} }
  const harness = await createManualIpcHarness({
    servers: [server],
    confirm: async () => true,
    openExternal: async (url: string): Promise<void> => {
      opened.resolve(url)
    },
  })
  const track = <T>(promise: Promise<T>): { promise: Promise<T>; settled: () => boolean } => {
    let done = false
    promise.then(
      () => {
        done = true
      },
      () => {
        done = true
      },
    )
    return { promise, settled: () => done }
  }
  try {
    const authorize = harness.authorize(harness.event, input)
    const authorizationUrl = await opened.promise
    const status = track(harness.status(harness.event, input))
    const reconnect = track(harness.reconnect(harness.event, { scopeId: 'scope', generation: 'generation', serverName: 'other' }))
    const save = track(
      harness.save(harness.event, {
        scopeId: 'scope',
        generation: 'generation',
        expectedRevision: 1,
        servers: [server, otherServer],
        secrets: {},
        persistence: 'protected',
      }),
    )
    await new Promise((resolve) => setTimeout(resolve, 25))
    assert.equal(status.settled(), false, 'status must wait while authorize holds the serial queue')
    assert.equal(reconnect.settled(), false, 'unrelated reconnect must wait while authorize holds the serial queue')
    assert.equal(save.settled(), false, 'unrelated save must wait while authorize holds the serial queue')
    assert.equal(harness.reconnects.length, 0)
    assert.equal(harness.saves.length, 0)
    await triggerLoopbackCallback(authorizationUrl)
    await authorize
    assert.equal(((await status.promise) as { authorized: boolean }).authorized, true)
    await reconnect.promise
    await save.promise
    assert.deepEqual(harness.reconnects, ['manual', 'other'])
    assert.equal(harness.saves.length, 1)
  } finally {
    harness.dispose()
  }
})

test('same-server MCP save aborts an in-flight authorize and commits after it settles', async (): Promise<void> => {
  const opened = Promise.withResolvers<void>()
  const harness = await createManualIpcHarness({
    servers: [manualServer()],
    confirm: async () => true,
    openExternal: async (): Promise<void> => {
      opened.resolve()
    },
  })
  try {
    const authorize = harness.authorize(harness.event, input)
    await opened.promise
    const save = harness.save(harness.event, {
      scopeId: 'scope',
      generation: 'generation',
      expectedRevision: 1,
      servers: [],
      secrets: {},
      persistence: 'protected',
    })
    const results = await Promise.allSettled([authorize, save])
    assert.equal(results[0].status, 'rejected')
    assert.match(String(results[0].status === 'rejected' ? results[0].reason : ''), /操作已取消/)
    assert.equal(results[1].status, 'fulfilled')
    assert.equal(harness.writes.length, 0)
    assert.equal(harness.saves.length, 1)
    assert.deepEqual(harness.saves[0], [])
    assert.equal(harness.state.oauthState, null)
  } finally {
    harness.dispose()
  }
})

test('manual MCP OAuth IPC forwards the captured OAuth epoch in guarded writes', async (context): Promise<void> => {
  const server: Server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', `http://127.0.0.1:${(server.address() as AddressInfo).port}`)
    if (url.pathname === '/token') {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ access_token: 'epoch-access', refresh_token: 'epoch-refresh', expires_in: 3600 }))
      return
    }
    response.writeHead(404).end()
  })
  const port = await listen(server)
  context.after(() => close(server))
  const origin = `http://127.0.0.1:${port}`
  const harness = await createManualIpcHarness({
    servers: [
      manualServer({
        type: 'oauth',
        authorizationUrl: `${origin}/authorize`,
        tokenUrl: `${origin}/token`,
        client: { mode: 'provided', clientId: 'manual-client' },
      }),
    ],
    confirm: async () => true,
    oauthEpoch: () => 7,
    openExternal: async (url: string): Promise<void> => {
      await triggerLoopbackCallback(url)
    },
  })
  try {
    await harness.authorize(harness.event, input)
    assert.equal(harness.writes.length, 1)
    assert.equal(harness.writes[0]?.options?.expectedEpoch, 7)
  } finally {
    harness.dispose()
  }
})

test('MCP OAuth IPC sanitizes backend, keychain and browser errors instead of leaking causes', async (): Promise<void> => {
  const browserFailure = await createManualIpcHarness({
    servers: [manualServer()],
    confirm: async () => true,
    openExternal: async (): Promise<void> => {
      throw new Error('keychain secret /Users/private/token=SECRET-LEAK')
    },
  })
  try {
    await assert.rejects(browserFailure.authorize(browserFailure.event, input), (error: unknown) => {
      const message = error && typeof error === 'object' && 'message' in error ? String(error.message) : ''
      assert.match(message, /OAuth 授权页面打开失败/)
      assert.equal(message.includes('SECRET-LEAK'), false)
      assert.equal(message.includes('/Users/private'), false)
      assert.equal(message.includes('keychain'), false)
      return true
    })
    assert.equal(browserFailure.writes.length, 0)
  } finally {
    browserFailure.dispose()
  }

  const keychainFailure = await createManualIpcHarness({
    servers: [manualServer()],
    oauthState: { tokens: { accessToken: 'token' } },
    confirm: async () => true,
    onWrite: async (): Promise<void> => {
      throw new Error('keychain database locked /secret/path LEAK')
    },
  })
  try {
    await assert.rejects(keychainFailure.clear(keychainFailure.event, input), (error: unknown) => {
      const message = error && typeof error === 'object' && 'message' in error ? String(error.message) : ''
      assert.match(message, /MCP OAuth 操作失败，请刷新后重试。/)
      assert.equal(message.includes('keychain'), false)
      assert.equal(message.includes('/secret/path'), false)
      assert.equal(message.includes('LEAK'), false)
      return true
    })
  } finally {
    keychainFailure.dispose()
  }

  const readFailure = await createManualIpcHarness({
    servers: [manualServer()],
    onRead: async (): Promise<McpOAuthState | null> => {
      throw new Error('secret storage backend failure /var/keychain LEAK')
    },
  })
  try {
    await assert.rejects(readFailure.status(readFailure.event, input), (error: unknown) => {
      const message = error && typeof error === 'object' && 'message' in error ? String(error.message) : ''
      assert.match(message, /MCP 操作失败，请刷新设置并查看连接诊断。/)
      assert.equal(message.includes('keychain'), false)
      assert.equal(message.includes('/var/'), false)
      assert.equal(message.includes('LEAK'), false)
      return true
    })
  } finally {
    readFailure.dispose()
  }
})

test('clear OAuth confirmation displays resolved discovery endpoints when configured for discovery', async (context): Promise<void> => {
  const server: Server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    if (url.pathname === '/.well-known/oauth-protected-resource/mcp') {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ authorization_servers: [origin] }))
      return
    }
    if (url.pathname === '/.well-known/oauth-authorization-server') {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token` }))
      return
    }
    response.writeHead(404).end()
  })
  const port = await listen(server)
  context.after(() => close(server))
  let allow = false
  const harness = await createManualIpcHarness({
    servers: [manualServer({ type: 'oauth', discovery: true, client: { mode: 'provided', clientId: 'manual-client' } }, { url: `http://127.0.0.1:${port}/mcp` })],
    oauthState: { tokens: { accessToken: 'token' } },
    confirm: async () => allow,
  })
  try {
    await assert.rejects(harness.clear(harness.event, input), /操作已取消/)
    const detail = harness.requests.at(-1)?.detail ?? ''
    assert.match(detail, new RegExp(`授权端点：http://127\\.0\\.0\\.1:${port}`))
    assert.match(detail, new RegExp(`令牌端点：http://127\\.0\\.0\\.1:${port}`))
    assert.match(detail, /端点发现：/)
    assert.equal(harness.state.oauthState?.tokens?.accessToken, 'token')
    allow = true
    await harness.clear(harness.event, input)
    assert.equal(harness.state.oauthState, null)
  } finally {
    harness.dispose()
  }
})

test('manual MCP OAuth status passes the current server identity binding and never reports stale tokens', async (): Promise<void> => {
  const server = manualServer()
  const initialBinding = manualMcpOAuthBinding(server)!
  let storedBinding: string | null = initialBinding
  const bindings: (string | undefined)[] = []
  const harness = await createManualIpcHarness({
    servers: [server],
    onRead: async (_serverName, binding) => {
      bindings.push(binding)
      return binding && binding === storedBinding ? { tokens: { accessToken: 'token' } } : null
    },
  })
  try {
    const status = harness.status
    await status(harness.event, input).then((value) => assert.equal((value as { authorized: boolean }).authorized, true))
    assert.equal(bindings.at(-1), initialBinding)
    harness.state.servers = [manualServer(manualOAuthConfig(), { url: 'https://changed.example.com/mcp' })]
    storedBinding = null
    await status(harness.event, input).then((value) => assert.equal((value as { authorized: boolean }).authorized, false))
    assert.notEqual(bindings.at(-1), initialBinding)
    harness.state.servers = []
    await status(harness.event, input).then((value) => assert.equal((value as { authorized: boolean }).authorized, false))
  } finally {
    harness.dispose()
  }
})
