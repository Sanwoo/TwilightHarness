import type { LocalScopeInput } from '@workspace/shared/shell'
import type { SessionSearchRequest, SessionSearchResult } from '@workspace/shared/sessions'

export interface SearchView {
  query: string
  results: SessionSearchResult['results']
  busy: boolean
  error: boolean
  limited: boolean
  unavailable: number
}
/** Debounce body lookup and discard every response after query, profile or authorization invalidation. */
export const createSessionSearchController = (
  read: (input: SessionSearchRequest) => Promise<SessionSearchResult>,
  publish: (view: SearchView) => void,
): {
  search: (scope: LocalScopeInput, query: string, range?: SessionSearchRequest['range']) => void
  clear: () => void
} => {
  let epoch = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  /** Invalidate in-flight promises without pretending an IPC disk read can be interrupted. */
  const clear = (): void => {
    epoch++
    clearTimeout(timer)
  }
  return {
    clear,
    search: (scope, query, range): void => {
      clear()
      const current = epoch
      const state: SearchView = { query, results: [], busy: !!query, error: false, limited: false, unavailable: 0 }
      publish({ ...state })
      if (!query) return
      const next = async (): Promise<void> => {
        try {
          const result = await read({ ...scope, query, ...(range !== undefined ? { range } : {}) })
          if (current !== epoch) return
          if (result.scopeId !== scope.scopeId || result.generation !== scope.generation || result.query !== query) throw new Error('Search identity changed')
          publish({ ...state, results: result.results, unavailable: result.unavailable, limited: result.hasMore, busy: false })
        } catch {
          if (current === epoch) publish({ ...state, busy: false, error: true })
        }
      }
      timer = setTimeout((): void => {
        void next()
      }, 250)
    },
  }
}
