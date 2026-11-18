import { createHash } from 'node:crypto'
import type { CatalogModel, ModelCatalog } from '@workspace/shared'
import { localErrorMessage } from '../../storage/local-error.ts'
import { loadModelListing, type ListingSettings } from './model-listing.ts'

type ListingState = Pick<ModelCatalog, 'status' | 'updatedAt' | 'error'> & { models?: CatalogModel[] }
export interface ModelListingCache {
  current: () => ListingState
  read: (refresh?: boolean) => Promise<void>
  invalidate: () => void
  dispose: () => Promise<void>
}

/** One provider owns its timer and all admitted loads, including invalidated generations. */
export const createModelListingCache = (options: {
  settings: () => ListingSettings | undefined | Promise<ListingSettings | undefined>
  changed: () => void
  load?: typeof loadModelListing
}): ModelListingCache => {
  let state: ListingState = { status: 'idle', updatedAt: null, error: null }
  let identity: string | undefined
  let generation = 0
  let settledAt: number | undefined
  let used = false
  let closed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let request: AbortController | undefined
  let inflight: Promise<void> | undefined
  let reading: Promise<void> | undefined
  let maxAgeMs = 600000
  const pending = new Set<Promise<void>>()
  const invalidate = (): void => {
    clearTimeout(timer)
    request?.abort()
    generation++
    inflight = undefined
    settledAt = undefined
    state = { status: 'idle', updatedAt: null, error: null }
  }
  const schedule = (): void => {
    clearTimeout(timer)
    if (closed || !used) return
    if (maxAgeMs === 0) return
    timer = setTimeout(
      (): void => {
        void read()
      },
      Math.max(1, maxAgeMs - (Date.now() - (settledAt ?? Date.now()))),
    )
    timer.unref()
  }
  const load = async (refresh: boolean): Promise<void> => {
    if (closed) return
    used = true
    if (!refresh && settledAt !== undefined && Date.now() - settledAt < maxAgeMs) {
      schedule()
      return
    }
    const admitted = generation
    let settings: ListingSettings | undefined
    try {
      settings = await options.settings()
    } catch {
      if (closed || admitted !== generation) return
      state = { ...state, status: 'error', error: '模型凭据读取失败，请重新保存 Key 后重试。' }
      settledAt = Date.now()
      options.changed()
      schedule()
      return
    }
    if (closed || admitted !== generation) return
    if (!settings) {
      invalidate()
      state = { status: 'disabled', updatedAt: null, error: null }
      options.changed()
      return
    }
    maxAgeMs = settings.maxAgeMs
    const scope = createHash('sha256')
      .update(JSON.stringify([settings.api, settings.baseURL, settings.key]))
      .digest('hex')
    if (scope !== identity) {
      invalidate()
      identity = scope
    }
    if (inflight) {
      if (refresh || settledAt === undefined) await inflight
      return
    }
    if (!refresh && settledAt !== undefined && Date.now() - settledAt < settings.maxAgeMs) {
      schedule()
      return
    }
    clearTimeout(timer)
    const first = settledAt === undefined
    const version = generation
    const controller = new AbortController()
    request = controller
    const deadline = setTimeout((): void => controller.abort(), 15000)
    deadline.unref()
    state = { ...state, status: 'loading', error: null }
    // Defer transport until the shared task is owned, so reentrant reads cannot start another load.
    const task = Promise.resolve()
      .then(() => (options.load ?? loadModelListing)(settings, controller.signal))
      .then(
        (models): void => {
          if (version !== generation || closed) return
          state = { status: 'ready', updatedAt: Date.now(), error: null, models }
        },
        (error: unknown): void => {
          if (version !== generation || closed) return
          state = { ...state, status: 'error', error: localErrorMessage(error, '模型目录刷新失败，请检查连接与配置后重试。') }
        },
      )
      .finally((): void => {
        clearTimeout(deadline)
        pending.delete(task)
        if (version !== generation || closed) return
        inflight = undefined
        settledAt = Date.now()
        options.changed()
        schedule()
      })
    inflight = task
    pending.add(task)
    options.changed()
    if (first || refresh) await task
  }
  const read = (refresh = false): Promise<void> => {
    if (closed) return Promise.resolve()
    if (reading) return reading
    const version = generation
    const task = Promise.resolve().then(() => (!closed && version === generation ? load(refresh) : undefined))
    reading = task
    pending.add(task)
    void task
      .finally(() => {
        pending.delete(task)
        if (reading === task) reading = undefined
      })
      .catch((): void => {})
    return task
  }
  return {
    current: () => state,
    read,
    invalidate: (): void => {
      reading = undefined
      invalidate()
      if (!closed && used) void read()
    },
    dispose: async (): Promise<void> => {
      closed = true
      generation++
      clearTimeout(timer)
      request?.abort()
      await Promise.allSettled(pending)
    },
  }
}
