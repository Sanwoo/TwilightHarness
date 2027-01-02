/**
 * OAuth 2.0 authorization-code + PKCE flow for plugin MCP servers.
 * Loopback callbacks stay on 127.0.0.1; tokens/client metadata are stored only through McpSettingsStore credentials.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { McpOAuthConfig } from '@workspace/shared/capabilities'
import type { McpOAuthClient, McpOAuthEndpoints, McpOAuthState, McpOAuthTokens, McpSettingsStore } from './mcp-settings.ts'
import { LocalOperationError, OperationCancelledError } from '../../kernel/errors/domain-error.ts'

type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>

export type ResolvedMcpOAuthConfig = McpOAuthConfig & { authorizationUrl: string; tokenUrl: string; cimdRedirectUris?: string[] }

interface OAuthStore {
  readOAuth: McpSettingsStore['readOAuth']
  writeOAuth: McpSettingsStore['writeOAuth']
  oauthEpoch?: McpSettingsStore['oauthEpoch']
}

const base64url = (value: Buffer): string => value.toString('base64url')
const oauthFailure = (message: string, cause?: unknown): LocalOperationError => new LocalOperationError(message, cause === undefined ? undefined : { cause })
const ensureNotAborted = (signal?: AbortSignal): void => {
  if (signal?.aborted) throw new OperationCancelledError()
}
const requestSignal = (signal?: AbortSignal): AbortSignal => (signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000))
const requestFailed = (signal: AbortSignal | undefined, error: unknown): Error => {
  if (signal?.aborted) return new OperationCancelledError()
  return oauthFailure('OAuth 请求失败，请检查网络与端点后重试。', error)
}
const oauthCallbackErrorLabels: Record<string, string> = {
  invalid_request: '授权请求无效',
  unauthorized_client: '客户端未获授权',
  access_denied: '用户拒绝授权',
  unsupported_response_type: '不支持的授权响应类型',
  invalid_scope: '权限范围无效',
  server_error: '授权服务器内部错误',
  temporarily_unavailable: '授权服务器暂时不可用',
  interaction_required: '需要用户交互',
  login_required: '需要重新登录',
  account_selection_required: '需要选择账号',
  consent_required: '需要用户同意授权',
  invalid_grant: '授权许可无效',
  invalid_client: '客户端凭据无效',
}
/** Only whitelisted standard OAuth error codes reach the user; arbitrary callback text stays hidden. */
const oauthCallbackError = (code: string | null): LocalOperationError => {
  const label = code && Object.hasOwn(oauthCallbackErrorLabels, code) ? oauthCallbackErrorLabels[code] : undefined
  return label ? oauthFailure(`OAuth 授权失败：${code}（${label}）`) : oauthFailure('OAuth 授权失败，请重新授权。')
}

const readJsonBody = async (response: Response, signal?: AbortSignal): Promise<unknown> => {
  ensureNotAborted(signal)
  try {
    const raw = await response.json()
    ensureNotAborted(signal)
    return raw
  } catch (error: unknown) {
    if (error instanceof OperationCancelledError) throw error
    ensureNotAborted(signal)
    return null
  }
}

const clientFor = (oauth: McpOAuthConfig, state: McpOAuthState | null): McpOAuthClient | undefined => {
  if (oauth.client.mode === 'dcr') return state?.client
  if (oauth.client.clientId) {
    const stored = state?.client?.clientId === oauth.client.clientId ? state.client : undefined
    const method = oauth.client.tokenEndpointAuthMethod ?? stored?.tokenEndpointAuthMethod
    return {
      clientId: oauth.client.clientId,
      ...(stored?.clientSecret ? { clientSecret: stored.clientSecret } : {}),
      ...(method ? { tokenEndpointAuthMethod: method } : {}),
    }
  }
  return undefined
}

const scopes = (oauth: McpOAuthConfig): string | undefined => {
  const values = [...new Set([...(oauth.baseScopes ?? []), ...(oauth.defaultScopes ?? [])])]
  return values.length ? values.join(' ') : undefined
}

