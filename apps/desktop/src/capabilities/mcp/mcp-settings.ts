import { Type } from 'typebox'
import { createHash } from 'node:crypto'
import { lstatSync, realpathSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { mcpLimits, type ManualMcpOAuthConfig, type McpServer, type McpSettings, type McpInput, ManualMcpServerSchema, McpServerSchema, McpSecretRefSchema } from '@workspace/shared/capabilities'
import { canonicalJson, createSerialQueue, parseDto } from '@workspace/shared/common'
import { createCredentials, type SecretCrypto } from '../../storage/credential-storage.ts'
import { openDurableStore, type DurableStore } from '../../storage/durable-store.ts'
import { unsafeControlCode } from '../../kernel/policy/shared.ts'
import { LocalOperationError, OperationCancelledError, RevisionConflict } from '../../storage/local-error.ts'

const unsafeControlChar = (value: string): boolean => [...value].some((char) => unsafeControlCode(char.codePointAt(0)!))

const canonicalMcpCwd = (cwd: string): string => {
  if (unsafeControlChar(cwd)) throw new LocalOperationError('MCP 工作目录不得包含控制字符。')
  if (!isAbsolute(cwd)) throw new LocalOperationError('MCP 工作目录必须是绝对路径。')
  let root: string
  try {
    root = realpathSync.native(cwd)
  } catch {
    throw new LocalOperationError('MCP 工作目录不存在或不可访问。')
  }
  if (!lstatSync(root).isDirectory()) throw new LocalOperationError('MCP 工作目录必须是目录。')
  return root
}

export const normalizeMcpServers = (servers: readonly McpServer[]): McpServer[] =>
  servers.map((server): McpServer => {
    if (server.transport !== 'stdio' || !server.cwd) return server
    if (server.enabled) return { ...server, cwd: canonicalMcpCwd(server.cwd) }
    if (unsafeControlChar(server.cwd)) throw new LocalOperationError('MCP 工作目录不得包含控制字符。')
    if (!isAbsolute(server.cwd)) throw new LocalOperationError('MCP 工作目录必须是绝对路径。')
    return server
  })

const StateSchema = Type.Object(
  {
    revision: Type.Integer({ minimum: 0 }),
    configRevision: Type.Integer({ minimum: 0 }),
    servers: Type.Array(ManualMcpServerSchema, { maxItems: mcpLimits.manualServers }),
    pluginServers: Type.Optional(Type.Array(McpServerSchema, { maxItems: mcpLimits.pluginServers, uniqueItems: false })),
    encrypted: Type.Record(McpSecretRefSchema, Type.String({ maxLength: 65536 }), { maxProperties: mcpLimits.secretRefs }),
  },
  { additionalProperties: false },
)
interface McpSettingsState {
  revision: number
  configRevision: number
  servers: McpServer[]
  pluginServers?: McpServer[]
  encrypted: Record<string, string>
}
export interface McpOAuthTokens {
  accessToken: string
  refreshToken?: string
  expiresAt?: number
  tokenType?: string
  scope?: string
}
export interface McpOAuthClient {
  clientId: string
  clientSecret?: string
  tokenEndpointAuthMethod?: 'none' | 'client_secret_basic' | 'client_secret_post'
}
export interface McpOAuthEndpoints {
  authorizationUrl: string
  tokenUrl: string
  registrationUrl?: string
  resource?: string
  discovery?: boolean
  clientMode?: 'provided' | 'dcr' | 'cimd'
  clientId?: string
  cimdRedirectUris?: string[]
}
export interface McpOAuthState {
  tokens?: McpOAuthTokens
  client?: McpOAuthClient
  endpoints?: McpOAuthEndpoints
}
export interface McpOAuthWriteOptions {
  binding?: string
  signal?: AbortSignal
  /** Fail unless the server's OAuth generation is still this value (prevents stale authorize/refresh writes after clear or reauthorization). */
  expectedEpoch?: number
  /** Fail unless the stored tokens still match this source token pair (prevents stale refresh from overwriting newer tokens). */
  expectedTokens?: { accessToken?: string | null; refreshToken?: string | null }
}
export interface McpSettingsStore {
  view: () => Omit<McpSettings, 'connections'>
  pluginServers: () => McpServer[]
  readOAuth: (serverName: string, binding?: string) => Promise<McpOAuthState | null>
  writeOAuth: (serverName: string, state: McpOAuthState | null, persistence?: 'protected' | 'memory', options?: McpOAuthWriteOptions) => Promise<void>
  /** Monotonic per-server OAuth generation; clear/authorization writes advance it so stale background refreshes cannot resurrect tokens. */
  oauthEpoch?: (serverName: string) => number
  replacePluginServers: (servers: McpServer[], secrets?: Record<string, string | null>, persistence?: 'protected' | 'memory', retainedSecrets?: readonly string[]) => Promise<void>
  resolve: (server: McpServer) => Promise<Record<string, string>>
  /** Main-only preview for trusted confirmation prompts; never returned over IPC. */
  previewSecrets: (refs: string[]) => Promise<Record<string, string>>
  save: (input: McpInput<'saveMcpSettings'>) => Promise<void>
  drain: () => Promise<void>
  recover: () => Promise<void>
  close: () => Promise<void>
}
interface McpSettingsContext {
  store: DurableStore<McpSettingsState>
  credentials: Awaited<ReturnType<typeof createCredentials>>
  memoryRefs: Set<string>
  oauthEpochs: Map<string, number>
  mutations: { run: <T>(operation: () => T | Promise<T>) => Promise<T>; drain: () => Promise<void> }
  isClosed: () => boolean
}

const oauthEpochOf = (context: McpSettingsContext, serverName: string): number => context.oauthEpochs.get(serverName) ?? 0
const bumpOAuthEpoch = (context: McpSettingsContext, serverName: string): void => {
  context.oauthEpochs.set(serverName, oauthEpochOf(context, serverName) + 1)
}

const mcpSettingsView = (context: McpSettingsContext): Omit<McpSettings, 'connections'> => {
  const saved = context.store.read()
  return {
    revision: saved.configRevision,
    servers: saved.servers,
    secretRefs: [...new Set([...Object.keys(saved.encrypted), ...context.memoryRefs])],
    protectedStorage: context.credentials.protectedStorage,
  }
}

const resolveMcpServerSecrets = async (context: McpSettingsContext, server: McpServer): Promise<Record<string, string>> => {
  if (context.isClosed()) throw new LocalOperationError('MCP 设置已关闭。')
  const state = context.store.read()
  const allServers = [...state.servers, ...(state.pluginServers ?? [])]
  if (canonicalJson(allServers.find((saved) => saved.serverName === server.serverName) ?? null) !== canonicalJson(server)) throw new LocalOperationError('MCP 配置已更新，请重试。')
  const isManual = state.servers.some((saved) => saved.serverName === server.serverName)
  const entries = await Promise.all(
    Object.entries(server.transport === 'stdio' ? server.env : server.headers).map(async ([key, binding]) => {
      if ('value' in binding) return [key, binding.value]
      if (isManual && reservedSecretRef(binding.secretRef)) throw new LocalOperationError('MCP 秘密引用使用了保留前缀，无法用于手动配置。')
      let value: string
      try {
        value = await context.credentials.read(binding.secretRef, Object.hasOwn(state.encrypted, binding.secretRef) ? (state.encrypted[binding.secretRef] ?? null) : null)
      } catch {
        throw new LocalOperationError('MCP 凭据无法解密，请在本机设置中重新保存。')
      }
      if (!value) throw new LocalOperationError('MCP 凭据引用不可用，请在本机设置中重新保存。')
      if (server.transport === 'streamable-http' && unsafeControlChar(value)) throw new LocalOperationError('MCP 请求头秘密值不得包含控制字符。')
      return [key, value]
    }),
  )
  if (context.isClosed() || context.store.revision() !== state.revision) throw new LocalOperationError('MCP 配置已更新或关闭，请重试。')
  return Object.fromEntries(entries)
}

const previewMcpSecrets = async (context: McpSettingsContext, refs: string[]): Promise<Record<string, string>> => {
  if (context.isClosed()) throw new LocalOperationError('MCP 设置已关闭。')
  const unique = [...new Set(refs)]
  // Reject reserved refs before reading anything so plugin/OAuth values are never returned or probed.
  if (unique.some(isReservedMcpSecretRef)) throw new LocalOperationError('MCP 秘密引用使用了保留前缀，无法预览。')
  const state = context.store.read()
  const values: [string, string][] = []
  for (const ref of unique) {
    try {
      const value = await context.credentials.read(ref, Object.hasOwn(state.encrypted, ref) ? (state.encrypted[ref] ?? null) : null)
      if (value) values.push([ref, value])
    } catch {
      /* Missing/unreadable secrets are shown as unresolved in the confirmation prompt. */
    }
  }
  if (context.isClosed()) throw new LocalOperationError('MCP 设置已关闭。')
  return Object.fromEntries(values)
}

const mcpOAuthLoopbackHost = (hostname: string): boolean => hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]'

