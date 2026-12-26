import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { McpOAuthConfig } from '@workspace/shared/capabilities'
import { openMcpSettings } from '../src/capabilities/mcp/mcp-settings.ts'
import { clearOAuthAuthorization, createMcpOAuthProvider, resolveMcpOAuthConfig, runOAuthAuthorization } from '../src/capabilities/mcp/mcp-oauth.ts'
import { pluginOAuthConfirmation } from '../src/kernel/policy/plugins.ts'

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

const listen = async (server: Server): Promise<number> => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  return (server.address() as AddressInfo).port
}

const close = async (server: Server): Promise<void> => new Promise<void>((resolve) => server.close(() => resolve()))

test('DCR OAuth authorization uses PKCE loopback, persists tokens and refreshes on 401', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-mcp-oauth-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const store = await openMcpSettings(directory, memoryCrypto, 'linux', () => {})
  let tokenRequests = 0
  const authorizationQueries: URLSearchParams[] = []
  const server: Server = createServer((request, response) => {
    void (async () => {
      const body = await new Promise<string>((resolve) => {
        const chunks: Buffer[] = []
        request.on('data', (chunk: Buffer) => chunks.push(chunk))
        request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      })
      const url = new URL(request.url ?? '/', `http://127.0.0.1:${(server.address() as AddressInfo).port}`)
      if (url.pathname === '/register') {
        response.writeHead(201, { 'content-type': 'application/json' }).end(JSON.stringify({ client_id: 'dcr-client', token_endpoint_auth_method: 'none' }))
        return
      }
      if (url.pathname === '/authorize') {
        authorizationQueries.push(url.searchParams)
        const redirect = new URL(url.searchParams.get('redirect_uri')!)
        redirect.searchParams.set('code', 'auth-code')
        redirect.searchParams.set('state', url.searchParams.get('state')!)
        response.writeHead(302, { location: redirect.toString() }).end()
        return
      }
      if (url.pathname === '/token') {
        tokenRequests++
        const params = new URLSearchParams(body)
        if (params.get('grant_type') === 'refresh_token') {
          response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600, token_type: 'Bearer' }))
          return
        }
        assert.equal(params.get('grant_type'), 'authorization_code')
        assert.equal(params.get('code'), 'auth-code')
        assert.equal(params.get('client_id'), 'dcr-client')
        assert.match(params.get('code_verifier') ?? '', /^[A-Za-z0-9_-]+$/)
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 3600, token_type: 'Bearer' }))
        return
      }
      response.writeHead(404).end()
    })()
  })
  const port = await listen(server)
  const oauth: McpOAuthConfig = {
    type: 'oauth',
    authorizationUrl: `http://127.0.0.1:${port}/authorize`,
    tokenUrl: `http://127.0.0.1:${port}/token`,
    registrationUrl: `http://127.0.0.1:${port}/register`,
    client: { mode: 'dcr' },
    baseScopes: ['mcp:read'],
  }
  try {
    await runOAuthAuthorization({
      serverName: 'tools',
      oauth,
      store,
      openExternal: async (url) => {
        void fetch(url).catch((): void => {})
      },
    })
    assert.equal(tokenRequests, 1)
    const query = authorizationQueries[0]!
    assert.equal(query.get('response_type'), 'code')
    assert.equal(query.get('client_id'), 'dcr-client')
    assert.equal(query.get('code_challenge_method'), 'S256')
    assert.match(query.get('code_challenge') ?? '', /^[A-Za-z0-9_-]+$/)
    assert.equal(query.get('scope'), 'mcp:read')
    const stored = await store.readOAuth('tools')
    assert.equal(stored?.tokens?.accessToken, 'access-1')
    assert.equal(stored?.tokens?.refreshToken, 'refresh-1')
    assert.equal(stored?.client?.clientId, 'dcr-client')
    assert.equal(JSON.stringify(store.view()).includes('access-1'), false)

    const provider = createMcpOAuthProvider(store, 'tools', oauth)
    assert.equal(await provider.token(), 'access-1')
    await provider.onUnauthorized()
    assert.equal(tokenRequests, 2)
    assert.equal((await store.readOAuth('tools'))?.tokens?.accessToken, 'access-2')

    await clearOAuthAuthorization(store, 'tools')
    assert.equal(await store.readOAuth('tools'), null)
    assert.equal(await provider.token(), undefined)
  } finally {
    await close(server)
    await store.close()
  }
})