const tokenRequest = async (oauth: ResolvedMcpOAuthConfig, params: Record<string, string>, client: McpOAuthClient, fetchFn: FetchLike, signal?: AbortSignal): Promise<McpOAuthTokens> => {
  ensureNotAborted(signal)
  const body = new URLSearchParams(params)
  const headers: Record<string, string> = { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }
  const method = client.tokenEndpointAuthMethod ?? (client.clientSecret ? 'client_secret_post' : 'none')
  if (method === 'client_secret_basic' && client.clientSecret) headers.authorization = `Basic ${Buffer.from(`${client.clientId}:${client.clientSecret}`).toString('base64')}`
  else {
    body.set('client_id', client.clientId)
    if (method === 'client_secret_post' && client.clientSecret) body.set('client_secret', client.clientSecret)
  }
  if (oauth.resource) body.set('resource', oauth.resource)
  let response: Response
  try {
    response = await fetchFn(oauth.tokenUrl, { method: 'POST', headers, body, signal: requestSignal(signal), redirect: 'error' })
  } catch (error: unknown) {
    throw requestFailed(signal, error)
  }
  ensureNotAborted(signal)
  const raw: unknown = await readJsonBody(response, signal)
  ensureNotAborted(signal)
  if (!response.ok || !raw || typeof raw !== 'object' || typeof (raw as Record<string, unknown>).access_token !== 'string') throw oauthFailure(`OAuth token 请求失败（HTTP ${response.status}）`)
  const data = raw as Record<string, unknown>
  return {
    accessToken: data.access_token as string,
    ...(typeof data.refresh_token === 'string' ? { refreshToken: data.refresh_token } : {}),
    ...(typeof data.expires_in === 'number' && Number.isFinite(data.expires_in) ? { expiresAt: Date.now() + data.expires_in * 1000 } : {}),
    ...(typeof data.token_type === 'string' ? { tokenType: data.token_type } : {}),
    ...(typeof data.scope === 'string' ? { scope: data.scope } : {}),
  }
}

const registerClient = async (oauth: McpOAuthConfig, redirectUri: string, fetchFn: FetchLike, signal?: AbortSignal): Promise<McpOAuthClient> => {
  ensureNotAborted(signal)
  if (!oauth.registrationUrl) throw oauthFailure('DCR OAuth 缺少 registrationUrl')
  const metadata = {
    client_name: 'Twilight Harness',
    redirect_uris: [redirectUri],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  }
  let response: Response
  try {
    response = await fetchFn(oauth.registrationUrl, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify(metadata),
      signal: requestSignal(signal),
      redirect: 'error',
    })
  } catch (error: unknown) {
    throw requestFailed(signal, error)
  }
  ensureNotAborted(signal)
  const raw: unknown = await readJsonBody(response, signal)
  ensureNotAborted(signal)
  if (!response.ok || !raw || typeof raw !== 'object' || typeof (raw as Record<string, unknown>).client_id !== 'string') throw oauthFailure(`OAuth 动态客户端注册失败（HTTP ${response.status}）`)
  const data = raw as Record<string, unknown>
  const method = data.token_endpoint_auth_method
  return {
    clientId: data.client_id as string,
    ...(typeof data.client_secret === 'string' ? { clientSecret: data.client_secret } : {}),
    ...(method === 'none' || method === 'client_secret_basic' || method === 'client_secret_post' ? { tokenEndpointAuthMethod: method } : {}),
  }
}

const loopbackHost = (hostname: string): boolean => ['127.0.0.1', 'localhost', '[::1]'].includes(hostname)