const validateManualMcpOAuthUrl = (value: string, label: string): void => {
  if (unsafeControlChar(value)) throw new LocalOperationError(`MCP OAuth ${label}不得包含控制字符。`)
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new LocalOperationError(`MCP OAuth ${label}无效。`)
  }
  if ((parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && mcpOAuthLoopbackHost(parsed.hostname))) || parsed.username || parsed.password || parsed.hash)
    throw new LocalOperationError(`MCP OAuth ${label}必须使用 HTTPS 或 loopback HTTP。`)
}

const validateManualMcpOAuthConfig = (oauth: ManualMcpOAuthConfig): void => {
  if (oauth.authorizationUrl) validateManualMcpOAuthUrl(oauth.authorizationUrl, 'authorizationUrl ')
  if (oauth.tokenUrl) validateManualMcpOAuthUrl(oauth.tokenUrl, 'tokenUrl ')
  if (oauth.registrationUrl) validateManualMcpOAuthUrl(oauth.registrationUrl, 'registrationUrl ')
  if (oauth.resource) validateManualMcpOAuthUrl(oauth.resource, 'resource ')
  if (oauth.client.mode === 'provided' && !oauth.client.clientId) throw new LocalOperationError('MCP OAuth 预置客户端缺少 clientId。')
  if (oauth.client.mode === 'cimd') {
    if (!oauth.client.clientId) throw new LocalOperationError('MCP OAuth CIMD 缺少客户端元数据 URL。')
    validateManualMcpOAuthUrl(oauth.client.clientId, 'clientId 元数据 ')
  }
}

