/**
 * Module: execution/control/user-questions-types
 * Responsibility: shared resource facets and state contracts for session-owned user questions.
 * Boundary: only foreground waits are ephemeral; answers and late Inbox delivery commit together.
 */
import type { Review, ReviewResult, TaskCommand, TaskReceipt, TaskState, UserQuestionConfig, UserQuestionItem, UserQuestionResult, UserQuestionState } from '@workspace/shared/tasks'
import type { PiResources } from '../agent/pi-resources.ts'

/** Resources consumed by user-question waits, reviews and answer commits. */
export type QuestionResources = Pick<PiResources, 'conversations' | 'readTask' | 'revision' | 'scope' | 'updateTask'>

/** Foreground question request and delivery configuration. */
export interface QuestionRequest {
  task: TaskState
  callId: string
  childId?: string | undefined
  signal: AbortSignal
  questions: UserQuestionItem[]
  config: UserQuestionConfig
  timeout?: number | undefined
  tool?: UserQuestionState['tool'] | undefined
}

/** Live foreground wait bound to one session question. */
export interface QuestionWait {
  sessionId: string
  signal: AbortSignal
  resolve: (result: UserQuestionResult) => void
  reject: (error: unknown) => void
}

/** Attached interactive review channel with its own cancellation lifetime. */
export interface QuestionReviewChannel {
  available: () => boolean
  lifetime: AbortController
}

/** Session-owned user-question operations exposed to the execution host. */
export interface UserQuestionService {
  ask: (request: QuestionRequest) => Promise<UserQuestionResult>
  review: (request: Omit<QuestionRequest, 'questions' | 'config' | 'timeout'>, review: Review) => Promise<ReviewResult>
  answer: (task: TaskState, command: TaskCommand, rejection: () => string | null) => Promise<TaskReceipt>
  cancel: (sessionId?: string, status?: 'cancelled' | 'unavailable') => Promise<void>
  waiting: (sessionId: string) => boolean
  attachReviewChannel: (available: () => boolean) => () => void
}