test('OAuth callback rejects mismatched state and reports provider errors', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-mcp-oauth-error-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const store = await openMcpSettings(directory, memoryCrypto, 'linux', () => {})
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    if (url.pathname === '/authorize') {
      const redirect = new URL(url.searchParams.get('redirect_uri')!)
      redirect.searchParams.set('error', 'access_denied')
      redirect.searchParams.set('state', url.searchParams.get('state')!)
      response.writeHead(302, { location: redirect.toString() }).end()
      return
    }
    response.writeHead(404).end()
  })
  const port = await listen(server)
  const oauth: McpOAuthConfig = {
    type: 'oauth',
    authorizationUrl: `http://127.0.0.1:${port}/authorize`,
    tokenUrl: `http://127.0.0.1:${port}/token`,
    client: { mode: 'provided', clientId: 'provided-client' },
  }
  try {
    await assert.rejects(
      runOAuthAuthorization({
        serverName: 'tools',
        oauth,
        store,
        openExternal: async (url) => {
          void fetch(url).catch((): void => {})
        },
        timeoutMs: 5000,
      }),
      /OAuth 授权失败：access_denied/,
    )
    assert.equal(await store.readOAuth('tools'), null)
  } finally {
    await close(server)
    await store.close()
  }
})

test('OAuth callback with a mismatched state is rejected', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-mcp-oauth-state-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const store = await openMcpSettings(directory, memoryCrypto, 'linux', () => {})
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    if (url.pathname === '/authorize') {
      const redirect = new URL(url.searchParams.get('redirect_uri')!)
      redirect.searchParams.set('code', 'auth-code')
      redirect.searchParams.set('state', 'wrong-state')
      response.writeHead(302, { location: redirect.toString() }).end()
      return
    }
    response.writeHead(404).end()
  })
  const port = await listen(server)
  const oauth: McpOAuthConfig = {
    type: 'oauth',
    authorizationUrl: `http://127.0.0.1:${port}/authorize`,
    tokenUrl: `http://127.0.0.1:${port}/token`,
    client: { mode: 'provided', clientId: 'provided-client' },
  }
  try {
    await assert.rejects(
      runOAuthAuthorization({
        serverName: 'tools',
        oauth,
        store,
        openExternal: async (url) => {
          void fetch(url).catch((): void => {})
        },
        timeoutMs: 5000,
      }),
      /OAuth state 校验失败/,
    )
    assert.equal(await store.readOAuth('tools'), null)
  } finally {
    await close(server)
    await store.close()
  }
})