const validatedEndpointUrl = (value: unknown, label: string): string => {
  if (typeof value !== 'string' || !value || value.length > 2048) throw oauthFailure(`${label} 无效`)
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw oauthFailure(`${label} 无效`)
  }
  const loopback = parsed.protocol === 'http:' && loopbackHost(parsed.hostname)
  if ((parsed.protocol !== 'https:' && !loopback) || parsed.username || parsed.password || parsed.hash) throw oauthFailure(`${label} 必须使用 HTTPS 或 loopback HTTP`)
  return parsed.toString()
}

const fetchJsonDocument = async (
  fetchFn: FetchLike,
  url: string,
  signal: AbortSignal | undefined,
  maxBytes: number,
): Promise<{ status: number; ok: boolean; data: Record<string, unknown> | null }> => {
  ensureNotAborted(signal)
  const combined = signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000)
  let response: Response
  try {
    response = await fetchFn(url, { method: 'GET', headers: { accept: 'application/json' }, signal: combined, redirect: 'error' })
  } catch (error: unknown) {
    throw requestFailed(signal, error)
  }
  if (!response.ok) return { status: response.status, ok: false, data: null }
  const declared = Number(response.headers.get('content-length') ?? '')
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch((): void => {})
    throw oauthFailure('OAuth 元数据文档超过大小上限')
  }
  let text: string
  try {
    ensureNotAborted(signal)
    if (response.body) {
      const reader = response.body.getReader()
      const chunks: Uint8Array[] = []
      let total = 0
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          if (!value) continue
          total += value.byteLength
          if (total > maxBytes) {
            await reader.cancel().catch((): void => {})
            throw oauthFailure('OAuth 元数据文档超过大小上限')
          }
          chunks.push(value)
        }
      } finally {
        reader.releaseLock()
      }
      text = Buffer.concat(chunks).toString('utf8')
    } else {
      text = await response.text()
      if (Buffer.byteLength(text) > maxBytes) throw oauthFailure('OAuth 元数据文档超过大小上限')
    }
    ensureNotAborted(signal)
  } catch (error: unknown) {
    if (error instanceof LocalOperationError) throw error
    if (signal?.aborted) throw new OperationCancelledError()
    throw oauthFailure('OAuth 元数据文档读取失败。', error)
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw oauthFailure('OAuth 元数据文档不是有效 JSON')
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw oauthFailure('OAuth 元数据文档必须是 JSON 对象')
  return { status: response.status, ok: true, data: raw as Record<string, unknown> }
}

const loopbackRedirectMatches = (registered: string, requested: string): boolean => {
  let left: URL
  let right: URL
  try {
    left = new URL(registered)
    right = new URL(requested)
  } catch {
    return false
  }
  if (left.href === right.href) return true
  return (
    left.protocol === 'http:' &&
    right.protocol === 'http:' &&
    loopbackHost(left.hostname) &&
    loopbackHost(right.hostname) &&
    left.pathname === right.pathname &&
    left.search === right.search &&
    left.hash === right.hash
  )
}

