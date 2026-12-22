import type { WebSearchResult, WebFetchResult } from '@workspace/shared/capabilities'

export interface WebSearchProvider {
  readonly id: string
  ready: () => boolean
  search: (queries: string[], signal: AbortSignal, sessionId?: string) => Promise<WebSearchResult>
  forgetSession?: (sessionId: string) => void
}
export interface WebFetchProvider {
  readonly id: string
  fetch: (url: string, signal: AbortSignal) => Promise<WebFetchResult>
}
/** Local composition seam; neither provider needs browser state, MCP or a chat model route. */
export interface WebProviders {
  search: WebSearchProvider
  fetch: WebFetchProvider
}