const validateMcpSaveInput = (input: McpInput<'saveMcpSettings'>, pluginServers: readonly McpServer[] = []): void => {
  validateManualMcpSecretRefs(input.servers, input.secrets)
  if (new Set(input.servers.map((server) => server.serverName)).size !== input.servers.length) throw new LocalOperationError('MCP serverName 必须唯一。')
  if (input.servers.length + pluginServers.length > mcpLimits.totalServers) throw new LocalOperationError(`MCP server 总数超过 ${mcpLimits.totalServers} 项上限。`)
  const pluginNames = new Set(pluginServers.map((server) => server.serverName))
  const conflicts = input.servers.map((server) => server.serverName).filter((name) => pluginNames.has(name))
  if (conflicts.length) throw new LocalOperationError(`MCP server 名称与插件 MCP server 冲突：${conflicts.join('、')}`)
  input.servers.forEach((server) => {
    if (unsafeControlChar(server.serverName)) throw new LocalOperationError('MCP serverName 不得包含控制字符。')
    if (server.transport === 'stdio') {
      if ([server.command, ...server.args, server.cwd ?? ''].some(unsafeControlChar)) throw new LocalOperationError('MCP 命令、参数与工作目录不得包含控制字符。')
      if (server.cwd && !isAbsolute(server.cwd)) throw new LocalOperationError('MCP 工作目录必须是绝对路径。')
    } else {
      if ('authScope' in server) throw new LocalOperationError('手动 MCP 不支持插件 authScope 归属字段。')
      if (unsafeControlChar(server.url)) throw new LocalOperationError('MCP URL 不得包含控制字符。')
      let url: URL
      try {
        url = new URL(server.url)
      } catch {
        throw new LocalOperationError('请输入有效的 MCP HTTP(S) URL。')
      }
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
        throw new LocalOperationError('MCP URL 不得包含凭据、查询参数或片段；凭据请使用秘密引用。')
      if (server.oauth) validateManualMcpOAuthConfig(server.oauth)
    }
    Object.entries(server.transport === 'stdio' ? server.env : server.headers).forEach(([key, value]) => {
      if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(key)) throw new LocalOperationError('MCP 环境变量或请求头名称无效。')
      if (/(?:token|secret|password|credential|api[_-]?key|authorization|cookie)/i.test(key) && 'value' in value) throw new LocalOperationError('MCP 凭据必须使用 secretRef，不能明文保存在配置中。')
      if ('value' in value && unsafeControlChar(value.value)) throw new LocalOperationError('MCP 配置值不得包含控制字符。')
    })
  })
}

const oauthRef = (serverName: string, kind: 'tok' | 'client'): string => `oauth_${kind}_${createHash('sha256').update(serverName).digest('hex').slice(0, 32)}`

/** Manual OAuth tokens are bound to serverName + URL + exact OAuth config; plugins use their own authScope path. */
export const manualMcpOAuthBinding = (server: McpServer): string | null => {
  if (server.transport !== 'streamable-http' || !server.oauth || 'authScope' in server) return null
  return createHash('sha256')
    .update(canonicalJson({ version: 1, serverName: server.serverName, transport: server.transport, url: server.url, oauth: server.oauth }))
    .digest('hex')
}

const currentManualOAuthBinding = (state: McpSettingsState, serverName: string): string | null => {
  const server = state.servers.find((row) => row.serverName === serverName)
  return server ? manualMcpOAuthBinding(server) : null
}

const oauthRefsFor = (serverName: string): readonly string[] => [oauthRef(serverName, 'tok'), oauthRef(serverName, 'client')]

const reservedSecretRef = (ref: string): boolean => ref.startsWith('plugin_') || ref.startsWith('oauth_tok_') || ref.startsWith('oauth_client_')
export const isReservedMcpSecretRef = (ref: string): boolean => reservedSecretRef(ref)

