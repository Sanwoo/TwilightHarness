import assert from 'node:assert/strict'
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http'
import { test } from 'node:test'
import { searchOwnProvider } from '../src/capabilities/web/web-search-own.ts'
import { WebSearchError } from '../src/capabilities/web/web-search-error.ts'

interface CapturedRequest {
  method: string | undefined
  url: string | undefined
  headers: IncomingHttpHeaders
  body: unknown
}

const withServer = async (respond: (request: CapturedRequest, response: ServerResponse) => void, run: (baseURL: string, requests: CapturedRequest[]) => Promise<void>): Promise<void> => {
  const requests: CapturedRequest[] = []
  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)))
    request.on('end', () => {
      const body = chunks.length ? (JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown) : undefined
      const captured = { method: request.method, url: request.url, headers: request.headers, body }
      requests.push(captured)
      respond(captured, response)
    })
  })
  await new Promise<void>((resolve, reject): void => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', (): void => resolve())
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('expected local test server address')
  try {
    await run(`http://127.0.0.1:${address.port}`, requests)
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve, reject): void => {
      server.close((error): void => (error ? reject(error) : resolve()))
    })
  }
}

const respondJson = (response: ServerResponse, status: number, payload: unknown): void => {
  response.writeHead(status, { 'content-type': 'application/json', connection: 'close' })
  response.end(JSON.stringify(payload))
}

test('own Anthropic Messages adapter sends web_search_20250305 and keeps cited snippets and usage', async (): Promise<void> => {
  await withServer(
    (_request, response) => {
      respondJson(response, 200, {
        content: [
          { type: 'text', text: 'assistant prose', citations: [{ url: 'https://cited.example/a', cited_text: 'cited snippet' }] },
          {
            type: 'web_search_tool_result',
            content: [
              { type: 'web_search_result', url: 'https://cited.example/a', title: 'Cited A', page_age: '2026-01-02' },
              { type: 'web_search_result', url: 'https://cited.example/b', title: null, page_age: null },
            ],
          },
        ],
        usage: { input_tokens: 10, output_tokens: 5, server_tool_use: { web_search_requests: 1 } },
      })
    },
    async (baseURL, requests): Promise<void> => {
      const result = await searchOwnProvider(
        {
          config: { kind: 'anthropic-messages', baseURL, credentialRef: 'SEARCH_KEY', model: 'claude-test', maxTokens: 2048, maxUses: 3 },
          key: 'own-key',
        },
        ['alpha'],
        AbortSignal.timeout(2000),
      )
      assert.equal(requests.length, 1)
      assert.equal(requests[0]?.method, 'POST')
      assert.equal(requests[0]?.url, '/messages')
      assert.equal(requests[0]?.headers['x-api-key'], 'own-key')
      assert.equal(requests[0]?.headers.authorization, 'Bearer own-key')
      assert.deepEqual(requests[0]?.body, {
        model: 'claude-test',
        max_tokens: 2048,
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Perform a web search for the query: alpha' }] }],
        tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 3 }],
        thinking: { type: 'disabled' },
      })
      assert.equal(result.kind, 'search')
      assert.equal(result.provider, 'anthropic-messages')
      assert.equal(result.sources[0]?.url, 'https://cited.example/a')
      assert.equal(result.sources[0]?.title, 'Cited A')
      assert.equal(result.sources[0]?.snippet, 'cited snippet')
      assert.equal(result.sources[1]?.title, 'cited.example')
      assert.equal(result.usage[0]?.inputTokens, 10)
      assert.equal(result.usage[0]?.outputTokens, 5)
      assert.equal(result.usage[0]?.searches, 1)
    },
  )
})

