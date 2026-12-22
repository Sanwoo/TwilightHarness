import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Response } from 'undici'
import type { WebSearchConfig, WebSettings } from '@workspace/shared/capabilities'
import { createOpenCodeSearchEngine, OpenCodeProviderNotFoundError, OpenCodeRequestError } from '../src/capabilities/web/opencode/engine.ts'
import { WebSearchHttpError, WebSearchMcpToolError, type OpenCodeHttp } from '../src/capabilities/web/opencode/mcp.ts'
import { OPENCODE_USER_AGENT, openCodeKeylessProviders, openCodeSearchProviders, type OpenCodeSearchProvider } from '../src/capabilities/web/opencode/providers.ts'
import { createWebSearchProvider } from '../src/capabilities/web/web-search.ts'
import type { WebSearchOwnFn } from '../src/capabilities/web/web-search-own.ts'
import { WebSearchError } from '../src/capabilities/web/web-search-error.ts'
import type { WebSettingsStore } from '../src/capabilities/web/web-settings.ts'
import { ToolExecutionError } from '../src/execution/tools/tool-registry.ts'

interface Call {
  url: string
  headers: Record<string, string>
  body: unknown
}

const recorder = (handler: (call: Call, index: number) => Response): { http: OpenCodeHttp; calls: Call[] } => {
  const calls: Call[] = []
  return {
    calls,
    http: {
      fetch: async (url, init) => {
        const call = { url, headers: (init?.headers ?? {}) as Record<string, string>, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined }
        calls.push(call)
        return handler(call, calls.length - 1)
      },
    },
  }
}

const mcpResult = (result: unknown): Response => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }), { status: 200, headers: { 'content-type': 'application/json' } })
const mcpSseResult = (result: unknown): Response =>
  new Response(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result })}\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } })
const signal = (): AbortSignal => AbortSignal.timeout(2000)
const providerById = (id: string): OpenCodeSearchProvider => openCodeSearchProviders.find((provider) => provider.id === id)!

test('OpenCode keyless Exa uses the exact MCP endpoint/tool/arguments and SSE parsing', async (): Promise<void> => {
  assert.equal(OPENCODE_USER_AGENT, 'opencode/latest/2.6.6/desktop')
  const { http, calls } = recorder(() =>
    mcpSseResult({
      content: [
        {
          type: 'text',
          text: 'URL: https://example.com/a\nTitle: Example A\nPublished: 2026-01-02T00:00:00Z\nHighlights:\nhello world\n\n---\n\nURL: https://example.com/b\nTitle: Example B\nPublished: N/A\nText:\nsecond snippet',
        },
      ],
    }),
  )
  const engine = createOpenCodeSearchEngine(openCodeKeylessProviders, http)
  const response = await engine.search('test query', { selection: 'exa', signal: signal() })
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.url, 'https://mcp.exa.ai/mcp')
  assert.equal(calls[0]?.headers.authorization, undefined)
  assert.equal(calls[0]?.headers.accept, 'application/json, text/event-stream')
  assert.deepEqual(calls[0]?.body, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'web_search_exa', arguments: { query: 'test query', numResults: 8 } } })
  assert.equal(response.providerID, 'exa')
  assert.deepEqual(
    response.results.map((row) => [row.url, row.title, row.content]),
    [
      ['https://example.com/a', 'Example A', 'hello world'],
      ['https://example.com/b', 'Example B', 'second snippet'],
    ],
  )
  assert.ok(typeof response.results[0]?.time.published === 'number')
  assert.equal(response.results[1]?.time.published, undefined)
})

