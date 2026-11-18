import { type IpcMethod, type IpcMethodsBridge, ScopeInput } from '../common/ipc-contract.js'
import { Type, type Static } from 'typebox'

import { Revision } from '../common/identity.js'
import { ToolErrorSchema } from './tools.js'

const exact = { additionalProperties: false }
const url = Type.String({ minLength: 1, maxLength: 2048 })
export const webDefaults = {
  baseURL: 'https://api.deepseek.com/anthropic/v1',
  credentialRef: 'DEEPSEEK_API_KEY',
  model: 'deepseek-v4-flash',
  apiVersion: '2023-06-01',
  maxTokens: 4096,
  maxUses: 5,
  maxResults: 8,
  maxQueries: 4,
  summaryMaxChars: 800,
  timeoutMs: 30000,
  maxResponseBytes: 5000000,
  maxBodyChars: 100000,
  maxRedirects: 5,
} as const

export const WebSearchConfigSchema = Type.Object(
  {
    baseURL: url,
    credentialRef: Type.String({ pattern: '^[A-Za-z][A-Za-z0-9_]{0,79}$' }),
    model: Type.String({ minLength: 1, maxLength: 160, pattern: '\\S' }),
    maxTokens: Type.Integer({ minimum: 1, maximum: 65536 }),
    maxUses: Type.Integer({ minimum: 1, maximum: 20 }),
  },
  exact,
)
export type WebSearchConfig = Static<typeof WebSearchConfigSchema>
export const defaultWebSearchConfig = (): WebSearchConfig => ({
  baseURL: webDefaults.baseURL,
  credentialRef: webDefaults.credentialRef,
  model: webDefaults.model,
  maxTokens: webDefaults.maxTokens,
  maxUses: webDefaults.maxUses,
})
export const WebSettingsSchema = Type.Object(
  {
    revision: Revision,
    config: WebSearchConfigSchema,
    hasKey: Type.Boolean(),
    ready: Type.Boolean(),
    reason: Type.Union([Type.String({ maxLength: 500 }), Type.Null()]),
    persistence: Type.Enum(['protected', 'memory', 'unavailable']),
    protectedStorage: Type.Boolean(),
  },
  exact,
)
export type WebSettings = Static<typeof WebSettingsSchema>

export type WebInput<M extends keyof typeof webMethods> = Static<(typeof webMethods)[M]['input']>

export const webMethods = {
  getWebSettings: { channel: 'web:settings', input: ScopeInput, output: WebSettingsSchema },
  saveWebSettings: {
    channel: 'web:save-settings',
    input: Type.Object(
      {
        ...ScopeInput.properties,
        expectedRevision: Revision,
        config: WebSearchConfigSchema,
        key: Type.Optional(Type.String({ minLength: 1, maxLength: 4096, pattern: '^[^\\s\\x00-\\x1f\\x7f]+$' })),
        clearKey: Type.Optional(Type.Boolean()),
        persistence: Type.Enum(['protected', 'memory']),
      },
      exact,
    ),
    output: WebSettingsSchema,
  },
} as const satisfies Record<string, IpcMethod>

export type WebBridge = IpcMethodsBridge<typeof webMethods>

export const webToolSchemas = {
  web_search: Type.Object({ queries: Type.Array(Type.String({ minLength: 1, maxLength: 2000, pattern: '\\S' }), { minItems: 1, maxItems: webDefaults.maxQueries }) }, exact),
  web_fetch: Type.Object({ url }, exact),
} as const
export const WebSourceSchema = Type.Object(
  {
    url,
    title: Type.String({ maxLength: 1000 }),
    publishedAt: Type.Optional(Type.String({ maxLength: 200 })),
    snippet: Type.Optional(Type.String({ maxLength: 10000 })),
    summary: Type.Optional(Type.String({ maxLength: webDefaults.summaryMaxChars })),
  },
  exact,
)
export type WebSource = Static<typeof WebSourceSchema>
export const WebSearchUsageSchema = Type.Object(
  {
    query: Type.String(),
    endpoint: url,
    model: Type.String(),
    inputTokens: Type.Union([Revision, Type.Null()]),
    outputTokens: Type.Union([Revision, Type.Null()]),
    cacheReadTokens: Type.Union([Revision, Type.Null()]),
    cacheWriteTokens: Type.Union([Revision, Type.Null()]),
    searches: Type.Union([Revision, Type.Null()]),
  },
  exact,
)
export const WebSearchResultSchema = Type.Object(
  {
    kind: Type.Literal('search'),
    provider: Type.String(),
    queries: webToolSchemas.web_search.properties.queries,
    sources: Type.Array(WebSourceSchema, { maxItems: webDefaults.maxResults }),
    truncated: Type.Boolean(),
    usage: Type.Array(WebSearchUsageSchema, { maxItems: webDefaults.maxQueries }),
  },
  exact,
)
export type WebSearchResult = Static<typeof WebSearchResultSchema>
export const WebFetchResultSchema = Type.Object(
  {
    kind: Type.Literal('fetch'),
    provider: Type.String(),
    requestedUrl: url,
    url,
    statusCode: Type.Integer({ minimum: 100, maximum: 599 }),
    contentType: Type.String(),
    body: Type.Object({ kind: Type.Enum(['html', 'text']), content: Type.String({ maxLength: webDefaults.maxBodyChars }) }, exact),
    truncated: Type.Boolean(),
    bytes: Revision,
    redirects: Type.Array(url, { maxItems: webDefaults.maxRedirects }),
    elapsedMs: Revision,
  },
  exact,
)
export type WebFetchResult = Static<typeof WebFetchResultSchema>
export const WebFailureSchema = Type.Object(
  {
    kind: Type.Enum(['search', 'fetch']),
    provider: Type.String(),
    error: ToolErrorSchema,
    usage: Type.Optional(Type.Array(WebSearchUsageSchema, { maxItems: webDefaults.maxQueries })),
    queries: Type.Optional(webToolSchemas.web_search.properties.queries),
    requestedUrl: Type.Optional(url),
  },
  exact,
)
export const WebSearchOutputSchema = Type.Union([WebSearchResultSchema, WebFailureSchema])
export const WebFetchOutputSchema = Type.Union([WebFetchResultSchema, WebFailureSchema])
export type WebResultView = Static<typeof WebFailureSchema> | WebSearchResult | Omit<WebFetchResult, 'body'>
