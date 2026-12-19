import { createListingCacheState, disposeListingCache, invalidateListingCache, readListingCache, type ListingCacheOptions, type ListingState } from './model-listing-cache-state.ts'

export interface ModelListingCache {
  current: () => ListingState
  read: (refresh?: boolean) => Promise<void>
  invalidate: () => void
  dispose: () => Promise<void>
}

/** One provider owns its timer and all admitted loads, including invalidated generations. */
export const createModelListingCache = (options: ListingCacheOptions): ModelListingCache => {
  const cache = createListingCacheState(options)
  return {
    current: () => cache.state,
    read: (refresh) => readListingCache(cache, refresh),
    invalidate: (): void => {
      cache.reading = undefined
      invalidateListingCache(cache)
      if (!cache.closed && cache.used) void readListingCache(cache)
    },
    dispose: (): Promise<void> => disposeListingCache(cache),
  }
}
