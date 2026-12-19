import { Type } from 'typebox'
import { type WebSource, type WebSearchResult, webDefaults } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'
import { webLinkUrl } from '@workspace/shared/resources'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'
import { readWebBody, withWebDeadline } from './web-http.ts'
import type { WebSearchProvider } from './web-providers.ts'
import type { WebSettingsStore } from './web-settings.ts'

const optionalText = Type.Optional(Type.Union([Type.String(), Type.Null()]))
const usageCount = Type.Optional(Type.Integer({ minimum: 0 }))
const ResponseSchema = Type.Object({
  content: Type.Array(
    Type.Object({
      type: Type.String(),
      content: Type.Optional(Type.Unknown()),
      citations: Type.Optional(Type.Array(Type.Object({ url: optionalText, cited_text: optionalText }))),
    }),
  ),
  usage: Type.Optional(
    Type.Object({
      input_tokens: usageCount,
      output_tokens: usageCount,
      cache_read_input_tokens: usageCount,
      cache_creation_input_tokens: usageCount,
      server_tool_use: Type.Optional(Type.Object({ web_search_requests: usageCount })),
    }),
  ),
})
type WireUsage = import('typebox').Static<typeof ResponseSchema>['usage']
type DeepSeekSettings = Pick<WebSettingsStore, 'resolve' | 'view'>
type DeepSeekOptions = Awaited<ReturnType<DeepSeekSettings['resolve']>>
interface DeepSeekBatch {
  failure?: unknown
}

export class WebSearchError extends ToolExecutionError {
  readonly usage: WebSearchResult['usage']
  constructor(error: unknown, usage: WebSearchResult['usage']) {
    super(error instanceof ToolExecutionError ? error.code : 'WEB_PROVIDER_ERROR', error instanceof ToolExecutionError ? error.message : '网页搜索失败，请检查独立搜索端点配置。')
    this.usage = usage
  }
}

const SearchItemsSchema = Type.Array(Type.Object({ type: Type.String(), url: Type.String(), title: optionalText, page_age: optionalText }))

/** Validate at the wire boundary. Reply prose is deliberately absent from the accepted source projection. */
const mapDeepSeekSearch = (payload: unknown, reportUsage?: (usage: WireUsage) => void): Pick<WebSearchResult, 'sources' | 'truncated'> => {
  const parsed = parseDto(ResponseSchema, payload)
  reportUsage?.(parsed.usage)
  const blocks = parsed.content.filter((block) => block.type === 'web_search_tool_result')
  if (!blocks.length) throw new ToolExecutionError('WEB_PROVIDER_ERROR', 'DeepSeek 未返回 web_search_tool_result，辅助正文不能作为搜索结果。')
  const snippets = new Map<string, string[]>()
  parsed.content
    .filter((block) => block.type === 'text')
    .flatMap((block) => block.citations ?? [])
    .forEach((citation) => {
      const url = citation.url ? webLinkUrl(citation.url) : null
      const text = citation.cited_text?.trim()
      if (url && text) snippets.set(url, [...(snippets.get(url) ?? []), text])
    })
  const sources = new Map<string, WebSource>()
  blocks.forEach((block) => {
    if (!Array.isArray(block.content)) throw new ToolExecutionError('WEB_PROVIDER_ERROR', 'DeepSeek 原生搜索返回错误或无效结果块。')
    parseDto(SearchItemsSchema, block.content)
      .filter((item) => item.type === 'web_search_result')
      .forEach((item) => {
        const url = webLinkUrl(item.url)
        if (!url || url.length > 2048 || sources.has(url)) return
        const snippet = [...new Set(snippets.get(url) ?? [])].join('\n').slice(0, 10000)
        const summary = snippet.replace(/\s+/gu, ' ').trim()
        sources.set(url, {
          url,
          title: (item.title?.trim() || new URL(url).hostname).slice(0, 1000),
          ...(item.page_age?.trim() ? { publishedAt: item.page_age.trim().slice(0, 200) } : {}),
          ...(snippet ? { snippet, summary: summary.length > webDefaults.summaryMaxChars ? `${summary.slice(0, webDefaults.summaryMaxChars - 1).replace(/[\uD800-\uDBFF]$/, '')}…` : summary } : {}),
        })
      })
  })
  return { sources: [...sources.values()].slice(0, webDefaults.maxResults), truncated: sources.size > webDefaults.maxResults }
}

const createDeepSeekAttempt = (query: string, endpoint: string, options: DeepSeekOptions): WebSearchResult['usage'][number] => ({
  query,
  endpoint,
  model: options.model,
  inputTokens: null,
  outputTokens: null,
  cacheReadTokens: null,
  cacheWriteTokens: null,
  searches: null,
})

