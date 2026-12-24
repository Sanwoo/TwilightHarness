/**
 * Module: execution/control/user-questions-ask
 * Responsibility: foreground question validation, durable opening, timeout and cleanup lifecycle.
 * Boundary: only foreground waits are ephemeral; durable pending results remain answerable in Inbox.
 */
import { defaultUserQuestionTimeoutSeconds, type TaskState, type UserQuestionItem, type UserQuestionResult, type UserQuestionState, UserQuestionItemSchema } from '@workspace/shared/tasks'
import { parseDto } from '@workspace/shared/common'
import { randomUUID } from 'node:crypto'
import { ToolExecutionError } from '../tools/tool-registry.ts'
import type { QuestionRequest, QuestionResources, QuestionWait } from './user-questions-types.ts'

const pendingMessage =
  'No answer batch arrived before the timeout. This is pending, not a skipped answer. Continue useful independent work. The user can still answer; their reply will be a user message identified as answer_to_pending_question with this callId and the original questions. Do not treat this as permission.'

/** Cancel matching open or pending session questions and reject their foreground waits. */
export const cancelUserQuestions = async (resources: QuestionResources, waits: Map<string, QuestionWait>, sessionId?: string, status: 'cancelled' | 'unavailable' = 'cancelled'): Promise<void> => {
  try {
    for (const identity of resources.conversations.identities().filter((row) => !sessionId || row.id === sessionId)) {
      const saved = resources.conversations.findById(identity.id)!
      if (!saved.questions?.some((row) => row.status === 'open' || row.status === 'pending')) continue
      await resources.conversations.update(identity.id, (state) => ({
        ...state,
        ...(state.questions ? { questions: state.questions.map((row) => (row.status === 'open' || row.status === 'pending' ? { ...row, status, settledAt: Date.now() } : row)) } : {}),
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

/** Ask one foreground question batch and settle its durable question state on completion or abort. */
export const askUserQuestion = async (resources: QuestionResources, waits: Map<string, QuestionWait>, request: QuestionRequest): Promise<UserQuestionResult> => {
  const { task, signal, callId } = request
  const { questions, timeout } = validateQuestionRequest(request)
  const session = await resources.conversations.ensure(task)
  const questionId = randomUUID()
  const question = buildQuestionState(task, session.id, request, questions, callId, questionId, timeout)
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
    void cancelUserQuestions(resources, waits, session.id).catch(reject)
  }
  signal.addEventListener('abort', abort, { once: true })
  try {
    await persistOpenedQuestion(resources, task, signal, question, callId, questionId)
    if (signal.aborted) abort()
    else if (question.deadline !== undefined) timer = scheduleQuestionTimeout(resources, session.id, questionId, callId, question.deadline, resolve, reject)
    const answer = await result
    continued = true
    return answer
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
    waits.delete(questionId)
    await resources.updateTask(task.taskId, (state) => closeQuestionState(state, questionId, continued, signal))
  }
}

const validateQuestionRequest = (request: QuestionRequest): { questions: UserQuestionItem[]; timeout: number } => {
  const { signal, config } = request
  if (request.childId)
    throw new ToolExecutionError(
      'DELEGATED_CALLER',
      "Human interaction is unavailable while this agent is owned by another live agent; include the unresolved question or decision in the child agent's final result for its parent.",
    )
  if (signal.aborted) throw new ToolExecutionError('ASK_ABORTED', 'The question was cancelled before it opened.')
  const questions = request.questions.map((item) => parseDto(UserQuestionItemSchema, item))
  if (!questions.length || new Set(questions.map((item) => item.id)).size !== questions.length) throw new ToolExecutionError('BAD_QUESTIONS', 'Question IDs must be distinct within a nonempty batch.')
  if (
    questions.some(
      (item) =>
        new Set(item.options?.map((entry) => entry.label)).size !== (item.options?.length ?? 0) ||
        (item.intent && (!item.detail || !item.options?.some((entry) => entry.label === item.intent!.approve))),
    )
  )
    throw new ToolExecutionError('BAD_INTENT', 'Review detail and distinct offered decision labels are required.')
  const timeout = config.mode === 'timed' ? (request.timeout ?? config.timeout ?? defaultUserQuestionTimeoutSeconds) : -1
  if (timeout !== -1 && (!Number.isInteger(timeout) || timeout < 1 || timeout > 2_147_483))
    throw new ToolExecutionError('BAD_TIMEOUT', 'Timeout must be -1 or a positive integer up to 2147483 seconds.')
  return { questions, timeout }
}

const buildQuestionState = (task: TaskState, sessionId: string, request: QuestionRequest, questions: UserQuestionItem[], callId: string, questionId: string, timeout: number): UserQuestionState => {
  const createdAt = Date.now()
  return {
    questionId,
    sessionId,
    taskId: task.taskId,
    version: task.version,
    callId,
    tool: request.tool ?? 'ask_user_question',
    mode: request.config.mode,
    status: 'open',
    questions,
    createdAt,
    ...(timeout !== -1 ? { deadline: createdAt + timeout * 1000 } : {}),
  }
}

const persistOpenedQuestion = async (resources: QuestionResources, task: TaskState, signal: AbortSignal, question: UserQuestionState, callId: string, questionId: string): Promise<void> => {
  await resources.conversations.update(question.sessionId, (state) => {
    signal.throwIfAborted()
    if (state.questions?.some((row) => row.callId === callId)) throw new ToolExecutionError('DUPLICATE_WAIT', 'This call already has a question.')
    return { ...state, questions: [...(state.questions ?? []), question] }
  })
  await resources.updateTask(task.taskId, (state) => {
    if (signal.aborted || state.phase !== 'running') return state
    return { ...state, phase: 'waiting', control: { ...state.control!, question_id: questionId }, agent: { ...state.agent!, status: 'waiting_input' } }
  })
}

const scheduleQuestionTimeout = (
  resources: QuestionResources,
  sessionId: string,
  questionId: string,
  callId: string,
  deadline: number,
  resolve: QuestionWait['resolve'],
  reject: QuestionWait['reject'],
): ReturnType<typeof setTimeout> =>
  setTimeout(
    (): void => {
      void resources.conversations
        .update(sessionId, (state) => ({
          ...state,
          ...(state.questions
            ? { questions: state.questions.map((row) => (row.questionId === questionId && row.status === 'open' ? { ...row, status: 'pending', timedOutAt: Date.now() } : row)) }
            : {}),
        }))
        .then((state): void => {
          if (state.questions?.find((row) => row.questionId === questionId)?.status === 'pending') resolve({ pending: true, callId, message: pendingMessage })
        })
        .catch(reject)
    },
    Math.max(0, deadline - Date.now()),
  )

const closeQuestionState = (state: TaskState, questionId: string, continued: boolean, signal: AbortSignal): TaskState =>
  state.control?.question_id !== questionId
    ? state
    : {
        ...state,
        phase: state.phase === 'waiting' ? (continued && !signal.aborted ? 'running' : 'paused') : state.phase,
        control: { ...state.control, question_id: null },
        agent: { ...state.agent!, status: continued && !signal.aborted ? 'running' : 'idle' },
      }
