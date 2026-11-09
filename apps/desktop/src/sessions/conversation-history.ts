import {
  questionAnswerText,
  type BlobRef,
  type ConversationContent,
  type ConversationContentRequest,
  type ConversationHistoryRequest,
  type TaskConversationView,
  type TaskState,
  type SessionEvent,
} from '@workspace/shared'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { LRUCache } from 'lru-cache'

import type { ProfileResources } from '../app/profile-services.ts'
import { projectResolvedConversationHistory } from './task-conversation-view.ts'
import { projectAssistantMessage, assistantMessageId, projectInboxMessage, decodeHistoryMessage } from './assistant-message.ts'
import { readHistoryPin, readConversationTask } from './history-pin.ts'
import { resolveSubagent, childHistoryInput } from '../execution/agent/subagent-access.ts'

type Resources = Pick<ProfileResources, 'scope' | 'readTask' | 'readTaskVersion' | 'readArtifact' | 'projectSnapshot' | 'findTask' | 'conversations'> &
  Partial<Pick<ProfileResources, 'taskBoundary' | 'sessionEvents' | 'subscribeSessionEvents'>>
type Message = TaskConversationView['messages'][number]
type Source = { kind: 'blob'; ref: BlobRef } | { kind: 'log'; start: number; end: number } | { kind: 'receipt'; index: number }
interface Entry {
  version: number
  attempt: number
  message: Omit<Message, 'text'>
  source: Source
  hash: string
  bytes: number
  preview?: string
}
interface TaskPrefix {
  taskId: string
  version: number
  attempt: number
  contextVersion?: number
  prompt?: BlobRef
  draft?: BlobRef | null
  messages: BlobRef[]
  receipts: string[]
  requests: string[]
}
interface ScanPosition {
  blob: number
  pending: string
  pendingStart: number
  started: boolean
  receipts: number
}
interface Index {
  signature: string
  partial: Set<number>
  session: string
  observed: TaskPrefix[]
  positions: Map<number, ScanPosition>
  byId: Map<string, Entry>
  receipts: number
  entries: Entry[]
  task: number
  blob: number
  pending: string
  pendingStart: number
  started: boolean
  unavailable: boolean
  done: boolean
  boundaries: Map<string, number>
  userBoundaries: Map<string, number>
}
interface Cursor {
  binding: string
  history: string
  turns: number
  position: number
  prefix: string
  direction: 'older' | 'newer' | 'content'
  message?: string
  offset?: number
}
const scanBytes = 2 * 1024 * 1024
const recordBytes = 1024 * 1024
const pageBytes = 64000
const previewBytes = 4000

/** Hash immutable identities and content without retaining complete bodies in the index. */
const hash = (value: unknown): string =>
  createHash('sha256')
    .update(typeof value === 'string' ? value : JSON.stringify(value))
    .digest('hex')
/** Pin the task version/attempt prefix while permitting new turns at the tail. */
const versions = (tasks: TaskState[]): string => hash(tasks.map((task) => [task.taskId, task.version, task.attempt]))
/** Cut at a UTF-8 boundary, keeping every returned chunk independently decodable. */
const cut = (text: string | Buffer, bytes: number): string => {
  const buffer = typeof text === 'string' ? Buffer.from(text) : text
  let end = Math.min(bytes, buffer.length)
  while (end > 0 && end < buffer.length && (buffer[end]! & 0xc0) === 0x80) end--
  return buffer.subarray(0, end).toString('utf8')
}
/** Read a committed line's overlapping immutable blobs only; each call has a separate strict I/O budget. */
const readEntry = (entry: Entry, task: TaskState, read: Resources['readArtifact']): string => {
  if (entry.source.kind === 'blob') return read(task.projectId, entry.source.ref)
  if (entry.source.kind === 'receipt') {
    const action = task.control?.receipts[entry.source.index]?.command.action
    return action?.kind === 'continue_child' ? action.text : action?.kind === 'submit_form' ? questionAnswerText(action.values) : ''
  }
  const { start, end } = entry.source
  const buffers: Buffer[] = []
  let position = 0,
    bytes = 0
  for (const ref of task.messages) {
    if (position < end && position + ref.bytes > start) {
      bytes += ref.bytes
      if (bytes > scanBytes) throw new Error('History record exceeds read budget')
      buffers.push(Buffer.from(read(task.projectId, ref)).subarray(Math.max(0, start - position), Math.min(ref.bytes, end - position)))
    }
    position += ref.bytes
    if (position >= end) break
  }
  const line = Buffer.concat(buffers).toString('utf8')
  const record = decodeHistoryMessage(line)
  return projectInboxMessage(record)?.text ?? projectAssistantMessage(record)?.text ?? ''
}

