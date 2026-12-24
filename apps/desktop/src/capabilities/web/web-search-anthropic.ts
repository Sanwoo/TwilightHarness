/**
 * Module: capabilities/web/web-search-anthropic
 * Responsibility: generic Anthropic Messages-compatible server-side web_search adapter.
 * Boundary: main-process HTTP adapter for user-configured endpoint; never reuses chat credentials.
 */
import { Type } from 'typebox'
import { type WebSearchResult, type WebSource, WebOptionalTextSchema, webDefaults } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'
import { webLinkUrl } from '@workspace/shared/resources'
import { readWebBody } from './web-http.ts'
import { runOwnSearchBatch } from './web-search-batch.ts'
import { addSource } from './web-search-results.ts'
import type { ResolvedOwnSearch } from './web-search-own-types.ts'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'

const usageCount = Type.Optional(Type.Integer({ minimum: 0 }))
const ResponseSchema = Type.Object({
  content: Type.Array(
    Type.Object({
      type: Type.String(),
      content: Type.Optional(Type.Unknown()),
      citations: Type.Optional(Type.Array(Type.Object({ url: WebOptionalTextSchema, cited_text: WebOptionalTextSchema }))),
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
const SearchItemsSchema = Type.Array(Type.Object({ type: Type.String(), url: Type.String(), title: WebOptionalTextSchema, page_age: WebOptionalTextSchema }))

/** Validate at the wire boundary. Reply prose is deliberately absent from the accepted source projection. */
const mapAnthropicSearch = (payload: unknown, reportUsage?: (usage: WireUsage) => void): Pick<WebSearchResult, 'sources' | 'truncated'> => {
  const parsed = parseDto(ResponseSchema, payload)
  reportUsage?.(parsed.usage)
  const blocks = parsed.content.filter((block) => block.type === 'web_search_tool_result')
  if (!blocks.length) throw new ToolExecutionError('WEB_PROVIDER_ERROR', '搜索端点未返回 web_search_tool_result，辅助正文不能作为搜索结果。')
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
    if (!Array.isArray(block.content)) throw new ToolExecutionError('WEB_PROVIDER_ERROR', '搜索端点返回错误或无效结果块。')
    parseDto(SearchItemsSchema, block.content)
      .filter((item) => item.type === 'web_search_result')
      .forEach((item) => {
        addSource(sources, {
          url: item.url,
          ...(item.title ? { title: item.title } : {}),
          content: [...new Set(snippets.get(webLinkUrl(item.url) ?? item.url) ?? [])].join('\n').slice(0, 10000),
          ...(item.page_age ? { publishedAt: item.page_age } : {}),
        })
      })
  })
  return { sources: [...sources.values()].slice(0, webDefaults.maxResults), truncated: sources.size > webDefaults.maxResults }
}

const createAnthropicAttempt = (query: string, endpoint: string, options: ResolvedOwnSearch): WebSearchResult['usage'][number] => ({
  query,
  endpoint,
  model: options.config.kind === 'anthropic-messages' ? options.config.model : '',
  inputTokens: null,
  outputTokens: null,
  cacheReadTokens: null,
  cacheWriteTokens: null,
  searches: null,
})

const anthropicFetchOptions = (options: ResolvedOwnSearch, query: string, signal: AbortSignal) => {
  const config = options.config
  if (config.kind !== 'anthropic-messages' || !options.key) throw new ToolExecutionError('WEB_PROVIDER_CREDENTIAL_MISSING', '未配置搜索凭据。')
  return {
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
      model: config.model,
      max_tokens: config.maxTokens,
      messages: [{ role: 'user', content: [{ type: 'text', text: `Perform a web search for the query: ${query}` }] }],
      tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: config.maxUses }],
      thinking: { type: 'disabled' },
    }),
  }
}

const requestAnthropicQuery = async (
  options: ResolvedOwnSearch,
  query: string,
  endpoint: string,
  signal: AbortSignal,
  usage: WebSearchResult['usage'],
): Promise<Pick<WebSearchResult, 'sources' | 'truncated'>> => {
  signal.throwIfAborted()
  const { fetch } = await import('undici')
  signal.throwIfAborted()
  const attempt = createAnthropicAttempt(query, endpoint, options)
  usage.push(attempt)
  const response = await fetch(endpoint, anthropicFetchOptions(options, query, signal))
  if (!response.ok) {
    await response.body?.cancel()
    throw new ToolExecutionError('WEB_PROVIDER_ERROR', `搜索 HTTP ${response.status}；请检查本机设置 → 网页检索中的端点和凭据。`)
  }
  const read = await readWebBody(response, webDefaults.maxResponseBytes, false)
  return mapAnthropicSearch(JSON.parse(read.bytes.toString('utf8')) as unknown, (reported) => {
    attempt.inputTokens = reported?.input_tokens ?? null
    attempt.outputTokens = reported?.output_tokens ?? null
    attempt.cacheReadTokens = reported?.cache_read_input_tokens ?? null
    attempt.cacheWriteTokens = reported?.cache_creation_input_tokens ?? null
    attempt.searches = reported?.server_tool_use?.web_search_requests ?? null
  })
}

export const searchAnthropicMessages = async (options: ResolvedOwnSearch, queries: string[], signal: AbortSignal): Promise<WebSearchResult> => {
  if (options.config.kind !== 'anthropic-messages' || !options.key) throw new ToolExecutionError('WEB_PROVIDER_CREDENTIAL_MISSING', '未配置搜索凭据。')
  const providerID = options.config.kind
  const endpoint = `${options.config.baseURL}/messages`
  const usage: WebSearchResult['usage'] = []
  return runOwnSearchBatch(queries, providerID, signal, usage, (query, batchSignal) => requestAnthropicQuery(options, query, endpoint, batchSignal, usage))
}
