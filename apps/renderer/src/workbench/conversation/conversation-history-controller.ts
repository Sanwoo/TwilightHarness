/** Explicit reading-window controller composed from state model, page loading and DOM geometry helpers. */

import type { TaskConversationView } from '@workspace/shared/resources'
import { createReaderRuntime, type ReaderConfig, type ReaderRuntime, type ReaderSnapshot } from './conversation-history-model.ts'
import { capturePendingAnchor, emitSnapshot, landViewport, pauseFollowing, saveAnchor, scrollViewport } from './conversation-history-dom.ts'
import { loadHistory } from './conversation-history-load.ts'
import { mergeHistoryPage } from './conversation-history-state.ts'
import { desktopClient } from '../../app/clients/sessions.ts'

export type { ReaderSnapshot }

/** Public actions and subscription surface of one conversation history controller. */
export interface ConversationReaderController {
  subscribe: (listener: () => void) => () => void
  getSnapshot: () => ReaderSnapshot
  setViewport: (viewport: HTMLDivElement | null) => void
  start: (config: ReaderConfig) => void
  stop: () => void
  attachVisibility: (config: ReaderConfig) => (() => void) | undefined
  syncDetails: (config: Pick<ReaderConfig, 'key' | 'input' | 'visible'> & { details?: TaskConversationView | undefined }) => void
  refreshRevision: (config: Pick<ReaderConfig, 'key' | 'enabled' | 'visible' | 'revision'>) => void
  land: () => void
  capturePending: () => void
  scroll: () => void
  pause: () => void
  older: () => void
  newer: () => void
  latest: () => void
  navigate: (taskId: string) => void
  retry: () => void
}

const startReader = (runtime: ReaderRuntime, config: ReaderConfig): void => {
  runtime.model = {
    ...runtime.model,
    key: config.key,
    input: config.input,
    enabled: config.enabled,
    view: undefined,
    following: true,
    ready: false,
    request: 0,
    anchor: null,
    landing: null,
    revision: config.revision,
    retention: config.retention,
  }
}

const stopReader = (runtime: ReaderRuntime): void => {
  const reader = runtime.model
  saveAnchor(runtime)
  reader.request++
  reader.ready = false
  clearTimeout(runtime.saveTimer)
  if (runtime.frame !== undefined) cancelAnimationFrame(runtime.frame)
  runtime.frame = undefined
  runtime.scrollPending = false
}

const loadInitialHistory = async (runtime: ReaderRuntime, reader: ReaderRuntime['model'], config: ReaderConfig, request: number): Promise<void> => {
  try {
    const anchor = config.input.child ? (config.retention?.load() ?? null) : await desktopClient.getReadingAnchor(config.input)
    if (reader !== runtime.model || reader.request !== request || !reader.visible) return
    await loadHistory(runtime, anchor && !anchor.following ? { kind: 'anchor', anchor } : { kind: 'latest' })
  } catch {
    if (reader === runtime.model && reader.request === request && reader.visible) await loadHistory(runtime, { kind: 'latest' })
  }
}

const attachReaderVisibility = (runtime: ReaderRuntime, config: ReaderConfig): (() => void) | undefined => {
  const reader = runtime.model
  reader.visible = config.visible
  reader.input = config.input
  reader.retention = config.retention
  if (!config.enabled || !config.visible) return
  reader.revision = config.revision
  const request = reader.request
  if (reader.ready) void loadHistory(runtime, { kind: 'refresh' })
  else void loadInitialHistory(runtime, reader, config, request)
  return (): void => {
    reader.visible = false
    reader.request++
  }
}

const syncReaderDetails = (runtime: ReaderRuntime, config: Pick<ReaderConfig, 'key' | 'input' | 'visible'> & { details?: TaskConversationView | undefined }): void => {
  const reader = runtime.model
  reader.input = config.input
  if (!reader.ready || !config.details || reader.key !== config.key) return
  if (!config.details.page && config.details.unavailable) {
    reader.view = undefined
    emitSnapshot(runtime, { ...runtime.snapshot, view: undefined, error: '历史记录不可用，请检查本机文件与访问授权后重试。' })
    return
  }
  if (!config.visible) return
  reader.view = mergeHistoryPage(reader.view, config.details)
  emitSnapshot(runtime, { ...runtime.snapshot, view: reader.view })
}

const refreshReaderRevision = (runtime: ReaderRuntime, config: Pick<ReaderConfig, 'key' | 'enabled' | 'visible' | 'revision'>): void => {
  const reader = runtime.model
  if (!config.enabled || !config.visible || !reader.ready || runtime.snapshot.busy || reader.revision === config.revision) return
  reader.revision = config.revision
  void loadHistory(runtime, { kind: 'refresh' })
}

/** Owns one authorized reading window, its explicit state model, async page reads and DOM geometry timers. */
export const createConversationReaderController = ({ initialKey, initialEnabled }: { initialKey: string; initialEnabled: boolean }): ConversationReaderController => {
  const runtime = createReaderRuntime({ initialKey, initialEnabled })
  const load = (action: Parameters<typeof loadHistory>[1]): Promise<void> => loadHistory(runtime, action)
  return {
    subscribe: (listener) => {
      runtime.listeners.add(listener)
      return (): void => {
        runtime.listeners.delete(listener)
      }
    },
    getSnapshot: () => runtime.snapshot,
    setViewport: (viewport: HTMLDivElement | null): void => {
      runtime.viewport = viewport
    },
    start: (config) => startReader(runtime, config),
    stop: (): void => stopReader(runtime),
    attachVisibility: (config) => attachReaderVisibility(runtime, config),
    syncDetails: (config) => syncReaderDetails(runtime, config),
    refreshRevision: (config) => refreshReaderRevision(runtime, config),
    land: (): void => landViewport(runtime),
    capturePending: (): void => capturePendingAnchor(runtime),
    scroll: (): void => scrollViewport(runtime),
    pause: (): void => pauseFollowing(runtime),
    older: (): void => {
      void load({ kind: 'older' })
    },
    newer: (): void => {
      void load({ kind: 'newer' })
    },
    latest: (): void => {
      void load({ kind: 'latest' })
    },
    navigate: (taskId: string): void => {
      void load({ kind: 'anchor', anchor: { projectId: runtime.model.input.projectId, conversationId: runtime.model.input.conversationId, taskId, messageId: '', offset: 12, following: false } })
    },
    retry: (): void => {
      void load(runtime.model.action)
    },
  }
}