const cimdClientMetadata = async (
  oauth: McpOAuthConfig,
  fetchFn: FetchLike,
  signal: AbortSignal | undefined,
  redirectUri: string | undefined,
): Promise<{ client: McpOAuthConfig['client']; redirectUris: string[] }> => {
  const clientId = oauth.client.clientId
  if (!clientId) throw oauthFailure('CIMD OAuth 缺少 clientId 元数据 URL')
  const metadataUrl = validatedEndpointUrl(clientId, 'CIMD clientId URL')
  let document: { ok: boolean; status: number; data: Record<string, unknown> | null }
  try {
    document = await fetchJsonDocument(fetchFn, metadataUrl, signal, 65536)
  } catch (error: unknown) {
    if (error instanceof LocalOperationError) throw error
    if (signal?.aborted) throw new OperationCancelledError()
    throw oauthFailure('CIMD 客户端元数据加载失败：OAuth 请求失败，请检查网络与端点后重试。', error)
  }
  if (!document.ok || !document.data) throw oauthFailure(`CIMD 客户端元数据加载失败（HTTP ${document.status}）`)
  const meta = document.data
  if (meta.client_id !== clientId) throw oauthFailure('CIMD 客户端元数据的 client_id 与 clientId 不一致')
  const redirects = meta.redirect_uris
  if (!Array.isArray(redirects) || !redirects.length || redirects.some((value) => typeof value !== 'string' || value.length > 2048)) throw oauthFailure('CIMD 客户端元数据缺少有效 redirect_uris')
  if (redirectUri && !redirects.some((value) => typeof value === 'string' && loopbackRedirectMatches(value, redirectUri)))
    throw oauthFailure('CIMD 客户端元数据的 redirect_uris 不允许当前 loopback 回调')
  const method = meta.token_endpoint_auth_method
  if (method !== undefined && method !== 'none' && method !== 'client_secret_basic' && method !== 'client_secret_post') throw oauthFailure('CIMD 客户端元数据的 token_endpoint_auth_method 无效')
  return {
    client: {
      mode: 'cimd',
      clientId,
      ...((oauth.client.tokenEndpointAuthMethod ?? method)
        ? { tokenEndpointAuthMethod: oauth.client.tokenEndpointAuthMethod ?? (method as 'none' | 'client_secret_basic' | 'client_secret_post') }
        : {}),
    },
    redirectUris: redirects as string[],
  }
}

const discoverOAuthMetadata = async (oauth: McpOAuthConfig, resourceUrl: string | undefined, fetchFn: FetchLike, signal: AbortSignal | undefined): Promise<Record<string, unknown>> => {
  const resource = oauth.resource ?? resourceUrl
  if (!resource) throw oauthFailure('OAuth 自动 discovery 需要 resource 或 MCP server URL')
  const resourceEndpoint = validatedEndpointUrl(resource, 'OAuth resource URL')
  const parsedResource = new URL(resourceEndpoint)
  const origin = parsedResource.origin
  const suffix = parsedResource.pathname && parsedResource.pathname !== '/' ? parsedResource.pathname.replace(/\/+$/, '') : ''
  const resourceMetadataUrls = [`${origin}/.well-known/oauth-protected-resource${suffix}`, `${origin}/.well-known/oauth-protected-resource`]
  const authorizationServers: string[] = []
  for (const url of resourceMetadataUrls) {
    try {
      const document = await fetchJsonDocument(fetchFn, url, signal, 131072)
      if (!document.ok || !document.data) continue
      const servers = document.data.authorization_servers
      if (Array.isArray(servers) && servers.length) {
        for (const server of servers.slice(0, 4)) if (typeof server === 'string' && server.length <= 2048) authorizationServers.push(validatedEndpointUrl(server, 'OAuth authorization server URL'))
        break
      }
    } catch (error: unknown) {
      if (signal?.aborted) throw error
    }
  }
  if (!authorizationServers.length) authorizationServers.push(origin)
  const metadataUrls: string[] = []
  for (const issuer of authorizationServers.slice(0, 4)) {
    const parsed = new URL(issuer)
    const base = parsed.origin
    const path = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname.replace(/\/+$/, '') : ''
    if (path) {
      metadataUrls.push(`${base}/.well-known/oauth-authorization-server${path}`, `${base}${path}/.well-known/openid-configuration`)
    }
    metadataUrls.push(`${base}/.well-known/oauth-authorization-server`, `${base}/.well-known/openid-configuration`)
  }
  for (const url of [...new Set(metadataUrls)]) {
    try {
      const document = await fetchJsonDocument(fetchFn, url, signal, 131072)
      if (!document.ok || !document.data) continue
      if (typeof document.data.authorization_endpoint !== 'string' || typeof document.data.token_endpoint !== 'string') continue
      return document.data
    } catch (error: unknown) {
      if (signal?.aborted) throw error
    }
  }
  throw oauthFailure('OAuth 自动 discovery 失败：未找到有效的授权服务器元数据')
}