/** Manual saves must never read, overwrite, or delete plugin/OAuth-owned secret refs. */
export const validateManualMcpSecretRefs = (servers: readonly McpServer[], secrets: Readonly<Record<string, unknown>>): void => {
  for (const server of servers) {
    Object.values(server.transport === 'stdio' ? server.env : server.headers).forEach((binding) => {
      if ('secretRef' in binding && reservedSecretRef(binding.secretRef)) throw new LocalOperationError('MCP 秘密引用使用了保留前缀，请重新生成。')
    })
  }
  for (const ref of Object.keys(secrets)) {
    if (reservedSecretRef(ref)) throw new LocalOperationError('MCP 秘密引用使用了保留前缀，不能由手动保存修改。')
  }
}

const oauthEndpointIdentity = (server: McpServer): string | null =>
  server.transport === 'streamable-http' && server.oauth && !('authScope' in server) ? canonicalJson({ version: 1, transport: server.transport, url: server.url, oauth: server.oauth }) : null

const oauthRenamePairs = (previous: ReadonlyMap<string, McpServer>, next: ReadonlyMap<string, McpServer>): Map<string, string> => {
  const removed = [...previous.entries()].filter(([name, server]) => !next.has(name) && oauthEndpointIdentity(server))
  const added = [...next.entries()].filter(([name, server]) => !previous.has(name) && oauthEndpointIdentity(server))
  const pairs = new Map<string, string>()
  for (const [oldName, oldServer] of removed) {
    const identity = oauthEndpointIdentity(oldServer)
    const matchingOld = removed.filter(([, server]) => oauthEndpointIdentity(server) === identity)
    const matchingNew = added.filter(([, server]) => oauthEndpointIdentity(server) === identity)
    if (matchingOld.length === 1 && matchingNew.length === 1) pairs.set(oldName, matchingNew[0]![0])
  }
  return pairs
}

/** Mirrors the store's implicit cleanup set so guarded confirmation covers auto-removed secret refs. */
export const mcpAutoCleanedSecretRefs = (input: {
  previousServers: readonly McpServer[]
  nextServers: readonly McpServer[]
  pluginServers: readonly McpServer[]
  currentSecretRefs: readonly string[]
  secrets: Readonly<Record<string, string | null>>
}): string[] => {
  const previous = new Map(input.previousServers.map((server) => [server.serverName, server]))
  const next = new Map(input.nextServers.map((server) => [server.serverName, server]))
  const currentRefs = new Set(input.currentSecretRefs)
  const removed = new Set<string>()
  const renames = oauthRenamePairs(previous, next)
  const renamed = new Set([...renames.keys(), ...renames.values()])
  for (const name of new Set([...previous.keys(), ...next.keys()])) {
    const previousBinding = previous.get(name) ? manualMcpOAuthBinding(previous.get(name)!) : null
    const nextBinding = next.get(name) ? manualMcpOAuthBinding(next.get(name)!) : null
    if (renamed.has(name) || previousBinding !== nextBinding)
      oauthRefsFor(name)
        .filter((ref) => currentRefs.has(ref))
        .forEach((ref) => removed.add(ref))
  }
  const nextRefs = new Set([...serverSecretRefs(input.nextServers), ...serverSecretRefs(input.pluginServers)])
  const explicitRefs = new Set(Object.keys(input.secrets))
  for (const ref of currentRefs) {
    if (reservedSecretRef(ref) || nextRefs.has(ref) || explicitRefs.has(ref)) continue
    removed.add(ref)
  }
  return [...removed].sort()
}

const serverSecretRefs = (rows: readonly McpServer[]): Set<string> => {
  const refs = new Set<string>()
  rows.forEach((server) =>
    Object.values(server.transport === 'stdio' ? server.env : server.headers).forEach((binding) => {
      if ('secretRef' in binding) refs.add(binding.secretRef)
    }),
  )
  return refs
}