test('OpenCode keyless providers keep Firecrawl, Parallel, Tavily and TinyFish keyless request shapes', async (): Promise<void> => {
  const firecrawl = recorder(() => mcpResult({ content: [{ type: 'text', text: JSON.stringify({ data: { web: [{ url: 'https://fc.example', title: 'FC', description: 'fc snippet' }] } }) }] }))
  const fc = await createOpenCodeSearchEngine([providerById('firecrawl')], firecrawl.http).search('fc query', { selection: 'firecrawl', signal: signal() })
  assert.equal(firecrawl.calls[0]?.url, 'https://mcp.firecrawl.dev/v2/mcp')
  assert.equal(firecrawl.calls[0]?.headers['User-Agent'], OPENCODE_USER_AGENT)
  assert.equal(firecrawl.calls[0]?.headers.authorization, undefined)
  assert.deepEqual(firecrawl.calls[0]?.body, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'firecrawl_search', arguments: { query: 'fc query', limit: 8 } } })
  assert.deepEqual(fc.results, [{ url: 'https://fc.example', title: 'FC', content: 'fc snippet', time: {} }])

  const parallel = recorder(() =>
    mcpResult({
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: { results: [{ url: 'https://parallel.example', title: 'P', publish_date: '2026-02-03T00:00:00Z', excerpts: ['one', 'two'] }] },
    }),
  )
  const par = await createOpenCodeSearchEngine([providerById('parallel')], parallel.http).search('par query', { selection: 'parallel', signal: signal() })
  assert.equal(parallel.calls[0]?.url, 'https://search.parallel.ai/mcp')
  assert.equal(parallel.calls[0]?.headers['User-Agent'], OPENCODE_USER_AGENT)
  assert.equal(parallel.calls[0]?.headers.authorization, undefined)
  assert.deepEqual(parallel.calls[0]?.body, {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'web_search', arguments: { objective: 'par query', search_queries: ['par query'] } },
  })
  assert.equal(par.results[0]?.content, 'one\n\ntwo')
  assert.ok(typeof par.results[0]?.time.published === 'number')

  const tavily = recorder(() => new Response(JSON.stringify({ results: [{ title: 'T', url: 'https://tavily.example', content: 'tav snippet' }] }), { status: 200 }))
  const tav = await createOpenCodeSearchEngine([providerById('tavily')], tavily.http).search('tav query', { selection: 'tavily', signal: signal() })
  assert.equal(tavily.calls[0]?.url, 'https://api.tavily.com/search')
  assert.equal(tavily.calls[0]?.headers['User-Agent'], OPENCODE_USER_AGENT)
  assert.equal(tavily.calls[0]?.headers['X-Client-Name'], 'opencode2')
  assert.equal(tavily.calls[0]?.headers['X-Tavily-Access-Mode'], 'keyless')
  assert.equal(tavily.calls[0]?.headers.authorization, undefined)
  assert.deepEqual(tavily.calls[0]?.body, { query: 'tav query', search_depth: 'basic', chunks_per_source: 3, max_results: 8 })
  assert.deepEqual(tav.results, [{ url: 'https://tavily.example', title: 'T', content: 'tav snippet', time: {} }])

  const tiny = recorder(() => mcpResult({ content: [{ type: 'text', text: JSON.stringify({ results: [{ url: 'https://tiny.example', title: 'TF', snippet: 'tiny snippet' }] }) }] }))
  const tf = await createOpenCodeSearchEngine([providerById('tinyfish')], tiny.http).search('tiny query', { selection: 'tinyfish', signal: signal() })
  assert.equal(tiny.calls.length, 1)
  assert.equal(tiny.calls[0]?.url, 'https://agent.tinyfish.ai/mcp')
  assert.equal(tiny.calls[0]?.headers['User-Agent'], OPENCODE_USER_AGENT)
  assert.equal(tiny.calls[0]?.headers['X-TinyFish-Access-Mode'], 'keyless')
  assert.equal(tiny.calls[0]?.headers['X-API-Key'], undefined)
  assert.deepEqual(tiny.calls[0]?.body, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search', arguments: { query: 'tiny query' } } })
  assert.deepEqual(tf.results, [{ url: 'https://tiny.example', title: 'TF', content: 'tiny snippet', time: {} }])
})

