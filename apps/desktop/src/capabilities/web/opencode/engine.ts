/**
 * Module: capabilities/web/opencode/engine
 * Responsibility: OpenCode v2.6.6 websearch provider selection, session affinity, cooldown and failover loop.
 * Boundary: copied selection semantics from OpenCode (MIT); providers execute through a thin fetch adapter.
 */
import type { OpenCodeCredential, OpenCodeSearchHit, OpenCodeSearchProvider } from './providers.ts'
import { WebSearchHttpError, WebSearchMcpToolError, type OpenCodeHttp } from './mcp.ts'

export class OpenCodeProviderRequiredError extends Error {
  constructor() {
    super('Web search provider required')
    this.name = 'WebSearch.ProviderRequired'
  }
}

export class OpenCodeProviderNotFoundError extends Error {
  readonly providerID: string
  constructor(providerID: string) {
    super(`Web search provider not found: ${providerID}`)
    this.name = 'WebSearch.ProviderNotFound'
    this.providerID = providerID
  }
}

export class OpenCodeRequestError extends Error {
  readonly providerID: string
  readonly cause: unknown
  constructor(providerID: string, cause: unknown) {
    super(cause instanceof Error ? cause.message : 'Web search request failed')
    this.name = 'WebSearch.Request'
    this.providerID = providerID
    this.cause = cause
  }
}

interface ProviderAffinity {
  provider?: string | undefined
}

export interface OpenCodeSearchOptions {
  /** OpenCode selection: `random` for keyless failover, or a pinned provider id for owned providers. */
  selection: 'random' | string
  sessionID?: string | undefined
  credential?: ((provider: OpenCodeSearchProvider) => OpenCodeCredential | undefined) | undefined
  signal: AbortSignal
}

export interface OpenCodeSearchResponse {
  providerID: string
  results: OpenCodeSearchHit[]
}

type ProviderMap = Map<string, OpenCodeSearchProvider>
type CooldownMap = Map<string, { until: number; error: OpenCodeRequestError }>

const QUOTA_COOLDOWN = 15 * 60_000

const failoverUntil = (cause: unknown, now: number): number | undefined => {
  if (cause instanceof WebSearchMcpToolError) return now + QUOTA_COOLDOWN
  if (!(cause instanceof WebSearchHttpError)) return undefined
  const status = cause.status
  if (status === 429) return now + cooldownMillis(cause.headers.get('retry-after') ?? undefined, now)
  if (status === 402 || status === 432) return now + QUOTA_COOLDOWN
  return undefined
}

const cooldownMillis = (value: string | undefined, now: number): number => {
  if (!value?.trim()) return 60_000
  const seconds = Number(value)
  if (Number.isFinite(seconds)) return seconds >= 0 ? seconds * 1000 : 60_000
  const date = Date.parse(value)
  return Number.isFinite(date) ? Math.max(0, date - now) : 60_000
}

const randomProvider = (byId: ProviderMap, cooldowns: CooldownMap, now: number, affinity: ProviderAffinity, attempted?: Set<string>): OpenCodeSearchProvider | undefined => {
  cooldowns.forEach((cooldown, id) => {
    if (cooldown.until <= now || !byId.has(id)) cooldowns.delete(id)
  })
  const current = affinity.provider === undefined ? undefined : byId.get(affinity.provider)
  if (current && !cooldowns.has(current.id) && !attempted?.has(current.id)) return current
  const available = [...byId.values()].filter((provider) => !cooldowns.has(provider.id) && !attempted?.has(provider.id))
  const provider = available[Math.floor(Math.random() * available.length)]
  if (provider) affinity.provider = provider.id
  return provider
}

const defaultProvider = (byId: ProviderMap, preferred: Map<string | undefined, ProviderAffinity>, choice: string): OpenCodeSearchProvider | undefined => {
  if (choice === 'random') {
    const active = preferred.get(undefined)?.provider
    return (active === undefined ? undefined : byId.get(active)) ?? byId.values().next().value
  }
  const provider = byId.get(choice)
  if (!provider) throw new OpenCodeProviderNotFoundError(choice)
  return provider
}

