/** Explicit reading-window model and mutable runtime state for the conversation history controller. */

import type { ConversationHistoryRequest, TaskConversationView } from '@workspace/shared/resources'
import type { ReadingAnchor } from '@workspace/shared/shell'
import type { MessageIndexCache } from './conversation-history-anchor.ts'
import type { HistoryAction } from './conversation-history-reader.ts'

/** Immutable snapshot exposed to React subscribers. */
export interface ReaderSnapshot {
  key: string
  view?: TaskConversationView | undefined
  busy: boolean
  error: string
  following: boolean
  expansion?: { taskId: string; messageId: string } | undefined
}

/** Authority and visibility configuration supplied for one reading window. */
export interface ReaderConfig {
  key: string
  input: ConversationHistoryRequest
  enabled: boolean
  visible: boolean
  revision?: number | undefined
  retention?: { load: () => ReadingAnchor | null; save: (anchor: ReadingAnchor) => void } | undefined
}

/** Explicit reading model owned by one controller; every authority generation replaces this object. */
export interface ReaderModel {
  key: string
  input: ConversationHistoryRequest
  enabled: boolean
  visible: boolean
  view: TaskConversationView | undefined
  following: boolean
  ready: boolean
  request: number
  anchor: ReadingAnchor | null
  landing: ReadingAnchor | null
  action: HistoryAction
  programmatic: boolean
  revision: number | undefined
  retention: { load: () => ReadingAnchor | null; save: (anchor: ReadingAnchor) => void } | undefined
}

/** Private mutable state shared by controller helpers, timers and DOM geometry reads. */
export interface ReaderRuntime {
  viewport: HTMLDivElement | null
  model: ReaderModel
  snapshot: ReaderSnapshot
  listeners: Set<() => void>
  saveTimer: ReturnType<typeof setTimeout> | undefined
  frame: number | undefined
  scrollPending: boolean
  messageIndex: MessageIndexCache
}

/** Create the initial runtime and enabled placeholder snapshot for one controller. */
export const createReaderRuntime = ({ initialKey, initialEnabled }: { initialKey: string; initialEnabled: boolean }): ReaderRuntime => ({
  viewport: null,
  model: {
    key: initialKey,
    input: { scopeId: '', generation: '', projectId: '', conversationId: '', taskId: '', taskVersion: 0 },
    enabled: initialEnabled,
    visible: false,
    view: undefined,
    following: true,
    ready: false,
    request: 0,
    anchor: null,
    landing: null,
    action: { kind: 'latest' },
    programmatic: false,
    revision: undefined,
    retention: undefined,
  },
  snapshot: { key: initialKey, busy: initialEnabled, error: '', following: true },
  listeners: new Set<() => void>(),
  saveTimer: undefined,
  frame: undefined,
  scrollPending: false,
  messageIndex: { messages: undefined, ids: new Set() },
})
