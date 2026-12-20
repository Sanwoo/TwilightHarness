/**
 * Module: sessions/conversation-history-scan
 * Responsibility: bounded per-call history index scanning for prompts, receipts, log records and drafts.
 * Boundary: mutates only the provided rebuildable Index; reads blobs through the bounded scan context.
 */
import { type TaskConversationView } from '@workspace/shared/resources'
import { questionAnswerText, type BlobRef, type TaskState } from '@workspace/shared/tasks'
import { assistantMessageId, decodeHistoryMessage, projectAssistantMessage, projectUserMessage } from './history-message.ts'
import { hash } from './conversation-history-hash.ts'
import type { Entry, Index, Message, Resources, Source } from './conversation-history-index.ts'

/** Maximum blob bytes one index build pass may read. */
export const scanBytes = 2 * 1024 * 1024
const recordBytes = 1024 * 1024

interface ScanContext {
  index: Index
  tasks: TaskState[]
  view: TaskConversationView
  resources: Resources
  child: boolean
  steering: Map<string, string>
  receiptInputs: Map<string, string>
  bytes: number
  turns: Map<string, NonNullable<TaskConversationView['turns']>[number]>
}

/** Account every blob before reading it, preserving the checkpoint when the per-call budget runs out. */
const readScanBlob = (ctx: ScanContext, task: TaskState, ref: BlobRef): string | null => {
  if (ref.bytes > scanBytes) throw new Error('History blob exceeds read limit')
  if (ctx.bytes + ref.bytes > scanBytes) return null
  ctx.bytes += ref.bytes
  return ctx.resources.readArtifact(task.projectId, ref)
}

const messagePrefixes = new WeakMap<readonly BlobRef[], { readonly refs: readonly BlobRef[]; readonly prefix: number[] }>()
interface LogLocator {
  readonly blob: number
  readonly offset: number
  readonly endBlob: number
}
const locateLogBlob = (messages: readonly BlobRef[], start: number, end: number): LogLocator | undefined => {
  const cached = messagePrefixes.get(messages)
  let prefix: number[]
  if (cached !== undefined && cached.refs.length === messages.length && cached.refs.every((ref, index) => ref === messages[index])) prefix = cached.prefix
  else {
    prefix = new Array<number>(messages.length + 1)
    prefix[0] = 0
    for (let index = 0; index < messages.length; index++) prefix[index + 1] = prefix[index]! + messages[index]!.bytes
    messagePrefixes.set(messages, { refs: [...messages], prefix })
  }
  if (messages.length === 0 || prefix[messages.length]! < end || start > end) return undefined
  let low = 0
  let high = messages.length - 1
  while (low < high) {
    const middle = (low + high) >> 1
    if (prefix[middle + 1]! >= end) high = middle
    else low = middle + 1
  }
  const endBlob = low
  low = 0
  high = endBlob
  while (low < high) {
    const middle = (low + high) >> 1
    if (prefix[middle + 1]! > start) high = middle
    else low = middle + 1
  }
  return { blob: low, offset: prefix[low]!, endBlob }
}

/** Add a unique message identity and its original source locator, with a short user-only outline preview. */
const addIndexEntry = (ctx: ScanContext, task: TaskState, message: Message, source: Source, committedBoundary?: number): void => {
  const key = `${task.taskId}/${message.id}`
  const old = ctx.index.byId.get(key)
  if (old) {
    if (committedBoundary !== undefined) old.message.forkAtSeq = committedBoundary
    return
  }
  const turn = ctx.turns.get(task.taskId) ?? ctx.view.turns!.find((row): boolean => row.taskId === task.taskId)!
  ctx.turns.set(task.taskId, turn)
  const { text, ...metadata } = message
  const located = source.kind === 'log' ? locateLogBlob(task.messages, source.start, source.end) : undefined
  const locator = located === undefined ? undefined : { blob: located.blob, offset: located.offset }
  const ref = located !== undefined ? task.messages[located.endBlob] : source.kind === 'blob' ? source.ref : undefined
  const forkAtSeq = committedBoundary ?? (message.role === 'assistant' && ref ? ctx.index.boundaries.get(ref.id) : undefined)
  const entry: Entry = {
    version: task.version,
    attempt: task.attempt,
    message: { ...metadata, taskId: task.taskId, turnId: turn.id, order: ctx.index.entries.length, ...(forkAtSeq !== undefined ? { forkAtSeq } : {}) },
    source,
    hash: hash(text),
    bytes: Buffer.byteLength(text),
    ...(locator === undefined ? {} : { locator }),
    ...(message.role === 'user' ? { preview: text.replace(/\s+/g, ' ').slice(0, 120) } : {}),
  }
  ctx.index.entries.push(entry)
  ctx.index.byId.set(key, entry)
}

