import type { ConversationTurnDisplay, TaskConversationView } from '@workspace/shared/resources'
import type { ConversationView } from '@workspace/shared/sessions'
import { type TaskView, isCompactCommand, questionAnswerText } from '@workspace/shared/tasks'

export type ConversationEntry = TaskConversationView['messages'][number] & { delivery?: TaskView['commands'][number]['result']['status']; chatInputId?: string }

const steeringByMessage = (mailbox?: ConversationView): Map<string, { taskId: string; chatInputId: string }> => {
  const steering = new Map<string, { taskId: string; chatInputId: string }>()
  for (const turn of mailbox?.turns ?? [])
    if (turn.consumedAt !== undefined && turn.step && turn.chatInputId) steering.set(`command-${turn.id}`, { taskId: turn.step.taskId, chatInputId: turn.chatInputId })
  return steering
}

const messagesWithSteering = (conversation: TaskConversationView | undefined, steering: Map<string, { taskId: string; chatInputId: string }>): ConversationEntry[] =>
  conversation?.messages.map((message): ConversationEntry => {
    const input = steering.get(message.id)
    return { ...message, ...(message.role === 'user' && input && input.taskId === message.taskId ? { chatInputId: input.chatInputId } : {}) }
  }) ?? []

const receiptEntry = (
  receipt: TaskView['commands'][number],
  conversation: TaskConversationView | undefined,
  entries: ConversationEntry[],
  ids: Set<string>,
  mailbox?: ConversationView,
): ConversationEntry | undefined => {
  const id = `command-${receipt.command.command_id}`
  if (ids.has(id)) return
  // Applied inputs outside this local page must be reached through its cursor, not reinserted from receipts.
  if (conversation?.page && (receipt.result.status === 'applied' || !entries.some((entry): boolean => entry.taskId === receipt.command.task_id))) return
  const action = receipt.command.action
  if (action.kind === 'submit_turn' && isCompactCommand(action.text)) return
  if (action.kind === 'submit_turn' && mailbox?.turns.some((turn): boolean => turn.id === receipt.result.messageId || turn.requestId === receipt.command.command_id)) return
  const text = action.kind === 'submit_turn' ? action.text : action.kind === 'submit_form' ? questionAnswerText(action.values) : null
  return text
    ? {
        id,
        taskId: receipt.command.task_id,
        role: 'user',
        text,
        at: receipt.result.applied_at,
        delivery: receipt.result.status,
      }
    : undefined
}

/** Merge acknowledged local messages with command receipts without duplicating the user's accepted input. */
export const conversationEntries = (conversation: TaskConversationView | undefined, receipts: TaskView['commands'], mailbox?: ConversationView): ConversationEntry[] => {
  const steering = steeringByMessage(mailbox)
  const entries = messagesWithSteering(conversation, steering)
  const ids = new Set(entries.map((message): string => message.id))
  // Committed receipts are newest first.
  for (let index = receipts.length - 1; index >= 0; index--) {
    const entry = receiptEntry(receipts[index]!, conversation, entries, ids, mailbox)
    if (entry) entries.push(entry)
  }
  return entries
}

export interface ConversationDisplayTurn {
  turn: ConversationTurnDisplay
  messages: ConversationEntry[]
}

/** Preserve input/reply order within a child session, including pages beginning midway through a reply. */
export const conversationExchanges = (messages: ConversationEntry[]): ConversationEntry[][] => {
  const exchanges: ConversationEntry[][] = []
  for (const message of messages) {
    if (!exchanges.length || message.role === 'user') exchanges.push([])
    exchanges.at(-1)!.push(message)
  }
  return exchanges.length ? exchanges : [[]]
}

/** Group messages only by their persisted task and turn identities. */
export const conversationTurns = (view: TaskConversationView | undefined, entries: ConversationEntry[], fallback: ConversationTurnDisplay): ConversationDisplayTurn[] => {
  const turns = view?.turns?.length ? [...view.turns, ...(view.turns.some((turn): boolean => turn.taskId === fallback.taskId) ? [] : [{ ...fallback, order: view.turns.length }])] : [fallback]
  const groups = turns.map((turn): ConversationDisplayTurn => ({ turn, messages: [] }))
  const byTurn = new Map<string, ConversationDisplayTurn>()
  const byTask = new Map<string | undefined, ConversationDisplayTurn>()
  groups.forEach((group): void => {
    if (!byTurn.has(group.turn.id)) byTurn.set(group.turn.id, group)
    if (!byTask.has(group.turn.taskId)) byTask.set(group.turn.taskId, group)
  })
  for (const entry of entries) {
    const group = entry.turnId ? byTurn.get(entry.turnId) : byTask.get(entry.taskId)
    if (group) group.messages.push(entry)
  }
  return groups
}

/** Format committed elapsed time without inventing live progress or estimated completion. */
export const elapsedLabel = (milliseconds: number): string => {
  const seconds = Math.floor(milliseconds / 1000)
  return seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`
}

export const deliveryLabels = { applied: '已应用', rejected: '已拒绝，原文保留' } as const
export const childPhaseLabels: Record<ConversationTurnDisplay['phase'], string> = {
  ready: '待执行',
  running: '执行中',
  waiting: '等待回答',
  paused: '已暂停',
  completed: '已完成',
  cancelled: '已停止',
  requires_review: '需要核验',
}

/** Cancelled tool calls use the same presentation in summaries and result cards. */
export const isCancelledToolError = (code: string | undefined): boolean => code === 'WEB_ABORTED' || code === 'ABORTED' || code === 'ABORTED_BEFORE_DISPATCH'