test('OAuth auto discovery resolves protected resource and authorization server metadata', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-mcp-oauth-discovery-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const store = await openMcpSettings(directory, memoryCrypto, 'linux', () => {})
  const server: Server = createServer((request, response) => {
    void (async () => {
      const body = await new Promise<string>((resolve) => {
        const chunks: Buffer[] = []
        request.on('data', (chunk: Buffer) => chunks.push(chunk))
        request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      })
      const url = new URL(request.url ?? '/', `http://127.0.0.1:${(server.address() as AddressInfo).port}`)
      const origin = url.origin
      if (url.pathname === '/.well-known/oauth-protected-resource/mcp') {
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ authorization_servers: [origin] }))
        return
      }
      if (url.pathname === '/.well-known/oauth-authorization-server') {
        response
          .writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify({ authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token`, registration_endpoint: `${origin}/register` }))
        return
      }
      if (url.pathname === '/register') {
        assert.equal(JSON.parse(body).token_endpoint_auth_method, 'none')
        response.writeHead(201, { 'content-type': 'application/json' }).end(JSON.stringify({ client_id: 'discovered-dcr', token_endpoint_auth_method: 'none' }))
        return
      }
      if (url.pathname === '/authorize') {
        const redirect = new URL(url.searchParams.get('redirect_uri')!)
        redirect.searchParams.set('code', 'discovered-code')
        redirect.searchParams.set('state', url.searchParams.get('state')!)
        response.writeHead(302, { location: redirect.toString() }).end()
        return
      }
      if (url.pathname === '/token') {
        const params = new URLSearchParams(body)
        assert.equal(params.get('grant_type'), 'authorization_code')
        assert.equal(params.get('code'), 'discovered-code')
        assert.equal(params.get('client_id'), 'discovered-dcr')
        response
          .writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify({ access_token: 'discovered-access', refresh_token: 'discovered-refresh', expires_in: 3600, token_type: 'Bearer' }))
        return
      }
      response.writeHead(404).end()
    })()
  })
  const port = await listen(server)
  const origin = `http://127.0.0.1:${port}`
  const oauth: McpOAuthConfig = {
    type: 'oauth',
    discovery: true,
    client: { mode: 'dcr' },
  }
  try {
    await runOAuthAuthorization({
      serverName: 'discovered',
      oauth,
      resourceUrl: `${origin}/mcp`,
      store,
      openExternal: async (url) => {
        void fetch(url).catch((): void => {})
      },
    })
    assert.equal((await store.readOAuth('discovered'))?.tokens?.accessToken, 'discovered-access')
    assert.equal((await store.readOAuth('discovered'))?.client?.clientId, 'discovered-dcr')
    const resolved = await resolveMcpOAuthConfig(oauth, { resourceUrl: `${origin}/mcp` })
    assert.equal(resolved.authorizationUrl, `${origin}/authorize`)
    assert.equal(resolved.tokenUrl, `${origin}/token`)
    assert.equal(resolved.registrationUrl, `${origin}/register`)
    const provider = createMcpOAuthProvider(store, 'discovered', oauth, fetch)
    assert.equal(await provider.token(), 'discovered-access')
  } finally {
    await close(server)
    await store.close()
  }
})

test('CIMD client metadata document is validated and supplies auth method and redirect binding', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-mcp-oauth-cimd-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const store = await openMcpSettings(directory, memoryCrypto, 'linux', () => {})
  let metadataClientId = ''
  let tokenMethod = 'none'
  let redirects = ['http://127.0.0.1/callback']
  const server: Server = createServer((request, response) => {
    void (async () => {
      const body = await new Promise<string>((resolve) => {
        const chunks: Buffer[] = []
        request.on('data', (chunk: Buffer) => chunks.push(chunk))
        request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      })
      const url = new URL(request.url ?? '/', `http://127.0.0.1:${(server.address() as AddressInfo).port}`)
      if (url.pathname === '/client.json') {
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ client_id: metadataClientId, redirect_uris: redirects, token_endpoint_auth_method: tokenMethod }))
        return
      }
      if (url.pathname === '/authorize') {
        const redirect = new URL(url.searchParams.get('redirect_uri')!)
        assert.equal(url.searchParams.get('client_id'), metadataClientId)
        redirect.searchParams.set('code', 'cimd-code')
        redirect.searchParams.set('state', url.searchParams.get('state')!)
        response.writeHead(302, { location: redirect.toString() }).end()
        return
      }
      if (url.pathname === '/token') {
        const params = new URLSearchParams(body)
        assert.equal(params.get('grant_type'), 'authorization_code')
        assert.equal(params.get('client_id'), metadataClientId)
        assert.equal(params.get('client_secret'), null)
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ access_token: 'cimd-access', refresh_token: 'cimd-refresh', expires_in: 3600, token_type: 'Bearer' }))
        return
      }
      response.writeHead(404).end()
    })()
  })
  const port = await listen(server)
  const origin = `http://127.0.0.1:${port}`
  metadataClientId = `${origin}/client.json`
  const oauth: McpOAuthConfig = {
    type: 'oauth',
    authorizationUrl: `${origin}/authorize`,
    tokenUrl: `${origin}/token`,
    client: { mode: 'cimd', clientId: metadataClientId },
  }
  try {
    await runOAuthAuthorization({
      serverName: 'cimd',
      oauth,
      store,
      openExternal: async (url) => {
        void fetch(url).catch((): void => {})
      },
    })
    assert.equal((await store.readOAuth('cimd'))?.tokens?.accessToken, 'cimd-access')
    assert.equal((await store.readOAuth('cimd'))?.client?.tokenEndpointAuthMethod, 'none')

    metadataClientId = `${origin}/client.json?other=1`
    await assert.rejects(resolveMcpOAuthConfig({ ...oauth, client: { mode: 'cimd', clientId: `${origin}/other.json` } }), /CIMD 客户端元数据加载失败|client_id/)
    metadataClientId = `${origin}/client.json`
    redirects = ['https://unrelated.example/callback']
    await assert.rejects(resolveMcpOAuthConfig(oauth, { redirectUri: 'http://127.0.0.1:4567/callback' }), /redirect_uris 不允许当前 loopback 回调/)
    tokenMethod = 'invalid-method'
    await assert.rejects(resolveMcpOAuthConfig(oauth), /token_endpoint_auth_method 无效/)
  } finally {
    await close(server)
    await store.close()
  }
})

