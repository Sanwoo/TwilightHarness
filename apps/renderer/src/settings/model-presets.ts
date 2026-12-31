/**
 * Module: settings/model-presets
 * Responsibility: common provider presets that prefill connection fields for the add-provider flow.
 * Boundary: renderer-side form presets only; provider validation and persistence remain in main process.
 */
import type { ModelProvider } from '@workspace/shared/capabilities'

export interface ModelProviderPreset {
  key: string
  id: string
  name: string
  baseURL: string
  api: ModelProvider['api']
  description: string
}

export const fallbackCustomProviderName = '自定义兼容接口'

export const modelProviderPresets: readonly ModelProviderPreset[] = [
  { key: 'openai', id: 'openai', name: 'OpenAI', baseURL: 'https://api.openai.com/v1', api: 'openai-responses', description: 'Responses API' },
  { key: 'anthropic', id: 'anthropic', name: 'Anthropic', baseURL: 'https://api.anthropic.com/v1', api: 'anthropic-messages', description: 'Messages API' },
  { key: 'deepseek', id: 'deepseek', name: 'DeepSeek', baseURL: 'https://api.deepseek.com/v1', api: 'openai-completions', description: 'OpenAI 兼容' },
  { key: 'openrouter', id: 'openrouter', name: 'OpenRouter', baseURL: 'https://openrouter.ai/api/v1', api: 'openai-completions', description: 'OpenAI 兼容 · 多模型' },
  { key: 'custom', id: 'custom', name: fallbackCustomProviderName, baseURL: '', api: 'openai-completions', description: '手动填写地址与协议' },
]

/** Suggest a readable provider name from the endpoint hostname without overriding manual edits. */
export const providerNameFromBaseURL = (baseURL: string): string => {
  try {
    const hostname = new URL(baseURL).hostname
    if (hostname) return hostname.slice(0, 100)
  } catch {
    // Partial or invalid URLs keep the generic custom provider label until they become valid.
  }
  return fallbackCustomProviderName
}

/** Highlight a preset only when the draft still matches its endpoint, protocol and identity. */
export const matchingPresetKey = (provider: Pick<ModelProvider, 'id' | 'name' | 'baseURL' | 'api'>): string | undefined => {
  if (!provider.id.trim() && !provider.name.trim()) return undefined
  return modelProviderPresets.find((preset) => preset.baseURL === provider.baseURL && preset.api === provider.api && (preset.id === provider.id || preset.name === provider.name))?.key
}

/** Keep preset-created provider ids unique against saved providers; Provider ID is generated automatically without a draft input. */
export const uniqueProviderId = (base: string, providers: readonly { id: string }[]): string => {
  const ids = new Set(providers.map((provider) => provider.id))
  if (!ids.has(base)) return base
  for (let suffix = 2; ; suffix++) {
    const candidate = `${base}-${suffix}`
    if (!ids.has(candidate)) return candidate
  }
}