const deepSeekFetchOptions = (options: DeepSeekOptions, query: string, signal: AbortSignal) => ({
  method: 'POST' as const,
  redirect: 'error' as const,
  signal,
  headers: {
    'x-api-key': options.key,
    authorization: `Bearer ${options.key}`,
    'anthropic-version': webDefaults.apiVersion,
    'content-type': 'application/json',
    accept: 'application/json',
    'user-agent': 'TwilightHarness/0.0.1',
  },
  body: JSON.stringify({
    model: options.model,
    max_tokens: options.maxTokens,
    messages: [{ role: 'user', content: [{ type: 'text', text: `Perform a web search for the query: ${query}` }] }],
    tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: options.maxUses }],
    thinking: { type: 'disabled' },
  }),
})

const requestDeepSeekQuery = async (
  options: DeepSeekOptions,
  query: string,
  endpoint: string,
  batchSignal: AbortSignal,
  controller: AbortController,
  usage: WebSearchResult['usage'],
  batch: DeepSeekBatch,
): Promise<Pick<WebSearchResult, 'sources' | 'truncated'>> => {
  try {
    batchSignal.throwIfAborted()
    const { fetch } = await import('undici')
    batchSignal.throwIfAborted()
    const attempt = createDeepSeekAttempt(query, endpoint, options)
    usage.push(attempt)
    const response = await fetch(endpoint, deepSeekFetchOptions(options, query, batchSignal))
    if (!response.ok) {
      await response.body?.cancel()
      throw new ToolExecutionError('WEB_PROVIDER_ERROR', `DeepSeek 搜索 HTTP ${response.status}；请检查本机设置 → 网页检索中的独立端点和凭据。`)
    }
    const read = await readWebBody(response, webDefaults.maxResponseBytes, false)
    return mapDeepSeekSearch(JSON.parse(read.bytes.toString('utf8')) as unknown, (reported) => {
      attempt.inputTokens = reported?.input_tokens ?? null
      attempt.outputTokens = reported?.output_tokens ?? null
      attempt.cacheReadTokens = reported?.cache_read_input_tokens ?? null
      attempt.cacheWriteTokens = reported?.cache_creation_input_tokens ?? null
      attempt.searches = reported?.server_tool_use?.web_search_requests ?? null
    })
  } catch (error: unknown) {
    if (!controller.signal.aborted) {
      batch.failure = error
      controller.abort()
    }
    throw error
  }
}

const deepSeekSearchBatch = async (settings: DeepSeekSettings, queries: string[], signal: AbortSignal, usage: WebSearchResult['usage']): Promise<WebSearchResult> => {
  const options = await settings.resolve()
  signal.throwIfAborted()
  const endpoint = `${options.baseURL}/messages`
  const controller = new AbortController()
  const batchSignal = AbortSignal.any([signal, controller.signal])
  const batch: DeepSeekBatch = {}
  const results = await Promise.allSettled([...new Set(queries)].map((query) => requestDeepSeekQuery(options, query, endpoint, batchSignal, controller, usage, batch)))
  if (batch.failure !== undefined) throw batch.failure
  const values = results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []))
  const ranked = Array.from({ length: webDefaults.maxResults }, (_, rank) => values.flatMap((result) => (result.sources[rank] ? [result.sources[rank]!] : []))).flat()
  const sources = [...new Map(ranked.map((source) => [source.url, source])).values()]
  return {
    kind: 'search',
    provider: 'deepseek-official',
    queries: [...new Set(queries)],
    sources: sources.slice(0, webDefaults.maxResults),
    truncated: sources.length > webDefaults.maxResults || values.some((result) => result.truncated),
    usage,
  }
}

const searchDeepSeek = async (settings: DeepSeekSettings, queries: string[], signal: AbortSignal): Promise<WebSearchResult> => {
  const usage: WebSearchResult['usage'] = []
  try {
    return await withWebDeadline(signal, webDefaults.timeoutMs, 'SEARCH', (deadlineSignal) => deepSeekSearchBatch(settings, queries, deadlineSignal, usage))
  } catch (error: unknown) {
    throw new WebSearchError(error, usage)
  }
}

/** The selected DSH Messages provider; capture endpoint/key together for every call, with no fallback. */
export const createDeepSeekSearchProvider = (settings: DeepSeekSettings): WebSearchProvider => ({
  id: 'deepseek-official',
  ready: () => settings.view().ready,
  search: (queries, signal) => searchDeepSeek(settings, queries, signal),
})