test('OpenCode keyed paths keep credential headers and TinyFish MCP initialization', async (): Promise<void> => {
  const credential = { type: 'key' as const, key: 'test-key' }
  const exa = recorder(() => mcpResult({ content: [{ type: 'text', text: 'URL: https://exa.example\nTitle: E\nText:\nbody' }] }))
  await createOpenCodeSearchEngine([providerById('exa')], exa.http).search('q', { selection: 'exa', credential: () => credential, signal: signal() })
  assert.equal(new URL(exa.calls[0]!.url).searchParams.get('exaApiKey'), 'test-key')

  const tiny = recorder((_call, index) => {
    if (index === 0) return new Response('{}', { status: 200, headers: { 'mcp-session-id': 'session-1' } })
    if (index === 1) return new Response('', { status: 200 })
    return mcpResult({ content: [{ type: 'text', text: JSON.stringify({ results: [{ url: 'https://tiny.example', title: 'TF', snippet: 'body' }] }) }] })
  })
  await createOpenCodeSearchEngine([providerById('tinyfish')], tiny.http).search('q', { selection: 'tinyfish', credential: () => credential, signal: signal() })
  assert.equal(tiny.calls.length, 3)
  assert.equal(tiny.calls[0]?.headers['User-Agent'], OPENCODE_USER_AGENT)
  assert.equal(tiny.calls[0]?.headers['X-API-Key'], 'test-key')
  assert.equal(tiny.calls[1]?.headers['Mcp-Session-Id'], 'session-1')
  assert.equal(tiny.calls[2]?.headers['Mcp-Session-Id'], 'session-1')
  assert.equal(tiny.calls[2]?.headers['X-TinyFish-Access-Mode'], undefined)

  const perplexity = recorder(() => new Response(JSON.stringify({ results: [{ title: 'P', url: 'https://p.example', snippet: 'p body', date: '2026-03-04' }] }), { status: 200 }))
  await createOpenCodeSearchEngine([providerById('perplexity')], perplexity.http).search('q', { selection: 'perplexity', credential: () => credential, signal: signal() })
  assert.equal(perplexity.calls[0]?.headers['User-Agent'], OPENCODE_USER_AGENT)
  assert.equal(perplexity.calls[0]?.headers.Authorization, 'Bearer test-key')
  assert.equal(perplexity.calls[0]?.body && (perplexity.calls[0].body as { max_results?: number }).max_results, 8)
})

test('OpenCode MCP isError becomes ToolError and random mode cools down and fails over', async (): Promise<void> => {
  const failing = recorder(() => mcpResult({ isError: true, content: [{ type: 'text', text: "You've hit Exa's free MCP rate limit" }] }))
  await assert.rejects(
    createOpenCodeSearchEngine([providerById('exa')], failing.http).search('q', { selection: 'exa', signal: signal() }),
    (error: unknown): boolean => error instanceof OpenCodeRequestError && error.cause instanceof WebSearchMcpToolError && /free MCP rate limit/.test(error.cause.message),
  )

  const calls: string[] = []
  const fake = (id: string, fail = false): OpenCodeSearchProvider => ({
    id: id as OpenCodeSearchProvider['id'],
    name: id,
    env: `${id.toUpperCase()}_API_KEY`,
    execute: async (query) => {
      calls.push(`${id}:${query}`)
      if (fail) throw new WebSearchMcpToolError('quota exhausted')
      return [{ url: `https://${id}.example`, title: id, time: {} }]
    },
  })
  const original = Math.random
  Math.random = () => 0
  try {
    const engine = createOpenCodeSearchEngine([fake('exa', true), fake('tavily')], recorder(() => new Response('')).http)
    const first = await engine.search('first', { selection: 'random', sessionID: 'session-1', signal: signal() })
    assert.equal(first.providerID, 'tavily')
    assert.deepEqual(calls, ['exa:first', 'tavily:first'])
    const second = await engine.search('second', { selection: 'random', sessionID: 'session-1', signal: signal() })
    assert.equal(second.providerID, 'tavily')
    assert.deepEqual(calls, ['exa:first', 'tavily:first', 'tavily:second'])
  } finally {
    Math.random = original
  }

  const httpError = new WebSearchHttpError(429, new Headers({ 'retry-after': '2' }) as unknown as import('undici').Headers)
  const rateFake: OpenCodeSearchProvider = {
    id: 'exa',
    name: 'Exa',
    env: 'EXA_API_KEY',
    execute: async () => {
      throw httpError
    },
  }
  const failoverCalls: string[] = []
  const fallbackFake: OpenCodeSearchProvider = {
    id: 'tavily',
    name: 'Tavily',
    env: 'TAVILY_API_KEY',
    execute: async () => {
      failoverCalls.push('tavily')
      return [{ url: 'https://fallback.example', title: 'fallback', time: {} }]
    },
  }
  const originalRandom = Math.random
  Math.random = () => 0
  try {
    const engine = createOpenCodeSearchEngine([rateFake, fallbackFake], recorder(() => new Response('')).http)
    const result = await engine.search('q', { selection: 'random', sessionID: 'rate-session', signal: signal() })
    assert.equal(result.providerID, 'tavily')
    assert.deepEqual(failoverCalls, ['tavily'])
  } finally {
    Math.random = originalRandom
  }
})

