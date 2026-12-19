/**
 * Filesystem skill root watchers with bounded polling and close-safe abort handling.
 * Failed or replaced watcher handles are never reused; catalog invalidation may race shutdown safely.
 */
import type { SkillDiagnostic, SkillRoot } from '@workspace/shared/capabilities'
import chokidar from 'chokidar'
import { unwatchFile, watchFile, type Stats } from 'node:fs'
import { stat } from 'node:fs/promises'
import { isAbsentSkillError, skillErrorMessage } from './filesystem-skill-parse.ts'

/** Watcher manager bound to one filesystem skill provider instance. */
export interface SkillWatchers {
  ensureWatcher: (root: SkillRoot, signal?: AbortSignal) => Promise<void>
  errorFor: (rootId: string) => SkillDiagnostic | undefined
  closeAll: () => Promise<void>
}

interface SkillWatcherHandle {
  failed: boolean
  finishOpening: () => void
  setWatcher: (watcher: ReturnType<typeof chokidar.watch>) => void
  changed: (current: Stats, previous: Stats) => void
  close: () => Promise<void>
}

interface SkillWatcherContext {
  watchers: Map<string, SkillWatcherHandle>
  errors: Map<string, SkillDiagnostic>
  isClosed: () => boolean
  isSelected: (root: SkillRoot) => boolean
  invalidate: () => void
}

const createSkillWatcherHandle = (context: SkillWatcherContext, root: SkillRoot): SkillWatcherHandle => {
  let watcher: ReturnType<typeof chokidar.watch> | undefined
  const handle: SkillWatcherHandle = {
    failed: false,
    finishOpening: () => {},
    setWatcher: (next): void => {
      watcher = next
    },
    changed: (current: Stats, previous: Stats): void => {
      if (current.dev === previous.dev && current.ino === previous.ino && current.mtimeMs === previous.mtimeMs && current.ctimeMs === previous.ctimeMs && current.mode === previous.mode) return
      if (context.isClosed() || context.watchers.get(root.id) !== handle) return
      handle.failed = true
      context.invalidate()
    },
    close: async (): Promise<void> => {
      unwatchFile(root.path, handle.changed)
      handle.finishOpening()
      try {
        await watcher?.close()
      } finally {
        // Chokidar can finish a pending stat after close removes its error listeners.
        watcher?.on('error', (): void => {})
      }
    },
  }
  return handle
}

const awaitWatcherReady = (handle: SkillWatcherHandle, watcher: ReturnType<typeof chokidar.watch>, signal?: AbortSignal): Promise<void> =>
  new Promise<void>((done, reject) => {
    const abort = (): void => {
      signal?.removeEventListener('abort', abort)
      reject(signal?.reason)
    }
    handle.finishOpening = (): void => {
      signal?.removeEventListener('abort', abort)
      done()
    }
    signal?.addEventListener('abort', abort, { once: true })
    watcher.once('ready', handle.finishOpening)
    watcher.once('error', handle.finishOpening)
    if (signal?.aborted) abort()
  })

const openSkillWatcher = async (context: SkillWatcherContext, root: SkillRoot, handle: SkillWatcherHandle, signal?: AbortSignal): Promise<void> => {
  const info = await stat(root.path)
  if (!info.isDirectory()) return
  if (context.isClosed() || context.watchers.get(root.id) !== handle) return
  const watcher = chokidar.watch(root.path, { persistent: false, ignoreInitial: true, depth: 2, followSymlinks: true, awaitWriteFinish: { stabilityThreshold: 200, pollInterval: 100 } })
  handle.setWatcher(watcher)
  watcher.on('all', () => {
    if (!context.isClosed() && context.watchers.get(root.id) === handle) context.invalidate()
  })
  watcher.on('error', (error: unknown) => {
    if (context.isClosed() || context.watchers.get(root.id) !== handle) return
    context.errors.set(root.id, { rootId: root.id, path: root.path, kind: 'watch', message: skillErrorMessage(error) })
    handle.failed = true
    context.invalidate()
  })
  await awaitWatcherReady(handle, watcher, signal)
}

const ensureSkillWatcher = async (context: SkillWatcherContext, root: SkillRoot, signal?: AbortSignal): Promise<void> => {
  const previous = context.watchers.get(root.id)
  if (previous && !previous.failed) return
  if (previous) await previous.close()
  if (context.isClosed() || !context.isSelected(root)) return
  const handle = createSkillWatcherHandle(context, root)
  context.watchers.set(root.id, handle)
  context.errors.delete(root.id)
  // Stat polling also notices missing roots, replacement and recreation without watching unrelated ancestors.
  watchFile(root.path, { persistent: false, interval: 250 }, handle.changed)
  try {
    await openSkillWatcher(context, root, handle, signal)
  } catch (error: unknown) {
    signal?.throwIfAborted()
    if (isAbsentSkillError(error)) return
    handle.failed = true
    context.errors.set(root.id, { rootId: root.id, path: root.path, kind: 'watch', message: skillErrorMessage(error) })
  }
}

/** Create a watcher registry; callbacks are scoped to one provider lifecycle. */
export const createSkillWatchers = (options: { isClosed: () => boolean; isSelected: (root: SkillRoot) => boolean; invalidate: () => void }): SkillWatchers => {
  const context: SkillWatcherContext = {
    watchers: new Map(),
    errors: new Map(),
    ...options,
  }
  return {
    ensureWatcher: (root, signal) => ensureSkillWatcher(context, root, signal),
    errorFor: (rootId) => context.errors.get(rootId),
    closeAll: async () => {
      const previous = [...context.watchers.values()]
      context.watchers.clear()
      context.errors.clear()
      await Promise.all(previous.map((watcher) => watcher.close()))
    },
  }
}
