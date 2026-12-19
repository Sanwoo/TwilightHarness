/**
 * Module: sessions/conversation-history
 * Responsibility: create the bounded metadata-cached conversation history reader facade.
 * Boundary: exposes overview/page/content/search/dispose over explicit reader state and operation modules.
 */
import { type ConversationContent, type ConversationContentRequest, type ConversationHistoryRequest, type TaskConversationView } from '@workspace/shared/resources'
import { type TaskState } from '@workspace/shared/tasks'
import type { Resources } from './conversation-history-index.ts'
import { contentHistory, disposeHistory, overviewHistory, searchHistory } from './conversation-history-operations.ts'
import { pageHistory } from './conversation-history-page.ts'
import { createConversationHistoryState } from './conversation-history-state.ts'

/** Create a bounded metadata cache; disposal is terminal. Every request rechecks durable membership and authority before touching it. */
export const createConversationHistory = (): {
  dispose: () => void
  overview: (resources: Resources, task: TaskState) => TaskConversationView
  page: (resources: Resources, input: ConversationHistoryRequest) => TaskConversationView
  content: (resources: Resources, input: ConversationContentRequest) => ConversationContent
  search: (resources: Resources, input: ConversationHistoryRequest, query: string, offset: number) => { snippet: string | null; next: number | null; unavailable: boolean }
} => {
  const state = createConversationHistoryState()
  return {
    overview: (resources, task) => overviewHistory(state, resources, task),
    dispose: () => disposeHistory(state),
    search: (resources, input, query, offset) => searchHistory(state, resources, input, query, offset),
    page: (resources, input) => pageHistory(state, resources, input),
    content: (resources, input) => contentHistory(state, resources, input),
  }
}