test('own OpenAI Responses adapter calls hosted web_search and collects url_citation sources and usage', async (): Promise<void> => {
  await withServer(
    (request, response) => {
      if ((request.body as { input?: string }).input?.includes('missing')) {
        respondJson(response, 200, { output: [], usage: { input_tokens: 5, output_tokens: 6 } })
        return
      }
      respondJson(response, 200, {
        output: [
          {
            type: 'message',
            content: [{ type: 'output_text', annotations: [{ type: 'url_citation', url: 'https://openai.example/a', title: 'OpenAI A' }] }],
          },
        ],
        usage: { input_tokens: 7, output_tokens: 3 },
      })
    },
    async (baseURL, requests): Promise<void> => {
      const result = await searchOwnProvider(
        { config: { kind: 'openai-responses', baseURL, credentialRef: 'OPENAI_SEARCH_KEY', model: 'gpt-test', maxTokens: 1024 }, key: 'openai-key' },
        ['beta'],
        AbortSignal.timeout(2000),
      )
      assert.equal(requests[0]?.url, '/responses')
      assert.equal(requests[0]?.headers.authorization, 'Bearer openai-key')
      assert.deepEqual(requests[0]?.body, {
        model: 'gpt-test',
        input: 'Perform a web search for the query: beta',
        tools: [{ type: 'web_search' }],
        max_output_tokens: 1024,
      })
      assert.equal(result.provider, 'openai-responses')
      assert.deepEqual(
        result.sources.map((source) => [source.url, source.title]),
        [['https://openai.example/a', 'OpenAI A']],
      )
      assert.equal(result.usage[0]?.inputTokens, 7)
      assert.equal(result.usage[0]?.outputTokens, 3)

      await assert.rejects(
        searchOwnProvider(
          { config: { kind: 'openai-responses', baseURL, credentialRef: 'OPENAI_SEARCH_KEY', model: 'gpt-test', maxTokens: 1024 }, key: 'openai-key' },
          ['missing citations'],
          AbortSignal.timeout(2000),
        ),
        (error: unknown): boolean => {
          assert.ok(error instanceof WebSearchError)
          assert.equal(error.provider, 'openai-responses')
          assert.equal(error.usage[0]?.inputTokens, 5)
          assert.equal(error.usage[0]?.outputTokens, 6)
          return true
        },
      )
    },
  )
})

test('own vendor-keyed search reports cancellation as WEB_ABORTED', async (): Promise<void> => {
  await assert.rejects(
    searchOwnProvider({ config: { kind: 'exa', credentialRef: 'EXA_API_KEY' }, key: 'exa-key' }, ['cancelled'], AbortSignal.abort()),
    (error: unknown): boolean => error instanceof WebSearchError && error.code === 'WEB_ABORTED' && error.provider === 'exa',
  )
})

test('own custom HTTP adapter supports bearer, x-api-key and no-auth requests and maps failures', async (): Promise<void> => {
  await withServer(
    (request, response) => {
      if ((request.body as { query?: string }).query === 'fail') {
        respondJson(response, 503, { error: 'unavailable' })
        return
      }
      if ((request.body as { query?: string }).query === 'malformed') {
        respondJson(response, 200, { results: [{ title: 'missing url' }] })
        return
      }
      respondJson(response, 200, { results: [{ url: 'https://custom.example/a', title: 'Custom A', snippet: 'custom snippet', date: '2026-04-05' }] })
    },
    async (baseURL, requests): Promise<void> => {
      const base = { kind: 'custom-http' as const, baseURL: `${baseURL}/search`, credentialRef: 'CUSTOM_KEY' }
      const bearer = await searchOwnProvider({ config: { ...base, auth: 'bearer' }, key: 'bearer-key' }, ['one'], AbortSignal.timeout(2000))
      assert.equal(requests[0]?.headers.authorization, 'Bearer bearer-key')
      assert.equal(requests[0]?.headers['x-api-key'], undefined)
      assert.deepEqual(requests[0]?.body, { query: 'one' })
      assert.equal(bearer.sources[0]?.snippet, 'custom snippet')
      assert.equal(bearer.sources[0]?.publishedAt, '2026-04-05')

      await searchOwnProvider({ config: { ...base, auth: 'x-api-key' }, key: 'header-key' }, ['two'], AbortSignal.timeout(2000))
      assert.equal(requests[1]?.headers.authorization, undefined)
      assert.equal(requests[1]?.headers['x-api-key'], 'header-key')

      await searchOwnProvider({ config: { ...base, auth: 'none' }, key: null }, ['three'], AbortSignal.timeout(2000))
      assert.equal(requests[2]?.headers.authorization, undefined)
      assert.equal(requests[2]?.headers['x-api-key'], undefined)

      await assert.rejects(
        searchOwnProvider({ config: { ...base, auth: 'bearer' }, key: 'bearer-key' }, ['fail'], AbortSignal.timeout(2000)),
        (error: unknown): boolean => error instanceof WebSearchError && error.code === 'WEB_PROVIDER_ERROR' && error.provider === 'custom-http' && /HTTP 503/.test(error.message),
      )
      await assert.rejects(
        searchOwnProvider({ config: { ...base, auth: 'bearer' }, key: 'bearer-key' }, ['malformed'], AbortSignal.timeout(2000)),
        (error: unknown): boolean => error instanceof WebSearchError && error.code === 'WEB_PROVIDER_ERROR' && /格式无效/.test(error.message),
      )
    },
  )
})
