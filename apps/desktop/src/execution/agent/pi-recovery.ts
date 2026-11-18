import type { AgentMessage } from '@earendil-works/pi-agent-core'
import type { BlobRef, PiState, TaskState } from '@workspace/shared'
import { canonicalJson } from '@workspace/shared/common'
import { TOOL_OUTCOME_UNKNOWN } from '@workspace/shared/tasks'

/** Keep complete transcript artifacts bounded without splitting a UTF-16 surrogate pair. */
export const piTranscriptSegments = (text: string, write: (text: string) => BlobRef): BlobRef[] => {
  if (Buffer.byteLength(text) > 16000000) throw new Error('Transcript exceeds hard limit')
  const refs: BlobRef[] = []
  for (let offset = 0; offset < text.length;) {
    let end = Math.min(text.length, offset + 64000)
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end--
    refs.push(write(text.slice(offset, end)))
    offset = end
  }
  return refs
}

/** Parse main-owned complete messages and reject malformed roles/content before constructing Pi. */
export const parsePiTranscript = (text: string): AgentMessage[] => {
  const value: unknown = text ? JSON.parse(text) : []
  if (
    !Array.isArray(value) ||
    value.some(
      (row: unknown): boolean =>
        !row ||
        typeof row !== 'object' ||
        !('role' in row) ||
        !['system', 'user', 'assistant', 'toolResult'].includes(String(row.role)) ||
        !('content' in row) ||
        !(typeof row.content === 'string' || Array.isArray(row.content)),
    )
  )
    throw new Error('Invalid saved Pi context')
  return value as AgentMessage[]
}

/** Decode complete NDJSON records after the caller selects its exact log boundary. */
export const parsePiLog = (text: string): AgentMessage[] => parsePiTranscript(`[${text.split('\n').filter(Boolean).join(',')}]`)

/** Reconcile only the log suffix after the acknowledged context cursor. */
export const restorePiTranscript = (agent: PiState, log: BlobRef[], read: (ref: BlobRef) => string): AgentMessage[] => {
  const cursor = agent.checkpointMessages
  if (cursor > log.length) throw new Error('Message checkpoint cursor exceeds log')
  const messages = parsePiTranscript(agent.context.map(read).join(''))
  const suffix = log.slice(cursor).map(read).join('').trim()
  if (suffix) messages.push(...parsePiLog(suffix))
  return messages
}

/** Failed attempts never become model-visible messages; discard their tool-result suffix as well. */
export const committedPiTranscript = (messages: AgentMessage[]): AgentMessage[] => {
  const discarded = new Set<string>()
  return messages.filter((message): boolean => {
    if (message.role === 'toolResult') return !discarded.has(message.toolCallId)
    if (message.role !== 'assistant') return true
    const committed = ['stop', 'toolUse'].includes(message.stopReason) && message.content.some((part): boolean => part.type === 'toolCall' || (part.type === 'text' && !!part.text.trim()))
    if (!committed) for (const part of message.content) if (part.type === 'toolCall') discarded.add(part.id)
    return committed
  })
}

/** Verify exact tool pairing and return only the unfinished tail, never allowing duplicate or orphan results. */
export const pendingPiCalls = (messages: AgentMessage[]): { id: string; name: string; arguments: Record<string, unknown> }[] => {
  const pending = new Map<string, { id: string; name: string; arguments: Record<string, unknown> }>()
  const seen = new Set<string>()
  for (const message of messages) {
    if (message.role === 'toolResult') {
      const call = pending.get(message.toolCallId)
      if (!call || call.name !== message.toolName) throw new Error('Orphan or mismatched Pi tool result')
      pending.delete(call.id)
    } else {
      if (pending.size) throw new Error('Incomplete Pi tool batch before next message')
      if (message.role === 'assistant')
        for (const call of message.content) {
          if (call.type !== 'toolCall') continue
          if (!call.id || !call.name || !call.arguments || typeof call.arguments !== 'object' || seen.has(call.id)) throw new Error('Invalid or duplicate Pi tool call')
          seen.add(call.id)
          pending.set(call.id, call)
        }
    }
  }
  return [...pending.values()]
}

/** Compare ledger parameters by canonical structure; property order does not change intent identity. */
export const samePiArguments = (args: string, value: unknown): boolean => canonicalJson(JSON.parse(args) as unknown) === canonicalJson(value)

/** A saved intent without a result never authorizes replay, regardless of tool semantics. */
export const hasUnknownPiEffects = (task: TaskState, actorId?: string): boolean =>
  task.tools.some((tool): boolean => (!actorId || !tool.actorId || tool.actorId === actorId) && (!tool.result || tool.recovery?.code === TOOL_OUTCOME_UNKNOWN))
