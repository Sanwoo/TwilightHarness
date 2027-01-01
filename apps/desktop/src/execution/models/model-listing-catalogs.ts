/** Built-in Pi provider catalogs used as reasoning metadata fallback when `/models` is sparse. */
import { ANTHROPIC_MODELS } from '@earendil-works/pi-ai/providers/anthropic.models'
import { ANT_LING_MODELS } from '@earendil-works/pi-ai/providers/ant-ling.models'
import { AZURE_MODELS } from '@earendil-works/pi-ai/providers/azure.models'
import { BASETEN_MODELS } from '@earendil-works/pi-ai/providers/baseten.models'
import { CEREBRAS_MODELS } from '@earendil-works/pi-ai/providers/cerebras.models'
import { CLOUDFLARE_AI_GATEWAY_MODELS } from '@earendil-works/pi-ai/providers/cloudflare-ai-gateway.models'
import { CLOUDFLARE_WORKERS_AI_MODELS } from '@earendil-works/pi-ai/providers/cloudflare-workers-ai.models'
import { DEEPSEEK_MODELS } from '@earendil-works/pi-ai/providers/deepseek.models'
import { FIREWORKS_MODELS } from '@earendil-works/pi-ai/providers/fireworks.models'
import { GITHUB_COPILOT_MODELS } from '@earendil-works/pi-ai/providers/github-copilot.models'
import { GOOGLE_MODELS } from '@earendil-works/pi-ai/providers/google.models'
import { GROQ_MODELS } from '@earendil-works/pi-ai/providers/groq.models'
import { HUGGINGFACE_MODELS } from '@earendil-works/pi-ai/providers/huggingface.models'
import { KIMI_CODING_MODELS } from '@earendil-works/pi-ai/providers/kimi-coding.models'
import { META_MODELS } from '@earendil-works/pi-ai/providers/meta.models'
import { MINIMAX_MODELS } from '@earendil-works/pi-ai/providers/minimax.models'
import { MINIMAX_CN_MODELS } from '@earendil-works/pi-ai/providers/minimax-cn.models'
import { MISTRAL_MODELS } from '@earendil-works/pi-ai/providers/mistral.models'
import { MOONSHOTAI_MODELS } from '@earendil-works/pi-ai/providers/moonshotai.models'
import { MOONSHOTAI_CN_MODELS } from '@earendil-works/pi-ai/providers/moonshotai-cn.models'
import { NVIDIA_MODELS } from '@earendil-works/pi-ai/providers/nvidia.models'
import { OPENAI_CODEX_MODELS } from '@earendil-works/pi-ai/providers/openai-codex.models'
import { OPENAI_MODELS } from '@earendil-works/pi-ai/providers/openai.models'
import { OPENCODE_MODELS } from '@earendil-works/pi-ai/providers/opencode.models'
import { OPENCODE_GO_MODELS } from '@earendil-works/pi-ai/providers/opencode-go.models'
import { OPENROUTER_MODELS } from '@earendil-works/pi-ai/providers/openrouter.models'
import { TOGETHER_MODELS } from '@earendil-works/pi-ai/providers/together.models'
import { XAI_MODELS } from '@earendil-works/pi-ai/providers/xai.models'
import { ZAI_MODELS } from '@earendil-works/pi-ai/providers/zai.models'
import { ZAI_CODING_CN_MODELS } from '@earendil-works/pi-ai/providers/zai-coding-cn.models'
import type { Api, Model } from '@earendil-works/pi-ai'
import type { ModelProvider } from '@workspace/shared/capabilities'
import { PI_THINKING_LEVELS, type ModelReasoningCapability, type PiThinkingLevel, type ThinkingLevelMap, reasoningLevelsFromPi } from '@workspace/shared/capabilities'

interface BuiltinCatalogModel {
  api?: string
  reasoning?: boolean
  thinkingLevelMap?: ThinkingLevelMap
  compat?: unknown
}

export interface CatalogReasoning {
  reasoning: boolean
  capability?: ModelReasoningCapability
}

const builtinModelCatalogs = {
  openai: OPENAI_MODELS,
  anthropic: ANTHROPIC_MODELS,
  deepseek: DEEPSEEK_MODELS,
  openrouter: OPENROUTER_MODELS,
  google: GOOGLE_MODELS,
  xai: XAI_MODELS,
  groq: GROQ_MODELS,
  mistral: MISTRAL_MODELS,
  cerebras: CEREBRAS_MODELS,
  fireworks: FIREWORKS_MODELS,
  together: TOGETHER_MODELS,
  'github-copilot': GITHUB_COPILOT_MODELS,
  opencode: OPENCODE_MODELS,
  'opencode-go': OPENCODE_GO_MODELS,
  moonshotai: MOONSHOTAI_MODELS,
  'moonshotai-cn': MOONSHOTAI_CN_MODELS,
  zai: ZAI_MODELS,
  'zai-coding-cn': ZAI_CODING_CN_MODELS,
  minimax: MINIMAX_MODELS,
  'minimax-cn': MINIMAX_CN_MODELS,
  meta: META_MODELS,
  baseten: BASETEN_MODELS,
  'cloudflare-ai-gateway': CLOUDFLARE_AI_GATEWAY_MODELS,
  'cloudflare-workers-ai': CLOUDFLARE_WORKERS_AI_MODELS,
  huggingface: HUGGINGFACE_MODELS,
  nvidia: NVIDIA_MODELS,
  'ant-ling': ANT_LING_MODELS,
  azure: AZURE_MODELS,
  'openai-codex': OPENAI_CODEX_MODELS,
  'kimi-coding': KIMI_CODING_MODELS,
} as const

type BuiltinProviderId = keyof typeof builtinModelCatalogs

