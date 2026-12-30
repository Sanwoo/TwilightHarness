import { type IpcMethod, type IpcMethodsBridge, ScopeInput } from '../common/ipc-contract.js'
import { Type, type Static } from 'typebox'

import { exact, Revision } from '../common/identity.js'
import { ToolErrorSchema } from './tools.js'

const url = Type.String({ minLength: 1, maxLength: 2048 })
/** Optional nullable text field used by provider wire schemas. */
export const WebOptionalTextSchema = Type.Optional(Type.Union([Type.String(), Type.Null()]))
const credentialRef = Type.String({ pattern: '^[A-Za-z][A-Za-z0-9_]{0,79}$' })
const model = Type.String({ minLength: 1, maxLength: 160, pattern: '\\S' })
export const webDefaults = {
  baseURL: 'https://api.anthropic.com/v1',
  credentialRef: 'ANTHROPIC_API_KEY',
  model: 'claude-haiku-4-5',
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

export const webSearchProviderKinds = ['keyless', 'anthropic-messages', 'openai-responses', 'exa', 'firecrawl', 'parallel', 'tavily', 'tinyfish', 'perplexity', 'custom-http'] as const
export type WebSearchConfigKind = (typeof webSearchProviderKinds)[number]
export type OwnWebSearchProviderKind = Exclude<WebSearchConfigKind, 'keyless'>
export const webSearchVendorKinds = ['exa', 'firecrawl', 'parallel', 'tavily', 'tinyfish', 'perplexity'] as const
export type WebSearchVendorKind = (typeof webSearchVendorKinds)[number]
export const webSearchProtocolKinds = ['anthropic-messages', 'openai-responses', 'custom-http'] as const
export type WebSearchProtocolKind = (typeof webSearchProtocolKinds)[number]

const keylessConfigSchema = Type.Object({ kind: Type.Literal('keyless') }, exact)
const anthropicMessagesConfigSchema = Type.Object(
  {
    kind: Type.Literal('anthropic-messages'),
    baseURL: url,
    credentialRef,
    model,
    maxTokens: Type.Integer({ minimum: 1, maximum: 65536 }),
    maxUses: Type.Integer({ minimum: 1, maximum: 20 }),
  },
  exact,
)
const openAiResponsesConfigSchema = Type.Object(
  {
    kind: Type.Literal('openai-responses'),
    baseURL: url,
    credentialRef,
    model,
    maxTokens: Type.Integer({ minimum: 1, maximum: 65536 }),
  },
  exact,
)
const vendorConfigSchema = Type.Object(
  {
    kind: Type.Union([Type.Literal('exa'), Type.Literal('firecrawl'), Type.Literal('parallel'), Type.Literal('tavily'), Type.Literal('tinyfish'), Type.Literal('perplexity')]),
    credentialRef,
  },
  exact,
)
const customHttpConfigSchema = Type.Object(
  {
    kind: Type.Literal('custom-http'),
    baseURL: url,
    credentialRef,
    auth: Type.Union([Type.Literal('bearer'), Type.Literal('x-api-key'), Type.Literal('none')]),
  },
  exact,
)
export const WebSearchConfigSchema = Type.Union([keylessConfigSchema, anthropicMessagesConfigSchema, openAiResponsesConfigSchema, vendorConfigSchema, customHttpConfigSchema])
export type WebSearchConfig = Static<typeof WebSearchConfigSchema>
const officialBaseURLs = {
  'anthropic-messages': webDefaults.baseURL,
  'openai-responses': 'https://api.openai.com/v1',
} as const
export const webSearchOfficialBaseURL = (kind: WebSearchConfigKind): string | null => (kind === 'anthropic-messages' || kind === 'openai-responses' ? officialBaseURLs[kind] : null)
export const defaultWebSearchConfig = (): WebSearchConfig => ({ kind: 'keyless' })
export const defaultOwnWebSearchConfig = (kind: OwnWebSearchProviderKind): WebSearchConfig => {
  if (kind === 'anthropic-messages')
    return {
      kind,
      baseURL: officialBaseURLs[kind],
      credentialRef: webDefaults.credentialRef,
      model: webDefaults.model,
      maxTokens: webDefaults.maxTokens,
      maxUses: webDefaults.maxUses,
    }
  if (kind === 'openai-responses') return { kind, baseURL: officialBaseURLs[kind], credentialRef: 'OPENAI_API_KEY', model: 'gpt-6-luna', maxTokens: webDefaults.maxTokens }
  if (kind === 'custom-http') return { kind, baseURL: 'https://example.com/search', credentialRef: 'CUSTOM_SEARCH_API_KEY', auth: 'bearer' }
  return { kind, credentialRef: `${kind.toUpperCase()}_API_KEY` }
}

/** Binding key shared by settings storage and renderer field state so credential reuse is only shown for the same provider endpoint. */
export const webSearchConfigCredentialBinding = (config: WebSearchConfig): string => {
  if (config.kind === 'keyless') return JSON.stringify(['keyless'])
  if (config.kind === 'anthropic-messages') return JSON.stringify([config.baseURL, config.credentialRef])
  if (config.kind === 'openai-responses') return JSON.stringify([config.kind, config.baseURL, config.credentialRef])
  if (config.kind === 'custom-http') return JSON.stringify([config.kind, config.baseURL, config.credentialRef, config.auth])
  return JSON.stringify([config.kind, config.credentialRef])
}

export const WebSettingsSchema = Type.Object(
  {
    revision: Revision,
    config: WebSearchConfigSchema,
    hasKey: Type.Boolean(),
    ready: Type.Boolean(),
    activeMode: Type.Union([Type.Literal('own'), Type.Literal('keyless')]),
    reason: Type.Union([Type.String({ maxLength: 500 }), Type.Null()]),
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