export interface ResolveMcpOAuthOptions {
  resourceUrl?: string
  fetchFn?: FetchLike
  signal?: AbortSignal
  redirectUri?: string
}

/** Resolve explicit endpoints, auto-discover missing endpoints, and process CIMD client metadata documents. */
export const resolveMcpOAuthConfig = async (oauth: McpOAuthConfig, options: ResolveMcpOAuthOptions = {}): Promise<ResolvedMcpOAuthConfig> => {
  const fetchFn = options.fetchFn ?? fetch
  ensureNotAborted(options.signal)
  let metadata: Record<string, unknown> | undefined
  if (!oauth.authorizationUrl || !oauth.tokenUrl) metadata = await discoverOAuthMetadata(oauth, options.resourceUrl, fetchFn, options.signal)
  const authorizationUrl = oauth.authorizationUrl
    ? validatedEndpointUrl(oauth.authorizationUrl, 'OAuth authorizationUrl')
    : validatedEndpointUrl(metadata?.authorization_endpoint, 'OAuth discovered authorization_endpoint')
  const tokenUrl = oauth.tokenUrl ? validatedEndpointUrl(oauth.tokenUrl, 'OAuth tokenUrl') : validatedEndpointUrl(metadata?.token_endpoint, 'OAuth discovered token_endpoint')
  const discoveredRegistration = metadata?.registration_endpoint === undefined ? undefined : validatedEndpointUrl(metadata.registration_endpoint, 'OAuth discovered registration_endpoint')
  const registrationUrl = oauth.registrationUrl ? validatedEndpointUrl(oauth.registrationUrl, 'OAuth registrationUrl') : discoveredRegistration
  if (oauth.client.mode === 'dcr' && !registrationUrl) throw oauthFailure('DCR OAuth 缺少 registrationUrl 且未发现 registration_endpoint')
  const cimd = oauth.client.mode === 'cimd' ? await cimdClientMetadata(oauth, fetchFn, options.signal, options.redirectUri) : undefined
  const effectiveResource = oauth.resource ?? options.resourceUrl
  return {
    ...oauth,
    // Only report discovery when metadata was actually used; explicit endpoints must not imply discovery in confirmations.
    discovery: metadata !== undefined,
    authorizationUrl,
    tokenUrl,
    ...(registrationUrl ? { registrationUrl } : {}),
    ...(effectiveResource ? { resource: validatedEndpointUrl(effectiveResource, 'OAuth resource URL') } : {}),
    client: cimd?.client ?? oauth.client,
    ...(cimd?.redirectUris ? { cimdRedirectUris: cimd.redirectUris } : {}),
  }
}

const validateResolvedOAuth = (config: ResolvedMcpOAuthConfig): ResolvedMcpOAuthConfig => ({
  ...config,
  authorizationUrl: validatedEndpointUrl(config.authorizationUrl, 'OAuth authorizationUrl'),
  tokenUrl: validatedEndpointUrl(config.tokenUrl, 'OAuth tokenUrl'),
  ...(config.registrationUrl ? { registrationUrl: validatedEndpointUrl(config.registrationUrl, 'OAuth registrationUrl') } : {}),
  ...(config.resource ? { resource: validatedEndpointUrl(config.resource, 'OAuth resource URL') } : {}),
})

const pinnedOAuthConfig = (oauth: McpOAuthConfig, endpoints: McpOAuthEndpoints | undefined): ResolvedMcpOAuthConfig | undefined => {
  if (!endpoints?.authorizationUrl || !endpoints.tokenUrl) return undefined
  const mode = endpoints.clientMode ?? oauth.client.mode
  const clientId = endpoints.clientId ?? oauth.client.clientId
  return validateResolvedOAuth({
    ...oauth,
    authorizationUrl: endpoints.authorizationUrl,
    tokenUrl: endpoints.tokenUrl,
    ...(endpoints.registrationUrl ? { registrationUrl: endpoints.registrationUrl } : {}),
    ...(endpoints.resource ? { resource: endpoints.resource } : {}),
    ...(endpoints.discovery ? { discovery: true } : {}),
    client: { ...oauth.client, mode, ...(clientId ? { clientId } : {}) },
    ...(endpoints.cimdRedirectUris?.length ? { cimdRedirectUris: endpoints.cimdRedirectUris } : {}),
  })
}

