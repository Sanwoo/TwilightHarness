import type { SessionEntry } from '@workspace/shared/sessions'

/** Match DSH's five-row baseline, bounded automatic attention, and unbounded explicit reveal. */
export const sessionWatermark = (entries: SessionEntry[], stored: number, currentTaskId?: string, revealId?: string): number =>
  entries.reduce(
    (watermark, entry, index) => {
      const attention = index < 50 && (entry.unread || entry.needsAttention)
      return attention || entry.taskId === currentTaskId || entry.id === revealId ? Math.max(watermark, index + 1) : watermark
    },
    Math.max(5, stored),
  )