const readOAuthState = async (context: McpSettingsContext, serverName: string, expectedBinding?: string): Promise<McpOAuthState | null> => {
  if (context.isClosed()) throw new LocalOperationError('MCP 设置已关闭。')
  const epoch = oauthEpochOf(context, serverName)
  const state = context.store.read()
  const currentBinding = currentManualOAuthBinding(state, serverName)
  if (expectedBinding !== undefined && currentBinding !== expectedBinding) return null
  const requiredBinding = expectedBinding ?? currentBinding ?? undefined
  const read = async (kind: 'tok' | 'client'): Promise<unknown> => {
    const ref = oauthRef(serverName, kind)
    const encrypted = Object.hasOwn(state.encrypted, ref) ? (state.encrypted[ref] ?? null) : null
    if (!encrypted && !context.credentials.hasMemory(ref)) return undefined
    try {
      const raw = await context.credentials.read(ref, encrypted)
      return raw ? JSON.parse(raw) : undefined
    } catch {
      throw new LocalOperationError('OAuth 凭据无法解密，请重新授权。')
    }
  }
  const tokenRaw = await read('tok')
  const clientRaw = await read('client')
  if (context.isClosed()) throw new LocalOperationError('MCP 设置已关闭。')
  if (oauthEpochOf(context, serverName) !== epoch || currentManualOAuthBinding(context.store.read(), serverName) !== currentBinding) return null
  const tokenRecord = tokenRaw && typeof tokenRaw === 'object' && !Array.isArray(tokenRaw) ? (tokenRaw as Record<string, unknown>) : undefined
  const tokens = tokenRecord?.tokens as McpOAuthTokens | undefined
  const endpoints = tokenRecord?.endpoints as McpOAuthEndpoints | undefined
  if (requiredBinding !== undefined && tokenRaw !== undefined && tokenRecord?.binding !== requiredBinding) return null
  const clientRecord =
    clientRaw && typeof clientRaw === 'object' && !Array.isArray(clientRaw)
      ? 'client' in (clientRaw as Record<string, unknown>) && (clientRaw as Record<string, unknown>).client && typeof (clientRaw as Record<string, unknown>).client === 'object'
        ? ((clientRaw as Record<string, unknown>).client as McpOAuthClient)
        : (clientRaw as McpOAuthClient)
      : undefined
  const clientBinding =
    clientRaw && typeof clientRaw === 'object' && !Array.isArray(clientRaw) && 'client' in (clientRaw as Record<string, unknown>) ? (clientRaw as Record<string, unknown>).binding : undefined
  if (requiredBinding !== undefined && clientRecord !== undefined && clientBinding !== requiredBinding) return null
  if (tokens === undefined && clientRecord === undefined && endpoints === undefined) return null
  return {
    ...(tokens !== undefined ? { tokens } : {}),
    ...(clientRecord !== undefined ? { client: clientRecord } : {}),
    ...(endpoints !== undefined ? { endpoints } : {}),
  }
}

const writeOAuthState = async (
  context: McpSettingsContext,
  serverName: string,
  next: McpOAuthState | null,
  persistence: 'protected' | 'memory' = 'protected',
  options: McpOAuthWriteOptions = {},
): Promise<void> => {
  if (context.isClosed()) throw new LocalOperationError('MCP 设置已关闭。')
  if (options.signal?.aborted) throw new OperationCancelledError()
  if (options.expectedEpoch !== undefined && oauthEpochOf(context, serverName) !== options.expectedEpoch) throw new LocalOperationError('OAuth 授权状态已变化，请重新授权。')
  const state = context.store.read()
  const currentBinding = currentManualOAuthBinding(state, serverName)
  if (options.binding !== undefined && currentBinding !== options.binding) throw new LocalOperationError('MCP 配置已更新，请刷新后重新授权。')
  if (options.expectedTokens) {
    const current = await readOAuthState(context, serverName, options.binding)
    const currentAccess = current?.tokens?.accessToken ?? null
    const currentRefresh = current?.tokens?.refreshToken ?? null
    if (currentAccess !== (options.expectedTokens.accessToken ?? null) || currentRefresh !== (options.expectedTokens.refreshToken ?? null))
      throw new LocalOperationError('OAuth 授权状态已变化，请重新授权。')
  }
  const binding = options.binding ?? currentBinding ?? undefined
  const effective = persistence === 'protected' && context.credentials.protectedStorage ? 'protected' : 'memory'
  const encrypted = { ...state.encrypted }
  const memory = new Set(context.memoryRefs)
  const ops: { ref: string; value: string | null; effective: 'protected' | 'memory' }[] = []
  const tokenValue =
    next?.tokens !== undefined || next?.endpoints !== undefined
      ? { ...(binding ? { binding } : {}), ...(next.tokens ? { tokens: next.tokens } : {}), ...(next.endpoints ? { endpoints: next.endpoints } : {}) }
      : undefined
  const clientValue = next?.client ? { ...(binding ? { binding } : {}), client: next.client } : undefined
  for (const [kind, value] of [
    ['tok', tokenValue],
    ['client', clientValue],
  ] as const) {
    const ref = oauthRef(serverName, kind)
    if (value === undefined) {
      delete encrypted[ref]
      memory.delete(ref)
      ops.push({ ref, value: null, effective })
      continue
    }
    const encoded = JSON.stringify(value)
    if (effective === 'protected') encrypted[ref] = (await context.credentials.encode(encoded, 'protected'))!
    else delete encrypted[ref]
    if (effective === 'memory') memory.add(ref)
    else memory.delete(ref)
    ops.push({ ref, value: encoded, effective })
  }
  if (new Set([...Object.keys(encrypted), ...memory]).size > mcpLimits.secretRefs) throw new LocalOperationError(`MCP 秘密引用超出 ${mcpLimits.secretRefs} 项上限。`)
  await context.store.commit(
    state.revision,
    () => {
      if (context.isClosed()) throw new Error('MCP settings closed')
      if (options.signal?.aborted) throw new OperationCancelledError()
      if (options.expectedEpoch !== undefined && oauthEpochOf(context, serverName) !== options.expectedEpoch) throw new LocalOperationError('OAuth 授权状态已变化，请重新授权。')
      if (options.binding !== undefined && currentManualOAuthBinding(context.store.read(), serverName) !== options.binding) throw new LocalOperationError('MCP 配置已更新，请刷新后重新授权。')
    },
    (current) => ({ ...current, revision: current.revision + 1, encrypted, pluginServers: current.pluginServers ?? [] }),
  )
  bumpOAuthEpoch(context, serverName)
  for (const op of ops) {
    context.credentials.remove(op.ref)
    if (op.value !== null) context.credentials.remember(op.ref, op.value, op.effective)
  }
  context.memoryRefs.clear()
  memory.forEach((ref) => context.memoryRefs.add(ref))
}