test('router uses keyless by default, prefers own API, and falls back to keyless when own fails', async (): Promise<void> => {
  const keylessCalls: string[] = []
  const keylessProvider: OpenCodeSearchProvider = {
    id: 'exa',
    name: 'Exa',
    env: 'EXA_API_KEY',
    execute: async (query) => {
      keylessCalls.push(query)
      return [{ url: `https://keyless.example/${query}`, title: 'Keyless', time: {} }]
    },
  }
  const engine = createOpenCodeSearchEngine([keylessProvider], recorder(() => new Response('')).http)
  const ownCalls: string[] = []
  const ownSearch: WebSearchOwnFn = async (resolved, queries) => {
    ownCalls.push(`${resolved.config.kind}:${queries.join(',')}`)
    return {
      kind: 'search',
      provider: resolved.config.kind,
      queries,
      sources: [{ url: 'https://own.example', title: 'Own' }],
      truncated: false,
      usage: [],
    }
  }
  const settings = (resolved: { config: WebSearchConfig; key: string | null } | Error): WebSettingsStore => ({
    view: () =>
      ({
        revision: 1,
        config: resolved instanceof Error ? { kind: 'anthropic-messages', baseURL: 'https://own.invalid/v1', credentialRef: 'KEY', model: 'm', maxTokens: 1, maxUses: 1 } : resolved.config,
        hasKey: false,
        ready: true,
        activeMode: 'keyless',
        reason: null,
        persistence: 'memory',
        protectedStorage: false,
      }) as WebSettings,
    resolve: async () => {
      if (resolved instanceof Error) throw resolved
      return resolved
    },
    save: async () => {
      throw new Error('not used')
    },
    drain: async () => {},
    recover: async () => {},
    close: async () => {},
  })
  const ownConfig: WebSearchConfig = { kind: 'anthropic-messages', baseURL: 'https://own.invalid/v1', credentialRef: 'KEY', model: 'm', maxTokens: 1, maxUses: 1 }

  const defaultRouter = createWebSearchProvider(settings({ config: { kind: 'keyless' }, key: null }), { engine, ownSearch })
  const defaultResult = await defaultRouter.search(['q1'], signal(), 's1')
  assert.equal(defaultResult.provider, 'exa')
  assert.deepEqual(ownCalls, [])
  assert.deepEqual(keylessCalls, ['q1'])

  const ownRouter = createWebSearchProvider(settings({ config: ownConfig, key: 'own-key' }), { engine, ownSearch })
  const ownResult = await ownRouter.search(['q2'], signal(), 's1')
  assert.equal(ownResult.provider, 'anthropic-messages')
  assert.deepEqual(ownCalls, ['anthropic-messages:q2'])
  assert.deepEqual(keylessCalls, ['q1'])

  const fallbackRouter = createWebSearchProvider(settings({ config: ownConfig, key: 'own-key' }), {
    engine,
    ownSearch: async () => {
      throw new Error('own unavailable')
    },
  })
  const fallbackResult = await fallbackRouter.search(['q3'], signal(), 's1')
  assert.equal(fallbackResult.provider, 'exa')
  assert.deepEqual(keylessCalls, ['q1', 'q3'])

  const missingKeyRouter = createWebSearchProvider(settings(new Error('missing credential')), { engine, ownSearch })
  const missingKeyResult = await missingKeyRouter.search(['q4'], signal(), 's1')
  assert.equal(missingKeyResult.provider, 'exa')
  assert.deepEqual(keylessCalls, ['q1', 'q3', 'q4'])

  const failedRouter = createWebSearchProvider(settings({ config: ownConfig, key: 'own-key' }), {
    engine: createOpenCodeSearchEngine(
      [
        {
          id: 'exa',
          name: 'Exa',
          env: 'EXA_API_KEY',
          execute: async () => {
            throw new WebSearchHttpError(403, new Headers() as unknown as import('undici').Headers)
          },
        },
      ],
      recorder(() => new Response('')).http,
    ),
    ownSearch: async () => {
      throw new Error('own unavailable')
    },
  })
  await assert.rejects(failedRouter.search(['q5'], signal(), 's1'), /自备搜索不可用且免费搜索失败/)

  const ownUsage = [
    {
      query: 'q6',
      endpoint: 'https://own.invalid/v1',
      model: 'm',
      inputTokens: 1,
      outputTokens: 2,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      searches: 1,
    },
  ]
  const usageRouter = createWebSearchProvider(settings({ config: ownConfig, key: 'own-key' }), {
    engine: createOpenCodeSearchEngine(
      [
        {
          id: 'exa',
          name: 'Exa',
          env: 'EXA_API_KEY',
          execute: async () => {
            throw new WebSearchHttpError(403, new Headers() as unknown as import('undici').Headers)
          },
        },
      ],
      recorder(() => new Response('')).http,
    ),
    ownSearch: async () => {
      throw new WebSearchError(new ToolExecutionError('WEB_PROVIDER_ERROR', 'own unavailable'), ownUsage, 'anthropic-messages')
    },
  })
  await assert.rejects(usageRouter.search(['q6'], signal(), 's1'), (error: unknown): boolean => {
    assert.ok(error instanceof WebSearchError)
    assert.equal(error.provider, 'keyless')
    assert.deepEqual(error.usage, ownUsage)
    return true
  })

  const abortRouter = createWebSearchProvider(settings({ config: { kind: 'keyless' }, key: null }), { engine, ownSearch })
  await assert.rejects(abortRouter.search(['q7'], AbortSignal.abort(), 's1'), (error: unknown): boolean => error instanceof WebSearchError && error.code === 'WEB_ABORTED')
})

