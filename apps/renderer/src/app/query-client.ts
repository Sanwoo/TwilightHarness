import { QueryClient, type Query } from '@tanstack/react-query'

/** Local IPC is refreshed by committed notices, never by network or browser focus heuristics. */
export const localQueries = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      staleTime: Infinity,
      gcTime: 0,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      refetchOnMount: false,
      networkMode: 'always',
    },
  },
})

/** A notice received during a read queues one shared follow-up without cancelling the physical IPC call. */
export const refreshLocalQuery = (query: Query): void => {
  query.invalidate()
  const read = (): void => {
    if (!query.isActive() || localQueries.getQueryCache().get(query.queryHash) !== query) return
    void query.fetch(undefined, { cancelRefetch: false }).catch((): void => {})
  }
  if (query.state.fetchStatus === 'fetching' && query.promise) void query.promise.then(read, (): void => {})
  else read()
}
