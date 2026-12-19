import type { InboxSource } from '@workspace/shared/sessions'
import type { TaskConversationView } from '@workspace/shared/resources'
import type { TaskState } from '@workspace/shared/tasks'
import { createHash } from 'node:crypto'
import { streamMessageId } from './task-stream-projection.ts'

type AssistantText = { text: string; at: number; interrupted: boolean }

/** Read public assistant text from one raw log record; malformed JSON remains a caller-owned read failure. */
export const projectAssistantMessage = (value: unknown): AssistantText | null => {
  if (!value || typeof value !== 'object' || !('role' in value) || value.role !== 'assistant' || !('content' in value) || !Array.isArray(value.content)) return null
  if (!('timestamp' in value) || typeof value.timestamp !== 'number' || !Number.isSafeInteger(value.timestamp) || value.timestamp < 0) return null
  const text = value.content
    .flatMap((part: unknown): string[] => (part && typeof part === 'object' && 'type' in part && part.type === 'text' && 'text' in part && typeof part.text === 'string' ? [part.text] : []))
    .join('\n\n')
    .trim()
  return text ? { text, at: value.timestamp, interrupted: 'stopReason' in value && ['aborted', 'error', 'length'].includes(String(value.stopReason)) } : null
}

/** Hash the original log bytes; parsing or canonicalizing first would change persisted identities. */
export const rawLogMessageId = (role: 'assistant' | 'message', line: string): string => `${role}-${createHash('sha256').update(line).digest('hex').slice(0, 32)}`

/** Resolve raw-byte log identity to the same actor's streamed message when a committed reservation exists. */
export const assistantMessageId = (line: string, task: Pick<TaskState, 'taskId' | 'reservations'>): string => {
  const savedId = rawLogMessageId('assistant', line)
  const request = task.reservations?.find((row): boolean => row.messageId === savedId && row.actorId === task.taskId)
  return request?.timing ? streamMessageId(request.timing.runId, request.requestId) : savedId
}

/** Read only committed Inbox messages for the product transcript, retaining their domain attribution. */
const projectInboxMessage = (value: HistoryRecord): { id: string; text: string; at: number; source: InboxSource } | null => {
  if (value.role !== 'user' || !value.inboxId || !value.source || value.timestamp === undefined) return null
  const text = typeof value.content === 'string' ? value.content : (value.content ?? []).flatMap((part) => (part.type === 'text' && part.text ? [part.text] : [])).join('')
  return { id: `command-${value.inboxId}`, text, at: value.timestamp, source: value.source }
}

/** Inbox attribution takes precedence over the Runtime's un-attributed steering records. */
export const projectUserMessage = (value: HistoryRecord): Pick<TaskConversationView['messages'][number], 'id' | 'text' | 'at' | 'source'> | null => {
  const inbox = projectInboxMessage(value)
  if (inbox) return inbox
  if (value.role !== 'user' || typeof value.steeringId !== 'string' || typeof value.content !== 'string' || typeof value.timestamp !== 'number') return null
  return { id: `command-${value.steeringId}`, text: value.content, at: value.timestamp }
}

interface HistoryRecord {
  role?: string
  inboxId?: string
  steeringId?: string
  content?: string | { type: string; text?: string }[]
  timestamp?: number
  source?: InboxSource
}

/** Decode each NDJSON line once; retain the original line for stable message identities. */
export const decodeHistoryMessage = (line: string): HistoryRecord => {
  const value: unknown = JSON.parse(line)
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid history message')
  return value as HistoryRecord
}
