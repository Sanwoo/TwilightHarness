import type { Review, ReviewResult, TaskCommand, TaskReceipt, TaskState, UserQuestionConfig, UserQuestionItem, UserQuestionResult, UserQuestionState } from '@workspace/shared'
import { canonicalJson, parseDto } from '@workspace/shared/common'
import { questionAnswerRejection, questionAnswerSkipped, safeCommandText, UserQuestionAnswerSchema, UserQuestionItemSchema } from '@workspace/shared/tasks'
import { randomUUID } from 'node:crypto'
import { appendInbox } from '../../sessions/inbox-execution.ts'
import { ToolExecutionError } from '../tools/tool-registry.ts'
import type { PiResources } from '../agent/pi-resources.ts'

type Resources = Pick<PiResources, 'conversations' | 'readTask' | 'revision' | 'scope' | 'updateTask'>

interface QuestionRequest {
  task: TaskState
  callId: string
  childId?: string
  signal: AbortSignal
  questions: UserQuestionItem[]
  config: UserQuestionConfig
  timeout?: number
  tool?: UserQuestionState['tool']
}
interface QuestionWait {
  sessionId: string
  signal: AbortSignal
  resolve: (result: UserQuestionResult) => void
  reject: (error: unknown) => void
}
const pendingMessage =
  'No answer batch arrived before the timeout. This is pending, not a skipped answer. Continue useful independent work. The user can still answer; their reply will be a user message identified as answer_to_pending_question with this callId and the original questions. Do not treat this as permission.'

