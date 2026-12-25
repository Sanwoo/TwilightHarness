/**
 * Module: sessions/conversation-history-page
 * Responsibility: read bounded chronological history pages, issue signed cursors and project page turn windows.
 * Boundary: uses prepared authorized history indexes; enforces page byte, message and I/O budgets.
 */
import { type ConversationHistoryRequest, type TaskConversationView } from '@workspace/shared/resources'
import { type TaskState } from '@workspace/shared/tasks'
import { decodeHistoryCursor, encodeHistoryCursor, historyPositionToken, historyPrefix, invalidateHistoryPrefix } from './conversation-history-cursor.ts'
import { hash, type Entry, type Index, type Message, type Resources, readEntry, scanHistory, versions } from './conversation-history-index.ts'
import { budgetReader, createHistoryRead, cut, pageBytes, previewBytes } from './conversation-history-model.ts'
import { prepareHistory } from './conversation-history-prepare.ts'
import type { ConversationHistoryState } from './conversation-history-state.ts'

interface PageReadContext {
  state: ConversationHistoryState
  resources: Resources
  tasks: TaskState[]
  index: Index
  binding: string
  forward: boolean
  boundary: number
}

const indexingConversationView = (view: TaskConversationView, index: Index): TaskConversationView => ({
  ...view,
  messages: [],
  ...(view.turns === undefined ? {} : { turns: view.turns.slice(-100) }),
  page: { version: index.signature, start: 0, end: 0, total: index.entries.length, hasEarlier: true, hasLater: false, nextCursor: null, newerCursor: null, indexing: true },
})

const resolveAnchorTarget = (index: Index, input: ConversationHistoryRequest): number => {
  if (!input.anchor) return -1
  const target = index.entries.findIndex((entry): boolean => entry.message.taskId === input.anchor!.taskId && (!input.anchor!.messageId || entry.message.id === input.anchor!.messageId))
  if (target < 0) throw new Error('History anchor unavailable')
  return target
}

const firstTaskIndex = (tasks: TaskState[]): Map<string, TaskState> => {
  const index = new Map<string, TaskState>()
  for (const task of tasks) if (!index.has(task.taskId)) index.set(task.taskId, task)
  return index
}

const pageMessage = (ctx: PageReadContext, entry: Entry, position: number, full: string): Message => {
  const text = cut(full, previewBytes)
  const truncated = Buffer.byteLength(text) < entry.bytes
  return {
    ...entry.message,
    text,
    truncated,
    contentBytes: entry.bytes,
    contentVersion: entry.hash,
    ...(truncated
      ? {
          contentCursor: encodeHistoryCursor(ctx.state.secret, {
            binding: ctx.binding,
            history: versions(ctx.tasks),
            turns: ctx.tasks.length,
            position,
            prefix: hash([entry.hash, entry.version, entry.attempt]),
            direction: 'content',
            message: entry.message.id,
            offset: 0,
          }),
        }
      : {}),
  }
}

const collectPageMessages = (ctx: PageReadContext): { messages: Message[]; start: number; end: number } => {
  let start = ctx.boundary,
    end = ctx.boundary,
    bytes = 0
  const messages: Message[] = []
  const { read, readBytes, exhausted } = budgetReader(ctx.resources.readArtifact, 'History page I/O budget reached')
  const taskById = firstTaskIndex(ctx.tasks)
  for (let i = ctx.forward ? ctx.boundary : ctx.boundary - 1; i >= 0 && i < ctx.index.entries.length && messages.length < 40; i += ctx.forward ? 1 : -1) {
    const entry = ctx.index.entries[i]!
    const task = taskById.get(entry.message.taskId ?? '')!
    if (bytes + Math.min(entry.bytes, previewBytes) > pageBytes) break
    let full: string
    try {
      full = readEntry(entry, task, read, readBytes)
    } catch (error) {
      if (error === exhausted && messages.length) break
      throw error
    }
    if (hash(full) !== entry.hash) throw new Error('History content changed')
    const message = pageMessage(ctx, entry, i, full)
    bytes += Buffer.byteLength(message.text)
    if (ctx.forward) {
      messages.push(message)
      end = i + 1
    } else {
      messages.unshift(message)
      start = i
    }
  }
  return { messages, start, end }
}

const buildPageResponse = (view: TaskConversationView, index: Index, messages: Message[], start: number, end: number, secret: Buffer, binding: string, tasks: TaskState[]): TaskConversationView => {
  const messageTurns = new Set(messages.flatMap((message) => (message.turnId === undefined ? [] : [message.turnId])))
  const turns = view.turns
    ? (() => {
        const selected = view.turns.filter((turn, position, turns) => messageTurns.has(turn.id) || position >= turns.length - 20).slice(-100)
        const previews = new Map<string, string>()
        const needed = new Set(selected.map((turn) => turn.id))
        if (needed.size)
          for (const entry of index.entries) {
            const turnId = entry.message.turnId
            if (turnId === undefined || entry.preview === undefined || !needed.has(turnId) || previews.has(turnId)) continue
            previews.set(turnId, entry.preview)
            if (previews.size === needed.size) break
          }
        return selected.map((turn) => ({ ...turn, preview: previews.get(turn.id) ?? '' }))
      })()
    : undefined
  return {
    ...view,
    messages,
    truncated: messages.some((message): boolean => !!message.truncated),
    unavailable: index.unavailable || index.partial.size > 0,
    ...(turns === undefined ? {} : { turns }),
    page: {
      version: index.signature,
      start,
      end,
      total: index.entries.length,
      hasEarlier: start > 0,
      hasLater: end < index.entries.length,
      nextCursor: start > 0 ? historyPositionToken(secret, binding, tasks, index.entries, start, 'older') : null,
      newerCursor: historyPositionToken(secret, binding, tasks, index.entries, end, 'newer'),
      indexing: false,
    },
  }
}

/** Read one bounded chronological page, or report bounded index-build progress without pretending it is complete. */
export const pageHistory = (state: ConversationHistoryState, resources: Resources, input: ConversationHistoryRequest, context = createHistoryRead(resources)): TaskConversationView => {
  const { tasks, index, binding, view, steering } = prepareHistory(state, resources, input, context)
  const cursor = input.cursor ? decodeHistoryCursor(state.secret, input.cursor, binding, tasks) : undefined
  try {
    if (!index.done) {
      invalidateHistoryPrefix(index.entries)
      scanHistory(index, tasks, view, resources, !!input.child, steering)
    }
  } catch (error) {
    state.indexes.delete(binding)
    throw error
  }
  if (!index.done) return indexingConversationView(view, index)
  if (cursor && (cursor.direction === 'content' || cursor.position > index.entries.length || cursor.prefix !== historyPrefix(index.entries, cursor.position)))
    throw new Error('History cursor version changed')
  const target = resolveAnchorTarget(index, input)
  const forward = !!input.anchor || cursor?.direction === 'newer'
  const boundary = input.anchor ? target : (cursor?.position ?? index.entries.length)
  const { messages, start, end } = collectPageMessages({ state, resources, tasks, index, binding, forward, boundary })
  if (start === end && (forward ? boundary < index.entries.length : boundary > 0)) throw new Error('History message exceeds page read budget')
  return buildPageResponse(view, index, messages, start, end, state.secret, binding, tasks)
}
