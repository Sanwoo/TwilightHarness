/**
 * Module: capabilities/web/web-settings
 * Responsibility: validate and persist generic own-search provider settings and plaintext local API keys.
 * Boundary: main-process profile storage; credentials remain bound to provider endpoint/reference and never cross IPC.
 */
import { Type } from 'typebox'
import { type WebInput, type WebSettings, type WebSearchConfig, defaultWebSearchConfig, WebSearchConfigSchema, webSearchConfigCredentialBinding } from '@workspace/shared/capabilities'
import { exact, parseDto } from '@workspace/shared/common'
import { openDurableStore, type DurableStore } from '../../storage/durable-store.ts'
import { LocalOperationError } from '../../kernel/errors/domain-error.ts'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'

const StoredKeySchema = Type.Union([Type.String({ maxLength: 4096 }), Type.Null()])
const StateSchema = Type.Object({ revision: Type.Integer({ minimum: 0 }), config: WebSearchConfigSchema, key: StoredKeySchema }, exact)

interface StoredWebSettings {
  revision: number
  config: WebSearchConfig
  key: string | null
}

const requiresKey = (config: WebSearchConfig): boolean => config.kind !== 'keyless' && !(config.kind === 'custom-http' && config.auth === 'none')

/** Bind credentials to the exact provider endpoint/reference. */
export const webSearchCredentialBinding = (config: WebSearchConfig): string => webSearchConfigCredentialBinding(config)

const normalizeBaseURL = (value: string, label: string): string => {
  let endpoint: URL
  try {
    endpoint = new URL(value)
  } catch {
    throw new LocalOperationError(`请输入有效的${label} HTTP(S) 地址。`)
  }
  if (!['https:', 'http:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.href.includes('?') || endpoint.href.includes('#'))
    throw new LocalOperationError('搜索端点必须是无凭据、查询参数或片段的 HTTP(S) 地址。')
  return endpoint.href.replace(/\/+$/, '')
}

/** Validate and canonicalize the user-editable provider endpoint before any trusted confirmation. */
export const normalizeWebSearchConfig = (config: WebSearchConfig): WebSearchConfig =>
  config.kind === 'anthropic-messages' || config.kind === 'openai-responses' || config.kind === 'custom-http'
    ? { ...config, baseURL: normalizeBaseURL(config.baseURL, config.kind === 'custom-http' ? '自定义搜索服务' : '搜索 API Base URL') }
    : config

/** Validate credential operations before any trusted confirmation so guarded IPC and storage share one contract. */
export const normalizeWebSearchSaveConfig = (input: Pick<WebInput<'saveWebSettings'>, 'config' | 'key' | 'clearKey'>): WebSearchConfig => {
  const config = normalizeWebSearchConfig(input.config)
  if (input.key && config.kind === 'keyless') throw new LocalOperationError('免费搜索不需要 API Key；配置自备搜索服务后再填写。')
  if (input.key && config.kind === 'custom-http' && config.auth === 'none') throw new LocalOperationError('无认证的自定义搜索服务不需要 API Key；切换认证方式后再填写。')
  if (input.key && input.clearKey) throw new LocalOperationError('不能同时保存和撤销凭据。')
  return config
}

interface ResolvedWebSearchConfig {
  config: WebSearchConfig
  key: string | null
}

export interface WebSettingsStore {
  view: () => WebSettings
  resolve: () => Promise<ResolvedWebSearchConfig>
  save: (input: WebInput<'saveWebSettings'>) => Promise<WebSettings>
  drain: () => Promise<void>
  recover: () => Promise<void>
  close: () => Promise<void>
}
interface WebSettingsState {
  store: DurableStore<StoredWebSettings>
  closed: boolean
  reason: string | null
  activeMode: 'own' | 'keyless'
}

const resolveWebSearchKey = async (state: WebSettingsState): Promise<ResolvedWebSearchConfig> => {
  if (state.closed) throw new ToolExecutionError('WEB_PROVIDER_ERROR', '网页搜索设置已关闭。')
  const saved = state.store.read()
  const config = saved.config
  if (!requiresKey(config)) return { config, key: null }
  if (!saved.key) throw new ToolExecutionError('WEB_PROVIDER_CREDENTIAL_MISSING', '未配置可用搜索凭据，请在本机设置 → 网页检索配置 API Key。')
  return { config, key: saved.key }
}

const refreshWebReadiness = async (state: WebSettingsState): Promise<void> => {
  const revision = state.store.revision()
  let mode: 'own' | 'keyless' = 'keyless'
  let reason: string | null = null
  try {
    const resolved = await resolveWebSearchKey(state)
    mode = resolved.config.kind === 'keyless' ? 'keyless' : 'own'
  } catch (error: unknown) {
    reason = error instanceof ToolExecutionError ? `自备搜索不可用，当前使用免费搜索：${error.message}` : '自备搜索不可用，当前使用免费搜索。'
  }
  if (!state.closed && state.store.revision() === revision) {
    state.activeMode = mode
    state.reason = reason
  }
}

const webSettingsView = (state: WebSettingsState): WebSettings => {
  const saved = state.store.read()
  const config = saved.config
  return {
    revision: saved.revision,
    config,
    hasKey: requiresKey(config) && !!saved.key,
    ready: true,
    activeMode: state.activeMode,
    reason: state.reason,
  }
}

const saveWebSettings = async (state: WebSettingsState, input: WebInput<'saveWebSettings'>): Promise<WebSettings> => {
  if (state.closed) throw new LocalOperationError('网页搜索设置已关闭。')
  const config = normalizeWebSearchSaveConfig(input)
  const previous = state.store.read()
  const previousBinding = webSearchCredentialBinding(previous.config)
  const nextBinding = webSearchCredentialBinding(config)
  const changed = previousBinding !== nextBinding
  const key = requiresKey(config) ? (input.key ? input.key : changed || input.clearKey ? null : previous.key) : null
  await state.store.commit(
    input.expectedRevision,
    () => {
      if (state.closed) throw new Error('Web settings closed')
    },
    (current) => ({ revision: current.revision + 1, config, key }),
  )
  state.reason = '搜索配置尚未就绪。'
  await refreshWebReadiness(state)
  return webSettingsView(state)
}

/** Search credentials belong to this exact configured endpoint and reference, never to a chat route. */
export const openWebSettings = async (directory: string, freeze: () => void): Promise<WebSettingsStore> => {
  const store = await openDurableStore<StoredWebSettings>({
    directory,
    name: 'web-search',
    limit: 32768,
    initial: { revision: 0, config: defaultWebSearchConfig(), key: null },
    validate: (value) => parseDto(StateSchema, value),
    onWriteFailure: freeze,
  })
  const state: WebSettingsState = { store, closed: false, reason: null, activeMode: 'keyless' }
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
      await store.close()
    },
  }
}