test('OpenCode providers reject malformed responses instead of returning empty success', async (): Promise<void> => {
  const invalidJson = recorder(() => new Response('not-json', { status: 200, headers: { 'content-type': 'application/json' } }))
  await assert.rejects(createOpenCodeSearchEngine([providerById('tavily')], invalidJson.http).search('q', { selection: 'tavily', signal: signal() }), OpenCodeRequestError)

  const invalidShape = recorder(() => new Response(JSON.stringify({ results: [{ title: 'missing url' }] }), { status: 200 }))
  await assert.rejects(createOpenCodeSearchEngine([providerById('tavily')], invalidShape.http).search('q', { selection: 'tavily', signal: signal() }), OpenCodeRequestError)

  const invalidFirecrawl = recorder(() => mcpResult({ content: [{ type: 'text', text: '{"data":{"web":"wrong"}}' }] }))
  await assert.rejects(createOpenCodeSearchEngine([providerById('firecrawl')], invalidFirecrawl.http).search('q', { selection: 'firecrawl', signal: signal() }), OpenCodeRequestError)

  const invalidTinyfish = recorder(() => mcpResult({ content: [{ type: 'text', text: 'not-json' }] }))
  await assert.rejects(createOpenCodeSearchEngine([providerById('tinyfish')], invalidTinyfish.http).search('q', { selection: 'tinyfish', signal: signal() }), OpenCodeRequestError)

  const invalidMcpOutput = recorder(() => mcpResult({ content: [{ type: 'image', text: 'x' }] }))
  await assert.rejects(createOpenCodeSearchEngine([providerById('exa')], invalidMcpOutput.http).search('q', { selection: 'exa', signal: signal() }), OpenCodeRequestError)

  await assert.rejects(
    createOpenCodeSearchEngine([providerById('exa')], recorder(() => new Response('')).http).search('q', { selection: 'missing', signal: signal() }),
    (error: unknown): boolean => error instanceof OpenCodeProviderNotFoundError && error.providerID === 'missing',
  )
})