test('OAuth discovery and CIMD metadata reject oversized streaming responses without buffering them', async (): Promise<void> => {
  const unlimitedFetch =
    (pulled: { count: number }): ((input: string | URL) => Promise<Response>) =>
    async (): Promise<Response> => {
      const body = new ReadableStream<Uint8Array>({
        pull(controller): void {
          pulled.count++
          if (pulled.count > 100) throw new Error('stream was not cancelled')
          controller.enqueue(new Uint8Array(65536).fill(120))
        },
      })
      return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } })
    }
  const cimdPulled = { count: 0 }
  await assert.rejects(
    resolveMcpOAuthConfig(
      {
        type: 'oauth',
        authorizationUrl: 'https://auth.example.com/authorize',
        tokenUrl: 'https://auth.example.com/token',
        client: { mode: 'cimd', clientId: 'https://client.example.com/metadata.json' },
      },
      { fetchFn: unlimitedFetch(cimdPulled) },
    ),
    /超过大小上限|元数据加载失败/,
  )
  assert.ok(cimdPulled.count < 10, 'oversized CIMD metadata must stop reading promptly')
  const discoveryPulled = { count: 0 }
  await assert.rejects(
    resolveMcpOAuthConfig(
      { type: 'oauth', discovery: true, client: { mode: 'provided', clientId: 'client' } },
      { resourceUrl: 'https://mcp.example.com/mcp', fetchFn: unlimitedFetch(discoveryPulled) },
    ),
    /超过大小上限|自动 discovery 失败/,
  )
  assert.ok(discoveryPulled.count < 20, 'oversized discovery responses must not be fully buffered')
  let pulledWithDeclaredLength = 0
  const declaredFetch = async (): Promise<Response> => {
    const body = new ReadableStream<Uint8Array>({
      pull(controller): void {
        pulledWithDeclaredLength++
        controller.enqueue(new Uint8Array(1024).fill(120))
      },
    })
    return new Response(body, { status: 200, headers: { 'content-type': 'application/json', 'content-length': String(1024 * 1024) } })
  }
  await assert.rejects(
    resolveMcpOAuthConfig(
      {
        type: 'oauth',
        authorizationUrl: 'https://auth.example.com/authorize',
        tokenUrl: 'https://auth.example.com/token',
        client: { mode: 'cimd', clientId: 'https://client.example.com/metadata.json' },
      },
      { fetchFn: declaredFetch },
    ),
    /超过大小上限/,
  )
  assert.ok(pulledWithDeclaredLength <= 1, 'declared oversized content-length must be rejected before reading the stream')
})

test('OAuth confirmation displays resolved discovery, registration, resource and CIMD metadata origins', (): void => {
  const confirmation = pluginOAuthConfirmation({
    pluginName: 'demo',
    serverName: 'secure',
    authorizationUrl: 'https://auth.example.com/authorize',
    tokenUrl: 'https://auth.example.com/token',
    registrationUrl: 'https://auth.example.com/register',
    resource: 'https://mcp.example.com/mcp',
    discovery: true,
    clientMode: 'cimd',
    clientId: 'https://client.example.com/metadata.json',
    clearing: false,
  })
  assert.match(confirmation.detail, /资源端点：https:\/\/mcp\.example\.com/)
  assert.match(confirmation.detail, /注册端点：https:\/\/auth\.example\.com/)
  assert.match(confirmation.detail, /端点发现：通过 OAuth protected-resource/)
  assert.match(confirmation.detail, /客户端：cimd（客户端元数据文档来源：https:\/\/client\.example\.com）/)
})