const sameRef = (left: BlobRef | null | undefined, right: BlobRef | null | undefined): boolean => left?.id === right?.id && left?.hash === right?.hash && left?.bytes === right?.bytes
const taskPrefix = (task: TaskState): TaskPrefix => ({
  taskId: task.taskId,
  version: task.version,
  attempt: task.attempt,
  contextVersion: task.agent?.contextVersion,
  prompt: task.agent?.prompt,
  draft: task.agent?.draft,
  messages: task.messages,
  receipts: (task.control?.receipts ?? []).map((row) => `${row.command.command_id}/${row.result.status}/${row.result.applied_at}`),
  requests: (task.reservations ?? []).map((row) => `${row.messageId}/${row.requestId}/${row.timing?.runId}`),
})
const observeEvent = (index: Index, event: SessionEvent): void => {
  for (const operation of event.operations) {
    if (
      operation.type === 'domain/event' &&
      operation.data.namespace === 'harness.lifecycle' &&
      operation.data.type === 'message/committed' &&
      operation.data.role === 'user' &&
      operation.data.messageId
    ) {
      const key = `${operation.data.sessionId}/${operation.data.turnId}/${operation.data.messageId}`
      if (!index.userBoundaries.has(key)) index.userBoundaries.set(key, event.seq)
    }
    const record = operation.type === 'record/created' ? ((operation.data as { task?: TaskState }).task ?? (operation.data as TaskState)) : undefined
    const agent = operation.type === 'agent/state' ? (operation.data as TaskState['agent']) : record?.agent
    const refs = operation.type === 'message/append' || operation.type === 'message/reset' ? (operation.data as BlobRef[]) : (record?.messages ?? [])
    for (const ref of [...refs, ...(agent?.draft ? [agent.draft] : [])]) if (!index.boundaries.has(ref.id)) index.boundaries.set(ref.id, event.seq)
  }
}
const emptyIndex = (session: string): Index => ({
  signature: '',
  partial: new Set(),
  session,
  observed: [],
  positions: new Map(),
  byId: new Map(),
  receipts: 0,
  entries: [],
  task: 0,
  blob: 0,
  pending: '',
  pendingStart: 0,
  started: false,
  unavailable: false,
  done: false,
  boundaries: new Map(),
  userBoundaries: new Map(),
})

