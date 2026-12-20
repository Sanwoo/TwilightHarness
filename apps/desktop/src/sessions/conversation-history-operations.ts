/**
 * Module: sessions/conversation-history-operations
 * Responsibility: overview fallback projection, bounded history search, UTF-8 content chunks and reader disposal.
 * Boundary: operates on prepared history reader state and resources; no index synchronization logic.
 */
import { type ConversationContent, type ConversationContentRequest, type ConversationHistoryRequest, type TaskConversationView } from '@workspace/shared/resources'
import { type TaskState } from '@workspace/shared/tasks'
import { decodeHistoryCursor, encodeHistoryCursor, type HistoryCursor } from './conversation-history-cursor.ts'
import { hash, type Entry, type Index, readEntry, type Resources, scanHistory } from './conversation-history-index.ts'
import { budgetReader, createHistoryRead, cut, filesAuthorized, projectOutline, type HistoryRead } from './conversation-history-model.ts'
import { pageHistory } from './conversation-history-page.ts'
import { prepareHistory } from './conversation-history-prepare.ts'
import type { ConversationHistoryState } from './conversation-history-state.ts'

const missingHistoryView = (resources: Resources, read: HistoryRead, task: TaskState, identity: ReturnType<Resources['conversations']['find']>): TaskConversationView => {
  const head = read.head ?? { task, identity, inherited: false }
  const tasks: TaskState[] = []
  let missing = false
  for (const pin of head.task.conversation?.history ?? []) {
    try {
      const saved = read.pin(head.task.projectId, pin)
      if (!tasks.some((task) => task.taskId === saved.taskId && task.version === saved.version)) tasks.push(saved)
    } catch {
      missing = true
    }
  }
  const project = read.project(head.task.projectId)
  const view = projectOutline(resources, {
    ...head,
    missing,
    turns: [...tasks, head.task].map((task) => ({ task, authorized: filesAuthorized(task, project) && task.agent?.inputs?.files.length === 0 })),
  })
  return { ...view, ...(view.turns === undefined ? {} : { turns: view.turns.slice(-100) }), unavailable: true }
}

/** Project a workbench-supplied task overview with an authorized fallback when strict reads fail. */
export const overviewHistory = (state: ConversationHistoryState, resources: Resources, task: TaskState): TaskConversationView => {
  if (state.disposed) throw new Error('History reader disposed')
  const identity = resources.conversations.find(task.taskId)
  const read = createHistoryRead(resources)
  try {
    return pageHistory(
      state,
      resources,
      { ...resources.scope, projectId: task.projectId, taskId: task.taskId, taskVersion: task.version, conversationId: identity?.id ?? task.conversation?.id ?? task.taskId },
      read,
    )
  } catch {
    return missingHistoryView(resources, read, task, identity)
  }
}

const partialHistoryUnavailable = (index: Index): boolean => index.unavailable || index.partial.size > 0

const searchSnippet = (text: string, position: number): string => [...([...text.slice(0, position)].slice(-60).join('') + text.slice(position)).replace(/\s+/g, ' ')].slice(0, 240).join('')

/** Search verified public text at bounded disk cost, retaining only rebuildable message locators. */
export const searchHistory = (
  state: ConversationHistoryState,
  resources: Resources,
  input: ConversationHistoryRequest,
  query: string,
  offset: number,
): { snippet: string | null; next: number | null; unavailable: boolean } => {
  const { tasks, index, view, steering } = prepareHistory(state, resources, input)
  if (!index.done) scanHistory(index, tasks, view, resources, !!input.child, steering)
  if (!index.done) return { snippet: null, next: offset, unavailable: partialHistoryUnavailable(index) }
  const { read, readBytes, exhausted } = budgetReader(resources.readArtifact, 'Search read budget')
  const taskById = new Map<string, (typeof tasks)[number]>()
  for (const task of tasks) if (!taskById.has(task.taskId)) taskById.set(task.taskId, task)
  const needle = query.toLocaleLowerCase()
  for (let i = offset; i < index.entries.length; i++) {
    const entry = index.entries[i]!
    let text: string
    try {
      text = readEntry(entry, taskById.get(entry.message.taskId ?? '')!, read, readBytes)
    } catch (error) {
      if (error === exhausted && i > offset) return { snippet: null, next: i, unavailable: partialHistoryUnavailable(index) }
      throw error
    }
    if (hash(text) !== entry.hash) throw new Error('Search source changed')
    const position = text.toLocaleLowerCase().indexOf(needle)
    if (position >= 0) return { snippet: searchSnippet(text, position), next: null, unavailable: partialHistoryUnavailable(index) }
  }
  return { snippet: null, next: null, unavailable: partialHistoryUnavailable(index) }
}

const resolveContentEntry = (index: Index, cursor: HistoryCursor, input: ConversationContentRequest): Entry => {
  const entry = index.entries[cursor.position]
  if (
    !entry ||
    cursor.direction !== 'content' ||
    cursor.message !== input.messageId ||
    entry.message.id !== input.messageId ||
    hash([entry.hash, entry.version, entry.attempt]) !== cursor.prefix ||
    cursor.offset === undefined
  )
    throw new Error('Message cursor changed')
  return entry
}

/** Read one UTF-8 chunk from an authorized immutable message; retries repeat exactly the same chunk. */
export const contentHistory = (state: ConversationHistoryState, resources: Resources, input: ConversationContentRequest): ConversationContent => {
  const { tasks, index, binding, view, steering } = prepareHistory(state, resources, input)
  const cursor = decodeHistoryCursor(state.secret, input.contentCursor, binding, tasks)
  try {
    if (!index.done) scanHistory(index, tasks, view, resources, !!input.child, steering)
  } catch (error) {
    state.indexes.delete(binding)
    throw error
  }
  const entry = resolveContentEntry(index, cursor, input)
  const key = hash([binding, entry.message.id, entry.message.taskId, entry.version, entry.attempt, entry.hash])
  let bytes = state.contents.get(key)
  state.contents.delete(key)
  if (!bytes) {
    const full = readEntry(
      entry,
      tasks.find((row): boolean => row.taskId === entry.message.taskId)!,
      resources.readArtifact,
    )
    if (hash(full) !== entry.hash) throw new Error('Message content changed')
    bytes = Buffer.from(full)
  }
  const text = cut(bytes!.subarray(cursor.offset!), 16000)
  const next = cursor.offset! + Buffer.byteLength(text)
  if (next < entry.bytes && bytes!.length <= 32 * 1024 * 1024) {
    state.contents.set(key, bytes!)
  }
  return { messageId: input.messageId, text, offset: cursor.offset!, totalBytes: entry.bytes, nextCursor: next < entry.bytes ? encodeHistoryCursor(state.secret, { ...cursor, offset: next }) : null }
}

/** Dispose reader subscriptions and caches; disposal is terminal. */
export const disposeHistory = (state: ConversationHistoryState): void => {
  if (state.disposed) return
  state.disposed = true
  state.unsubscribe?.()
  state.unsubscribe = undefined
  state.indexes.clear()
  state.contents.clear()
  state.owner = undefined
}
