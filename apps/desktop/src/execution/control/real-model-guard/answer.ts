/**
 * Module: execution/control/real-model-guard/answer
 * Responsibility: user-question answer inspect/binding policy.
 * Boundary: read-only inspection of current main state.
 */
import { questionAnswerRejection, safeCommandText } from '@workspace/shared/tasks'
import { realModelAnswerConfirmation } from '../../../kernel/policy/index.ts'
import {
  canonicalJson,
  realModelRouteBinding,
  realModelSendProject,
  type RealModelCommandGuardResources,
  type RealModelTurnBinding,
  type SendTaskCommandInput,
  type TaskCommandAction,
} from './shared.ts'

type SubmitFormAction = Extract<TaskCommandAction, { kind: 'submit_form' }>
type GuardTask = NonNullable<ReturnType<RealModelCommandGuardResources['findTask']>>
type GuardConversation = NonNullable<ReturnType<RealModelCommandGuardResources['conversations']['find']>>
type GuardQuestion = NonNullable<NonNullable<GuardConversation['questions']>[number]>

/** Inspect a user-question answer command and bind the question version, answer and route. */
export const inspectRealModelAnswer = (resources: RealModelCommandGuardResources, input: SendTaskCommandInput, action: SubmitFormAction): RealModelTurnBinding | null => {
  resources.assertScope(input)
  const task = resources.findTask(input.command.task_id)
  if (!task) return null
  const conversation = resources.conversations.find(task.taskId)
  if (!conversation) return null
  const question = findAnswerQuestion(conversation, action)
  if (!question) return null
  const questionTask = resolveAnswerQuestionTask(resources, task, conversation, question)
  if (!questionTask) return null
  if (!answerAllowed(question, action)) return null
  const project = realModelSendProject(resources, questionTask)
  const latest = resources.findTask(conversation.latestTaskId) ?? questionTask
  const route = realModelRouteBinding(resources, latest.agent?.model ?? questionTask.agent?.model ?? task.agent?.model)
  const request = realModelAnswerConfirmation({
    project: { id: project.id, name: project.name },
    conversationId: conversation.id,
    taskId: question.taskId,
    latestTaskId: latest.taskId,
    question: { id: question.questionId, tool: question.tool, status: question.status, items: question.questions },
    answer: action.values,
    model: route.model,
    baseURL: route.baseURL,
    summary: route.summary,
  })
  return {
    request,
    binding: canonicalJson({
      action: 'submit_form',
      conversationId: conversation.id,
      conversationRevision: conversation.revision,
      commandTaskId: task.taskId,
      question: { id: question.questionId, taskId: question.taskId, version: question.version, status: question.status, tool: question.tool, questions: question.questions },
      latestTaskId: latest.taskId,
      latestTaskVersion: latest.version,
      latestTaskAttempt: latest.attempt,
      latestPhase: latest.phase,
      answer: action.values,
      routeState: route.routeState,
    }),
  }
}

const findAnswerQuestion = (conversation: GuardConversation, action: SubmitFormAction): GuardQuestion | null => {
  const question = conversation.questions?.find((row) => row.questionId === action.form)
  if (
    !question ||
    question.sessionId !== conversation.id ||
    action.sessionId !== conversation.id ||
    action.task !== question.taskId ||
    action.version !== question.version ||
    (question.status !== 'open' && question.status !== 'pending')
  )
    return null
  return question
}

const resolveAnswerQuestionTask = (resources: RealModelCommandGuardResources, task: GuardTask, conversation: GuardConversation, question: GuardQuestion): GuardTask | null => {
  const questionTask = resources.findTask(question.taskId)
  if (!questionTask || questionTask.version !== question.version || questionTask.projectId !== task.projectId) return null
  const root = resources.findTask(conversation.rootTaskId) ?? questionTask
  if ((questionTask.agent?.mode ?? root.agent?.mode ?? task.agent?.mode) !== 'real') return null
  return questionTask
}

const answerAllowed = (question: GuardQuestion, action: SubmitFormAction): boolean =>
  !questionAnswerRejection(question.questions, action.values) && !action.values.answers.some((item) => !!item.custom && !safeCommandText(item.custom))
