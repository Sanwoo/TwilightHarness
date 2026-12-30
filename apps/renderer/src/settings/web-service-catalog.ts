/** Shared service inventory and headings for the web search settings page. */

import type { WebSearchConfig, WebSearchConfigKind } from '@workspace/shared/capabilities'

interface WebServiceOption {
  kind: WebSearchConfigKind
  name: string
}

interface WebServiceGroup {
  label: string
  options: readonly WebServiceOption[]
}

export const webServiceGroups: readonly WebServiceGroup[] = [
  {
    label: '默认',
    options: [{ kind: 'keyless', name: '免费搜索（默认）' }],
  },
  {
    label: '官方模型搜索',
    options: [
      { kind: 'openai-responses', name: 'OpenAI 官方搜索' },
      { kind: 'anthropic-messages', name: 'Anthropic 官方搜索' },
    ],
  },
  {
    label: '自备搜索接口',
    options: [{ kind: 'custom-http', name: '自定义 HTTP 搜索服务' }],
  },
  {
    label: '第三方搜索 API',
    options: [
      { kind: 'exa', name: 'Exa API' },
      { kind: 'firecrawl', name: 'Firecrawl API' },
      { kind: 'tavily', name: 'Tavily API' },
      { kind: 'parallel', name: 'Parallel API' },
      { kind: 'perplexity', name: 'Perplexity API' },
      { kind: 'tinyfish', name: 'TinyFish API' },
    ],
  },
]

const serviceOptions = new Map<WebSearchConfigKind, WebServiceOption>(
  webServiceGroups.flatMap((group) => group.options).map((option): [WebSearchConfigKind, WebServiceOption] => [option.kind, option]),
)

/** Narrow an option value coming from the service select control. */
export const isWebSearchConfigKind = (value: string): value is WebSearchConfigKind => serviceOptions.has(value as WebSearchConfigKind)

/** Keyless and managed services only require credentials; custom HTTP also requires an endpoint. */
export const isCustomHttpNoAuth = (config: WebSearchConfig): boolean => config.kind === 'custom-http' && config.auth === 'none'