const selectProvider = (
  byId: ProviderMap,
  cooldowns: CooldownMap,
  preferred: Map<string | undefined, ProviderAffinity>,
  choice: string,
  sessionID?: string,
): { provider: OpenCodeSearchProvider; affinity: ProviderAffinity } => {
  let provider: OpenCodeSearchProvider | undefined
  if (choice === 'random') {
    const affinity = preferred.get(sessionID) ?? {}
    preferred.set(sessionID, affinity)
    provider = randomProvider(byId, cooldowns, Date.now(), affinity) ?? defaultProvider(byId, preferred, choice)
  } else {
    provider = defaultProvider(byId, preferred, choice)
  }
  if (!provider) throw new OpenCodeProviderRequiredError()
  return { provider, affinity: preferred.get(sessionID) ?? { provider: provider.id } }
}

const executeQueries = async <T>(
  byId: ProviderMap,
  cooldowns: CooldownMap,
  preferred: Map<string | undefined, ProviderAffinity>,
  queries: readonly string[],
  options: OpenCodeSearchOptions,
  run: (provider: OpenCodeSearchProvider, credential: OpenCodeCredential | undefined, query: string) => Promise<T[]>,
): Promise<{ providerID: string; results: T[][] }> => {
  const choice = options.selection
  const { provider: initial, affinity } = selectProvider(byId, cooldowns, preferred, choice, options.sessionID)
  let provider = initial
  const attempted = new Set<string>()
  while (true) {
    if (options.signal.aborted) throw options.signal.reason ?? new Error('Search aborted')
    let cooldown = choice === 'random' ? cooldowns.get(provider.id) : undefined
    if (!cooldown || cooldown.until <= Date.now()) {
      attempted.add(provider.id)
      try {
        const credential = options.credential?.(provider)
        const queryList = [...queries]
        const results = await Promise.all(queryList.map((query) => run(provider, credential, query)))
        return { providerID: provider.id, results }
      } catch (cause: unknown) {
        const error = new OpenCodeRequestError(provider.id, cause)
        const now = Date.now()
        const until = choice === 'random' ? failoverUntil(cause, now) : undefined
        if (until === undefined) throw error
        cooldown = { until, error }
        cooldowns.set(provider.id, cooldown)
      }
    }
    const next = randomProvider(byId, cooldowns, Date.now(), affinity, attempted)
    if (!next) throw cooldown.error
    provider = next
  }
}

export const createOpenCodeSearchEngine = (
  providers: readonly OpenCodeSearchProvider[],
  http: OpenCodeHttp,
): {
  search: (query: string, options: OpenCodeSearchOptions) => Promise<OpenCodeSearchResponse>
  searchMany: (queries: readonly string[], options: OpenCodeSearchOptions) => Promise<{ providerID: string; results: OpenCodeSearchHit[][] }>
  providers: () => readonly OpenCodeSearchProvider[]
  forgetSession: (sessionId: string) => void
} => {
  const byId = new Map<string, OpenCodeSearchProvider>(providers.map((provider) => [provider.id, provider]))
  const cooldowns: CooldownMap = new Map()
  const preferred = new Map<string | undefined, ProviderAffinity>()
  const run = (options: OpenCodeSearchOptions) => (provider: OpenCodeSearchProvider, credential: OpenCodeCredential | undefined, query: string) =>
    provider.execute(query, credential, http, options.signal)
  return {
    providers: () => [...byId.values()],
    forgetSession: (sessionId): void => {
      preferred.delete(sessionId)
    },
    search: async (query, options) => {
      const response = await executeQueries(byId, cooldowns, preferred, [query], options, run(options))
      return { providerID: response.providerID, results: response.results[0] ?? [] }
    },
    searchMany: async (queries, options) => {
      const response = await executeQueries(byId, cooldowns, preferred, queries, options, run(options))
      return { providerID: response.providerID, results: response.results }
    },
  }
}
