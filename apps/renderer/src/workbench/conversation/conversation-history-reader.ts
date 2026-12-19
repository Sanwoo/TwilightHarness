import type { ConversationHistoryRequest, TaskConversationView } from '@workspace/shared/resources'
import type { ReadingAnchor } from '@workspace/shared/shell'

export type HistoryAction = { kind: 'older' | 'newer' | 'latest' | 'refresh' } | { kind: 'anchor'; anchor: ReadingAnchor }

/** Stable reader identity: every authority change retires the current view, while metadata changes do not. */
export const historyReaderKey = (input: ConversationHistoryRequest, access: string): string =>
  JSON.stringify([input.scopeId, input.generation, input.projectId, input.conversationId, input.child ? input.taskId : undefined, input.taskVersion, input.child, access])

/** Build the next bounded page request from the current view and user action. */
export const historyRequestFor = (input: ConversationHistoryRequest, action: HistoryAction, view: TaskConversationView | undefined): ConversationHistoryRequest => {
  const cursor = action.kind === 'older' ? view?.page?.nextCursor : action.kind === 'newer' ? view?.page?.newerCursor : undefined
  return {
    ...input,
    ...(cursor ? { cursor } : {}),
    ...(action.kind === 'anchor' ? { anchor: { taskId: action.anchor.taskId, ...(action.anchor.messageId ? { messageId: action.anchor.messageId } : {}) } } : {}),
  }
}

/** Follow the live tail only when no later page exists and the viewport is within 24px of the bottom. */
export const scrollFollowsTail = (viewport: { scrollHeight: number; scrollTop: number; clientHeight: number }, hasLater: boolean): boolean =>
  !hasLater && viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 24
