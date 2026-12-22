/**
 * Module: capabilities/web/web-search-own
 * Responsibility: user-configured search providers (OpenAI Responses, custom HTTP and copied OpenCode vendor keys).
 * Boundary: independent main-process adapter using the configured remote search endpoint; never reuses chat provider credentials.
 */
import { Type } from 'typebox'
import { type WebSearchResult, type WebSource, webDefaults } from '@workspace/shared/capabilities'
import { matchesSchema } from '@workspace/shared/common'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'
import { readWebBody, withWebDeadline } from './web-http.ts'
import { createOpenCodeSearchEngine, OpenCodeRequestError } from './opencode/engine.ts'
import { mcpHttp } from './opencode/http.ts'
import { openCodeSearchProviders, type OpenCodeCredential } from './opencode/providers.ts'
import { combineSearchValues, openCodeHitToSource, addSource } from './web-search-results.ts'
import { searchAnthropicMessages } from './web-search-anthropic.ts'
import type { ResolvedOwnSearch, WebSearchOwnFn } from './web-search-own-types.ts'
import { abortedWebSearchError, WebSearchError } from './web-search-error.ts'

export type { ResolvedOwnSearch, WebSearchOwnFn } from './web-search-own-types.ts'

const mapOpenAiResponses = (payload: unknown): { sources: WebSource[]; truncated: boolean } => {
  const sources = new Map<string, WebSource>()
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(visit)
      return
    }
    if (!value || typeof value !== 'object') return
    const record = value as Record<string, unknown>
    if (record.type === 'url_citation' && typeof record.url === 'string') addSource(sources, { url: record.url, ...(typeof record.title === 'string' ? { title: record.title } : {}) })
    Object.values(record).forEach(visit)
  }
  visit(payload)
  if (!sources.size) throw new ToolExecutionError('WEB_PROVIDER_ERROR', 'OpenAI Responses 未返回 web_search 的 URL 引用；请确认端点支持 hosted web_search 工具。')
  return { sources: [...sources.values()].slice(0, webDefaults.maxResults), truncated: sources.size > webDefaults.maxResults }
}

const requestOpenAiQuery = async (
  options: ResolvedOwnSearch,
  endpoint: string,
  query: string,
  deadlineSignal: AbortSignal,
  usage: WebSearchResult['usage'],
): Promise<{ sources: WebSource[]; truncated: boolean }> => {
  const config = options.config
  if (config.kind !== 'openai-responses' || !options.key) throw new ToolExecutionError('WEB_PROVIDER_CREDENTIAL_MISSING', '未配置搜索凭据。')
  deadlineSignal.throwIfAborted()
  const { fetch } = await import('undici')
  const attempt = { query, endpoint, model: config.model, inputTokens: null as number | null, outputTokens: null as number | null, cacheReadTokens: null, cacheWriteTokens: null, searches: null }
  usage.push(attempt)
  const response = await fetch(endpoint, {
    method: 'POST',
    redirect: 'error',
    signal: deadlineSignal,
    headers: {
      authorization: `Bearer ${options.key}`,
      'content-type': 'application/json',
      accept: 'application/json',
      'user-agent': 'TwilightHarness/0.0.1',
    },
    body: JSON.stringify({
      model: config.model,
      input: `Perform a web search for the query: ${query}`,
      tools: [{ type: 'web_search' }],
      max_output_tokens: config.maxTokens,
    }),
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new ToolExecutionError('WEB_PROVIDER_ERROR', `OpenAI Responses 搜索 HTTP ${response.status}；请检查端点、模型和凭据，或确认上游支持 hosted web_search。`)
  }
  const read = await readWebBody(response, webDefaults.maxResponseBytes, false)
  const payload = JSON.parse(read.bytes.toString('utf8')) as unknown
  if (payload && typeof payload === 'object' && 'usage' in payload && payload.usage && typeof payload.usage === 'object') {
    const reported = payload.usage as { input_tokens?: unknown; output_tokens?: unknown }
    attempt.inputTokens = typeof reported.input_tokens === 'number' ? reported.input_tokens : null
    attempt.outputTokens = typeof reported.output_tokens === 'number' ? reported.output_tokens : null
  }
  return mapOpenAiResponses(payload)
}

const openAiResponses = async (options: ResolvedOwnSearch, queries: string[], signal: AbortSignal): Promise<WebSearchResult> => {
  const config = options.config
  if (config.kind !== 'openai-responses' || !options.key) throw new ToolExecutionError('WEB_PROVIDER_CREDENTIAL_MISSING', '未配置搜索凭据。')
  const providerID = config.kind
  const endpoint = `${config.baseURL}/responses`
  const usage: WebSearchResult['usage'] = []
  const controller = new AbortController()
  try {
    return await withWebDeadline(signal, webDefaults.timeoutMs, 'SEARCH', async (deadlineSignal) => {
      const unique = [...new Set(queries)]
      const batchSignal = AbortSignal.any([deadlineSignal, controller.signal])
      let failure: unknown
      const attempts = await Promise.allSettled(
        unique.map(async (query) => {
          try {
            return await requestOpenAiQuery(options, endpoint, query, batchSignal, usage)
          } catch (error: unknown) {
            if (!controller.signal.aborted) {
              failure = error
              controller.abort()
            }
            throw error
          }
        }),
      )
      if (failure !== undefined) throw failure
      return combineSearchValues(
        attempts.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : [])),
        unique,
        providerID,
        usage,
      )
    })
  } catch (error: unknown) {
    throw new WebSearchError(error, usage, providerID)
  }
}

