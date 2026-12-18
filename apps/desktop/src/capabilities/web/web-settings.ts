import { Type } from 'typebox'
import type { WebInput, WebSettings, WebSearchConfig } from '@workspace/shared'
import { defaultWebSearchConfig, WebSearchConfigSchema } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'
import { createCredentials, type SecretCrypto } from '../../storage/credential-storage.ts'
import { openDurableStore } from '../../storage/durable-store.ts'
import { LocalOperationError } from '../../storage/local-error.ts'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'

const StateSchema = Type.Object(
  {
    revision: Type.Integer({ minimum: 0 }),
    config: WebSearchConfigSchema,
    encrypted: Type.Union([Type.String(), Type.Null()]),
  },
  { additionalProperties: false },
)
export const webSearchCredentialBinding = (config: Pick<WebSearchConfig, 'baseURL' | 'credentialRef'>): string => JSON.stringify([config.baseURL, config.credentialRef])

/** Validate and canonicalize the user-editable endpoint before any trusted confirmation. */
export const normalizeWebSearchConfig = (config: WebSearchConfig): WebSearchConfig => {
  let endpoint: URL
  try {
    endpoint = new URL(config.baseURL)
  } catch {
    throw new LocalOperationError('请输入有效的搜索 Messages API Base URL。')
  }
  if (!['https:', 'http:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.href.includes('?') || endpoint.href.includes('#'))
    throw new LocalOperationError('搜索端点必须是无凭据、查询参数或片段的 HTTP(S) Base URL。')
  return { ...config, baseURL: endpoint.href.replace(/\/+$/, '') }
}

export interface WebSettingsStore {
  view: () => WebSettings
  resolve: () => Promise<WebSearchConfig & { key: string }>
  save: (input: WebInput<'saveWebSettings'>) => Promise<WebSettings>
  drain: () => Promise<void>
  recover: () => Promise<void>
  close: () => Promise<void>
}

/** Search credentials belong to this exact configured endpoint and reference, never to a chat route. */
export const openWebSettings = async (directory: string, crypto: SecretCrypto, platform: string, freeze: () => void): Promise<WebSettingsStore> => {
  const credentials = await createCredentials(crypto, platform)
  const store = await openDurableStore({
    directory,
    name: 'web-search',
    limit: 32768,
    initial: { revision: 0, config: defaultWebSearchConfig(), encrypted: null },
    validate: (value) => parseDto(StateSchema, value),
    onWriteFailure: freeze,
  })
  let closed = false
  const binding = webSearchCredentialBinding
  const resolve = async (): Promise<WebSearchConfig & { key: string }> => {
    if (closed) throw new ToolExecutionError('WEB_PROVIDER_ERROR', '网页搜索设置已关闭。')
    const state = store.read()
    let key: string
    try {
      key = await credentials.read(binding(state.config), state.encrypted)
    } catch {
      // Credential backend exceptions may contain secrets; never forward their text or cause.
      throw new ToolExecutionError('WEB_PROVIDER_CREDENTIAL_UNREADABLE', '搜索凭据读取失败，请在本机设置 → 网页检索重新配置。')
    }
    if (closed || store.revision() !== state.revision) throw new ToolExecutionError('WEB_PROVIDER_ERROR', '搜索配置已更新或关闭，请重试。')
    if (!key) throw new ToolExecutionError('WEB_PROVIDER_CREDENTIAL_MISSING', '未配置可用搜索凭据，请在本机设置 → 网页检索配置独立 API Key。')
    return { ...state.config, key }
  }
  let reason: string | null = '搜索配置尚未就绪。'
  const refreshReadiness = async (): Promise<void> => {
    const revision = store.revision()
    let next: string | null = null
    try {
      await resolve()
    } catch (error: unknown) {
      next = error instanceof ToolExecutionError ? error.message : '搜索配置不可用。'
    }
    if (!closed && store.revision() === revision) reason = next
  }
  await refreshReadiness()
  const view = (): WebSettings => {
    const state = store.read()
    return {
      revision: state.revision,
      config: state.config,
      hasKey: credentials.hasMemory(binding(state.config)) || !!state.encrypted,
      ready: reason === null,
      reason,
      protectedStorage: credentials.protectedStorage,
      persistence: credentials.hasMemory(binding(state.config)) ? 'memory' : credentials.protectedStorage ? 'protected' : 'unavailable',
    }
  }
  return {
    view,
    resolve,
    save: async (input) => {
      if (closed) throw new LocalOperationError('网页搜索设置已关闭。')
      const config = normalizeWebSearchConfig(input.config)
      const previous = store.read()
      const changed = binding(previous.config) !== binding(config)
      if (input.key && input.clearKey) throw new LocalOperationError('不能同时保存和撤销凭据。')
      if (input.key && input.persistence === 'protected' && !credentials.protectedStorage) throw new LocalOperationError('系统安全存储不可用，请选择仅本次会话。')
      const encrypted = input.key ? await credentials.encode(input.key, input.persistence) : changed || input.clearKey ? null : previous.encrypted
      await store.commit(
        input.expectedRevision,
        () => {
          if (closed) throw new Error('Web settings closed')
        },
        (state) => ({ revision: state.revision + 1, config, encrypted }),
      )
      if (changed || input.clearKey) credentials.remove(binding(previous.config))
      if (input.key) credentials.remember(binding(config), input.key, input.persistence)
      reason = '搜索配置尚未就绪。'
      await refreshReadiness()
      return view()
    },
    drain: store.drain,
    recover: async () => {
      await store.recover()
      await refreshReadiness()
    },
    close: async () => {
      closed = true
      credentials.close()
      await store.close()
    },
  }
}
