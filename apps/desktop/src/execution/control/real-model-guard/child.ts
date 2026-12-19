/**
 * Module: execution/control/real-model-guard/child
 * Responsibility: child continuation and retry inspect/binding policy.
 * Boundary: read-only inspection of current main state.
 */
import { realModelChildConfirmation, realModelWakeConfirmation } from '../../../kernel/policy/index.ts'
import {
  canonicalJson,
  realModelConversation,
  realModelRouteBinding,
  realModelSendProject,
  type RealModelCommandGuardResources,
  type RealModelTurnBinding,
  type SendTaskCommandInput,
  type TaskCommandAction,
} from './shared.ts'

type ContinueChildAction = Extract<TaskCommandAction, { kind: 'continue_child' }>
type RetryChildAction = Extract<TaskCommandAction, { kind: 'cancel_child' | 'retry_child' }>
type GuardTask = NonNullable<ReturnType<RealModelCommandGuardResources['findTask']>>
type GuardChild = GuardTask['children'][number]

/** Inspect a continue_child command and bind the child attempt, delivery and route. */
export const inspectRealModelChild = (resources: RealModelCommandGuardResources, input: SendTaskCommandInput, action: ContinueChildAction): RealModelTurnBinding | null => {
  resources.assertScope(input)
  const task = resources.findTask(input.command.task_id)
  if (!task?.agent) return null
  const child = task.children.find((row) => row.id === action.childId)
  if (!child?.work || child.version !== task.version || child.attempt !== action.childAttempt || task.attempt !== action.parentAttempt) return null
  if (child.work.agent.mode !== 'real') return null
  const project = realModelSendProject(resources, task)
  const { latest, conversationId } = realModelConversation(resources, task)
  const route = realModelRouteBinding(resources, child.work.agent.model ?? latest.agent?.model ?? task.agent.model)
  const request = realModelChildConfirmation({
    project: { id: project.id, name: project.name },
    conversationId,
    taskId: task.taskId,
    child: { id: child.id, attempt: child.attempt, role: child.work.role, goal: child.work.goal },
    requestId: action.requestId,
    delivery: action.delivery,
    prompt: action.text,
    model: route.model,
    baseURL: route.baseURL,
    summary: route.summary,
  })
  return {
    request,
    binding: canonicalJson({
      action: 'continue_child',
      conversationId,
      taskId: task.taskId,
      taskVersion: task.version,
      taskAttempt: task.attempt,
      latestTaskId: latest.taskId,
      latestTaskVersion: latest.version,
      child: {
        id: child.id,
        attempt: child.attempt,
        version: child.version,
        phase: child.phase,
        role: child.work.role,
        goal: child.work.goal,
        sessionId: child.work.agent.sessionId,
        model: child.work.agent.model ?? null,
      },
      requestId: action.requestId,
      delivery: action.delivery,
      text: action.text,
      routeState: route.routeState,
    }),
  }
}

/** Inspect a child retry/cancel wake command and bind the child, parent attempts and route. */
export const inspectRealModelChildRetry = (resources: RealModelCommandGuardResources, input: SendTaskCommandInput, action: RetryChildAction): RealModelTurnBinding | null => {
  resources.assertScope(input)
  const task = resources.findTask(input.command.task_id)
  if (!task?.agent) return null
  const child = retryableChild(task, action)
  if (!child) return null
  const work = child.work!
  const project = realModelSendProject(resources, task)
  const { latest, conversationId } = realModelConversation(resources, task)
  const route = realModelRouteBinding(resources, work.agent.model ?? latest.agent?.model ?? task.agent.model)
  const request = realModelWakeConfirmation({
    project: { id: project.id, name: project.name },
    conversationId,
    taskId: task.taskId,
    operation: 'retry_child',
    model: route.model,
    baseURL: route.baseURL,
    summary: route.summary,
    child: { id: child.id, attempt: child.attempt, role: work.role, goal: work.goal },
  })
  return {
    request,
    binding: canonicalJson({
      action: 'retry_child',
      conversationId,
      taskId: task.taskId,
      taskVersion: task.version,
      taskAttempt: task.attempt,
      latestTaskId: latest.taskId,
      latestTaskVersion: latest.version,
      child: {
        id: child.id,
        attempt: child.attempt,
        version: child.version,
        phase: child.phase,
        role: work.role,
        goal: work.goal,
        sessionId: work.agent.sessionId,
        model: work.agent.model ?? null,
      },
      routeState: route.routeState,
    }),
  }
}

const retryableChild = (task: GuardTask, action: RetryChildAction): GuardChild | null => {
  const child = task.children.find((row) => row.id === action.childId)
  if (!child?.work || child.version !== task.version) return null
  if (action.childAttempt !== undefined && action.childAttempt !== child.attempt) return null
  if (action.parentAttempt !== undefined && action.parentAttempt !== task.attempt) return null
  if (child.work.subagent || child.work.role === 'browser') return null
  if (!['requires_review', 'cancelled', 'paused'].includes(child.phase)) return null
  if (task.tools.some((tool) => !tool.result && (!tool.actorId || tool.actorId === child.id))) return null
  if (child.work.agent.mode !== 'real') return null
  return child
}
