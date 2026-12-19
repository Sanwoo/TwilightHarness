import { Type } from 'typebox'
import { type WebInput, type WebSettings, type WebSearchConfig, defaultWebSearchConfig, WebSearchConfigSchema } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'
import { createCredentials, type SecretCrypto } from '../../storage/credential-storage.ts'
import { openDurableStore, type DurableStore } from '../../storage/durable-store.ts'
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
interface WebSettingsStorage {
  revision: number
  config: WebSearchConfig
  encrypted: string | null
}
interface WebSettingsState {
  store: DurableStore<WebSettingsStorage>
  credentials: Awaited<ReturnType<typeof createCredentials>>
  closed: boolean
  reason: string | null
}

const resolveWebSearchKey = async (state: WebSettingsState): Promise<WebSearchConfig & { key: string }> => {
  if (state.closed) throw new ToolExecutionError('WEB_PROVIDER_ERROR', '网页搜索设置已关闭。')
  const saved = state.store.read()
  let key: string
  try {
    key = await state.credentials.read(webSearchCredentialBinding(saved.config), saved.encrypted)
  } catch {
    // Credential backend exceptions may contain secrets; never forward their text or cause.
    throw new ToolExecutionError('WEB_PROVIDER_CREDENTIAL_UNREADABLE', '搜索凭据读取失败，请在本机设置 → 网页检索重新配置。')
  }
  if (state.closed || state.store.revision() !== saved.revision) throw new ToolExecutionError('WEB_PROVIDER_ERROR', '搜索配置已更新或关闭，请重试。')
  if (!key) throw new ToolExecutionError('WEB_PROVIDER_CREDENTIAL_MISSING', '未配置可用搜索凭据，请在本机设置 → 网页检索配置独立 API Key。')
  return { ...saved.config, key }
}

const refreshWebReadiness = async (state: WebSettingsState): Promise<void> => {
  const revision = state.store.revision()
  let next: string | null = null
  try {
    await resolveWebSearchKey(state)
  } catch (error: unknown) {
    next = error instanceof ToolExecutionError ? error.message : '搜索配置不可用。'
  }
  if (!state.closed && state.store.revision() === revision) state.reason = next
}

const webSettingsView = (state: WebSettingsState): WebSettings => {
  const saved = state.store.read()
  return {
    revision: saved.revision,
    config: saved.config,
    hasKey: state.credentials.hasMemory(webSearchCredentialBinding(saved.config)) || !!saved.encrypted,
    ready: state.reason === null,
    reason: state.reason,
    protectedStorage: state.credentials.protectedStorage,
    persistence: state.credentials.hasMemory(webSearchCredentialBinding(saved.config)) ? 'memory' : state.credentials.protectedStorage ? 'protected' : 'unavailable',
  }
}

const saveWebSettings = async (state: WebSettingsState, input: WebInput<'saveWebSettings'>): Promise<WebSettings> => {
  if (state.closed) throw new LocalOperationError('网页搜索设置已关闭。')
  const config = normalizeWebSearchConfig(input.config)
  const previous = state.store.read()
  const changed = webSearchCredentialBinding(previous.config) !== webSearchCredentialBinding(config)
  if (input.key && input.clearKey) throw new LocalOperationError('不能同时保存和撤销凭据。')
  if (input.key && input.persistence === 'protected' && !state.credentials.protectedStorage) throw new LocalOperationError('系统安全存储不可用，请选择仅本次会话。')
  const encrypted = input.key ? await state.credentials.encode(input.key, input.persistence) : changed || input.clearKey ? null : previous.encrypted
  await state.store.commit(
    input.expectedRevision,
    () => {
      if (state.closed) throw new Error('Web settings closed')
    },
    (current) => ({ revision: current.revision + 1, config, encrypted }),
  )
  if (changed || input.clearKey) state.credentials.remove(webSearchCredentialBinding(previous.config))
  if (input.key) state.credentials.remember(webSearchCredentialBinding(config), input.key, input.persistence)
  state.reason = '搜索配置尚未就绪。'
  await refreshWebReadiness(state)
  return webSettingsView(state)
}

/** Search credentials belong to this exact configured endpoint and reference, never to a chat route. */
export const openWebSettings = async (directory: string, crypto: SecretCrypto, platform: string, freeze: () => void): Promise<WebSettingsStore> => {
  const credentials = await createCredentials(crypto, platform)
  const store = await openDurableStore<WebSettingsStorage>({
    directory,
    name: 'web-search',
    limit: 32768,
    initial: { revision: 0, config: defaultWebSearchConfig(), encrypted: null },
    validate: (value) => parseDto(StateSchema, value),
    onWriteFailure: freeze,
  })
  const state: WebSettingsState = { store, credentials, closed: false, reason: '搜索配置尚未就绪。' }
  await refreshWebReadiness(state)
  return {
    view: () => webSettingsView(state),
    resolve: () => resolveWebSearchKey(state),
    save: (input) => saveWebSettings(state, input),
    drain: store.drain,
    recover: async () => {
      await store.recover()
      await refreshWebReadiness(state)
    },
    close: async () => {
      state.closed = true
      credentials.close()
      await store.close()
    },
  }
}