const saveMcpSettings = async (context: McpSettingsContext, input: McpInput<'saveMcpSettings'>): Promise<void> => {
  if (context.isClosed()) throw new LocalOperationError('MCP 设置已关闭。')
  const state = context.store.read()
  validateMcpSaveInput(input, state.pluginServers ?? [])
  if (input.expectedRevision !== state.configRevision) throw new RevisionConflict()
  const invalidatedOAuth = new Set<string>()
  const servers = normalizeMcpServers(input.servers)
  const encrypted = { ...state.encrypted }
  const memory = new Set(context.memoryRefs)
  const persistence = input.persistence === 'protected' && context.credentials.protectedStorage ? 'protected' : 'memory'
  const ops = new Map<string, { value: string | null; effective: 'protected' | 'memory' }>()
  const removeRef = (ref: string): void => {
    delete encrypted[ref]
    memory.delete(ref)
    ops.set(ref, { value: null, effective: persistence })
  }
  const previousByName = new Map(state.servers.map((server) => [server.serverName, server]))
  const nextByName = new Map(servers.map((server) => [server.serverName, server]))
  const renames = oauthRenamePairs(previousByName, nextByName)
  const renamedOld = new Set(renames.keys())
  const renamedNew = new Set(renames.values())
  // Rename-only edits with the same endpoint/OAuth identity migrate credentials to the new serverName binding.
  for (const [oldName, newName] of renames) {
    invalidatedOAuth.add(oldName)
    invalidatedOAuth.add(newName)
    const newServer = nextByName.get(newName)!
    const newBinding = manualMcpOAuthBinding(newServer)!
    for (const kind of ['tok', 'client'] as const) {
      const oldRef = oauthRef(oldName, kind)
      const newRef = oauthRef(newName, kind)
      delete encrypted[newRef]
      memory.delete(newRef)
      const oldEncrypted = Object.hasOwn(state.encrypted, oldRef) ? (state.encrypted[oldRef] ?? null) : null
      const oldMemory = context.memoryRefs.has(oldRef)
      if (oldEncrypted !== null || oldMemory) {
        const failure = 'OAuth 凭据无法读取或解密，无法完成重命名；请先重新授权或恢复本机存储。'
        let parsed: unknown
        try {
          const raw = await context.credentials.read(oldRef, oldEncrypted)
          if (!raw) throw new Error('empty OAuth credential')
          parsed = JSON.parse(raw)
        } catch {
          throw new LocalOperationError(failure)
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new LocalOperationError(failure)
        const updated = JSON.stringify({ ...(parsed as Record<string, unknown>), binding: newBinding })
        const effective = oldMemory ? 'memory' : context.credentials.protectedStorage ? 'protected' : 'memory'
        if (effective === 'protected') encrypted[newRef] = (await context.credentials.encode(updated, 'protected'))!
        else memory.add(newRef)
        ops.set(newRef, { value: updated, effective })
      }
      delete encrypted[oldRef]
      memory.delete(oldRef)
      ops.set(oldRef, { value: null, effective: persistence })
    }
  }
  // Manual OAuth credentials are valid only for the exact saved serverName + URL + OAuth config identity.
  for (const name of new Set([...previousByName.keys(), ...nextByName.keys()])) {
    if (renamedOld.has(name) || renamedNew.has(name)) continue
    const previousBinding = previousByName.get(name) ? manualMcpOAuthBinding(previousByName.get(name)!) : null
    const nextBinding = nextByName.get(name) ? manualMcpOAuthBinding(nextByName.get(name)!) : null
    if (previousBinding !== nextBinding) {
      invalidatedOAuth.add(name)
      oauthRefsFor(name).forEach(removeRef)
    }
  }
  // Drop old manual secret refs no longer referenced by any manual or plugin server, while preserving
  // plugin-owned refs, OAuth refs (handled above), explicit input updates and shared references.
  const nextRefs = new Set([...serverSecretRefs(servers), ...serverSecretRefs(state.pluginServers ?? [])])
  const explicitRefs = new Set(Object.keys(input.secrets))
  for (const ref of new Set([...Object.keys(encrypted), ...memory])) {
    if (reservedSecretRef(ref) || nextRefs.has(ref) || explicitRefs.has(ref)) continue
    removeRef(ref)
  }
  await Promise.all(
    Object.entries(input.secrets).map(async ([ref, value]) => {
      if (value === null) {
        delete encrypted[ref]
        memory.delete(ref)
        ops.set(ref, { value: null, effective: persistence })
        return
      }
      if (persistence === 'protected') encrypted[ref] = (await context.credentials.encode(value, persistence))!
      else delete encrypted[ref]
      if (persistence === 'memory') memory.add(ref)
      else memory.delete(ref)
      ops.set(ref, { value, effective: persistence })
    }),
  )
  if (new Set([...Object.keys(encrypted), ...memory]).size > mcpLimits.secretRefs) throw new LocalOperationError(`MCP 秘密引用超出 ${mcpLimits.secretRefs} 项上限。`)
  await context.store.commit(
    state.revision,
    () => {
      if (context.isClosed()) throw new Error('MCP settings closed')
      if (context.store.read().configRevision !== input.expectedRevision) throw new RevisionConflict()
    },
    (current) => ({
      ...current,
      revision: current.revision + 1,
      configRevision: current.configRevision + 1,
      servers,
      pluginServers: current.pluginServers ?? [],
      encrypted,
    }),
  )
  invalidatedOAuth.forEach((name) => bumpOAuthEpoch(context, name))
  for (const [ref, op] of ops) {
    context.credentials.remove(ref)
    if (op.value !== null) context.credentials.remember(ref, op.value, op.effective)
  }
  context.memoryRefs.clear()
  memory.forEach((ref) => context.memoryRefs.add(ref))
}

/** Only secret references cross settings, process configuration and Renderer boundaries. */
export const validatePluginMcpServers = (servers: readonly McpServer[], manualServers: readonly McpServer[] = []): McpServer[] => {
  const unique = new Set(servers.map((server) => server.serverName))
  if (unique.size !== servers.length) throw new LocalOperationError('插件 MCP serverName 必须唯一。')
  if (servers.length > mcpLimits.pluginServers) throw new LocalOperationError(`插件 MCP server 数量超过 ${mcpLimits.pluginServers} 项上限。`)
  if (servers.length + manualServers.length > mcpLimits.totalServers) throw new LocalOperationError(`MCP server 总数超过 ${mcpLimits.totalServers} 项上限。`)
  const manualNames = new Set(manualServers.map((server) => server.serverName))
  const conflicts = servers.map((server) => server.serverName).filter((name) => manualNames.has(name))
  if (conflicts.length) throw new LocalOperationError(`插件 MCP server 名称与手动 MCP 冲突：${conflicts.join('、')}`)
  servers.forEach((server) => {
    if (unsafeControlChar(server.serverName)) throw new LocalOperationError('插件 MCP serverName 不得包含控制字符。')
    if (server.transport === 'stdio') {
      if (!server.command || [server.command, ...server.args, server.cwd ?? ''].some(unsafeControlChar)) throw new LocalOperationError('插件 MCP 命令、参数与工作目录不得包含控制字符。')
      if (server.cwd && !isAbsolute(server.cwd)) throw new LocalOperationError('插件 MCP 工作目录必须是绝对路径。')
    } else {
      if (unsafeControlChar(server.url)) throw new LocalOperationError('插件 MCP URL 不得包含控制字符。')
      let url: URL
      try {
        url = new URL(server.url)
      } catch {
        throw new LocalOperationError('插件 MCP URL 无效。')
      }
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new LocalOperationError('插件 MCP URL 不得包含凭据。')
    }
    Object.entries(server.transport === 'stdio' ? server.env : server.headers).forEach(([key, binding]) => {
      if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(key)) throw new LocalOperationError('插件 MCP 环境变量或请求头名称无效。')
      if ('secretRef' in binding && !binding.secretRef.startsWith('plugin_')) throw new LocalOperationError('插件 MCP 秘密引用必须使用 plugin_ 前缀。')
      if ('value' in binding && unsafeControlChar(binding.value)) throw new LocalOperationError('插件 MCP 配置值不得包含控制字符。')
    })
  })
  return normalizeMcpServers(servers)
}

