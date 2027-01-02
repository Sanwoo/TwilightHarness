/**
 * Module: execution/models/model-listing-cache-state
 * Responsibility: per-provider model listing cache timers, admitted loads and invalidation state.
 * Boundary: one provider owns its timer and all admitted loads, including invalidated generations.
 */
import { createHash } from 'node:crypto'
import { defaultModelCatalogMaxAgeMs, type CatalogModel, type ModelCatalog } from '@workspace/shared/capabilities'
import { localErrorMessage } from '../../kernel/errors/domain-error.ts'
import { loadModelListing, type ListingSettings } from './model-listing.ts'

/** Published provider listing state exposed to catalog projections. */
export type ListingState = Pick<ModelCatalog, 'status' | 'updatedAt' | 'error'> & { models?: CatalogModel[] }

/** Dependencies and hooks for one provider listing cache. */
export interface ListingCacheOptions {
  settings: () => ListingSettings | undefined | Promise<ListingSettings | undefined>
  changed: () => void
  load?: typeof loadModelListing
}

/** Mutable state shared by listing cache operations. */
export interface ListingCacheState {
  options: ListingCacheOptions
  state: ListingState
  identity: string | undefined
  generation: number
  settledAt: number | undefined
  used: boolean
  closed: boolean
  timer: ReturnType<typeof setTimeout> | undefined
  request: AbortController | undefined
  inflight: Promise<void> | undefined
  reading: Promise<void> | undefined
  maxAgeMs: number
  pending: Set<Promise<void>>
}

/** Create the initial idle cache state for one provider. */
export const createListingCacheState = (options: ListingCacheOptions): ListingCacheState => ({
  options,
  state: { status: 'idle', updatedAt: null, error: null },
  identity: undefined,
  generation: 0,
  settledAt: undefined,
  used: false,
  closed: false,
  timer: undefined,
  request: undefined,
  inflight: undefined,
  reading: undefined,
  maxAgeMs: defaultModelCatalogMaxAgeMs,
  pending: new Set(),
})

/** Clear timers, abort in-flight work, invalidate generations and reset to idle. */
export const invalidateListingCache = (cache: ListingCacheState): void => {
  clearTimeout(cache.timer)
  cache.request?.abort()
  cache.generation++
  cache.inflight = undefined
  cache.settledAt = undefined
  cache.state = { status: 'idle', updatedAt: null, error: null }
}

/** Schedule the next background refresh once the cached listing expires. */
const scheduleListingCache = (cache: ListingCacheState): void => {
  clearTimeout(cache.timer)
  if (cache.closed || !cache.used || cache.maxAgeMs === 0) return
  cache.timer = setTimeout(
    (): void => {
      void readListingCache(cache)
    },
    Math.max(1, cache.maxAgeMs - (Date.now() - (cache.settledAt ?? Date.now()))),
  )
  cache.timer.unref()
}

const listingFresh = (cache: ListingCacheState, maxAgeMs: number): boolean => cache.settledAt !== undefined && Date.now() - cache.settledAt < maxAgeMs

const listingScope = (settings: ListingSettings): string =>
  createHash('sha256')
    .update(JSON.stringify([settings.api, settings.baseURL, settings.key]))
    .digest('hex')

const readListingSettings = async (cache: ListingCacheState, admitted: number): Promise<{ kind: 'return' } | { kind: 'ready'; settings: ListingSettings }> => {
  let settings: ListingSettings | undefined
  try {
    settings = await cache.options.settings()
  } catch {
    if (cache.closed || admitted !== cache.generation) return { kind: 'return' }
    cache.state = { ...cache.state, status: 'error', error: '模型配置读取失败，请刷新后重试。' }
    cache.settledAt = Date.now()
    cache.options.changed()
    scheduleListingCache(cache)
    return { kind: 'return' }
  }
  if (cache.closed || admitted !== cache.generation) return { kind: 'return' }
  if (!settings) {
    invalidateListingCache(cache)
    cache.state = { status: 'disabled', updatedAt: null, error: null }
    cache.options.changed()
    return { kind: 'return' }
  }
  return { kind: 'ready', settings }
}

const startListingLoad = async (cache: ListingCacheState, settings: ListingSettings, refresh: boolean): Promise<void> => {
  clearTimeout(cache.timer)
  const first = cache.settledAt === undefined
  const version = cache.generation
  const controller = new AbortController()
  cache.request = controller
  const deadline = setTimeout((): void => controller.abort(Object.assign(new Error('模型列表获取超时。'), { name: 'TimeoutError' })), 15000)
  deadline.unref()
  cache.state = { ...cache.state, status: 'loading', error: null }
  // Defer transport until the shared task is owned, so reentrant reads cannot start another load.
  const task = Promise.resolve()
    .then(() => (cache.options.load ?? loadModelListing)(settings, controller.signal))
    .then(
      (models): void => {
        if (version !== cache.generation || cache.closed) return
        cache.state = { status: 'ready', updatedAt: Date.now(), error: null, models }
      },
      (error: unknown): void => {
        if (version !== cache.generation || cache.closed) return
        cache.state = { ...cache.state, status: 'error', error: localErrorMessage(error, '模型目录刷新失败，请检查连接与配置后重试。') }
      },
    )
    .finally((): void => {
      clearTimeout(deadline)
      cache.pending.delete(task)
      if (version !== cache.generation || cache.closed) return
      cache.inflight = undefined
      cache.settledAt = Date.now()
      cache.options.changed()
      scheduleListingCache(cache)
    })
  cache.inflight = task
  cache.pending.add(task)
  cache.options.changed()
  if (first || refresh) await task
}

/** Load or reuse one provider listing, honoring cache age and shared in-flight tasks. */
const loadListingCache = async (cache: ListingCacheState, refresh: boolean): Promise<void> => {
  if (cache.closed) return
  cache.used = true
  if (!refresh && listingFresh(cache, cache.maxAgeMs)) {
    scheduleListingCache(cache)
    return
  }
  const admitted = cache.generation
  const resolved = await readListingSettings(cache, admitted)
  if (resolved.kind !== 'ready') return
  const settings = resolved.settings
  cache.maxAgeMs = settings.maxAgeMs
  const scope = listingScope(settings)
  if (scope !== cache.identity) {
    invalidateListingCache(cache)
    cache.identity = scope
  }
  if (cache.inflight) {
    if (refresh || cache.settledAt === undefined) await cache.inflight
    return
  }
  if (!refresh && listingFresh(cache, settings.maxAgeMs)) {
    scheduleListingCache(cache)
    return
  }
  await startListingLoad(cache, settings, refresh)
}

/** Coalesce foreground reads through one admitted generation. */
export const readListingCache = (cache: ListingCacheState, refresh = false): Promise<void> => {
  if (cache.closed) return Promise.resolve()
  if (cache.reading) return cache.reading
  const version = cache.generation
  const task = Promise.resolve().then(() => (!cache.closed && version === cache.generation ? loadListingCache(cache, refresh) : undefined))
  cache.reading = task
  cache.pending.add(task)
  void task
    .finally(() => {
      cache.pending.delete(task)
      if (cache.reading === task) cache.reading = undefined
    })
    .catch((): void => {})
  return task
}

/** Dispose one provider cache, aborting active work and awaiting all admitted loads. */
export const disposeListingCache = async (cache: ListingCacheState): Promise<void> => {
  cache.closed = true
  cache.generation++
  clearTimeout(cache.timer)
  cache.request?.abort()
  await Promise.allSettled(cache.pending)
}
