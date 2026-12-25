import type { SessionEntry } from '@workspace/shared/sessions'

/** Match DSH's five-row baseline, bounded automatic attention, and unbounded explicit reveal. */
export const sessionWatermark = (entries: SessionEntry[], stored: number, currentTaskId?: string, revealId?: string): number => {
  const baseline = Math.max(5, stored)
  const matched = entries.findLastIndex((entry, index) => (index < 50 && (entry.unread || entry.needsAttention)) || entry.taskId === currentTaskId || entry.id === revealId)
  return Math.max(baseline, matched + 1)
}