const endpointsForResolved = (resolved: ResolvedMcpOAuthConfig): McpOAuthEndpoints => ({
  authorizationUrl: resolved.authorizationUrl,
  tokenUrl: resolved.tokenUrl,
  ...(resolved.registrationUrl ? { registrationUrl: resolved.registrationUrl } : {}),
  ...(resolved.resource ? { resource: resolved.resource } : {}),
  ...(resolved.discovery ? { discovery: true } : {}),
  clientMode: resolved.client.mode,
  ...(resolved.client.mode !== 'dcr' && resolved.client.clientId ? { clientId: resolved.client.clientId } : {}),
  ...(resolved.cimdRedirectUris ? { cimdRedirectUris: resolved.cimdRedirectUris } : {}),
})

const refreshOAuth = async (store: OAuthStore, serverName: string, oauth: ResolvedMcpOAuthConfig, fetchFn: FetchLike, binding?: string, expectedEpoch?: number): Promise<McpOAuthTokens> => {
  const state = await store.readOAuth(serverName, binding)
  const client = clientFor(oauth, state)
  if (!state?.tokens?.refreshToken || !client) throw oauthFailure('OAuth 授权已过期且没有可用的 refresh token，请重新授权。')
  const tokens = await tokenRequest(oauth, { grant_type: 'refresh_token', refresh_token: state.tokens.refreshToken }, client, fetchFn)
  await store.writeOAuth(serverName, { ...state, tokens: { ...tokens, ...(tokens.refreshToken ? {} : { refreshToken: state.tokens.refreshToken }) } }, 'protected', {
    ...(binding ? { binding } : {}),
    ...(expectedEpoch !== undefined ? { expectedEpoch } : {}),
    expectedTokens: { accessToken: state.tokens.accessToken ?? null, refreshToken: state.tokens.refreshToken },
  })
  return tokens
}

const refreshFlights = new WeakMap<OAuthStore, Map<string, Promise<McpOAuthTokens>>>()

/** Share one in-flight refresh per OAuth store, server and identity; rejected flights are removed so later calls retry. */
const refreshOAuthSingleFlight = (store: OAuthStore, key: string, task: () => Promise<McpOAuthTokens>): Promise<McpOAuthTokens> => {
  const flights = refreshFlights.get(store) ?? new Map<string, Promise<McpOAuthTokens>>()
  if (!refreshFlights.has(store)) refreshFlights.set(store, flights)
  const existing = flights.get(key)
  if (existing) return existing
  const flight = task().finally(() => {
    if (flights.get(key) === flight) flights.delete(key)
  })
  flights.set(key, flight)
  return flight
}

/** AuthProvider consumed by StreamableHTTPClientTransport; refreshes on 401 and surfaces "authorize first" errors. */
export const createMcpOAuthProvider = (store: OAuthStore, serverName: string, oauth: McpOAuthConfig, fetchFn: FetchLike = fetch, binding?: string) => {
  const flightKey = JSON.stringify([serverName, binding ?? null, oauth.authorizationUrl ?? null, oauth.tokenUrl ?? null, oauth.resource ?? null, oauth.client.mode, oauth.client.clientId ?? null])
  const refreshInFlight = (): Promise<McpOAuthTokens> =>
    refreshOAuthSingleFlight(store, flightKey, async (): Promise<McpOAuthTokens> => {
      const expectedEpoch = store.oauthEpoch?.(serverName) ?? 0
      const state = await store.readOAuth(serverName, binding)
      if (!state) throw oauthFailure('OAuth 授权不存在，请重新授权。')
      const resolved = pinnedOAuthConfig(oauth, state.endpoints)
      if (!resolved) throw oauthFailure('OAuth 授权缺少端点信息，请重新授权。')
      return await refreshOAuth(store, serverName, resolved, fetchFn, binding, expectedEpoch)
    })
  return {
    token: async (): Promise<string | undefined> => {
      const state = await store.readOAuth(serverName, binding)
      if (!state?.tokens?.accessToken) return undefined
      if (state.tokens.expiresAt !== undefined && state.tokens.expiresAt <= Date.now() + 30_000) {
        try {
          const tokens = await refreshInFlight()
          return tokens.accessToken
        } catch {
          return state.tokens.accessToken
        }
      }
      return state.tokens.accessToken
    },
    onUnauthorized: async (): Promise<void> => {
      await refreshInFlight()
    },
  }
}

