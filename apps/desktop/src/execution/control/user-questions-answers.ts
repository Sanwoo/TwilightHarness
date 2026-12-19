/**
 * Module: execution/control/user-questions-answers
 * Responsibility: review channel handling, answer validation and durable answer receipt commits.
 * Boundary: only foreground waits can resolve; durable answers and late Inbox delivery commit together.
 */
import {
  type Review,
  type ReviewResult,
  type TaskCommand,
  type TaskReceipt,
  type TaskState,
  type UserQuestionAnswer,
  type UserQuestionResult,
  type UserQuestionState,
  questionAnswerRejection,
  questionAnswerSkipped,
  safeCommandText,
  UserQuestionAnswerSchema,
} from '@workspace/shared/tasks'
import { canonicalJson, parseDto } from '@workspace/shared/common'
import type { ConversationState } from '../../sessions/conversation-store.ts'
import { appendInbox } from '../../sessions/inbox-execution.ts'
import { ToolExecutionError } from '../tools/tool-registry.ts'
import type { QuestionRequest, QuestionResources, QuestionReviewChannel, QuestionWait } from './user-questions-types.ts'

type SubmitFormAction = Extract<TaskCommand['action'], { kind: 'submit_form' }>

interface ReviewContext {
  channel: () => QuestionReviewChannel | undefined
  ask: (request: QuestionRequest) => Promise<UserQuestionResult>
}

interface AnswerUpdateContext {
  resources: QuestionResources
  waits: Map<string, QuestionWait>
  task: TaskState
  command: TaskCommand
  action: SubmitFormAction
  answer: UserQuestionAnswer
  rejection: () => string | null
}

interface AnswerUpdateResult {
  state: ConversationState
  receipt: TaskReceipt
  settled?: UserQuestionState | undefined
}

/** Attach an interactive review channel and return its idempotent detach function. */
export const attachReviewChannelFlow = (current: () => QuestionReviewChannel | undefined, setChannel: (channel: QuestionReviewChannel | undefined) => void, available: () => boolean): (() => void) => {
  current()?.lifetime.abort()
  const channel = { available, lifetime: new AbortController() }
  setChannel(channel)
  return (): void => {
    channel.lifetime.abort()
    if (current() === channel) setChannel(undefined)
  }
}

/** Run a plan review through the active interactive review channel. */
export const reviewUserQuestion = async (context: ReviewContext, request: Omit<QuestionRequest, 'questions' | 'config' | 'timeout'>, review: Review): Promise<ReviewResult> => {
  const channel = context.channel()
  if (!channel?.available()) throw new ToolExecutionError('NO_PROVIDER', 'No interactive review channel is available; use /plan off to leave plan mode.')
  const result = await context.ask({
    ...request,
    signal: AbortSignal.any([request.signal, channel.lifetime.signal]),
    tool: request.tool ?? 'review',
    config: { mode: 'legacy' },
    questions: [
      {
        id: 'review',
        header: review.label,
        question: '请评审以下正文并提交决定。',
        detail: review.body,
        intent: { kind: 'plan-review', approve: 'approve', callId: request.callId },
        options: [
          { label: 'approve', description: '认可这份正文' },
          { label: 'keep-planning', description: '继续完善后再评审' },
        ],
      },
    ],
  })
  if (context.channel() !== channel || channel.lifetime.signal.aborted || !channel.available())
    throw new ToolExecutionError('NO_PROVIDER', 'The review channel is no longer available; present the plan again.')
  if ('pending' in result) throw new Error('A review requires a submitted decision')
  const answer = result.answers[0]!
  return { ...result, decision: questionAnswerSkipped(answer) ? 'skipped' : answer.selected.length === 1 && answer.selected[0] === 'approve' && !answer.custom ? 'approve' : 'keep-planning' }
}

/** Commit a submit_form answer to its question and receipt, returning the durable receipt. */
export const answerUserQuestion = async (
  resources: QuestionResources,
  waits: Map<string, QuestionWait>,
  task: TaskState,
  command: TaskCommand,
  rejection: () => string | null,
): Promise<TaskReceipt> => {
  const action = command.action
  if (action.kind !== 'submit_form') throw new Error('Expected a question answer')
  const answer = parseDto(UserQuestionAnswerSchema, action.values)
  const session = resources.conversations.find(task.taskId)
  if (!session) throw new Error('Session unavailable')
  let receipt: TaskReceipt | undefined
  let settled: UserQuestionState | undefined
  await resources.conversations.update(session.id, (state) => {
    const outcome = applyAnswerUpdate(state, { resources, waits, task, command, action, answer, rejection })
    receipt = outcome.receipt
    settled = outcome.settled
    return outcome.state
  })
  if (settled?.answer) waits.get(settled.questionId)?.resolve(settled.answer)
  return receipt!
}