/** Create a disposable, bounded metadata cache. Every request rechecks durable membership and authority before touching it. */
export const createConversationHistory = (): {
  dispose: () => void
  page: (resources: Resources, input: ConversationHistoryRequest) => TaskConversationView
  content: (resources: Resources, input: ConversationContentRequest) => ConversationContent
  search: (resources: Resources, input: ConversationHistoryRequest, query: string, offset: number) => { snippet: string | null; next: number | null; unavailable: boolean }
} => {
  const secret = randomBytes(32)
  const indexes = new Map<string, Index>()
  const contents = new LRUCache<string, Buffer>({ max: 4, maxSize: 32 * 1024 * 1024, sizeCalculation: (bytes) => bytes.length, ttl: 60000, ttlAutopurge: true })
  let owner: Resources | undefined
  let generation = ''
  let unsubscribe: (() => void) | undefined
  /** Sign opaque positions so renderer edits cannot change their scope or historical boundary. */
  const encode = (value: Cursor): string => {
    const payload = Buffer.from(JSON.stringify(value)).toString('base64url')
    return `${payload}.${createHmac('sha256', secret).update(payload).digest('base64url')}`
  }
  /** Validate the signature before decoding a cursor issued by this main process. */
  const decode = (token: string, binding: string, tasks: TaskState[]): Cursor => {
    const [payload, signature] = token.split('.')
    if (token.split('.').length !== 2 || !payload || signature !== createHmac('sha256', secret).update(payload).digest('base64url')) throw new Error('Invalid history cursor')
    const value = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Cursor
    if (value.binding !== binding) throw new Error('History cursor scope changed')
    if (value.turns > tasks.length || value.history !== versions(tasks.slice(0, value.turns))) throw new Error('History cursor task versions changed')
    return value
  }
  /** Resolve the pinned task chain and revalidate every source, including sources inherited by later turns. */
  const prepare = (resources: Resources, input: ConversationHistoryRequest): { tasks: TaskState[]; index: Index; binding: string; view: TaskConversationView } => {
    if (owner !== resources || generation !== `${resources.scope.scopeId}:${resources.scope.generation}`) {
      unsubscribe?.()
      indexes.clear()
      contents.clear()
      unsubscribe = resources.subscribeSessionEvents?.((session, event): void => {
        indexes.forEach((index) => {
          if (index.session === session) observeEvent(index, event)
        })
      })
      owner = resources
      generation = `${resources.scope.scopeId}:${resources.scope.generation}`
    }
    if (input.scopeId !== resources.scope.scopeId || input.generation !== resources.scope.generation) throw new Error('Stale history scope')
    const session = resources.conversations.identities().find((row) => row.id === input.conversationId && row.projectId === input.projectId)
    if (!input.child && session?.rootTaskId === input.taskId && input.taskVersion === 0 && !resources.findTask(input.taskId)) {
      const conversation = resources.conversations.find(input.taskId)!
      const metadata = resources.conversations.catalog().entries.find((row) => row.id === session.id)
      if (!metadata?.source && !conversation.turns.length && resources.projectSnapshot(input.projectId))
        return {
          tasks: [],
          binding: hash([input.scopeId, input.generation, input.projectId, input.conversationId]),
          index: { ...emptyIndex(input.conversationId), done: true },
          view: { messages: [], turns: [], truncated: false, unavailable: false },
        }
    }
    const child = input.child ? resolveSubagent(resources, childHistoryInput(input)) : undefined
    const addressed = input.child ? undefined : readConversationTask(resources, input)
    const task = child ? child.actor : addressed!.task
    const identity = input.child || addressed?.inherited ? undefined : resources.conversations.find(task.taskId)
    if (task.version !== input.taskVersion || task.projectId !== input.projectId || (!addressed?.inherited && (identity?.id ?? task.conversation?.id ?? task.taskId) !== input.conversationId))
      throw new Error('History ownership changed')
    const tasks = [...(task.conversation?.history ?? []).map((pin): TaskState => readHistoryPin(resources, task.projectId, pin)), task]
    const project = resources.projectSnapshot(input.projectId)
    if (
      !project ||
      tasks.some(
        (item): boolean =>
          item.projectId !== input.projectId ||
          !item.agent?.inputs ||
          item.agent.inputs.files.some(
            (pin): boolean =>
              !project.permissions.fileAccess ||
              !project.files.some(
                (file): boolean =>
                  file.readable &&
                  file.id === pin.fileId &&
                  file.version === pin.version &&
                  file.hash === pin.hash &&
                  project.grants.some((grant): boolean => grant.id === file.grantId && grant.active),
              ),
          ),
      )
    ) {
      indexes.clear()
      contents.clear()
      throw new Error('History permission revoked')
    }
    const binding = hash([input.scopeId, input.generation, input.projectId, input.conversationId, ...(input.child ? [input.taskId, input.taskVersion, input.child] : [])])
    const observed = tasks.map(taskPrefix)
    let index = indexes.get(binding)
    let changed = index
      ? observed.findIndex((next, position) => {
          const prior = index!.observed[position]
          return (
            !prior ||
            prior.taskId !== next.taskId ||
            prior.version !== next.version ||
            prior.attempt !== next.attempt ||
            prior.contextVersion !== next.contextVersion ||
            !sameRef(prior.prompt, next.prompt) ||
            !sameRef(prior.draft, next.draft) ||
            prior.messages.length !== next.messages.length ||
            prior.messages.some((ref, i) => !sameRef(ref, next.messages[i])) ||
            prior.receipts.length !== next.receipts.length ||
            prior.receipts.some((key, i) => key !== next.receipts[i]) ||
            prior.requests.length !== next.requests.length ||
            prior.requests.some((key, i) => key !== next.requests[i])
          )
        })
      : 0
    const replaced =
      index &&
      (observed.length < index.observed.length ||
        index.observed.some((prior, position) => {
          const next = observed[position]
          return (
            !next ||
            prior.taskId !== next.taskId ||
            prior.version !== next.version ||
            prior.attempt !== next.attempt ||
            prior.contextVersion !== next.contextVersion ||
            !sameRef(prior.prompt, next.prompt) ||
            prior.messages.length > next.messages.length ||
            prior.messages.some((ref, i) => !sameRef(ref, next.messages[i])) ||
            prior.receipts.length > next.receipts.length ||
            prior.receipts.some((key, i) => key !== next.receipts[i]) ||
            prior.requests.some((key, i) => key !== next.requests[i])
          )
        }))
    if (!index || replaced) {
      index = emptyIndex(input.child?.id ?? input.conversationId)
      for (const event of resources.sessionEvents?.(index.session) ?? []) observeEvent(index, event)
      indexes.delete(binding)
      if (indexes.size >= 4) indexes.delete(indexes.keys().next().value!)
      indexes.set(binding, index)
      changed = 0
    } else if (changed !== -1) {
      // Resume the earliest changed suffix; committed messages keep their original positions.
      if (changed < index.task) {
        const position = index.positions.get(changed)!
        index.task = changed
        Object.assign(index, position)
        const retained = new Set(tasks.slice(0, changed + 1).map((task) => task.taskId))
        index.entries = index.entries.filter(
          (entry) => entry.message.taskId !== undefined && retained.has(entry.message.taskId) && !(entry.message.taskId === tasks[changed]!.taskId && entry.message.id.startsWith('draft-')),
        )
        index.byId = new Map(index.entries.map((entry) => [`${entry.message.taskId}/${entry.message.id}`, entry]))
      }
      index.done = false
      if (!resources.subscribeSessionEvents) for (const event of resources.sessionEvents?.(index.session) ?? []) observeEvent(index, event)
    }
    if (changed !== -1) index.signature = hash(tasks.map((task) => [task.taskId, task.version, task.attempt, task.revision]))
    index.observed = observed
    const view = projectResolvedConversationHistory(
      tasks,
      resources,
      tasks.map(() => true),
      identity,
      true,
      addressed ?? (child?.inherited ? { inherited: true } : undefined),
    )
    if (child?.inherited || addressed?.inherited) view.turns = view.turns?.map((turn) => ({ ...turn, inherited: true }))
    return { tasks, index, binding, view }
  }
  /** Advance indexing by at most 2 MiB; retained entries contain locators and hashes, never full message bodies. */
  const scan = (index: Index, tasks: TaskState[], view: TaskConversationView, resources: Resources, child: boolean): void => {
    let bytes = 0
    /** Account every blob before reading it, preserving the checkpoint when the per-call budget runs out. */
    const read = (task: TaskState, ref: BlobRef): string | null => {
      if (ref.bytes > scanBytes) throw new Error('History blob exceeds read limit')
      if (bytes + ref.bytes > scanBytes) return null
      bytes += ref.bytes
      return resources.readArtifact(task.projectId, ref)
    }
    /** Add a unique message identity and its original source locator, with a short user-only outline preview. */
    const add = (task: TaskState, message: Message, source: Source, committedBoundary?: number): void => {
      const key = `${task.taskId}/${message.id}`
      const old = index.byId.get(key)
      if (old) {
        if (committedBoundary !== undefined) old.message.forkAtSeq = committedBoundary
        return
      }
      const turn = view.turns!.find((row): boolean => row.taskId === task.taskId)!
      const { text, ...metadata } = message
      let bytes = 0
      const ref =
        source.kind === 'blob'
          ? source.ref
          : source.kind === 'log'
            ? task.messages.find((ref) => {
                bytes += ref.bytes
                return bytes >= source.end
              })
            : undefined
      const forkAtSeq = committedBoundary ?? (message.role === 'assistant' && ref ? index.boundaries.get(ref.id) : undefined)
      const entry: Entry = {
        version: task.version,
        attempt: task.attempt,
        message: { ...metadata, taskId: task.taskId, turnId: turn.id, order: index.entries.length, ...(forkAtSeq !== undefined ? { forkAtSeq } : {}) },
        source,
        hash: hash(text),
        bytes: Buffer.byteLength(text),
        ...(message.role === 'user' ? { preview: text.replace(/\s+/g, ' ').slice(0, 120) } : {}),
      }
      index.entries.push(entry)
      index.byId.set(key, entry)
    }
    while (index.task < tasks.length) {
      const task = tasks[index.task]!
      if (!index.started) {
        const text = task.agent ? read(task, task.agent.prompt) : ''
        if (text === null) return
        if (task.agent)
          add(
            task,
            {
              id: index.task === 0 ? 'prompt' : `prompt-${task.taskId}`,
              role: 'user',
              text,
              at: 0,
              source: resources.conversations.find(task.taskId)?.turns.find((input) => input.taskId === task.taskId)?.source,
            },
            { kind: 'blob', ref: task.agent.prompt },
          )
        index.started = true
      }
      task.control?.receipts.slice(index.receipts).forEach((row, offset): void => {
        const i = index.receipts + offset
        const action = row.command.action
        const text = child && action.kind === 'continue_child' ? action.text : action.kind === 'submit_form' ? questionAnswerText(action.values) : undefined
        if (text && row.result.status === 'applied') add(task, { id: `command-${row.command.command_id}`, role: 'user', text, at: row.result.applied_at }, { kind: 'receipt', index: i })
      })
      index.receipts = task.control?.receipts.length ?? 0
      while (index.blob < task.messages.length) {
        const ref = task.messages[index.blob]!
        const chunk = read(task, ref)
        if (chunk === null) return
        index.pending += chunk
        index.blob++
        let newline = index.pending.indexOf('\n')
        while (newline >= 0) {
          const line = index.pending.slice(0, newline)
          const end = index.pendingStart + Buffer.byteLength(line)
          if (Buffer.byteLength(line) > recordBytes) throw new Error('History record exceeds limit')
          try {
            const record = line.trim() ? decodeHistoryMessage(line) : undefined
            const inbox = record ? projectInboxMessage(record) : null
            const inherited = view.turns?.find((turn) => turn.taskId === task.taskId)?.inherited
            const primary = task.conversation?.turnId ?? (inherited ? undefined : resources.conversations.find(task.taskId)?.turns.find((input) => input.taskId === task.taskId)?.id)
            if (record?.role === 'user') {
              const execution = task.agent?.execution
              const boundary = execution && index.userBoundaries.get(`${execution.sessionId}/${execution.turnId}/message-${hash(line).slice(0, 32)}`)
              // The displayed prompt aliases this Turn's committed input, never the first occurrence of its text blob.
              if (inbox?.id === `command-${primary}` || (!inbox && record.source === undefined && record.steeringId === undefined)) {
                const prompt = index.byId.get(`${task.taskId}/${index.task === 0 ? 'prompt' : `prompt-${task.taskId}`}`)
                if (prompt && boundary !== undefined && (inbox || prompt.message.forkAtSeq === undefined)) prompt.message.forkAtSeq = boundary
              } else if (inbox) add(task, { ...inbox, role: 'user' }, { kind: 'log', start: index.pendingStart, end }, boundary)
            }
            const value = record ? projectAssistantMessage(record) : null
            if (value) {
              add(task, { ...value, role: 'assistant', id: assistantMessageId(line, task) }, { kind: 'log', start: index.pendingStart, end })
            }
          } catch {
            index.unavailable = true
          }
          index.pending = index.pending.slice(newline + 1)
          index.pendingStart = end + 1
          newline = index.pending.indexOf('\n')
        }
        if (Buffer.byteLength(index.pending) > recordBytes) throw new Error('History record exceeds limit')
      }
      if (index.pending.trim()) index.partial.add(index.task)
      else index.partial.delete(index.task)
      if (task.agent?.draft) {
        const text = read(task, task.agent.draft)
        if (text === null) return
        if (!index.entries.some((entry): boolean => entry.message.taskId === task.taskId && entry.message.role === 'assistant' && entry.hash === hash(text)))
          add(task, { id: `draft-${task.taskId}`, role: 'assistant', text, at: 0 }, { kind: 'blob', ref: task.agent.draft })
      }
      index.positions.set(index.task, { blob: index.blob, pending: index.pending, pendingStart: index.pendingStart, started: index.started, receipts: index.receipts })
      index.task++
      index.receipts = 0
      index.blob = 0
      index.pending = ''
      index.pendingStart = 0
      index.started = false
    }
    if (child) {
      // A continuation is admitted only after the prior run settles, so its receipt timestamp orders it between runs.
      const time = (entry: Entry): number => (entry.message.id.startsWith('draft-') ? Number.MAX_SAFE_INTEGER : entry.message.at)
      index.entries.sort((left, right): number => time(left) - time(right))
      index.entries.forEach((entry, order): void => {
        entry.message.order = order
      })
    }
    index.done = true
  }
  /** Bind a cursor to the exact immutable prefix, allowing later appends without moving existing seats. */
  const prefix = (entries: Entry[], position: number): string =>
    hash(entries.slice(0, position).map((entry) => [entry.message.taskId, entry.version, entry.attempt, entry.message.id, entry.hash, entry.source]))
  return {
    dispose: () => {
      unsubscribe?.()
      unsubscribe = undefined
      indexes.clear()
      contents.clear()
      owner = undefined
    },
    /** Search verified public text at bounded disk cost, retaining only rebuildable message locators. */
    search: (resources, input, query, offset) => {
      const { tasks, index, view } = prepare(resources, input)
      if (!index.done) scan(index, tasks, view, resources, !!input.child)
      if (!index.done) return { snippet: null, next: offset, unavailable: index.unavailable || index.partial.size > 0 }
      let bytes = 0
      const blobs = new Map<string, string>()
      const exhausted = new Error('Search read budget')
      /** Bound actual blob reads, sharing verified blobs only within this authorized search slice. */
      const read: Resources['readArtifact'] = (projectId, ref): string => {
        const cached = blobs.get(ref.id)
        if (cached !== undefined) return cached
        if (bytes + ref.bytes > scanBytes) throw exhausted
        bytes += ref.bytes
        const text = resources.readArtifact(projectId, ref)
        blobs.set(ref.id, text)
        return text
      }
      for (let i = offset; i < index.entries.length; i++) {
        const entry = index.entries[i]!
        let text: string
        try {
          text = readEntry(
            entry,
            tasks.find((task): boolean => task.taskId === entry.message.taskId)!,
            read,
          )
        } catch (error) {
          if (error === exhausted && i > offset) return { snippet: null, next: i, unavailable: index.unavailable || index.partial.size > 0 }
          throw error
        }
        if (hash(text) !== entry.hash) throw new Error('Search source changed')
        const position = text.toLocaleLowerCase().indexOf(query.toLocaleLowerCase())
        if (position >= 0)
          return {
            snippet: [...([...text.slice(0, position)].slice(-60).join('') + text.slice(position)).replace(/\s+/g, ' ')].slice(0, 240).join(''),
            next: null,
            unavailable: index.unavailable || index.partial.size > 0,
          }
      }
      return { snippet: null, next: null, unavailable: index.unavailable || index.partial.size > 0 }
    },
    /** Read one bounded chronological page, or report bounded index-build progress without pretending it is complete. */
    page: (resources, input): TaskConversationView => {
      const { tasks, index, binding, view } = prepare(resources, input)
      const cursor = input.cursor ? decode(input.cursor, binding, tasks) : undefined
      try {
        if (!index.done) scan(index, tasks, view, resources, !!input.child)
      } catch (error) {
        indexes.delete(binding)
        throw error
      }
      if (!index.done)
        return {
          ...view,
          messages: [],
          turns: view.turns?.slice(-100),
          page: { version: index.signature, start: 0, end: 0, total: index.entries.length, hasEarlier: true, hasLater: false, nextCursor: null, newerCursor: null, indexing: true },
        }
      if (cursor && (cursor.direction === 'content' || cursor.position > index.entries.length || cursor.prefix !== prefix(index.entries, cursor.position)))
        throw new Error('History cursor version changed')
      const target = input.anchor
        ? index.entries.findIndex((entry): boolean => entry.message.taskId === input.anchor!.taskId && (!input.anchor!.messageId || entry.message.id === input.anchor!.messageId))
        : -1
      if (input.anchor && target < 0) throw new Error('History anchor unavailable')
      const forward = !!input.anchor || cursor?.direction === 'newer'
      const boundary = input.anchor ? target : (cursor?.position ?? index.entries.length)
      let start = boundary,
        end = boundary,
        bytes = 0,
        io = 0
      const messages: Message[] = []
      const blobs = new Map<string, string>()
      const exhausted = new Error('History page I/O budget reached')
      /** Reuse verified blobs only within this authorized call, enforcing a combined disk budget. */
      const read: Resources['readArtifact'] = (projectId, ref): string => {
        const known = blobs.get(ref.id)
        if (known !== undefined) return known
        if (io + ref.bytes > scanBytes) throw exhausted
        io += ref.bytes
        const text = resources.readArtifact(projectId, ref)
        blobs.set(ref.id, text)
        return text
      }
      for (let i = forward ? boundary : boundary - 1; i >= 0 && i < index.entries.length && messages.length < 40; i += forward ? 1 : -1) {
        const entry = index.entries[i]!
        const task = tasks.find((row): boolean => row.taskId === entry.message.taskId)!
        if (bytes + Math.min(entry.bytes, previewBytes) > pageBytes) break
        let full: string
        try {
          full = readEntry(entry, task, read)
        } catch (error) {
          if (error === exhausted && messages.length) break
          throw error
        }
        if (hash(full) !== entry.hash) throw new Error('History content changed')
        const text = cut(full, previewBytes)
        const truncated = Buffer.byteLength(text) < entry.bytes
        const message: Message = {
          ...entry.message,
          text,
          truncated,
          contentBytes: entry.bytes,
          contentVersion: entry.hash,
          ...(truncated
            ? {
                contentCursor: encode({
                  binding,
                  history: versions(tasks),
                  turns: tasks.length,
                  position: i,
                  prefix: hash([entry.hash, entry.version, entry.attempt]),
                  direction: 'content',
                  message: entry.message.id,
                  offset: 0,
                }),
              }
            : {}),
        }
        bytes += Buffer.byteLength(text)
        if (forward) {
          messages.push(message)
          end = i + 1
        } else {
          messages.unshift(message)
          start = i
        }
      }
      if (start === end && (forward ? boundary < index.entries.length : boundary > 0)) throw new Error('History message exceeds page read budget')
      const token = (position: number, direction: 'older' | 'newer'): string =>
        encode({ binding, history: versions(tasks), turns: tasks.length, position, direction, prefix: prefix(index.entries, position) })
      return {
        ...view,
        messages,
        truncated: messages.some((message): boolean => !!message.truncated),
        unavailable: index.unavailable || index.partial.size > 0,
        turns: view.turns
          ?.filter((turn, index, turns) => messages.some((message) => message.turnId === turn.id) || index >= turns.length - 20)
          .slice(-100)
          .map((turn) => ({ ...turn, preview: index.entries.find((entry): boolean => entry.message.turnId === turn.id && entry.preview !== undefined)?.preview ?? '' })),
        page: {
          version: index.signature,
          start,
          end,
          total: index.entries.length,
          hasEarlier: start > 0,
          hasLater: end < index.entries.length,
          nextCursor: start > 0 ? token(start, 'older') : null,
          newerCursor: token(end, 'newer'),
          indexing: false,
        },
      }
    },
    /** Read one UTF-8 chunk from an authorized immutable message; retries repeat exactly the same chunk. */
    content: (resources, input): ConversationContent => {
      const { tasks, index, binding, view } = prepare(resources, input)
      const cursor = decode(input.contentCursor, binding, tasks)
      try {
        if (!index.done) scan(index, tasks, view, resources, !!input.child)
      } catch (error) {
        indexes.delete(binding)
        throw error
      }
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
      const key = hash([binding, entry.message.id, entry.message.taskId, entry.version, entry.attempt, entry.hash])
      let bytes = contents.get(key)
      contents.delete(key)
      if (!bytes) {
        const full = readEntry(
          entry,
          tasks.find((row): boolean => row.taskId === entry.message.taskId)!,
          resources.readArtifact,
        )
        if (hash(full) !== entry.hash) throw new Error('Message content changed')
        bytes = Buffer.from(full)
      }
      const text = cut(bytes!.subarray(cursor.offset), 16000)
      const next = cursor.offset + Buffer.byteLength(text)
      if (next < entry.bytes && bytes!.length <= 32 * 1024 * 1024) {
        contents.set(key, bytes!)
      }
      return { messageId: input.messageId, text, offset: cursor.offset, totalBytes: entry.bytes, nextCursor: next < entry.bytes ? encode({ ...cursor, offset: next }) : null }
    },
  }
}
