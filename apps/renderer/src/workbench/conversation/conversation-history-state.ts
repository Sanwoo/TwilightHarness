import type { TaskConversationView } from '@workspace/shared/resources'

type HistoryPage = NonNullable<TaskConversationView['page']>

const mergeMessages = (current: TaskConversationView, incoming: TaskConversationView, start: number): TaskConversationView['messages'] => {
  const byId = new Map(current.messages.map((message) => [`${message.taskId}:${message.id}`, message]))
  for (const message of incoming.messages) byId.set(`${message.taskId}:${message.id}`, message)
  const incomingIds = new Set(incoming.messages.map((message): string => message.id))
  return [...byId.values()]
    .filter((message): boolean => !message.id.startsWith('draft-') || incomingIds.has(message.id) || (message.order ?? 0) < start)
    .sort((left, right): number => (left.order ?? Number.MAX_SAFE_INTEGER) - (right.order ?? Number.MAX_SAFE_INTEGER))
}

const mergePage = (a: HistoryPage, b: HistoryPage, total: number): HistoryPage => ({
  ...b,
  total,
  start: Math.min(a.start, b.start),
  end: Math.max(a.end, b.end),
  hasEarlier: a.start <= b.start ? a.hasEarlier : b.hasEarlier,
  nextCursor: a.start <= b.start ? a.nextCursor : b.nextCursor,
  newerCursor: a.end > b.end ? a.newerCursor : b.newerCursor,
  hasLater: Math.max(a.end, b.end) < total,
})

/** Merge overlapping or adjacent pages by stable identity; preserve an explicit gap until its newer cursor is read. */
export const mergeHistoryPage = (current: TaskConversationView | undefined, incoming: TaskConversationView, replace = false): TaskConversationView => {
  if (!current || replace || !current.page || !incoming.page) return incoming
  if (incoming.page.indexing) return current
  const a = current.page,
    b = incoming.page
  const total = Math.max(a.total, b.total)
  const turns = new Map(current.turns?.map((turn) => [turn.id, turn]))
  for (const turn of incoming.turns ?? []) {
    const existing = turns.get(turn.id)
    if (!existing || existing.revision <= turn.revision) turns.set(turn.id, turn)
  }
  const outline = [...turns.values()].sort((left, right): number => left.order - right.order)
  if (b.start > a.end || b.end < a.start) return { ...current, turns: outline, page: { ...a, hasLater: a.end < total, total } }
  return { ...incoming, messages: mergeMessages(current, incoming, b.start), turns: outline, page: mergePage(a, b, total) }
}