const applyAnswerUpdate = (state: ConversationState, context: AnswerUpdateContext): AnswerUpdateResult => {
  const { resources, command, action } = context
  const previous = state.receipts.find((row) => row.command.command_id === command.command_id)
  if (previous) {
    if (canonicalJson(previous.command) !== canonicalJson(command)) throw new Error('Command id reused')
    return { state, receipt: previous }
  }
  const question = state.questions?.find((row) => row.questionId === action.form)
  const reason = answerRejectionReason(state, context, question)
  let settled: UserQuestionState | undefined
  if (!reason && question) {
    const normalized: UserQuestionAnswer = {
      answers: context.answer.answers.map((item) => ({ id: item.id, selected: item.selected, ...(item.custom?.trim() ? { custom: item.custom } : {}) })),
    }
    settled = { ...question, answer: normalized, status: normalized.answers.every(questionAnswerSkipped) ? 'skipped' : 'answered', settledAt: Date.now() }
    if (question.status === 'pending') appendPendingAnswer(resources, state, question, normalized)
    if (state.questions) state.questions = state.questions.map((row) => (row.questionId === question.questionId ? settled! : row))
  }
  const receipt: TaskReceipt = {
    command,
    result: { command_id: command.command_id, status: reason ? 'rejected' : 'applied', reason, applied_at: Date.now(), revision: context.task.revision, phase: context.task.phase },
  }
  state.receipts.push(receipt)
  return { state, receipt, settled }
}

const answerRejectionReason = (state: ConversationState, context: AnswerUpdateContext, question: UserQuestionState | undefined): string | null => {
  const supplied = context.rejection()
  if (supplied) return supplied
  const rejected = answerFormRejection(context.resources, context.action, question, state) ?? questionAvailabilityRejection(context.waits, question) ?? questionValueRejection(question, context.answer)
  return rejected ?? supplied
}

const answerFormRejection = (resources: QuestionResources, action: SubmitFormAction, question: UserQuestionState | undefined, state: ConversationState): string | null => {
  if (
    !question ||
    action.sessionId !== state.id ||
    question.sessionId !== state.id ||
    action.task !== question.taskId ||
    action.version !== question.version ||
    resources.readTask(question.taskId).version !== question.version
  )
    return 'form_expired'
  return null
}

const questionAvailabilityRejection = (waits: Map<string, QuestionWait>, question: UserQuestionState | undefined): string | null => {
  if (question && !['open', 'pending'].includes(question.status)) return 'question_settled'
  if (question?.status === 'open' && (!waits.has(question.questionId) || waits.get(question.questionId)!.signal.aborted)) return 'question_unavailable'
  return null
}

const questionValueRejection = (question: UserQuestionState | undefined, answer: UserQuestionAnswer): string | null => {
  const rejected = question ? questionAnswerRejection(question.questions, answer) : null
  if (rejected) return rejected
  if (answer.answers.some((item) => item.custom && !safeCommandText(item.custom))) return 'sensitive_input'
  return rejected
}

const appendPendingAnswer = (resources: QuestionResources, state: ConversationState, question: UserQuestionState, answer: UserQuestionAnswer): void => {
  const text = JSON.stringify({ kind: 'answer_to_pending_question', tool: question.tool, callId: question.callId, questions: question.questions, answers: answer.answers })
  const latest = resources.readTask(state.latestTaskId)
  appendInbox(
    state,
    latest,
    {
      id: question.questionId,
      requestId: question.questionId,
      source: { kind: 'user-question-reply', questionId: question.questionId, callId: question.callId, outcome: 'answered' },
      content: Array.from({ length: Math.ceil(text.length / 8000) }, (_, index) => ({ kind: 'text' as const, text: text.slice(index * 8000, (index + 1) * 8000) })),
      target: 'next-step',
      wakeup: true,
    },
    resources.revision(),
  )
}
