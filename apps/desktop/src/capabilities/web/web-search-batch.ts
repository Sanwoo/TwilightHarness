/**
 * Module: capabilities/web/web-search-batch
 * Responsibility: deadline, cancellation and aggregation shell shared by own search HTTP adapters.
 * Boundary: orchestration only; delegates transport, wire validation and result shaping to callers.
 */
import { type WebSearchResult, webDefaults } from '@workspace/shared/capabilities'
import { withWebDeadline } from './web-http.ts'
import { combineSearchValues } from './web-search-results.ts'
import { WebSearchError } from './web-search-error.ts'

/** Run unique queries under one deadline; first failure cancels sibling requests and surfaces its provider error. */
export const runOwnSearchBatch = async (
  queries: string[],
  providerID: string,
  signal: AbortSignal,
  usage: WebSearchResult['usage'],
  request: (query: string, signal: AbortSignal) => Promise<Pick<WebSearchResult, 'sources' | 'truncated'>>,
): Promise<WebSearchResult> => {
  const controller = new AbortController()
  try {
    return await withWebDeadline(signal, webDefaults.timeoutMs, 'SEARCH', async (deadlineSignal) => {
      const batchSignal = AbortSignal.any([deadlineSignal, controller.signal])
      const unique = [...new Set(queries)]
      let failure: unknown
      const attempts = await Promise.allSettled(
        unique.map(async (query) => {
          try {
            return await request(query, batchSignal)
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
