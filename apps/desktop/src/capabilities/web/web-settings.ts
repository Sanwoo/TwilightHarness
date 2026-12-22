/**
 * Module: capabilities/web/web-settings
 * Responsibility: validate, migrate and persist generic own-search provider settings and credentials.
 * Boundary: main-process profile storage; credentials remain bound to provider endpoint/reference and never cross IPC.
 */
import { Type } from 'typebox'
import { type WebInput, type WebSettings, type WebSearchConfig, defaultWebSearchConfig, WebSearchConfigSchema, webSearchConfigCredentialBinding } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'
import { createCredentials, type SecretCrypto } from '../../storage/credential-storage.ts'
import { openDurableStore, type DurableStore } from '../../storage/durable-store.ts'
import { LocalOperationError } from '../../storage/local-error.ts'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'

const exact = { additionalProperties: false }
const LegacyWebSearchConfigSchema = Type.Object(
  {
    baseURL: Type.String({ minLength: 1, maxLength: 2048 }),
    credentialRef: Type.String({ pattern: '^[A-Za-z][A-Za-z0-9_]{0,79}$' }),
    model: Type.String({ minLength: 1, maxLength: 160 }),
    maxTokens: Type.Integer({ minimum: 1, maximum: 65536 }),
    maxUses: Type.Integer({ minimum: 1, maximum: 20 }),
  },
  exact,
)
type LegacyWebSearchConfig = import('typebox').Static<typeof LegacyWebSearchConfigSchema> & { kind?: never }
type StoredConfig = WebSearchConfig | LegacyWebSearchConfig
const StoredConfigSchema = Type.Union([WebSearchConfigSchema, LegacyWebSearchConfigSchema])
const StateSchema = Type.Object({ revision: Type.Integer({ minimum: 0 }), config: StoredConfigSchema, encrypted: Type.Union([Type.String(), Type.Null()]) }, exact)

interface StoredWebSettings {
  revision: number
  config: StoredConfig
  encrypted: string | null
}

const isLegacyConfig = (config: StoredConfig): config is LegacyWebSearchConfig => !('kind' in config)
const migrateConfig = (config: StoredConfig): WebSearchConfig => (isLegacyConfig(config) ? { kind: 'anthropic-messages', ...config } : config)
const currentConfig = (state: StoredWebSettings): WebSearchConfig => migrateConfig(state.config)
const requiresKey = (config: WebSearchConfig): boolean => config.kind !== 'keyless' && !(config.kind === 'custom-http' && config.auth === 'none')

/** Bind credentials to the exact provider endpoint/reference; legacy and migrated Messages providers share the old binding. */
export const webSearchCredentialBinding = (config: WebSearchConfig | LegacyWebSearchConfig): string =>
  isLegacyConfig(config) ? JSON.stringify([config.baseURL, config.credentialRef]) : webSearchConfigCredentialBinding(config)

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
export const normalizeWebSearchConfig = (config: WebSearchConfig): WebSearchConfig => {
  if (config.kind === 'anthropic-messages') return { ...config, baseURL: normalizeBaseURL(config.baseURL, '搜索 API Base URL') }
  if (config.kind === 'openai-responses') return { ...config, baseURL: normalizeBaseURL(config.baseURL, '搜索 API Base URL') }
  if (config.kind === 'custom-http') return { ...config, baseURL: normalizeBaseURL(config.baseURL, '自定义搜索服务') }
  return config
}

export interface ResolvedWebSearchConfig {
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
  credentials: Awaited<ReturnType<typeof createCredentials>>
  closed: boolean
  reason: string | null
  activeMode: 'own' | 'keyless'
}

