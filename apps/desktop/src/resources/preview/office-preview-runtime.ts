import type { SpreadsheetPreview } from '@workspace/shared/resources'
import { LRUCache } from 'lru-cache'
import { rm } from 'node:fs/promises'
import type { RuntimeResolver } from '../../platform/primary-runtime/runtime-resolver.ts'
import { readOfficePreview, type ConvertedPreview, type OfficePreviewState } from './office-preview-conversion.ts'

/** Window-owned Office preview runtime with a bounded conversion cache. */
export interface OfficePreviewRuntime {
  read: (
    source: { bytes: Buffer; version: string },
    path: string,
    session: string,
    check: () => void,
    signal: AbortSignal,
  ) => Promise<{ pdf: Buffer; missingFonts: string[] } | { workbook: SpreadsheetPreview }>
  close: () => Promise<void>
}

/** Window-owned conversions only retain bounded outputs in the application's private temporary directory. */
export const createOfficePreviewRuntime = (runtime: Pick<RuntimeResolver, 'resolve'>): OfficePreviewRuntime => {
  const lifetime = new AbortController()
  const evictions: ConvertedPreview[] = []
  const cache = new LRUCache<string, ConvertedPreview>({
    max: 8,
    maxSize: 64 * 1024 * 1024,
    sizeCalculation: (entry) => entry.bytes,
    disposeAfter: (entry): void => {
      evictions.push(entry)
    },
  })
  const jobs = new Set<Promise<unknown>>()
  const state: OfficePreviewState = { runtime, lifetime, evictions, cache, converting: 0, root: undefined }
  let closing: Promise<void> | undefined
  return {
    read: (...args) => {
      const job = readOfficePreview(state, ...args)
      jobs.add(job)
      void job
        .finally((): void => {
          jobs.delete(job)
        })
        .catch((): void => {})
      return job
    },
    close: (): Promise<void> => {
      lifetime.abort()
      return (closing ??= Promise.allSettled([...jobs]).then(async (): Promise<void> => {
        if (state.root) await rm(await state.root, { recursive: true, force: true })
        cache.clear()
        evictions.length = 0
      }))
    },
  }
}

/** Reject a preview payload unless it contains both PDF header and footer markers. */
export { assertPreviewPdf } from './office-preview-conversion.ts'