test('OpenCode random failover honors 402/432 quota cooldown and 429 Retry-After durations', async (): Promise<void> => {
  const baseNow = Date.parse('2026-01-01T00:00:00Z')
  const cases = [
    { label: '402', status: 402, retryAfter: undefined, cooldownMs: 900_000 },
    { label: '432', status: 432, retryAfter: undefined, cooldownMs: 900_000 },
    { label: '429 default', status: 429, retryAfter: undefined, cooldownMs: 60_000 },
    { label: '429 seconds', status: 429, retryAfter: '2', cooldownMs: 2_000 },
    { label: '429 date', status: 429, retryAfter: new Date(baseNow + 5_000).toUTCString(), cooldownMs: 5_000 },
  ]
  const originalRandom = Math.random
  const originalNow = Date.now
  Math.random = () => 0
  try {
    for (const scenario of cases) {
      let now = baseNow
      Date.now = () => now
      const calls: string[] = []
      const failing: OpenCodeSearchProvider = {
        id: 'exa',
        name: 'Exa',
        env: 'EXA_API_KEY',
        execute: async () => {
          calls.push('exa')
          throw new WebSearchHttpError(scenario.status, new Headers(scenario.retryAfter === undefined ? {} : { 'retry-after': scenario.retryAfter }) as unknown as import('undici').Headers)
        },
      }
      const fallback: OpenCodeSearchProvider = {
        id: 'tavily',
        name: 'Tavily',
        env: 'TAVILY_API_KEY',
        execute: async () => {
          calls.push('tavily')
          return [{ url: 'https://tavily.example', title: 'Tavily', time: {} }]
        },
      }
      const engine = createOpenCodeSearchEngine([failing, fallback], recorder(() => new Response('')).http)
      await engine.search('q1', { selection: 'random', sessionID: 's1', signal: signal() })
      now += scenario.cooldownMs - 1
      await engine.search('q2', { selection: 'random', sessionID: 's2', signal: signal() })
      assert.deepEqual(calls, ['exa', 'tavily', 'tavily'], scenario.label)
      now += 1
      await engine.search('q3', { selection: 'random', sessionID: 's3', signal: signal() })
      assert.deepEqual(calls, ['exa', 'tavily', 'tavily', 'exa', 'tavily'], scenario.label)
    }
  } finally {
    Math.random = originalRandom
    Date.now = originalNow
  }
})

test('OpenCode engine removes per-session affinity when a session is deleted', async (): Promise<void> => {
  let random = 0.9
  const originalRandom = Math.random
  Math.random = () => random
  try {
    const calls: string[] = []
    const provider = (id: 'exa' | 'tavily'): OpenCodeSearchProvider => ({
      id,
      name: id,
      env: `${id.toUpperCase()}_API_KEY`,
      execute: async () => {
        calls.push(id)
        return [{ url: `https://${id}.example`, title: id, time: {} }]
      },
    })
    const engine = createOpenCodeSearchEngine([provider('exa'), provider('tavily')], recorder(() => new Response('')).http)
    assert.equal((await engine.search('one', { selection: 'random', sessionID: 'session-1', signal: signal() })).providerID, 'tavily')
    assert.equal((await engine.search('two', { selection: 'random', sessionID: 'session-1', signal: signal() })).providerID, 'tavily')
    engine.forgetSession('session-1')
    random = 0
    assert.equal((await engine.search('three', { selection: 'random', sessionID: 'session-1', signal: signal() })).providerID, 'exa')
    assert.deepEqual(calls, ['tavily', 'tavily', 'exa'])
  } finally {
    Math.random = originalRandom
  }
})
