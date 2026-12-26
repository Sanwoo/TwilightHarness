import { Type } from 'typebox'
import { createHash } from 'node:crypto'
import { lstatSync, realpathSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { mcpLimits, type McpServer, type McpSettings, type McpInput, ManualMcpServerSchema, McpServerSchema, McpSecretRefSchema } from '@workspace/shared/capabilities'
import { canonicalJson, parseDto } from '@workspace/shared/common'
import { createCredentials, type SecretCrypto } from '../../storage/credential-storage.ts'
import { openDurableStore, type DurableStore } from '../../storage/durable-store.ts'
import { unsafeControlCode } from '../../kernel/policy/shared.ts'
import { LocalOperationError } from '../../storage/local-error.ts'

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
    servers: Type.Array(ManualMcpServerSchema, { maxItems: mcpLimits.manualServers }),
    pluginServers: Type.Optional(Type.Array(McpServerSchema, { maxItems: mcpLimits.pluginServers, uniqueItems: false })),
    encrypted: Type.Record(McpSecretRefSchema, Type.String({ maxLength: 65536 }), { maxProperties: mcpLimits.secretRefs }),
  },
  { additionalProperties: false },
)
interface McpSettingsState {
  revision: number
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
export interface McpSettingsStore {
  view: () => Omit<McpSettings, 'connections'>
  pluginServers: () => McpServer[]
  readOAuth: (serverName: string) => Promise<McpOAuthState | null>
  writeOAuth: (serverName: string, state: McpOAuthState | null, persistence?: 'protected' | 'memory') => Promise<void>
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
  isClosed: () => boolean
}

const mcpSettingsView = (context: McpSettingsContext): Omit<McpSettings, 'connections'> => {
  const saved = context.store.read()
  return {
    revision: saved.revision,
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
  const entries = await Promise.all(
    Object.entries(server.transport === 'stdio' ? server.env : server.headers).map(async ([key, binding]) => {
      if ('value' in binding) return [key, binding.value]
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
  const state = context.store.read()
  const values: [string, string][] = []
  for (const ref of new Set(refs)) {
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

const validateMcpSaveInput = (input: McpInput<'saveMcpSettings'>, pluginServers: readonly McpServer[] = []): void => {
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
      if ('authScope' in server || 'oauth' in server) throw new LocalOperationError('手动 MCP 不支持插件 OAuth/authScope 字段。')
      if (unsafeControlChar(server.url)) throw new LocalOperationError('MCP URL 不得包含控制字符。')
      let url: URL
      try {
        url = new URL(server.url)
      } catch {
        throw new LocalOperationError('请输入有效的 MCP HTTP(S) URL。')
      }
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
        throw new LocalOperationError('MCP URL 不得包含凭据、查询参数或片段；凭据请使用秘密引用。')
    }
    Object.entries(server.transport === 'stdio' ? server.env : server.headers).forEach(([key, value]) => {
      if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(key)) throw new LocalOperationError('MCP 环境变量或请求头名称无效。')
      if (/(?:token|secret|password|credential|api[_-]?key|authorization|cookie)/i.test(key) && 'value' in value) throw new LocalOperationError('MCP 凭据必须使用 secretRef，不能明文保存在配置中。')
      if ('value' in value && unsafeControlChar(value.value)) throw new LocalOperationError('MCP 配置值不得包含控制字符。')
    })
  })
}

const oauthRef = (serverName: string, kind: 'tok' | 'client'): string => `oauth_${kind}_${createHash('sha256').update(serverName).digest('hex').slice(0, 32)}`

const serverSecretRefs = (rows: readonly McpServer[]): Set<string> => {
  const refs = new Set<string>()
  rows.forEach((server) =>
    Object.values(server.transport === 'stdio' ? server.env : server.headers).forEach((binding) => {
      if ('secretRef' in binding) refs.add(binding.secretRef)
    }),
  )
  return refs
}

const readOAuthState = async (context: McpSettingsContext, serverName: string): Promise<McpOAuthState | null> => {
  if (context.isClosed()) throw new LocalOperationError('MCP 设置已关闭。')
  const state = context.store.read()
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
  const tokenRecord = await read('tok')
  const client = await read('client')
  const wrapped = tokenRecord && typeof tokenRecord === 'object' && !Array.isArray(tokenRecord) ? (tokenRecord as { tokens?: McpOAuthTokens; endpoints?: McpOAuthEndpoints }) : undefined
  const tokens = wrapped?.tokens
  const endpoints = wrapped?.endpoints
  if (tokens === undefined && client === undefined && endpoints === undefined) return null
  return {
    ...(tokens !== undefined ? { tokens } : {}),
    ...(client !== undefined ? { client: client as McpOAuthClient } : {}),
    ...(endpoints !== undefined ? { endpoints } : {}),
  }
}

const writeOAuthState = async (context: McpSettingsContext, serverName: string, next: McpOAuthState | null, persistence: 'protected' | 'memory' = 'protected'): Promise<void> => {
  if (context.isClosed()) throw new LocalOperationError('MCP 设置已关闭。')
  const state = context.store.read()
  const effective = persistence === 'protected' && context.credentials.protectedStorage ? 'protected' : 'memory'
  const encrypted = { ...state.encrypted }
  const memory = new Set(context.memoryRefs)
  const ops: { ref: string; value: string | null; effective: 'protected' | 'memory' }[] = []
  const tokenValue =
    next?.tokens !== undefined || next?.endpoints !== undefined ? { ...(next.tokens ? { tokens: next.tokens } : {}), ...(next.endpoints ? { endpoints: next.endpoints } : {}) } : undefined
  for (const [kind, value] of [
    ['tok', tokenValue],
    ['client', next?.client],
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
  await storeCommit(context, encrypted, state.pluginServers ?? [], state.revision)
  for (const op of ops) {
    context.credentials.remove(op.ref)
    if (op.value !== null) context.credentials.remember(op.ref, op.value, op.effective)
  }
  context.memoryRefs.clear()
  memory.forEach((ref) => context.memoryRefs.add(ref))
}

const storeCommit = async (context: McpSettingsContext, encrypted: Record<string, string>, pluginServers: McpServer[], expectedRevision: number): Promise<void> => {
  await context.store.commit(
    expectedRevision,
    () => {
      if (context.isClosed()) throw new Error('MCP settings closed')
    },
    (current) => ({ ...current, revision: current.revision + 1, encrypted, pluginServers }),
  )
}

const saveMcpSettings = async (context: McpSettingsContext, input: McpInput<'saveMcpSettings'>): Promise<void> => {
  if (context.isClosed()) throw new LocalOperationError('MCP 设置已关闭。')
  validateMcpSaveInput(input, context.store.read().pluginServers ?? [])
  const servers = normalizeMcpServers(input.servers)
  const encrypted = { ...context.store.read().encrypted }
  await Promise.all(
    Object.entries(input.secrets).map(async ([ref, value]) => {
      if (value === null || input.persistence === 'memory') delete encrypted[ref]
      else encrypted[ref] = (await context.credentials.encode(value, input.persistence))!
    }),
  )
  const refs = new Set([...Object.keys(encrypted), ...context.memoryRefs, ...Object.keys(input.secrets).filter((ref) => input.secrets[ref] !== null)])
  Object.entries(input.secrets)
    .filter(([, value]) => value === null)
    .forEach(([ref]) => refs.delete(ref))
  if (refs.size > mcpLimits.secretRefs) throw new LocalOperationError(`MCP 秘密引用超出 ${mcpLimits.secretRefs} 项上限。`)
  await context.store.commit(
    input.expectedRevision,
    () => {
      if (context.isClosed()) throw new Error('MCP settings closed')
    },
    (state) => ({ revision: state.revision + 1, servers, pluginServers: state.pluginServers ?? [], encrypted }),
  )
  Object.entries(input.secrets).forEach(([ref, value]) => {
    context.credentials.remove(ref)
    context.memoryRefs.delete(ref)
    if (value !== null) {
      context.credentials.remember(ref, value, input.persistence)
      if (input.persistence === 'memory') context.memoryRefs.add(ref)
    }
  })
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
    if (server.transport !== 'streamable-http') return entry
    const { oauth: _oauth, authScope: _authScope, ...rest } = server
    return rest
  })
  return { ...state, servers }
}

export const openMcpSettings = async (directory: string, crypto: SecretCrypto, platform: string, freeze: () => void): Promise<McpSettingsStore> => {
  const credentials = await createCredentials(crypto, platform)
  const memoryRefs = new Set<string>()
  const store = await openDurableStore<McpSettingsState>({
    directory,
    name: 'mcp-settings',
    limit: 1024 * 1024,
    initial: { revision: 0, servers: [], pluginServers: [], encrypted: {} },
    validate: (value) => parseDto(StateSchema, stripManualOAuthFields(value)),
    onWriteFailure: freeze,
  })
  let closed = false
  const context: McpSettingsContext = { store, credentials, memoryRefs, isClosed: () => closed }
  return {
    view: () => mcpSettingsView(context),
    pluginServers: () => structuredClone(store.read().pluginServers ?? []),
    readOAuth: (serverName) => readOAuthState(context, serverName),
    writeOAuth: (serverName, state, persistence) => writeOAuthState(context, serverName, state, persistence),
    replacePluginServers: async (servers, secrets = {}, persistence = 'protected', retainedSecrets = []) => {
      if (closed) throw new LocalOperationError('MCP 设置已关闭。')
      const state = store.read()
      const normalized = validatePluginMcpServers(servers, state.servers)
      const secretEntries = Object.entries(secrets)
      for (const [ref, value] of secretEntries) {
        if (!/^[A-Za-z][A-Za-z0-9_-]{0,79}$/.test(ref)) throw new LocalOperationError('MCP 秘密引用名称无效。')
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
      const manualRefs = serverSecretRefs(state.servers)
      const nextPluginRefs = serverSecretRefs(normalized)
      const retained = new Set(retainedSecrets)
      // Plugin-owned refs are deterministic `plugin_` identifiers. Clean every such ref no longer
      // referenced by manual servers, the next projection, or retained disabled plugin declarations.
      for (const ref of new Set([...Object.keys(encrypted), ...memory])) {
        if (!ref.startsWith('plugin_') || nextPluginRefs.has(ref) || manualRefs.has(ref) || retained.has(ref)) continue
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
    },
    resolve: (server) => resolveMcpServerSecrets(context, server),
    previewSecrets: (refs) => previewMcpSecrets(context, refs),
    save: (input) => saveMcpSettings(context, input),
    drain: store.drain,
    recover: store.recover,
    close: async () => {
      closed = true
      credentials.close()
      memoryRefs.clear()
      await store.close()
    },
  }
}