const optionalCustomText = Type.Optional(Type.Union([Type.String(), Type.Null()]))
const CustomSearchResponseSchema = Type.Object({
  results: Type.Array(
    Type.Object({
      url: Type.String({ minLength: 1 }),
      title: optionalCustomText,
      snippet: optionalCustomText,
      content: optionalCustomText,
      publishedAt: optionalCustomText,
      date: optionalCustomText,
    }),
  ),
})

const mapCustomSearch = (payload: unknown): { sources: WebSource[]; truncated: boolean } => {
  if (!matchesSchema(CustomSearchResponseSchema, payload)) throw new ToolExecutionError('WEB_PROVIDER_ERROR', '自定义搜索响应格式无效；需要 results 数组及有效的 url。')
  const sources = new Map<string, WebSource>()
  payload.results.forEach((row) => {
    const content = row.snippet ?? row.content ?? undefined
    const publishedAt = row.publishedAt ?? row.date ?? undefined
    addSource(sources, {
      url: row.url,
      ...(row.title ? { title: row.title } : {}),
      ...(content ? { content } : {}),
      ...(publishedAt ? { publishedAt } : {}),
    })
  })
  return { sources: [...sources.values()].slice(0, webDefaults.maxResults), truncated: sources.size > webDefaults.maxResults }
}

const requestCustomQuery = async (options: ResolvedOwnSearch, query: string, deadlineSignal: AbortSignal): Promise<{ sources: WebSource[]; truncated: boolean }> => {
  const config = options.config
  if (config.kind !== 'custom-http') throw new ToolExecutionError('WEB_PROVIDER_ERROR', '搜索配置不是自定义 HTTP 服务。')
  deadlineSignal.throwIfAborted()
  if ((config.auth === 'bearer' || config.auth === 'x-api-key') && !options.key) throw new ToolExecutionError('WEB_PROVIDER_CREDENTIAL_MISSING', '未配置搜索凭据。')
  const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json', 'user-agent': 'TwilightHarness/0.0.1' }
  if (config.auth === 'bearer' && options.key) headers.authorization = `Bearer ${options.key}`
  if (config.auth === 'x-api-key' && options.key) headers['x-api-key'] = options.key
  const { fetch } = await import('undici')
  const response = await fetch(config.baseURL, { method: 'POST', redirect: 'error', signal: deadlineSignal, headers, body: JSON.stringify({ query }) })
  if (!response.ok) {
    await response.body?.cancel()
    throw new ToolExecutionError('WEB_PROVIDER_ERROR', `自定义搜索 HTTP ${response.status}。`)
  }
  return mapCustomSearch(JSON.parse((await readWebBody(response, webDefaults.maxResponseBytes, false)).bytes.toString('utf8')) as unknown)
}

const customHttp = async (options: ResolvedOwnSearch, queries: string[], signal: AbortSignal): Promise<WebSearchResult> => {
  const config = options.config
  if (config.kind !== 'custom-http') throw new ToolExecutionError('WEB_PROVIDER_ERROR', '搜索配置不是自定义 HTTP 服务。')
  const providerID = config.kind
  const usage: WebSearchResult['usage'] = []
  const controller = new AbortController()
  try {
    return await withWebDeadline(signal, webDefaults.timeoutMs, 'SEARCH', async (deadlineSignal) => {
      const unique = [...new Set(queries)]
      const batchSignal = AbortSignal.any([deadlineSignal, controller.signal])
      let failure: unknown
      const attempts = await Promise.allSettled(
        unique.map(async (query) => {
          try {
            return await requestCustomQuery(options, query, batchSignal)
          } catch (error: unknown) {
            if (!controller.signal.aborted) {
              failure = error
              controller.abort()
            }
            throw error
          }
        }),
      )
      if (failure !== undefined) throw failure
      return combineSearchValues(
        attempts.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : [])),
        unique,
        providerID,
        usage,
      )
    })
  } catch (error: unknown) {
    throw new WebSearchError(error, usage, providerID)
  }
}

const searchVendorKeyed = async (options: ResolvedOwnSearch, queries: string[], signal: AbortSignal): Promise<WebSearchResult> => {
  const config = options.config
  if (!('kind' in config) || !openCodeSearchProviders.some((provider) => provider.id === config.kind)) throw new ToolExecutionError('WEB_PROVIDER_ERROR', '搜索配置不是内置搜索 provider。')
  if (!options.key) throw new ToolExecutionError('WEB_PROVIDER_CREDENTIAL_MISSING', '未配置搜索凭据。')
  const provider = openCodeSearchProviders.find((row) => row.id === config.kind)!
  const credential: OpenCodeCredential = { type: 'key', key: options.key }
  const engine = createOpenCodeSearchEngine([provider], mcpHttp())
  const unique = [...new Set(queries)]
  try {
    const response = await engine.searchMany(unique, { selection: provider.id, credential: () => credential, signal })
    const results = response.results.map((hits) => {
      const sources = new Map<string, WebSource>()
      for (const hit of hits) openCodeHitToSource(hit, sources)
      return { sources: [...sources.values()], truncated: false }
    })
    return combineSearchValues(results, unique, provider.id, [])
  } catch (error: unknown) {
    if (signal.aborted) throw abortedWebSearchError(provider.id)
    if (error instanceof OpenCodeRequestError) throw new WebSearchError(error.cause, [], provider.id)
    throw new WebSearchError(error, [], provider.id)
  }
}

export const searchOwnProvider: WebSearchOwnFn = async (options, queries, signal) => {
  const kind = options.config.kind
  if (kind === 'anthropic-messages') return searchAnthropicMessages(options, queries, signal)
  if (kind === 'openai-responses') return openAiResponses(options, queries, signal)
  if (kind === 'custom-http') return customHttp(options, queries, signal)
  return searchVendorKeyed(options, queries, signal)
}
