/** Bounded history-page reads, stale-response rejection and result publication. */

import type { TaskConversationView } from '@workspace/shared/resources'
import type { ReaderRuntime } from './conversation-history-model.ts'
import { emitSnapshot, captureAnchor } from './conversation-history-dom.ts'
import { historyRequestFor, type HistoryAction } from './conversation-history-reader.ts'
import { mergeHistoryPage } from './conversation-history-state.ts'
import { desktopClient } from '../../app/clients/sessions.ts'

const isCurrentRead = (runtime: ReaderRuntime, reader: ReaderRuntime['model'], request: number): boolean => reader === runtime.model && reader.key === runtime.model.key && request === reader.request

/** Request bounded pages until the incremental index is ready. */
const fetchHistoryPage = async (runtime: ReaderRuntime, reader: ReaderRuntime['model'], request: number, pageRequest: ReturnType<typeof historyRequestFor>): Promise<TaskConversationView | null> => {
  let result: TaskConversationView
  do {
    result = await desktopClient.getConversationHistory(pageRequest)
    if (!isCurrentRead(runtime, reader, request)) return null
  } while (result.page?.indexing)
  return result
}

/** Merge a confirmed page and emit the resulting snapshot, expansion and following state. */
const publishHistoryResult = (runtime: ReaderRuntime, reader: ReaderRuntime['model'], action: HistoryAction, result: TaskConversationView): void => {
  reader.ready = true
  reader.view = mergeHistoryPage(reader.view, result, action.kind === 'latest' || action.kind === 'anchor')
  if (action.kind === 'latest') reader.following = true
  if (action.kind === 'anchor') reader.landing = { ...action.anchor, messageId: action.anchor.messageId || result.messages[0]?.id || '' }
  emitSnapshot(runtime, {
    key: reader.key,
    view: reader.view,
    busy: false,
    error: '',
    following: reader.following,
    ...(action.kind === 'anchor' && action.anchor.expanded ? { expansion: { taskId: action.anchor.taskId, messageId: action.anchor.messageId } } : {}),
  })
}

/** Cancel obsolete reads and request bounded pages until an incremental index is ready. */
export const loadHistory = async (runtime: ReaderRuntime, action: HistoryAction): Promise<void> => {
  const reader = runtime.model
  if (!reader.enabled || !reader.visible) return
  const request = ++reader.request
  reader.action = action
  reader.landing = null
  if (action.kind !== 'latest' && action.kind !== 'refresh') reader.following = false
  reader.anchor = captureAnchor(runtime) ?? reader.anchor
  emitSnapshot(runtime, { ...runtime.snapshot, key: reader.key, busy: true, error: '', following: reader.following })
  const pageRequest = historyRequestFor(reader.input, action, reader.view)
  try {
    const result = await fetchHistoryPage(runtime, reader, request, pageRequest)
    if (!result) return
    publishHistoryResult(runtime, reader, action, result)
  } catch {
    if (reader !== runtime.model || request !== reader.request) return
    reader.ready = true
    emitSnapshot(runtime, { ...runtime.snapshot, key: reader.key, busy: false, error: '记录读取失败：文件、游标或授权可能已变化。可重试，或回到最新重新读取。', following: reader.following })
  }
}
