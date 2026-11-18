import { Type } from 'typebox'
import { isAbsolute } from 'node:path'
import type { McpServer, McpSettings, McpInput } from '@workspace/shared'
import { canonicalJson, parseDto } from '@workspace/shared/common'
import { McpServerSchema, McpSecretRefSchema } from '@workspace/shared/capabilities'
import { createCredentials, type SecretCrypto } from '../../storage/credential-storage.ts'
import { openDurableStore } from '../../storage/durable-store.ts'
import { LocalOperationError } from '../../storage/local-error.ts'

const StateSchema = Type.Object(
  {
    revision: Type.Integer({ minimum: 0 }),
    servers: Type.Array(McpServerSchema, { maxItems: 16 }),
    encrypted: Type.Record(McpSecretRefSchema, Type.String({ maxLength: 65536 }), { maxProperties: 64 }),
  },
  { additionalProperties: false },
)
export interface McpSettingsStore {
  view: () => Omit<McpSettings, 'connections'>
  resolve: (server: McpServer) => Promise<Record<string, string>>
  save: (input: McpInput<'saveMcpSettings'>) => Promise<void>
  drain: () => Promise<void>
  recover: () => Promise<void>
  close: () => Promise<void>
}

/** Only secret references cross settings, process configuration and Renderer boundaries. */
export const openMcpSettings = async (directory: string, crypto: SecretCrypto, platform: string, freeze: () => void): Promise<McpSettingsStore> => {
  const credentials = await createCredentials(crypto, platform)
  const memoryRefs = new Set<string>()
  const store = await openDurableStore({
    directory,
    name: 'mcp-settings',
    limit: 1024 * 1024,
    initial: { revision: 0, servers: [], encrypted: {} },
    validate: (value) => parseDto(StateSchema, value),
    onWriteFailure: freeze,
  })
  let closed = false
  return {
    view: () => {
      const saved = store.read()
      return { revision: saved.revision, servers: saved.servers, secretRefs: [...new Set([...Object.keys(saved.encrypted), ...memoryRefs])], protectedStorage: credentials.protectedStorage }
    },
    resolve: async (server) => {
      if (closed) throw new LocalOperationError('MCP 设置已关闭。')
      const state = store.read()
      if (canonicalJson(state.servers.find((saved) => saved.serverName === server.serverName) ?? null) !== canonicalJson(server)) throw new LocalOperationError('MCP 配置已更新，请重试。')
      const entries = await Promise.all(
        Object.entries(server.transport === 'stdio' ? server.env : server.headers).map(async ([key, binding]) => {
          if ('value' in binding) return [key, binding.value]
          let value: string
          try {
            value = await credentials.read(binding.secretRef, state.encrypted[binding.secretRef] ?? null)
          } catch {
            throw new LocalOperationError('MCP 凭据无法解密，请在本机设置中重新保存。')
          }
          if (!value) throw new LocalOperationError('MCP 凭据引用不可用，请在本机设置中重新保存。')
          if (server.transport === 'streamable-http' && /[\r\n\0]/.test(value)) throw new LocalOperationError('MCP 请求头秘密值不得包含控制字符。')
          return [key, value]
        }),
      )
      if (closed || store.revision() !== state.revision) throw new LocalOperationError('MCP 配置已更新或关闭，请重试。')
      return Object.fromEntries(entries)
    },
    save: async (input) => {
      if (closed) throw new LocalOperationError('MCP 设置已关闭。')
      if (new Set(input.servers.map((server) => server.serverName)).size !== input.servers.length) throw new LocalOperationError('MCP serverName 必须唯一。')
      input.servers.forEach((server) => {
        if (server.transport === 'stdio') {
          if (server.cwd && !isAbsolute(server.cwd)) throw new LocalOperationError('MCP 工作目录必须是绝对路径。')
        } else {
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
          if (/(?:token|secret|password|credential|api[_-]?key|authorization|cookie)/i.test(key) && 'value' in value)
            throw new LocalOperationError('MCP 凭据必须使用 secretRef，不能明文保存在配置中。')
          if ('value' in value && /[\r\n\0]/.test(value.value)) throw new LocalOperationError('MCP 配置值不得包含控制字符。')
        })
      })
      const encrypted = { ...store.read().encrypted }
      await Promise.all(
        Object.entries(input.secrets).map(async ([ref, value]) => {
          if (value === null || input.persistence === 'memory') delete encrypted[ref]
          else encrypted[ref] = (await credentials.encode(value, input.persistence))!
        }),
      )
      const refs = new Set([...Object.keys(encrypted), ...memoryRefs, ...Object.keys(input.secrets).filter((ref) => input.secrets[ref] !== null)])
      Object.entries(input.secrets)
        .filter(([, value]) => value === null)
        .forEach(([ref]) => refs.delete(ref))
      if (refs.size > 64) throw new LocalOperationError('MCP 秘密引用超出 64 项上限。')
      await store.commit(
        input.expectedRevision,
        () => {
          if (closed) throw new Error('MCP settings closed')
        },
        (state) => ({ revision: state.revision + 1, servers: input.servers, encrypted }),
      )
      Object.entries(input.secrets).forEach(([ref, value]) => {
        credentials.remove(ref)
        memoryRefs.delete(ref)
        if (value !== null) {
          credentials.remember(ref, value, input.persistence)
          if (input.persistence === 'memory') memoryRefs.add(ref)
        }
      })
    },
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
