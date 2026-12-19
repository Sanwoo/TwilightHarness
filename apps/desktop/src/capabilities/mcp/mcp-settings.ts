import { Type } from 'typebox'
import { lstatSync, realpathSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { type McpServer, type McpSettings, type McpInput, McpServerSchema, McpSecretRefSchema } from '@workspace/shared/capabilities'
import { canonicalJson, parseDto } from '@workspace/shared/common'
import { createCredentials, type SecretCrypto } from '../../storage/credential-storage.ts'
import { openDurableStore, type DurableStore } from '../../storage/durable-store.ts'
import { LocalOperationError } from '../../storage/local-error.ts'

const unsafeControlChar = (value: string): boolean =>
  [...value].some((char) => {
    const code = char.codePointAt(0)!
    return (
      code < 0x20 ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x061c ||
      code === 0x200e ||
      code === 0x200f ||
      code === 0x2028 ||
      code === 0x2029 ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069)
    )
  })

const canonicalMcpCwd = (cwd: string): string => {
  if (unsafeControlChar(cwd)) throw new LocalOperationError('MCP 工作目录不得包含控制字符。')
  if (!isAbsolute(cwd)) throw new LocalOperationError('MCP 工作目录必须是绝对路径。')
  let root: string
  try {
    root = realpathSync(cwd)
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
    servers: Type.Array(McpServerSchema, { maxItems: 16 }),
    encrypted: Type.Record(McpSecretRefSchema, Type.String({ maxLength: 65536 }), { maxProperties: 64 }),
  },
  { additionalProperties: false },
)
interface McpSettingsState {
  revision: number
  servers: McpServer[]
  encrypted: Record<string, string>
}
export interface McpSettingsStore {
  view: () => Omit<McpSettings, 'connections'>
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
  if (canonicalJson(state.servers.find((saved) => saved.serverName === server.serverName) ?? null) !== canonicalJson(server)) throw new LocalOperationError('MCP 配置已更新，请重试。')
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

const validateMcpSaveInput = (input: McpInput<'saveMcpSettings'>): void => {
  if (new Set(input.servers.map((server) => server.serverName)).size !== input.servers.length) throw new LocalOperationError('MCP serverName 必须唯一。')
  input.servers.forEach((server) => {
    if (unsafeControlChar(server.serverName)) throw new LocalOperationError('MCP serverName 不得包含控制字符。')
    if (server.transport === 'stdio') {
      if ([server.command, ...server.args, server.cwd ?? ''].some(unsafeControlChar)) throw new LocalOperationError('MCP 命令、参数与工作目录不得包含控制字符。')
      if (server.cwd && !isAbsolute(server.cwd)) throw new LocalOperationError('MCP 工作目录必须是绝对路径。')
    } else {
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

const saveMcpSettings = async (context: McpSettingsContext, input: McpInput<'saveMcpSettings'>): Promise<void> => {
  if (context.isClosed()) throw new LocalOperationError('MCP 设置已关闭。')
  validateMcpSaveInput(input)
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
  if (refs.size > 64) throw new LocalOperationError('MCP 秘密引用超出 64 项上限。')
  await context.store.commit(
    input.expectedRevision,
    () => {
      if (context.isClosed()) throw new Error('MCP settings closed')
    },
    (state) => ({ revision: state.revision + 1, servers, encrypted }),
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
export const openMcpSettings = async (directory: string, crypto: SecretCrypto, platform: string, freeze: () => void): Promise<McpSettingsStore> => {
  const credentials = await createCredentials(crypto, platform)
  const memoryRefs = new Set<string>()
  const store = await openDurableStore<McpSettingsState>({
    directory,
    name: 'mcp-settings',
    limit: 1024 * 1024,
    initial: { revision: 0, servers: [], encrypted: {} },
    validate: (value) => parseDto(StateSchema, value),
    onWriteFailure: freeze,
  })
  let closed = false
  const context: McpSettingsContext = { store, credentials, memoryRefs, isClosed: () => closed }
  return {
    view: () => mcpSettingsView(context),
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
