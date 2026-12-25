/**
 * Module: sessions/conversation-history-index
 * Responsibility: hashed message locator index, event boundaries and on-demand immutable entry reads.
 * Boundary: builds rebuildable index metadata/locators only; full bodies are read on demand.
 */
import { type TaskConversationView } from '@workspace/shared/resources'
import { type SessionEvent, type SessionOperation } from '@workspace/shared/sessions'
import { questionAnswerText, type BlobRef, type TaskState } from '@workspace/shared/tasks'

import type { ConversationResources, ProfileScopeResources, TaskApi, WorkspaceResources } from '../kernel/contracts/profile.ts'
import { decodeHistoryMessage, projectAssistantMessage, projectUserMessage } from './history-message.ts'
import { scanBytes } from './conversation-history-scan.ts'

export type Resources = Pick<ProfileScopeResources, 'scope' | 'projectSnapshot'> &
  Pick<TaskApi, 'readTask' | 'readTaskVersion' | 'findTask'> &
  Pick<WorkspaceResources, 'readArtifact'> &
  Pick<ConversationResources, 'conversations'> &
  Partial<Pick<TaskApi, 'taskBoundary'>> &
  Partial<Pick<ConversationResources, 'sessionEvents' | 'subscribeSessionEvents'>>
export type Message = TaskConversationView['messages'][number]
export type Source = { kind: 'blob'; ref: BlobRef } | { kind: 'log'; start: number; end: number } | { kind: 'receipt'; index: number }
export interface Entry {
  version: number
  attempt: number
  message: Omit<Message, 'text'>
  source: Source
  hash: string
  bytes: number
  preview?: string
  locator?: { readonly blob: number; readonly offset: number }
}
export interface TaskPrefix {
  taskId: string
  version: number
  attempt: number
  contextVersion?: number | undefined
  prompt?: BlobRef | undefined
  draft?: BlobRef | null | undefined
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
export interface Index {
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

export { hash, versions } from './conversation-history-hash.ts'
export { scanBytes, scanHistory } from './conversation-history-scan.ts'

const prefixCache = new WeakMap<readonly BlobRef[], { readonly refs: readonly BlobRef[]; readonly prefix: number[] }>()
const blobPrefix = (messages: readonly BlobRef[]): number[] => {
  const cached = prefixCache.get(messages)
  if (cached !== undefined && cached.refs.length === messages.length && cached.refs.every((ref, index) => ref === messages[index])) return cached.prefix
  const prefix = new Array<number>(messages.length + 1)
  prefix[0] = 0
  for (let index = 0; index < messages.length; index++) prefix[index + 1] = prefix[index]! + messages[index]!.bytes
  prefixCache.set(messages, { refs: [...messages], prefix })
  return prefix
}

const logBuffers = (task: TaskState, start: number, end: number, locator: Entry['locator'], encode: (ref: BlobRef) => Buffer): Buffer[] => {
  const buffers: Buffer[] = []
  const prefix = blobPrefix(task.messages)
  const located = locator !== undefined && locator.blob < task.messages.length && prefix.length === task.messages.length + 1 && prefix[locator.blob] === locator.offset && locator.offset <= start
  let position = located ? locator.offset : 0
  let bytes = 0
  for (let index = located ? locator.blob : 0; index < task.messages.length; index++) {
    const ref = task.messages[index]!
    if (position < end && position + ref.bytes > start) {
      bytes += ref.bytes
      if (bytes > scanBytes) throw new Error('History record exceeds read budget')
      buffers.push(encode(ref).subarray(Math.max(0, start - position), Math.min(ref.bytes, end - position)))
    }
    position += ref.bytes
    if (position >= end) break
  }
  return buffers
}

/** Read a committed line's overlapping immutable blobs only; each call has a separate strict I/O budget. */
export const readEntry = (entry: Entry, task: TaskState, read: Resources['readArtifact'], readBytes?: (projectId: string, ref: BlobRef) => Buffer): string => {
  if (entry.source.kind === 'blob') return read(task.projectId, entry.source.ref)
  if (entry.source.kind === 'receipt') {
    const action = task.control?.receipts[entry.source.index]?.command.action
    return action?.kind === 'continue_child' ? action.text : action?.kind === 'submit_form' ? questionAnswerText(action.values) : ''
  }
  const { start, end } = entry.source
  const encode = (ref: BlobRef): Buffer => (readBytes ? readBytes(task.projectId, ref) : Buffer.from(read(task.projectId, ref)))
  const buffers = logBuffers(task, start, end, entry.locator, encode)
  const line = (buffers.length === 1 ? buffers[0]! : Buffer.concat(buffers)).toString('utf8')
  const record = decodeHistoryMessage(line)
  return projectUserMessage(record)?.text ?? projectAssistantMessage(record)?.text ?? ''
}

/** Compare blob references by immutable identity, hash and byte length. */
export const sameRef = (left: BlobRef | null | undefined, right: BlobRef | null | undefined): boolean => left?.id === right?.id && left?.hash === right?.hash && left?.bytes === right?.bytes
/** Project the immutable task prefix fields observed by the history index. */
export const taskPrefix = (task: TaskState): TaskPrefix => ({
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

const observeUserBoundary = (index: Index, event: SessionEvent, operation: SessionOperation): void => {
  if (
    operation.type !== 'domain/event' ||
    operation.data.namespace !== 'harness.lifecycle' ||
    operation.data.type !== 'message/committed' ||
    operation.data.role !== 'user' ||
    !operation.data.messageId
  )
    return
  const key = `${operation.data.sessionId}/${operation.data.turnId}/${operation.data.messageId}`
  if (!index.userBoundaries.has(key)) index.userBoundaries.set(key, event.seq)
}

/** Record the first event sequence that observes each immutable history boundary. */
export const observeEvent = (index: Index, event: SessionEvent): void => {
  for (const operation of event.operations) {
    observeUserBoundary(index, event, operation)
    const record = operation.type === 'record/created' ? ((operation.data as { task?: TaskState }).task ?? (operation.data as TaskState)) : undefined
    const agent = operation.type === 'agent/state' ? (operation.data as TaskState['agent']) : record?.agent
    const refs = operation.type === 'message/append' || operation.type === 'message/reset' ? (operation.data as BlobRef[]) : (record?.messages ?? [])
    for (const ref of refs) if (!index.boundaries.has(ref.id)) index.boundaries.set(ref.id, event.seq)
    if (agent?.draft && !index.boundaries.has(agent.draft.id)) index.boundaries.set(agent.draft.id, event.seq)
  }
}
/** Create an empty index bound to one session identity. */
export const emptyIndex = (session: string): Index => ({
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
