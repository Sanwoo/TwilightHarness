/**
 * Module: execution/control/user-questions
 * Responsibility: profile-scoped user-question service facade and lifetime cache.
 * Boundary: session-owned human decisions; only foreground waits are ephemeral.
 */
import { answerUserQuestion, attachReviewChannelFlow, reviewUserQuestion } from './user-questions-answers.ts'
import { askUserQuestion, cancelUserQuestions } from './user-questions-ask.ts'
import type { QuestionRequest, QuestionResources, QuestionReviewChannel, QuestionWait, UserQuestionService } from './user-questions-types.ts'

/** Session-owned human decisions. Only foreground waits are ephemeral; answers and late Inbox delivery commit together. */
const createUserQuestions = (resources: QuestionResources): UserQuestionService => {
  const waits = new Map<string, QuestionWait>()
  let reviewChannel: QuestionReviewChannel | undefined
  const channel = (): QuestionReviewChannel | undefined => reviewChannel
  const setChannel = (value: QuestionReviewChannel | undefined): void => {
    reviewChannel = value
  }
  const ask = (request: QuestionRequest) => askUserQuestion(resources, waits, request)
  const cancel = (sessionId?: string, status: 'cancelled' | 'unavailable' = 'cancelled'): Promise<void> => cancelUserQuestions(resources, waits, sessionId, status)
  return {
    ask,
    attachReviewChannel: (available) => attachReviewChannelFlow(channel, setChannel, available),
    review: (request, review) => reviewUserQuestion({ channel, ask }, request, review),
    answer: (task, command, rejection) => answerUserQuestion(resources, waits, task, command, rejection),
    cancel,
    waiting: (sessionId) => [...waits.values()].some((wait) => wait.sessionId === sessionId),
  }
}

const services = new WeakMap<QuestionResources['scope'], UserQuestionService>()
/** Return the profile-scoped user-question service, creating it once per execution scope. */
export const userQuestions = (resources: QuestionResources): UserQuestionService => {
  const previous = services.get(resources.scope)
  if (previous) return previous
  const service = createUserQuestions(resources)
  services.set(resources.scope, service)
  return service
}