const resolveWebSearchKey = async (state: WebSettingsState): Promise<ResolvedWebSearchConfig> => {
  if (state.closed) throw new ToolExecutionError('WEB_PROVIDER_ERROR', '网页搜索设置已关闭。')
  const saved = state.store.read()
  const config = currentConfig(saved)
  if (config.kind === 'keyless') return { config, key: null }
  let key: string
  try {
    key = await state.credentials.read(webSearchCredentialBinding(saved.config), saved.encrypted)
  } catch {
    // Credential backend exceptions may contain secrets; never forward their text or cause.
    throw new ToolExecutionError('WEB_PROVIDER_CREDENTIAL_UNREADABLE', '搜索凭据读取失败，请在本机设置 → 网页检索重新配置。')
  }
  if (state.closed || state.store.revision() !== saved.revision) throw new ToolExecutionError('WEB_PROVIDER_ERROR', '搜索配置已更新或关闭，请重试。')
  if (requiresKey(config) && !key) throw new ToolExecutionError('WEB_PROVIDER_CREDENTIAL_MISSING', '未配置可用搜索凭据，请在本机设置 → 网页检索配置 API Key。')
  return { config, key: key || null }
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
  const config = currentConfig(saved)
  const binding = webSearchCredentialBinding(saved.config)
  return {
    revision: saved.revision,
    config,
    hasKey: config.kind !== 'keyless' && (state.credentials.hasMemory(binding) || !!saved.encrypted),
    ready: true,
    activeMode: state.activeMode,
    reason: state.reason,
    protectedStorage: state.credentials.protectedStorage,
    persistence: config.kind !== 'keyless' && state.credentials.hasMemory(binding) ? 'memory' : state.credentials.protectedStorage ? 'protected' : 'unavailable',
  }
}

const saveWebSettings = async (state: WebSettingsState, input: WebInput<'saveWebSettings'>): Promise<WebSettings> => {
  if (state.closed) throw new LocalOperationError('网页搜索设置已关闭。')
  const config = normalizeWebSearchConfig(input.config)
  if (input.key && config.kind === 'keyless') throw new LocalOperationError('免费搜索不需要 API Key；配置自备搜索服务后再填写。')
  if (input.key && input.clearKey) throw new LocalOperationError('不能同时保存和撤销凭据。')
  if (input.key && input.persistence === 'protected' && !state.credentials.protectedStorage) throw new LocalOperationError('系统安全存储不可用，请选择仅本次会话。')
  const previous = state.store.read()
  const previousConfig = currentConfig(previous)
  const changed = webSearchCredentialBinding(previousConfig) !== webSearchCredentialBinding(config)
  const encrypted = input.key ? await state.credentials.encode(input.key, input.persistence) : changed || input.clearKey ? null : previous.encrypted
  await state.store.commit(
    input.expectedRevision,
    () => {
      if (state.closed) throw new Error('Web settings closed')
    },
    (current) => ({ revision: current.revision + 1, config, encrypted }),
  )
  if (changed || input.clearKey) state.credentials.remove(webSearchCredentialBinding(previousConfig))
  if (input.key) state.credentials.remember(webSearchCredentialBinding(config), input.key, input.persistence)
  state.reason = '搜索配置尚未就绪。'
  await refreshWebReadiness(state)
  return webSettingsView(state)
}

const migrateLegacyConfig = async (state: WebSettingsState): Promise<void> => {
  const saved = state.store.read()
  if (!isLegacyConfig(saved.config)) return
  await state.store.commit(
    saved.revision,
    () => {
      if (state.closed) throw new Error('Web settings closed')
    },
    (current) => ({ revision: current.revision + 1, config: migrateConfig(current.config), encrypted: current.encrypted }),
  )
}

/** Search credentials belong to this exact configured endpoint and reference, never to a chat route. */
export const openWebSettings = async (directory: string, crypto: SecretCrypto, platform: string, freeze: () => void): Promise<WebSettingsStore> => {
  const credentials = await createCredentials(crypto, platform)
  const store = await openDurableStore<StoredWebSettings>({
    directory,
    name: 'web-search',
    limit: 32768,
    initial: { revision: 0, config: defaultWebSearchConfig(), encrypted: null },
    validate: (value) => parseDto(StateSchema, value),
    onWriteFailure: freeze,
  })
  const state: WebSettingsState = { store, credentials, closed: false, reason: null, activeMode: 'keyless' }
  await migrateLegacyConfig(state)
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
