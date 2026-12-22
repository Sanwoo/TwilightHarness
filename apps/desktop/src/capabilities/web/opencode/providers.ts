/**
 * Module: capabilities/web/opencode/providers
 * Responsibility: OpenCode v2.6.6 websearch provider endpoints, request shapes and response parsing.
 * Boundary: copied provider behavior from OpenCode (MIT). Only imports/runtime plumbing are adapted to Twilight; provider logic stays 1:1.
 */
import type { Static, TSchema } from 'typebox'
import type { WebSearchVendorKind } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'
import { mcpCall, postJson, readResponseBody, WebSearchHttpError, withTimeout, type OpenCodeHttp } from './mcp.ts'
import {
  McpTextOutputSchema,
  ParallelOutputSchema,
  PerplexityOutputSchema,
  TavilyOutputSchema,
  parseExaResults,
  parseFirecrawlResponse,
  parseParallelResponse,
  parsePerplexityResponse,
  parseTavilyResponse,
  parseTinyFishResponse,
  type OpenCodeSearchHit,
} from './responses.ts'

export type { OpenCodeSearchHit } from './responses.ts'

export const OPENCODE_USER_AGENT = 'opencode/latest/2.6.6/desktop'

export interface OpenCodeCredential {
  type: 'key'
  key: string
}
export interface OpenCodeSearchProvider {
  id: WebSearchVendorKind
  name: string
  env: string
  requiresKey?: boolean
  execute: (query: string, credential: OpenCodeCredential | undefined, http: OpenCodeHttp, signal: AbortSignal) => Promise<OpenCodeSearchHit[]>
}

const requestJson = async <T extends TSchema>(http: OpenCodeHttp, url: string, body: unknown, headers: Record<string, string>, signal: AbortSignal, label: string, output: T): Promise<Static<T>> =>
  withTimeout(label, signal, async (timeoutSignal): Promise<Static<T>> => {
    const request = postJson(url, body, headers, 'application/json')
    const response = await http.fetch(request.url, { ...request.init, signal: timeoutSignal })
    if (!response.ok) {
      await response.body?.cancel()
      throw new WebSearchHttpError(response.status, response.headers)
    }
    const parsed = JSON.parse(await readResponseBody(response)) as unknown
    return parseDto(output, parsed)
  })

const exaEndpoint = 'https://mcp.exa.ai/mcp'
const exa: OpenCodeSearchProvider = {
  id: 'exa',
  name: 'Exa',
  env: 'EXA_API_KEY',
  execute: async (query, credential, http, signal) => {
    const url = new URL(exaEndpoint)
    if (credential?.type === 'key') url.searchParams.set('exaApiKey', credential.key)
    const result = await mcpCall(http, url.toString(), 'web_search_exa', { query, numResults: 8 }, {}, signal, McpTextOutputSchema)
    const content = result?.content.find((item) => item.text)
    return content?.text ? parseExaResults(content.text) : []
  },
}

const firecrawl: OpenCodeSearchProvider = {
  id: 'firecrawl',
  name: 'Firecrawl',
  env: 'FIRECRAWL_API_KEY',
  execute: async (query, credential, http, signal) => {
    const result = await mcpCall(
      http,
      'https://mcp.firecrawl.dev/v2/mcp',
      'firecrawl_search',
      { query, limit: 8 },
      {
        'User-Agent': OPENCODE_USER_AGENT,
        ...(credential?.type === 'key' ? { Authorization: `Bearer ${credential.key}` } : {}),
      },
      signal,
      McpTextOutputSchema,
    )
    const content = result?.content.find((item) => item.text)
    return content?.text ? parseFirecrawlResponse(content.text) : []
  },
}

const parallel: OpenCodeSearchProvider = {
  id: 'parallel',
  name: 'Parallel',
  env: 'PARALLEL_API_KEY',
  execute: async (query, credential, http, signal) => {
    const result = await mcpCall(
      http,
      'https://search.parallel.ai/mcp',
      'web_search',
      { objective: query, search_queries: [query] },
      {
        'User-Agent': OPENCODE_USER_AGENT,
        ...(credential?.type === 'key' ? { Authorization: `Bearer ${credential.key}` } : {}),
      },
      signal,
      ParallelOutputSchema,
    )
    return result ? parseParallelResponse(result) : []
  },
}