const scanTaskPrompt = (ctx: ScanContext, task: TaskState): boolean => {
  if (ctx.index.started) return true
  const text = task.agent ? readScanBlob(ctx, task, task.agent.prompt) : ''
  if (text === null) return false
  if (task.agent) {
    const source = ctx.resources.conversations.find(task.taskId)?.turns.find((input) => input.taskId === task.taskId)?.source
    addIndexEntry(
      ctx,
      task,
      {
        id: ctx.index.task === 0 ? 'prompt' : `prompt-${task.taskId}`,
        role: 'user',
        text,
        at: 0,
        ...(source === undefined ? {} : { source }),
      },
      { kind: 'blob', ref: task.agent.prompt },
    )
  }
  ctx.index.started = true
  return true
}

const scanTaskReceipts = (ctx: ScanContext, task: TaskState): void => {
  task.control?.receipts.slice(ctx.index.receipts).forEach((row, offset): void => {
    const i = ctx.index.receipts + offset
    const action = row.command.action
    const text = ctx.child && action.kind === 'continue_child' ? action.text : action.kind === 'submit_form' ? questionAnswerText(action.values) : undefined
    if (text && row.result.status === 'applied') {
      const id = `command-${row.command.command_id}`
      const input = ctx.receiptInputs.get(id)
      const previous = input ? ctx.index.byId.get(`${task.taskId}/${input}`) : undefined
      // A Host input can already be indexed when its first Controller receipt arrives later.
      if (previous?.source.kind === 'log') {
        ctx.index.entries = ctx.index.entries.filter((entry) => entry !== previous)
        ctx.index.byId.delete(`${task.taskId}/${input}`)
      }
      addIndexEntry(ctx, task, { id, role: 'user', text, at: row.result.applied_at }, { kind: 'receipt', index: i }, previous?.message.forkAtSeq)
    }
  })
  ctx.index.receipts = task.control?.receipts.length ?? 0
}

const promptAliasBoundary = (ctx: ScanContext, task: TaskState, line: string): number | undefined => {
  const execution = task.agent?.execution
  return execution && ctx.index.userBoundaries.get(`${execution.sessionId}/${execution.turnId}/message-${hash(line).slice(0, 32)}`)
}

const primaryTurnId = (ctx: ScanContext, task: TaskState): string | undefined => {
  const inherited = ctx.view.turns?.find((turn) => turn.taskId === task.taskId)?.inherited
  return task.conversation?.turnId ?? (inherited ? undefined : ctx.resources.conversations.find(task.taskId)?.turns.find((input) => input.taskId === task.taskId)?.id)
}

const isPromptAliasedUser = (record: ReturnType<typeof decodeHistoryMessage>, user: ReturnType<typeof projectUserMessage>, primary: string | undefined): boolean =>
  (!!user?.source && user.id === `command-${primary}`) || (!user && record.source === undefined && record.steeringId === undefined)

const applyLogUserLine = (ctx: ScanContext, task: TaskState, record: ReturnType<typeof decodeHistoryMessage>, user: ReturnType<typeof projectUserMessage>, line: string, end: number): void => {
  const execution = task.agent?.execution
  const boundary = promptAliasBoundary(ctx, task, line)
  if (isPromptAliasedUser(record, user, primaryTurnId(ctx, task))) {
    // The displayed prompt aliases this Turn's committed input, never the first occurrence of its text blob.
    const prompt = ctx.index.byId.get(`${task.taskId}/${ctx.index.task === 0 ? 'prompt' : `prompt-${task.taskId}`}`)
    if (prompt && boundary !== undefined && (user || prompt.message.forkAtSeq === undefined)) prompt.message.forkAtSeq = boundary
  } else if (user)
    addIndexEntry(
      ctx,
      task,
      { ...user, id: !user.source && record.steeringId ? (ctx.steering.get(record.steeringId) ?? user.id) : user.id, role: 'user' },
      { kind: 'log', start: ctx.index.pendingStart, end },
      execution ? boundary : undefined,
    )
}