test('authorization reuses preview-resolved endpoints and does not re-run discovery after confirmation', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-mcp-oauth-preview-binding-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const store = await openMcpSettings(directory, memoryCrypto, 'linux', () => {})
  let phase: 'old' | 'new' = 'old'
  let metadataServes = 0
  const tokenHits: string[] = []
  const server: Server = createServer((request, response) => {
    void (async () => {
      const body = await new Promise<string>((resolve) => {
        const chunks: Buffer[] = []
        request.on('data', (chunk: Buffer) => chunks.push(chunk))
        request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      })
      const url = new URL(request.url ?? '/', `http://127.0.0.1:${(server.address() as AddressInfo).port}`)
      const origin = url.origin
      if (url.pathname === '/.well-known/oauth-authorization-server') {
        metadataServes++
        response.writeHead(200, { 'content-type': 'application/json' }).end(
          JSON.stringify({
            authorization_endpoint: `${origin}/authorize-${phase}`,
            token_endpoint: `${origin}/token-${phase}`,
          }),
        )
        return
      }
      if (url.pathname.startsWith('/authorize-')) {
        const redirect = new URL(url.searchParams.get('redirect_uri')!)
        redirect.searchParams.set('code', 'bound-code')
        redirect.searchParams.set('state', url.searchParams.get('state')!)
        response.writeHead(302, { location: redirect.toString() }).end()
        return
      }
      if (url.pathname.startsWith('/token-')) {
        tokenHits.push(url.pathname)
        const params = new URLSearchParams(body)
        assert.equal(params.get('client_id'), 'bound-client')
        assert.equal(params.get('resource'), `${origin}/mcp`)
        if (params.get('grant_type') === 'refresh_token') {
          assert.equal(params.get('refresh_token'), 'bound-refresh')
          response
            .writeHead(200, { 'content-type': 'application/json' })
            .end(JSON.stringify({ access_token: 'bound-refreshed', refresh_token: 'bound-refresh-2', expires_in: 3600, token_type: 'Bearer' }))
          return
        }
        assert.equal(params.get('code'), 'bound-code')
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ access_token: 'bound-access', refresh_token: 'bound-refresh', expires_in: 3600, token_type: 'Bearer' }))
        return
      }
      response.writeHead(404).end()
    })()
  })
  const port = await listen(server)
  const origin = `http://127.0.0.1:${port}`
  const oauth: McpOAuthConfig = { type: 'oauth', discovery: true, client: { mode: 'provided', clientId: 'bound-client' } }
  try {
    const preview = await resolveMcpOAuthConfig(oauth, { resourceUrl: `${origin}/mcp` })
    assert.equal(preview.authorizationUrl, `${origin}/authorize-old`)
    assert.equal(preview.tokenUrl, `${origin}/token-old`)
    assert.equal(metadataServes, 1)
    phase = 'new'
    await runOAuthAuthorization({
      serverName: 'bound',
      oauth,
      resourceUrl: `${origin}/mcp`,
      resolvedOAuth: preview,
      store,
      openExternal: async (url) => {
        void fetch(url).catch((): void => {})
      },
    })
    assert.deepEqual(tokenHits, ['/token-old'])
    assert.equal(metadataServes, 1, 'authorization must reuse the confirmed resolved endpoints without re-running discovery')
    assert.equal((await store.readOAuth('bound'))?.tokens?.accessToken, 'bound-access')
    assert.equal((await store.readOAuth('bound'))?.endpoints?.tokenUrl, `${origin}/token-old`)
    assert.equal((await store.readOAuth('bound'))?.endpoints?.clientId, 'bound-client')
    assert.equal((await store.readOAuth('bound'))?.endpoints?.resource, `${origin}/mcp`)
    const changedOAuth: McpOAuthConfig = { ...oauth, resource: 'https://changed.example/mcp', client: { mode: 'provided', clientId: 'changed-client' } }
    const provider = createMcpOAuthProvider(store, 'bound', changedOAuth, fetch)
    await provider.onUnauthorized()
    assert.deepEqual(tokenHits, ['/token-old', '/token-old'], 'refresh must pin the authorized token endpoint')
    assert.equal(metadataServes, 1, 'refresh must not re-run discovery or follow changed metadata endpoints')
    assert.equal((await store.readOAuth('bound'))?.tokens?.accessToken, 'bound-refreshed')
  } finally {
    await close(server)
    await store.close()
  }
})

