import { createHash } from 'node:crypto'
import type { TaskConversationView, TaskState, InboxSource } from '@workspace/shared'
import { streamMessageId } from './task-stream.ts'

type AssistantText = Pick<TaskConversationView['messages'][number], 'text' | 'at' | 'interrupted'>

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

/** Resolve raw-byte log identity to the same actor's streamed message when a committed reservation exists. */
export const assistantMessageId = (line: string, task: Pick<TaskState, 'taskId' | 'reservations'>): string => {
  const savedId = `assistant-${createHash('sha256').update(line).digest('hex').slice(0, 32)}`
  const request = task.reservations?.find((row): boolean => row.messageId === savedId && row.actorId === task.taskId)
  return request?.timing ? streamMessageId(request.timing.runId, request.requestId) : savedId
}

/** Read only committed Inbox messages for the product transcript, retaining their domain attribution. */
export const projectInboxMessage = (value: HistoryRecord): { id: string; text: string; at: number; source: InboxSource } | null => {
  if (value.role !== 'user' || !value.inboxId || !value.source || value.timestamp === undefined) return null
  const text = typeof value.content === 'string' ? value.content : (value.content ?? []).flatMap((part) => (part.type === 'text' && part.text ? [part.text] : [])).join('')
  return { id: `command-${value.inboxId}`, text, at: value.timestamp, source: value.source }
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