const stripManualOAuthFields = (value: unknown): unknown => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  const state = value as Record<string, unknown>
  if (!Array.isArray(state.servers)) return value
  const servers = state.servers.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry
    const server = entry as Record<string, unknown>
    if (server.transport !== 'streamable-http' || !('authScope' in server)) return entry
    // Legacy manual state could carry plugin-owned authScope/oauth; manual OAuth now uses its own exact oauth field without authScope.
    const { authScope: _authScope, oauth: _oauth, ...rest } = server
    return rest
  })
  return { ...state, servers, configRevision: typeof state.configRevision === 'number' ? state.configRevision : state.revision }
}

export const openMcpSettings = async (directory: string, crypto: SecretCrypto, platform: string, freeze: () => void): Promise<McpSettingsStore> => {
  const credentials = await createCredentials(crypto, platform)
  const memoryRefs = new Set<string>()
  const oauthEpochs = new Map<string, number>()
  const mutations = createSerialQueue()
  const store = await openDurableStore<McpSettingsState>({
    directory,
    name: 'mcp-settings',
    limit: 1024 * 1024,
    initial: { revision: 0, configRevision: 0, servers: [], pluginServers: [], encrypted: {} },
    validate: (value) => parseDto(StateSchema, stripManualOAuthFields(value)),
    onWriteFailure: freeze,
  })
  let closed = false
  const context: McpSettingsContext = { store, credentials, memoryRefs, oauthEpochs, mutations, isClosed: () => closed }
  return {
    view: () => mcpSettingsView(context),
    pluginServers: () => structuredClone(store.read().pluginServers ?? []),
    readOAuth: (serverName, binding) => mutations.run(() => readOAuthState(context, serverName, binding)),
    writeOAuth: (serverName, state, persistence, options) => mutations.run(() => writeOAuthState(context, serverName, state, persistence, options)),
    oauthEpoch: (serverName) => oauthEpochOf(context, serverName),
    replacePluginServers: (servers, secrets = {}, persistence = 'protected', retainedSecrets = []) =>
      mutations.run(async () => {
        if (closed) throw new LocalOperationError('MCP 设置已关闭。')
        const state = store.read()
        const normalized = validatePluginMcpServers(servers, state.servers)
        const secretEntries = Object.entries(secrets)
        for (const [ref, value] of secretEntries) {
          if (!/^[A-Za-z][A-Za-z0-9_-]{0,79}$/.test(ref)) throw new LocalOperationError('MCP 秘密引用名称无效。')
          if (!ref.startsWith('plugin_')) throw new LocalOperationError('插件 MCP 秘密引用必须使用 plugin_ 前缀。')
          if (value !== null && (typeof value !== 'string' || value.length === 0 || value.length > 8192)) throw new LocalOperationError('MCP 秘密值无效。')
        }
        const encrypted = { ...state.encrypted }
        const memory = new Set(context.memoryRefs)
        const effective = persistence === 'protected' && context.credentials.protectedStorage ? 'protected' : 'memory'
        const credentialOps = new Map<string, { value: string | null; effective: 'protected' | 'memory' }>()
        for (const [ref, value] of secretEntries) {
          if (value === null) {
            delete encrypted[ref]
            memory.delete(ref)
            credentialOps.set(ref, { value: null, effective })
            continue
          }
          if (effective === 'protected') encrypted[ref] = (await context.credentials.encode(value, 'protected'))!
          else delete encrypted[ref]
          if (effective === 'memory') memory.add(ref)
          else memory.delete(ref)
          credentialOps.set(ref, { value, effective })
        }
        const nextPluginRefs = serverSecretRefs(normalized)
        const retained = new Set(retainedSecrets)
        // Plugin-owned refs are deterministic `plugin_` identifiers. Clean every such ref no longer
        // referenced by the next projection or retained disabled plugin declarations; manual/OAuth refs stay untouched.
        for (const ref of new Set([...Object.keys(encrypted), ...memory])) {
          if (!ref.startsWith('plugin_') || nextPluginRefs.has(ref) || retained.has(ref)) continue
          delete encrypted[ref]
          memory.delete(ref)
          credentialOps.set(ref, { value: null, effective })
        }
        if (new Set([...Object.keys(encrypted), ...memory]).size > mcpLimits.secretRefs) throw new LocalOperationError(`MCP 秘密引用超出 ${mcpLimits.secretRefs} 项上限。`)
        const serversChanged = canonicalJson(state.pluginServers ?? []) !== canonicalJson(normalized)
        const encryptedChanged = canonicalJson(state.encrypted) !== canonicalJson(encrypted)
        if (serversChanged || encryptedChanged) {
          await store.commit(
            state.revision,
            () => {
              if (closed) throw new Error('MCP settings closed')
            },
            (current) => ({ ...current, revision: current.revision + 1, pluginServers: normalized, encrypted }),
          )
        }
        // Side effects on the credential cache happen only after the durable commit succeeds.
        for (const [ref, op] of credentialOps) {
          context.credentials.remove(ref)
          if (op.value !== null) context.credentials.remember(ref, op.value, op.effective)
        }
        context.memoryRefs.clear()
        memory.forEach((ref) => context.memoryRefs.add(ref))
      }),
    resolve: (server) => resolveMcpServerSecrets(context, server),
    previewSecrets: (refs) => previewMcpSecrets(context, refs),
    save: (input) => mutations.run(() => saveMcpSettings(context, input)),
    drain: async () => {
      await mutations.drain()
      await store.drain()
    },
    recover: store.recover,
    close: async () => {
      closed = true
      await mutations.drain()
      credentials.close()
      memoryRefs.clear()
      await store.close()
    },
  }
}