test('concurrent OAuth refresh shares one single-flight request and persists rotated tokens once', async (): Promise<void> => {
  const oauth: McpOAuthConfig = {
    type: 'oauth',
    authorizationUrl: 'https://auth.example.com/authorize',
    tokenUrl: 'https://auth.example.com/token',
    client: { mode: 'provided', clientId: 'client' },
  }
  let state: import('../src/capabilities/mcp/mcp-settings.ts').McpOAuthState | null = {
    endpoints: { authorizationUrl: oauth.authorizationUrl!, tokenUrl: oauth.tokenUrl! },
    tokens: { accessToken: 'access-1', refreshToken: 'refresh-1', expiresAt: Date.now() + 3600_000 },
  }
  let refreshRequests = 0
  let writes = 0
  const store = {
    readOAuth: async (): Promise<typeof state> => (state ? structuredClone(state) : null),
    writeOAuth: async (_serverName: string, next: typeof state): Promise<void> => {
      writes++
      state = next ? structuredClone(next) : null
    },
  }
  const fetchFn = async (_input: string | URL, init?: RequestInit): Promise<Response> => {
    refreshRequests++
    const params = new URLSearchParams(String(init?.body ?? ''))
    assert.equal(params.get('grant_type'), 'refresh_token')
    if (params.get('refresh_token') !== 'refresh-1' || refreshRequests > 1) {
      return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400, headers: { 'content-type': 'application/json' } })
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 20))
    return new Response(JSON.stringify({ access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600, token_type: 'Bearer' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  const provider = createMcpOAuthProvider(store, 'tools', oauth, fetchFn)
  const results = await Promise.allSettled([provider.onUnauthorized(), provider.onUnauthorized()])
  assert.deepEqual(
    results.map((result) => result.status),
    ['fulfilled', 'fulfilled'],
  )
  assert.equal(refreshRequests, 1, 'concurrent unauthorized callbacks must share one refresh request')
  assert.equal(writes, 1, 'rotated tokens must be persisted once')
  assert.equal(state?.tokens?.accessToken, 'access-2')
  assert.equal(state?.tokens?.refreshToken, 'refresh-2')
})

test('failed concurrent OAuth refresh rejects all waiters and is retried instead of cached', async (): Promise<void> => {
  const oauth: McpOAuthConfig = {
    type: 'oauth',
    authorizationUrl: 'https://auth.example.com/authorize',
    tokenUrl: 'https://auth.example.com/token',
    client: { mode: 'provided', clientId: 'client' },
  }
  let state: import('../src/capabilities/mcp/mcp-settings.ts').McpOAuthState | null = {
    endpoints: { authorizationUrl: oauth.authorizationUrl!, tokenUrl: oauth.tokenUrl! },
    tokens: { accessToken: 'access-1', refreshToken: 'refresh-1', expiresAt: Date.now() + 3600_000 },
  }
  const store = {
    readOAuth: async (): Promise<typeof state> => (state ? structuredClone(state) : null),
    writeOAuth: async (_serverName: string, next: typeof state): Promise<void> => {
      state = next ? structuredClone(next) : null
    },
  }
  let attempts = 0
  const fetchFn = async (): Promise<Response> => {
    attempts++
    await new Promise<void>((resolve) => setTimeout(resolve, 15))
    if (attempts === 1) return new Response(JSON.stringify({ error: 'temporary' }), { status: 503, headers: { 'content-type': 'application/json' } })
    return new Response(JSON.stringify({ access_token: 'access-3', refresh_token: 'refresh-3', expires_in: 3600, token_type: 'Bearer' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  const provider = createMcpOAuthProvider(store, 'tools', oauth, fetchFn)
  const failed = await Promise.allSettled([provider.onUnauthorized(), provider.onUnauthorized()])
  assert.deepEqual(
    failed.map((result) => result.status),
    ['rejected', 'rejected'],
  )
  assert.equal(attempts, 1)
  assert.equal(state?.tokens?.accessToken, 'access-1')
  await provider.onUnauthorized()
  assert.equal(attempts, 2, 'a failed refresh must not remain cached')
  assert.equal(state?.tokens?.accessToken, 'access-3')
})

test('expired token refresh shares the same flight as 401 handling and preserves old token on failure', async (): Promise<void> => {
  const oauth: McpOAuthConfig = {
    type: 'oauth',
    authorizationUrl: 'https://auth.example.com/authorize',
    tokenUrl: 'https://auth.example.com/token',
    client: { mode: 'provided', clientId: 'client' },
  }
  const endpoints = { authorizationUrl: oauth.authorizationUrl!, tokenUrl: oauth.tokenUrl! }
  const baseState = (expiresAt: number): import('../src/capabilities/mcp/mcp-settings.ts').McpOAuthState => ({
    endpoints,
    tokens: { accessToken: 'access-old', refreshToken: 'refresh-1', expiresAt },
  })
  let state: import('../src/capabilities/mcp/mcp-settings.ts').McpOAuthState | null = baseState(Date.now() - 1000)
  const store = {
    readOAuth: async (): Promise<typeof state> => (state ? structuredClone(state) : null),
    writeOAuth: async (_serverName: string, next: typeof state): Promise<void> => {
      state = next ? structuredClone(next) : null
    },
  }
  let attempts = 0
  const fetchFn = async (): Promise<Response> => {
    attempts++
    await new Promise<void>((resolve) => setTimeout(resolve, 20))
    return new Response(JSON.stringify({ access_token: 'access-new', refresh_token: 'refresh-2', expires_in: 3600, token_type: 'Bearer' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  const provider = createMcpOAuthProvider(store, 'tools', oauth, fetchFn)
  const [token, unauthorized] = await Promise.allSettled([provider.token(), provider.onUnauthorized()])
  assert.equal(token.status, 'fulfilled')
  assert.equal(token.status === 'fulfilled' ? token.value : undefined, 'access-new')
  assert.equal(unauthorized.status, 'fulfilled')
  assert.equal(attempts, 1, 'expired token and 401 handling must share one refresh flight')

  state = {
    endpoints,
    tokens: { accessToken: 'access-stale', refreshToken: 'refresh-stale', expiresAt: Date.now() - 1000 },
  }
  let failedAttempts = 0
  const failingFetch = async (): Promise<Response> => {
    failedAttempts++
    return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400, headers: { 'content-type': 'application/json' } })
  }
  const failingProvider = createMcpOAuthProvider(store, 'tools', oauth, failingFetch)
  assert.equal(await failingProvider.token(), 'access-stale', 'expired token refresh failure falls back to the stored token for the subsequent 401 path')
  assert.equal(failedAttempts, 1)
  await assert.rejects(failingProvider.onUnauthorized(), /OAuth token 请求失败/)
  assert.equal(failedAttempts, 2, 'a failed fallback refresh must not remain cached')
  assert.equal(state?.tokens?.accessToken, 'access-stale')
})

test('resolved OAuth config validation rejects unsafe endpoints and mismatched CIMD redirects before browser launch', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-mcp-oauth-resolved-validation-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const store = await openMcpSettings(directory, memoryCrypto, 'linux', () => {})
  let opened = 0
  const baseOAuth: McpOAuthConfig = {
    type: 'oauth',
    authorizationUrl: 'https://auth.example.com/authorize',
    tokenUrl: 'https://auth.example.com/token',
    client: { mode: 'provided', clientId: 'client' },
  }
  try {
    await assert.rejects(
      runOAuthAuthorization({
        serverName: 'unsafe',
        oauth: baseOAuth,
        resolvedOAuth: { ...baseOAuth, authorizationUrl: 'https://auth.example.com/authorize', tokenUrl: 'http://evil.example/token' } as never,
        store,
        openExternal: async (): Promise<void> => {
          opened++
        },
      }),
      /tokenUrl/,
    )
    const cimd: McpOAuthConfig = {
      type: 'oauth',
      authorizationUrl: 'https://auth.example.com/authorize',
      tokenUrl: 'https://auth.example.com/token',
      client: { mode: 'cimd', clientId: 'https://client.example.com/meta.json' },
    }
    await assert.rejects(
      runOAuthAuthorization({
        serverName: 'cimd-mismatch',
        oauth: cimd,
        resolvedOAuth: { ...cimd, cimdRedirectUris: ['https://unrelated.example/callback'] } as never,
        store,
        openExternal: async (): Promise<void> => {
          opened++
        },
      }),
      /redirect_uris 不允许当前 loopback 回调/,
    )
    assert.equal(opened, 0, 'invalid resolved OAuth config must fail before opening the browser')
  } finally {
    await store.close()
  }
})
