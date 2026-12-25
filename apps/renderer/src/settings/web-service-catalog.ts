/** Shared service inventory and headings for the single-column web search settings views. */

import type { WebSearchConfig, WebSearchConfigKind, WebSettings } from '@workspace/shared/capabilities'

interface WebServiceOption {
  kind: WebSearchConfigKind
  name: string
  meta: string
  compact?: boolean
}

interface WebServiceGroup {
  label?: string
  options: readonly WebServiceOption[]
}

export const webServiceGroups: readonly WebServiceGroup[] = [
  {
    label: '兼容接口与默认服务',
    options: [
      { kind: 'keyless', name: '免费搜索（默认）', meta: 'OpenCode keyless · 无需 API Key' },
      { kind: 'anthropic-messages', name: 'Anthropic Messages 兼容 API', meta: 'Messages API · 可配置自备 Key' },
      { kind: 'openai-responses', name: 'OpenAI Responses 兼容 API', meta: 'Responses API · 可配置自备 Key' },
      { kind: 'custom-http', name: '自定义 HTTP 搜索服务', meta: '手动填写地址与认证方式' },
    ],
  },
  {
    label: '内置第三方搜索 · 均需 API Key',
    options: [
      { kind: 'exa', name: 'Exa API', meta: '内置第三方搜索', compact: true },
      { kind: 'firecrawl', name: 'Firecrawl API', meta: '内置第三方搜索', compact: true },
      { kind: 'tavily', name: 'Tavily API', meta: '内置第三方搜索', compact: true },
      { kind: 'parallel', name: 'Parallel API', meta: '内置第三方搜索', compact: true },
      { kind: 'perplexity', name: 'Perplexity API', meta: '内置第三方搜索', compact: true },
      { kind: 'tinyfish', name: 'TinyFish API', meta: '内置第三方搜索', compact: true },
    ],
  },
]

const serviceOptions = new Map<WebSearchConfigKind, WebServiceOption>(
  webServiceGroups.flatMap((group) => group.options).map((option): [WebSearchConfigKind, WebServiceOption] => [option.kind, option]),
)
const serviceOption = (kind: WebSearchConfigKind): WebServiceOption | undefined => serviceOptions.get(kind)

/** Title shown on a search service detail view. */
export const webServiceTitle = (kind: WebSearchConfigKind): string => serviceOption(kind)?.name.replace('（默认）', '') ?? kind

/** One-line protocol and credential summary shown below a search service title. */
export const webServiceSubtitle = (kind: WebSearchConfigKind): string => {
  if (kind === 'keyless') return 'OpenCode keyless · 无需 API Key'
  if (kind === 'anthropic-messages') return 'Messages API · 可配置自备 Key'
  if (kind === 'openai-responses') return 'Responses API · 可配置自备 Key'
  if (kind === 'custom-http') return '自定义 HTTP 搜索接口 · 可配置认证方式'
  return '内置第三方搜索 · 需要 API Key'
}

/** Effective search mode line shown on the service chooser heading. */
export const webSearchModeSummary = (saved: WebSettings | null): string =>
  !saved ? '正在读取搜索配置…' : saved.activeMode === 'own' ? '当前使用自备搜索 · 自备服务不可用时自动降级到免费搜索' : '当前使用免费搜索 · 自备服务不可用时自动降级到免费搜索'

/** Keyless and managed services only require credentials; custom HTTP also requires an endpoint. */
export const isCustomHttpNoAuth = (config: WebSearchConfig): boolean => config.kind === 'custom-http' && config.auth === 'none'
