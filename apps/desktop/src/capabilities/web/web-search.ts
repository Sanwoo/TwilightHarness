/**
 * Module: capabilities/web/web-search
 * Responsibility: route search between user-configured APIs and the copied OpenCode keyless provider chain.
 * Boundary: main-process only; keyless behavior follows OpenCode v2.6.6 selection/failover semantics.
 */
import { type WebSearchResult, type WebSource } from '@workspace/shared/capabilities'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'
import type { WebSearchProvider } from './web-providers.ts'
import type { WebSettingsStore } from './web-settings.ts'
import { searchOwnProvider, type ResolvedOwnSearch } from './web-search-own.ts'
import { combineSearchValues, openCodeHitToSource } from './web-search-results.ts'
import { abortedWebSearchError, WebSearchError } from './web-search-error.ts'
import { createOpenCodeSearchEngine, OpenCodeProviderNotFoundError, OpenCodeProviderRequiredError, OpenCodeRequestError } from './opencode/engine.ts'
import { mcpHttp } from './opencode/http.ts'
import { openCodeKeylessProviders } from './opencode/providers.ts'

export { WebSearchError } from './web-search-error.ts'

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : '未知搜索错误')

const searchKeyless = async (engine: ReturnType<typeof createOpenCodeSearchEngine>, queries: readonly string[], signal: AbortSignal, sessionId?: string): Promise<WebSearchResult> => {
  try {
    const response = await engine.searchMany(queries, { selection: 'random', sessionID: sessionId, signal })
    const values = response.results.map((hits) => {
      const sources = new Map<string, WebSource>()
      for (const hit of hits) openCodeHitToSource(hit, sources)
      return { sources: [...sources.values()], truncated: false }
    })
    return combineSearchValues(values, queries, response.providerID, [])
  } catch (error: unknown) {
    if (signal.aborted) throw abortedWebSearchError(error instanceof OpenCodeRequestError ? error.providerID : 'keyless')
    if (error instanceof OpenCodeRequestError) throw new WebSearchError(error.cause, [], error.providerID)
    if (error instanceof OpenCodeProviderRequiredError) throw new WebSearchError(new ToolExecutionError('WEB_PROVIDER_ERROR', '没有可用的免费搜索 provider。'), [], 'keyless')
    if (error instanceof OpenCodeProviderNotFoundError) throw new WebSearchError(error, [], error.providerID)
    throw new WebSearchError(error, [], 'keyless')
  }
}

/** Resolve own API first when configured; an unavailable/failed own provider falls back to the keyless chain. */
const searchWeb = async (
  settings: WebSettingsStore,
  engine: ReturnType<typeof createOpenCodeSearchEngine>,
  queries: string[],
  signal: AbortSignal,
  sessionId: string | undefined,
  ownSearch: typeof searchOwnProvider,
): Promise<WebSearchResult> => {
  const unique = [...new Set(queries)]
  let own: ResolvedOwnSearch | undefined
  let ownFailure: unknown
  try {
    const resolved = await settings.resolve()
    if (resolved.config.kind !== 'keyless') own = { config: resolved.config, key: resolved.key }
  } catch (error: unknown) {
    if (signal.aborted) throw abortedWebSearchError()
    ownFailure = error
  }
  if (own) {
    try {
      return await ownSearch(own, unique, signal)
    } catch (error: unknown) {
      if (signal.aborted) throw abortedWebSearchError(own.config.kind, error instanceof WebSearchError ? error.usage : [])
      ownFailure = error
    }
  }
  try {
    return await searchKeyless(engine, unique, signal, sessionId)
  } catch (error: unknown) {
    if (signal.aborted) throw error
    if (ownFailure === undefined) throw error
    throw new WebSearchError(
      new ToolExecutionError('WEB_PROVIDER_ERROR', `自备搜索不可用且免费搜索失败：${messageOf(ownFailure)}；${messageOf(error)}`),
      ownFailure instanceof WebSearchError ? ownFailure.usage : [],
      'keyless',
    )
  }
}

/** Main search router: own provider when configured, otherwise/fallback OpenCode keyless chain. */
export const createWebSearchProvider = (
  settings: WebSettingsStore,
  overrides: { engine?: ReturnType<typeof createOpenCodeSearchEngine>; ownSearch?: typeof searchOwnProvider } = {},
): WebSearchProvider => {
  const engine = overrides.engine ?? createOpenCodeSearchEngine(openCodeKeylessProviders, mcpHttp())
  const ownSearch = overrides.ownSearch ?? searchOwnProvider
  return {
    id: 'web-search',
    ready: () => true,
    search: (queries, signal, sessionId) => searchWeb(settings, engine, queries, signal, sessionId, ownSearch),
    forgetSession: (sessionId): void => engine.forgetSession(sessionId),
  }
}