export interface RunOAuthOptions {
  serverName: string
  oauth: McpOAuthConfig
  store: OAuthStore
  openExternal: (url: string) => Promise<void>
  signal?: AbortSignal
  clientSecret?: string
  resourceUrl?: string
  resolvedOAuth?: ResolvedMcpOAuthConfig
  fetchFn?: FetchLike
  timeoutMs?: number
  /** Manual servers bind stored OAuth state to their serverName + URL + OAuth config identity. */
  binding?: string
  /** Recheck Profile scope/generation and saved server identity around writes and token exchange. */
  validate?: () => Promise<void>
}

/** Run interactive authorization-code + PKCE with a 127.0.0.1 loopback callback and persist tokens. */
export const runOAuthAuthorization = async (options: RunOAuthOptions): Promise<void> => {
  const { serverName, oauth, store, openExternal, signal, clientSecret, fetchFn = fetch, binding, validate } = options
  const timeoutMs = options.timeoutMs ?? 300_000
  ensureNotAborted(signal)
  const expectedEpoch = store.oauthEpoch?.(serverName) ?? 0
  const state = randomUUID()
  const verifier = base64url(randomBytes(48))
  const challenge = base64url(createHash('sha256').update(verifier).digest())
  const server = createServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address() as AddressInfo
  const redirectUri = `http://127.0.0.1:${address.port}/callback`
  const close = async (): Promise<void> => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  let callbackResolve: (params: URLSearchParams) => void = () => {}
  let callbackReject: (error: Error) => void = () => {}
  const callback = new Promise<URLSearchParams>((resolve, reject) => {
    callbackResolve = resolve
    callbackReject = reject
  })
  // Abort can reject the callback before the browser wait is reached (for example during DCR registration).
  void callback.catch((): void => {})
  server.on('request', (request, response) => {
    try {
      const url = new URL(request.url ?? '/', redirectUri)
      if (url.pathname !== '/callback') {
        response.writeHead(404).end()
        return
      }
      if (url.searchParams.get('state') !== state) {
        response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }).end('OAuth state mismatch')
        callbackReject(oauthFailure('OAuth state 校验失败'))
        return
      }
      if (url.searchParams.get('error')) {
        response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }).end('OAuth authorization failed')
        callbackReject(oauthCallbackError(url.searchParams.get('error')))
        return
      }
      response
        .writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', connection: 'close' })
        .end('<!doctype html><meta charset="utf-8"><title>Twilight OAuth</title><p>授权已返回 Twilight，可以关闭此窗口。</p>')
      callbackResolve(url.searchParams)
    } catch {
      callbackReject(oauthFailure('OAuth 回调无效'))
    }
  })
  const abort = (): void => {
    callbackReject(oauthFailure('OAuth 授权已取消'))
  }
  signal?.addEventListener('abort', abort, { once: true })
  const timer = setTimeout((): void => callbackReject(oauthFailure('OAuth 授权超时，请重新尝试')), timeoutMs)
  timer.unref()
  const check = async (): Promise<void> => {
    ensureNotAborted(signal)
    await validate?.()
    ensureNotAborted(signal)
  }
  const readState = (): Promise<McpOAuthState | null> => store.readOAuth(serverName, binding)
  try {
    await check()
    let resolvedOAuth: ResolvedMcpOAuthConfig
    if (options.resolvedOAuth) {
      resolvedOAuth = validateResolvedOAuth({
        ...options.resolvedOAuth,
        ...(options.resolvedOAuth.resource ? { resource: validatedEndpointUrl(options.resolvedOAuth.resource, 'OAuth resource URL') } : {}),
      })
      if (resolvedOAuth.client.mode === 'cimd') {
        const redirects = resolvedOAuth.cimdRedirectUris
        if (!redirects?.length) throw oauthFailure('CIMD 客户端元数据缺少有效 redirect_uris')
        if (!redirects.some((value) => loopbackRedirectMatches(value, redirectUri))) throw oauthFailure('CIMD 客户端元数据的 redirect_uris 不允许当前 loopback 回调')
      }
    } else {
      resolvedOAuth = await resolveMcpOAuthConfig(oauth, { fetchFn, ...(signal ? { signal } : {}), redirectUri, ...(options.resourceUrl ? { resourceUrl: options.resourceUrl } : {}) })
    }
    await check()
    const stored = await readState()
    let client = clientFor(resolvedOAuth, stored)
    if (resolvedOAuth.client.mode === 'dcr') {
      // Each authorization uses a fresh loopback port, so register a client for this attempt only;
      // keep it local until token exchange succeeds so failed or cancelled attempts preserve the old authorization.
      await check()
      client = await registerClient(resolvedOAuth, redirectUri, fetchFn, signal)
      await check()
    }
    if (!client) throw oauthFailure('OAuth 客户端缺失，请检查 OAuth 授权配置')
    if (clientSecret) client = { ...client, clientSecret }
    const authorization = new URL(resolvedOAuth.authorizationUrl)
    authorization.searchParams.set('response_type', 'code')
    authorization.searchParams.set('client_id', client.clientId)
    authorization.searchParams.set('redirect_uri', redirectUri)
    authorization.searchParams.set('state', state)
    authorization.searchParams.set('code_challenge', challenge)
    authorization.searchParams.set('code_challenge_method', 'S256')
    const scope = scopes(resolvedOAuth)
    if (scope) authorization.searchParams.set('scope', scope)
    if (resolvedOAuth.resource) authorization.searchParams.set('resource', resolvedOAuth.resource)
    await check()
    try {
      await openExternal(authorization.toString())
    } catch (error: unknown) {
      if (signal?.aborted) throw new OperationCancelledError()
      throw oauthFailure('OAuth 授权页面打开失败，请检查系统浏览器设置。', error)
    }
    await check()
    const params = await Promise.race([
      callback,
      new Promise<never>((_, reject) => {
        if (signal) signal.addEventListener('abort', () => reject(new OperationCancelledError()), { once: true })
      }),
    ])
    await check()
    const code = params.get('code')
    if (!code) throw oauthFailure('OAuth 回调缺少授权码')
    const tokens = await tokenRequest(resolvedOAuth, { grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier }, client, fetchFn, signal)
    await check()
    const latest = await readState()
    const endpoints: McpOAuthEndpoints = endpointsForResolved(resolvedOAuth)
    await store.writeOAuth(serverName, { ...(latest ?? {}), client, endpoints, tokens }, 'protected', { ...(binding ? { binding } : {}), ...(signal ? { signal } : {}), expectedEpoch })
    await validate?.()
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
    await close().catch((): void => {})
  }
}

/** Clear stored OAuth tokens/client metadata for one server. */
export const clearOAuthAuthorization = (store: OAuthStore, serverName: string, options: { binding?: string; signal?: AbortSignal } = {}): Promise<void> => {
  ensureNotAborted(options.signal)
  return store.writeOAuth(serverName, null, 'protected', {
    ...(options.binding ? { binding: options.binding } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  })
}
