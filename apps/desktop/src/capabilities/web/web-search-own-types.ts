/**
 * Module: capabilities/web/web-search-own-types
 * Responsibility: shared resolved-own-provider types for user-configured search adapters.
 * Boundary: type declarations only; no I/O.
 */
import type { WebSearchConfig, WebSearchResult } from '@workspace/shared/capabilities'

export type OwnConfig = Exclude<WebSearchConfig, { kind: 'keyless' }>
export interface ResolvedOwnSearch {
  config: OwnConfig
  key: string | null
}
export type WebSearchOwnFn = (options: ResolvedOwnSearch, queries: string[], signal: AbortSignal) => Promise<WebSearchResult>
