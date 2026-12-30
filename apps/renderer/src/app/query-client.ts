import { QueryClient, hashKey, useQuery, type Query, type QueryKey, type UseQueryOptions, type UseQueryResult } from '@tanstack/react-query'
import type { LocalScopeInput } from '@workspace/shared/shell'
import { useEffect, useEffectEvent } from 'react'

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
export const refreshLocalQuery = <T>(query: Query<T>): void => {
  query.invalidate()
  const read = (): void => {
    if (!query.isActive() || localQueries.getQueryCache().get(query.queryHash) !== query) return
    void query.fetch(undefined, { cancelRefetch: false }).catch((): void => {})
  }
  if (query.state.fetchStatus === 'fetching' && query.promise) void query.promise.then(read, read)
  else read()
}

/** Release only queries whose final active observer has stopped reading. */
export const cancelInactiveLocalQuery = (queryKey: QueryKey): void => {
  if (!localQueries.getQueryCache().find({ queryKey, exact: true })?.isActive()) void localQueries.cancelQueries({ queryKey, exact: true })
}

export const localQueryKey = (domain: string, scope: LocalScopeInput, ...identity: unknown[]): QueryKey => [domain, scope.scopeId, scope.generation, ...identity]

/** IPC cannot be physically aborted by Query; reject replaced reads before publishing their values. */
export const readLocalQuery = async <T>(signal: AbortSignal, read: () => Promise<T>): Promise<T> => {
  signal.throwIfAborted()
  const value = await read()
  signal.throwIfAborted()
  return value
}

export const useInactiveLocalQueryCancellation = (queryKey: QueryKey, enabled: boolean): void => {
  const key = hashKey(queryKey)
  const cancel = useEffectEvent((): void => cancelInactiveLocalQuery(queryKey))
  useEffect((): void => {
    if (!enabled) cancel()
  }, [enabled, key])
}

/** Share local IPC lifecycle while keeping domain identity and data-retention policy at the caller. */
export const useLocalQuery = <T>({
  queryKey,
  enabled,
  read,
  placeholderData,
  staleTime: staleTimeInput,
  gcTime: gcTimeInput,
}: {
  queryKey: QueryKey
  enabled: boolean
  read: () => Promise<T>
  placeholderData?: UseQueryOptions<T>['placeholderData']
  staleTime?: number
  gcTime?: number
}): UseQueryResult<T> => {
  const staleTime = staleTimeInput === undefined ? 0 : staleTimeInput
  const gcTime = gcTimeInput === undefined ? 0 : gcTimeInput
  const result = useQuery<T>(
    {
      queryKey,
      enabled,
      staleTime,
      gcTime,
      refetchOnMount: true,
      queryFn: ({ signal }) => readLocalQuery(signal, read),
      ...(placeholderData !== undefined ? { placeholderData } : {}),
    },
    localQueries,
  )
  useInactiveLocalQueryCancellation(queryKey, enabled)
  return result
}