const perplexity: OpenCodeSearchProvider = {
  id: 'perplexity',
  name: 'Perplexity',
  env: 'PERPLEXITY_API_KEY',
  requiresKey: true,
  execute: async (query, credential, http, signal) => {
    const parsed = await requestJson(
      http,
      'https://api.perplexity.ai/search',
      { query, max_results: 8 },
      {
        'User-Agent': OPENCODE_USER_AGENT,
        'X-Pplx-Integration': 'opencode/2.6.6',
        ...(credential?.type === 'key' ? { Authorization: `Bearer ${credential.key}` } : {}),
      },
      signal,
      'Perplexity web search',
      PerplexityOutputSchema,
    )
    return parsePerplexityResponse(parsed)
  },
}

const tavily: OpenCodeSearchProvider = {
  id: 'tavily',
  name: 'Tavily',
  env: 'TAVILY_API_KEY',
  execute: async (query, credential, http, signal) => {
    const parsed = await requestJson(
      http,
      'https://api.tavily.com/search',
      { query, search_depth: 'basic', chunks_per_source: 3, max_results: 8 },
      {
        'User-Agent': OPENCODE_USER_AGENT,
        'X-Client-Name': 'opencode2',
        ...(credential?.type === 'key' ? { Authorization: `Bearer ${credential.key}` } : { 'X-Tavily-Access-Mode': 'keyless' }),
      },
      signal,
      'Tavily web search',
      TavilyOutputSchema,
    )
    return parseTavilyResponse(parsed)
  },
}

const tinyfishEndpoint = 'https://agent.tinyfish.ai/mcp'
const tinyfish: OpenCodeSearchProvider = {
  id: 'tinyfish',
  name: 'TinyFish',
  env: 'TINYFISH_API_KEY',
  execute: async (query, credential, http, signal) => {
    const headers: Record<string, string> = {
      'User-Agent': OPENCODE_USER_AGENT,
      ...(credential?.type === 'key' ? { 'X-API-Key': credential.key } : { 'X-TinyFish-Access-Mode': 'keyless' }),
    }
    const session = credential?.type === 'key' ? await initializeTinyfish(http, headers, signal) : undefined
    const result = await mcpCall(http, tinyfishEndpoint, 'search', { query }, { ...headers, ...(session === undefined ? {} : { 'Mcp-Session-Id': session }) }, signal, McpTextOutputSchema)
    const content = result?.content.find((item) => item.text)
    return content?.text ? parseTinyFishResponse(content.text) : []
  },
}

const initializeTinyfish = (http: OpenCodeHttp, headers: Record<string, string>, signal: AbortSignal): Promise<string> =>
  withTimeout('TinyFish initialize', signal, async (timeoutSignal): Promise<string> => {
    const init = postJson(
      tinyfishEndpoint,
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'opencode', version: '1.0' },
        },
      },
      headers,
    )
    const response = await http.fetch(init.url, { ...init.init, signal: timeoutSignal })
    if (!response.ok) {
      await response.body?.cancel()
      throw new WebSearchHttpError(response.status, response.headers)
    }
    await readResponseBody(response)
    const session = response.headers.get('mcp-session-id')
    if (session === null) throw new Error('TinyFish MCP initialize did not return an Mcp-Session-Id header')
    const initialized = postJson(tinyfishEndpoint, { jsonrpc: '2.0', method: 'notifications/initialized' }, { ...headers, 'Mcp-Session-Id': session })
    const notification = await http.fetch(initialized.url, { ...initialized.init, signal: timeoutSignal })
    if (!notification.ok) {
      await notification.body?.cancel()
      throw new WebSearchHttpError(notification.status, notification.headers)
    }
    await notification.body?.cancel()
    return session
  })

/** OpenCode v2.6.6 provider registration order. Perplexity requires a key; the rest are keyless. */
export const openCodeSearchProviders: readonly OpenCodeSearchProvider[] = [exa, firecrawl, parallel, perplexity, tavily, tinyfish]
export const openCodeKeylessProviders: readonly OpenCodeSearchProvider[] = openCodeSearchProviders.filter((provider): boolean => !provider.requiresKey)