/** Session-owned human decisions. Only foreground waits are ephemeral; answers and late Inbox delivery commit together. */
export const createUserQuestions = (
  resources: Resources,
): {
  ask: (request: QuestionRequest) => Promise<UserQuestionResult>
  review: (request: Omit<QuestionRequest, 'questions' | 'config' | 'timeout'>, review: Review) => Promise<ReviewResult>
  answer: (task: TaskState, command: TaskCommand, rejection: () => string | null) => Promise<TaskReceipt>
  cancel: (sessionId?: string, status?: 'cancelled' | 'unavailable') => Promise<void>
  waiting: (sessionId: string) => boolean
  attachReviewChannel: (available: () => boolean) => () => void
} => {
  const waits = new Map<string, QuestionWait>()
  let reviewChannel: { available: () => boolean; lifetime: AbortController } | undefined
  const cancel = async (sessionId?: string, status: 'cancelled' | 'unavailable' = 'cancelled'): Promise<void> => {
    try {
      for (const identity of resources.conversations.identities().filter((row) => !sessionId || row.id === sessionId)) {
        const saved = resources.conversations.findById(identity.id)!
        if (!saved.questions?.some((row) => row.status === 'open' || row.status === 'pending')) continue
        await resources.conversations.update(identity.id, (state) => ({
          ...state,
          questions: state.questions?.map((row) => (row.status === 'open' || row.status === 'pending' ? { ...row, status, settledAt: Date.now() } : row)),
        }))
      }
    } finally {
      // Disposal must release foreground calls even when persisting cancellation fails.
      for (const wait of waits.values())
        if (!sessionId || wait.sessionId === sessionId)
          wait.reject(
            new ToolExecutionError(
              status === 'cancelled' ? 'ASK_ABORTED' : 'NO_PROVIDER',
              status === 'cancelled' ? 'The question was cancelled before an answer was received.' : 'The previous question wait is no longer available.',
            ),
          )
    }
  }
  const ask = async (request: QuestionRequest): Promise<UserQuestionResult> => {
    const { task, signal, callId, config } = request
    if (request.childId)
      throw new ToolExecutionError(
        'DELEGATED_CALLER',
        "Human interaction is unavailable while this agent is owned by another live agent; include the unresolved question or decision in the child agent's final result for its parent.",
      )
    if (signal.aborted) throw new ToolExecutionError('ASK_ABORTED', 'The question was cancelled before it opened.')
    const questions = request.questions.map((item) => parseDto(UserQuestionItemSchema, item))
    if (!questions.length || new Set(questions.map((item) => item.id)).size !== questions.length)
      throw new ToolExecutionError('BAD_QUESTIONS', 'Question IDs must be distinct within a nonempty batch.')
    if (
      questions.some(
        (item) =>
          new Set(item.options?.map((entry) => entry.label)).size !== (item.options?.length ?? 0) ||
          (item.intent && (!item.detail || !item.options?.some((entry) => entry.label === item.intent!.approve))),
      )
    )
      throw new ToolExecutionError('BAD_INTENT', 'Review detail and distinct offered decision labels are required.')
    const timeout = config.mode === 'timed' ? (request.timeout ?? config.timeout ?? 120) : -1
    if (timeout !== -1 && (!Number.isInteger(timeout) || timeout < 1 || timeout > 2_147_483))
      throw new ToolExecutionError('BAD_TIMEOUT', 'Timeout must be -1 or a positive integer up to 2147483 seconds.')
    const session = await resources.conversations.ensure(task)
    const questionId = randomUUID()
    const createdAt = Date.now()
    const question: UserQuestionState = {
      questionId,
      sessionId: session.id,
      taskId: task.taskId,
      version: task.version,
      callId,
      tool: request.tool ?? 'ask_user_question',
      mode: config.mode,
      status: 'open',
      questions,
      createdAt,
      ...(timeout !== -1 ? { deadline: createdAt + timeout * 1000 } : {}),
    }
    let resolve: QuestionWait['resolve'] = (): void => {}
    let reject: QuestionWait['reject'] = (): void => {}
    const result = new Promise<UserQuestionResult>((done, fail) => {
      resolve = done
      reject = fail
    })
    // Attach rejection handling before an abort can arrive during the opening disk writes.
    void result.catch((): void => {})
    waits.set(questionId, { sessionId: session.id, signal, resolve, reject })
    let timer: ReturnType<typeof setTimeout> | undefined
    let continued = false
    const abort = (): void => {
      void cancel(session.id).catch(reject)
    }
    signal.addEventListener('abort', abort, { once: true })
    try {
      await resources.conversations.update(session.id, (state) => {
        signal.throwIfAborted()
        if (state.questions?.some((row) => row.callId === callId)) throw new ToolExecutionError('DUPLICATE_WAIT', 'This call already has a question.')
        return { ...state, questions: [...(state.questions ?? []), question] }
      })
      await resources.updateTask(task.taskId, (state) => {
        if (signal.aborted || state.phase !== 'running') return state
        return { ...state, phase: 'waiting', control: { ...state.control!, question_id: questionId }, agent: { ...state.agent!, status: 'waiting_input' } }
      })
      if (signal.aborted) abort()
      else if (question.deadline !== undefined)
        timer = setTimeout(
          (): void => {
            void resources.conversations
              .update(session.id, (state) => ({
                ...state,
                questions: state.questions?.map((row) => (row.questionId === questionId && row.status === 'open' ? { ...row, status: 'pending', timedOutAt: Date.now() } : row)),
              }))
              .then((state): void => {
                if (state.questions?.find((row) => row.questionId === questionId)?.status === 'pending') resolve({ pending: true, callId, message: pendingMessage })
              })
              .catch(reject)
          },
          Math.max(0, question.deadline - Date.now()),
        )
      const answer = await result
      continued = true
      return answer
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      waits.delete(questionId)
      await resources.updateTask(task.taskId, (state) =>
        state.control?.question_id !== questionId
          ? state
          : {
              ...state,
              phase: state.phase === 'waiting' ? (continued && !signal.aborted ? 'running' : 'paused') : state.phase,
              control: { ...state.control, question_id: null },
              agent: { ...state.agent!, status: continued && !signal.aborted ? 'running' : 'idle' },
            },
      )
    }
  }
  return {
    ask,
    attachReviewChannel: (available) => {
      reviewChannel?.lifetime.abort()
      const channel = { available, lifetime: new AbortController() }
      reviewChannel = channel
      return (): void => {
        channel.lifetime.abort()
        if (reviewChannel === channel) reviewChannel = undefined
      }
    },
    review: async (request, review): Promise<ReviewResult> => {
      const channel = reviewChannel
      if (!channel?.available()) throw new ToolExecutionError('NO_PROVIDER', 'No interactive review channel is available; use /plan off to leave plan mode.')
      const result = await ask({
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
      if (reviewChannel !== channel || channel.lifetime.signal.aborted || !channel.available())
        throw new ToolExecutionError('NO_PROVIDER', 'The review channel is no longer available; present the plan again.')
      if ('pending' in result) throw new Error('A review requires a submitted decision')
      const answer = result.answers[0]!
      return { ...result, decision: questionAnswerSkipped(answer) ? 'skipped' : answer.selected.length === 1 && answer.selected[0] === 'approve' && !answer.custom ? 'approve' : 'keep-planning' }
    },
    answer: async (task, command, rejection): Promise<TaskReceipt> => {
      const action = command.action
      if (action.kind !== 'submit_form') throw new Error('Expected a question answer')
      const answer = parseDto(UserQuestionAnswerSchema, action.values)
      const session = resources.conversations.find(task.taskId)
      if (!session) throw new Error('Session unavailable')
      let receipt: TaskReceipt | undefined
      let settled: UserQuestionState | undefined
      await resources.conversations.update(session.id, (state) => {
        const previous = state.receipts.find((row) => row.command.command_id === command.command_id)
        if (previous) {
          if (canonicalJson(previous.command) !== canonicalJson(command)) throw new Error('Command id reused')
          receipt = previous
          return state
        }
        const question = state.questions?.find((row) => row.questionId === action.form)
        let reason = rejection()
        if (
          !reason &&
          (!question ||
            action.sessionId !== state.id ||
            question.sessionId !== state.id ||
            action.task !== question.taskId ||
            action.version !== question.version ||
            resources.readTask(question.taskId).version !== question.version)
        )
          reason = 'form_expired'
        if (!reason && question && !['open', 'pending'].includes(question.status)) reason = 'question_settled'
        if (!reason && question?.status === 'open' && (!waits.has(question.questionId) || waits.get(question.questionId)!.signal.aborted)) reason = 'question_unavailable'
        if (!reason && question) reason = questionAnswerRejection(question.questions, answer)
        if (!reason && answer.answers.some((item) => item.custom && !safeCommandText(item.custom))) reason = 'sensitive_input'
        if (!reason && question) {
          const normalized = { answers: answer.answers.map((item) => ({ id: item.id, selected: item.selected, ...(item.custom?.trim() ? { custom: item.custom } : {}) })) }
          settled = { ...question, answer: normalized, status: normalized.answers.every(questionAnswerSkipped) ? 'skipped' : 'answered', settledAt: Date.now() }
          if (question.status === 'pending') {
            const text = JSON.stringify({ kind: 'answer_to_pending_question', tool: question.tool, callId: question.callId, questions: question.questions, answers: normalized.answers })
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
          state.questions = state.questions?.map((row) => (row.questionId === question.questionId ? settled! : row))
        }
        receipt = { command, result: { command_id: command.command_id, status: reason ? 'rejected' : 'applied', reason, applied_at: Date.now(), revision: task.revision, phase: task.phase } }
        state.receipts.push(receipt)
        return state
      })
      if (settled?.answer) waits.get(settled.questionId)?.resolve(settled.answer)
      return receipt!
    },
    cancel,
    waiting: (sessionId) => [...waits.values()].some((wait) => wait.sessionId === sessionId),
  }
}

const services = new WeakMap<PiResources['scope'], ReturnType<typeof createUserQuestions>>()
export const userQuestions = (resources: Resources): ReturnType<typeof createUserQuestions> => {
  const previous = services.get(resources.scope)
  if (previous) return previous
  const service = createUserQuestions(resources)
  services.set(resources.scope, service)
  return service
}