const providerByHost: Readonly<Record<string, BuiltinProviderId>> = {
  'api.openai.com': 'openai',
  'api.anthropic.com': 'anthropic',
  'api.deepseek.com': 'deepseek',
  'openrouter.ai': 'openrouter',
  'generativelanguage.googleapis.com': 'google',
  'api.x.ai': 'xai',
  'api.groq.com': 'groq',
  'api.mistral.ai': 'mistral',
  'api.cerebras.ai': 'cerebras',
  'api.fireworks.ai': 'fireworks',
  'api.together.xyz': 'together',
  'api.together.ai': 'together',
  'api.githubcopilot.com': 'github-copilot',
  'api.individual.githubcopilot.com': 'github-copilot',
  'api.moonshot.ai': 'moonshotai',
  'api.moonshot.cn': 'moonshotai-cn',
  'api.z.ai': 'zai',
  'open.bigmodel.cn': 'zai',
  'api.minimax.io': 'minimax',
  'api.minimaxi.com': 'minimax-cn',
  'api.meta.ai': 'meta',
  'api.baseten.co': 'baseten',
  'inference.baseten.co': 'baseten',
  'gateway.ai.cloudflare.com': 'cloudflare-ai-gateway',
  'api.cloudflare.com': 'cloudflare-workers-ai',
  'router.huggingface.co': 'huggingface',
  'api.huggingface.co': 'huggingface',
  'integrate.api.nvidia.com': 'nvidia',
  'api.ant-ling.com': 'ant-ling',
}

const fallbackProviderOrder: readonly BuiltinProviderId[] = [
  'openai',
  'anthropic',
  'google',
  'deepseek',
  'xai',
  'mistral',
  'groq',
  'cerebras',
  'fireworks',
  'together',
  'meta',
  'moonshotai',
  'moonshotai-cn',
  'zai',
  'zai-coding-cn',
  'minimax',
  'minimax-cn',
  'baseten',
  'nvidia',
  'ant-ling',
  'azure',
  'openai-codex',
  'kimi-coding',
  'github-copilot',
  'opencode-go',
  'opencode',
  'openrouter',
  'huggingface',
  'cloudflare-ai-gateway',
  'cloudflare-workers-ai',
]

const catalogEntry = (provider: BuiltinProviderId, id: string): BuiltinCatalogModel | undefined => {
  const catalog = builtinModelCatalogs[provider] as Record<string, BuiltinCatalogModel | undefined>
  return Object.hasOwn(catalog, id) ? catalog[id] : undefined
}

const completeCatalogMap = (levels: readonly PiThinkingLevel[], source: ThinkingLevelMap): ThinkingLevelMap => {
  const map: ThinkingLevelMap = {}
  for (const level of PI_THINKING_LEVELS) {
    if (!levels.includes(level)) {
      map[level] = null
      continue
    }
    if (level === 'off') {
      if (typeof source.off === 'string') map.off = source.off
      continue
    }
    map[level] = typeof source[level] === 'string' ? source[level] : level
  }
  return map
}

const reasoningFromCatalogModel = (model: BuiltinCatalogModel): CatalogReasoning => {
  if (model.reasoning !== true) return { reasoning: false }
  const source = { ...(model.thinkingLevelMap ?? {}) }
  const levels = reasoningLevelsFromPi(true, source)
  return { reasoning: true, capability: { levels, map: completeCatalogMap(levels, source) } }
}

const providerFromHost = (host: string): BuiltinProviderId | undefined => {
  if (Object.hasOwn(providerByHost, host)) return providerByHost[host]
  return host.endsWith('.openai.azure.com') ? 'azure' : undefined
}

/** Prefer the actual endpoint host over a potentially conflicting user provider id. */
export const listingProvider = (settings: { id?: string | undefined; baseURL: string }): BuiltinProviderId | undefined => {
  const byId = settings.id && Object.hasOwn(builtinModelCatalogs, settings.id) ? (settings.id as BuiltinProviderId) : undefined
  try {
    const url = new URL(settings.baseURL)
    const host = url.hostname.toLowerCase()
    if (host === 'opencode.ai' || host.endsWith('.opencode.ai')) return url.pathname.toLowerCase().includes('/go/') ? 'opencode-go' : 'opencode'
    return providerFromHost(host) ?? byId
  } catch {
    return byId
  }
}

export const builtinReasoning = (provider: BuiltinProviderId | undefined, id: string): CatalogReasoning | undefined => {
  if (!provider) return undefined
  const model = catalogEntry(provider, id)
  return model ? reasoningFromCatalogModel(model) : undefined
}

export const builtinCompat = (provider: BuiltinProviderId | undefined, id: string, api: ModelProvider['api']): Model<Api>['compat'] | undefined => {
  if (!provider) return undefined
  const model = catalogEntry(provider, id)
  if (!model || model.api !== api || typeof model.compat !== 'object' || model.compat === null || Array.isArray(model.compat)) return undefined
  return model.compat as Model<Api>['compat']
}

let fallbackIndex: Map<string, CatalogReasoning> | undefined

const buildFallbackIndex = (): Map<string, CatalogReasoning> => {
  const index = new Map<string, CatalogReasoning>()
  for (const provider of fallbackProviderOrder) {
    const catalog = builtinModelCatalogs[provider] as Record<string, BuiltinCatalogModel | undefined>
    for (const [id, model] of Object.entries(catalog)) {
      if (model && !index.has(id)) index.set(id, reasoningFromCatalogModel(model))
    }
  }
  return index
}

export const fallbackBuiltinReasoning = (id: string): CatalogReasoning | undefined => {
  fallbackIndex ??= buildFallbackIndex()
  return fallbackIndex.get(id)
}

export type { BuiltinProviderId }