const applyLogLine = (ctx: ScanContext, task: TaskState, line: string, end: number): void => {
  try {
    const record = line.trim() ? decodeHistoryMessage(line) : undefined
    const user = record ? projectUserMessage(record) : null
    if (record?.role === 'user') applyLogUserLine(ctx, task, record, user, line, end)
    const value = record ? projectAssistantMessage(record) : null
    if (value) addIndexEntry(ctx, task, { ...value, role: 'assistant', id: assistantMessageId(line, task) }, { kind: 'log', start: ctx.index.pendingStart, end })
  } catch {
    ctx.index.unavailable = true
  }
}

const scanPendingLines = (ctx: ScanContext, task: TaskState): void => {
  let cursor = 0
  let newline = ctx.index.pending.indexOf('\n', cursor)
  while (newline >= 0) {
    const line = ctx.index.pending.slice(cursor, newline)
    const lineBytes = Buffer.byteLength(line)
    if (lineBytes > recordBytes) throw new Error('History record exceeds limit')
    const end = ctx.index.pendingStart + lineBytes
    applyLogLine(ctx, task, line, end)
    ctx.index.pendingStart = end + 1
    cursor = newline + 1
    newline = ctx.index.pending.indexOf('\n', cursor)
  }
  ctx.index.pending = ctx.index.pending.slice(cursor)
  if (Buffer.byteLength(ctx.index.pending) > recordBytes) throw new Error('History record exceeds limit')
}

const scanTaskMessages = (ctx: ScanContext, task: TaskState): boolean => {
  while (ctx.index.blob < task.messages.length) {
    const ref = task.messages[ctx.index.blob]!
    const chunk = readScanBlob(ctx, task, ref)
    if (chunk === null) return false
    ctx.index.pending += chunk
    ctx.index.blob++
    scanPendingLines(ctx, task)
  }
  return true
}

const scanTaskDraft = (ctx: ScanContext, task: TaskState): boolean => {
  if (!task.agent?.draft) return true
  const text = readScanBlob(ctx, task, task.agent.draft)
  if (text === null) return false
  const digest = hash(text)
  if (!ctx.index.entries.some((entry): boolean => entry.message.taskId === task.taskId && entry.message.role === 'assistant' && entry.hash === digest))
    addIndexEntry(ctx, task, { id: `draft-${task.taskId}`, role: 'assistant', text, at: 0 }, { kind: 'blob', ref: task.agent.draft })
  return true
}

const scanTask = (ctx: ScanContext, task: TaskState): boolean => {
  if (!scanTaskPrompt(ctx, task)) return false
  scanTaskReceipts(ctx, task)
  if (!scanTaskMessages(ctx, task)) return false
  if (ctx.index.pending.trim()) ctx.index.partial.add(ctx.index.task)
  else ctx.index.partial.delete(ctx.index.task)
  if (!scanTaskDraft(ctx, task)) return false
  ctx.index.positions.set(ctx.index.task, { blob: ctx.index.blob, pending: ctx.index.pending, pendingStart: ctx.index.pendingStart, started: ctx.index.started, receipts: ctx.index.receipts })
  ctx.index.task++
  ctx.index.receipts = 0
  ctx.index.blob = 0
  ctx.index.pending = ''
  ctx.index.pendingStart = 0
  ctx.index.started = false
  return true
}

const orderChildEntries = (index: Index, sort: boolean): void => {
  // A continuation is admitted only after the prior run settles, so its receipt timestamp orders it between runs.
  const time = (entry: Entry): number => (entry.message.id.startsWith('draft-') ? Number.MAX_SAFE_INTEGER : entry.message.at)
  if (sort) index.entries = [...index.entries].sort((left, right): number => time(left) - time(right))
  index.entries.forEach((entry, order): void => {
    entry.message.order = order
  })
}

/** Advance indexing by at most 2 MiB; retained entries contain locators and hashes, never full message bodies. */
export const scanHistory = (index: Index, tasks: TaskState[], view: TaskConversationView, resources: Resources, child: boolean, steering: Map<string, string>): void => {
  const ctx: ScanContext = {
    index,
    tasks,
    view,
    resources,
    child,
    steering,
    receiptInputs: new Map([...steering].map(([input, command]) => [command, `command-${input}`])),
    bytes: 0,
    turns: new Map(),
  }
  while (index.task < tasks.length) if (!scanTask(ctx, tasks[index.task]!)) return
  if (child) {
    orderChildEntries(index, index.task === tasks.length)
  }
  index.done = true
}
