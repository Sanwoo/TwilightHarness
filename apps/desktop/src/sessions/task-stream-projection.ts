import type { TaskStream } from '@workspace/shared/resources'
import { createHash } from 'node:crypto'

/** Derive a stable display identity before tokens arrive, reused by the committed reservation. */
export const streamMessageId = (runId: string, requestId: string): string => `assistant-${createHash('sha256').update(`${runId}/${requestId}`).digest('hex').slice(0, 32)}`

/** Accumulate bounded display text only for the admitted request; committed messages remain immutable. */
export const appendTaskStream = (current: TaskStream, requestId: string, delta: string, sequence?: number): TaskStream => {
  if (!current || current.requestId !== requestId || current.committedId || (sequence !== undefined && sequence <= (current.sequence ?? 0))) return current
  const text = current.text + delta
  return { ...current, ...(sequence === undefined ? {} : { sequence }), text: text.slice(0, 10000), truncated: current.truncated || text.length > 10000 }
}
