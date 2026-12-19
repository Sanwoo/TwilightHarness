/**
 * Module: execution/control/real-model-guard/queue
 * Responsibility: continue, resume_queue and steer_turn inspect/binding policy.
 * Boundary: read-only inspection of current main state.
 */
import { realModelWakeConfirmation } from '../../../kernel/policy/index.ts'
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

type ContinueAction = Extract<TaskCommandAction, { kind: 'continue' }>
type ResumeQueueAction = Extract<TaskCommandAction, { kind: 'resume_queue' }>
type SteerTurnAction = Extract<TaskCommandAction, { kind: 'steer_turn' }>
type GuardTask = NonNullable<ReturnType<RealModelCommandGuardResources['findTask']>>
type GuardConversation = NonNullable<ReturnType<RealModelCommandGuardResources['conversations']['find']>>
type GuardTurn = GuardConversation['turns'][number]

/** Inspect a paused-task continue command and bind pending inputs and waiting turns. */
export const inspectRealModelContinue = (resources: RealModelCommandGuardResources, input: SendTaskCommandInput, action: ContinueAction): RealModelTurnBinding | null => {
  resources.assertScope(input)
  const task = resources.findTask(input.command.task_id)
  if (!task?.agent) return null
  if (task.phase !== 'paused' && task.phase !== 'ready') return null
  const { conversation, root, latest, conversationId } = realModelConversation(resources, task)
  if ((root?.agent?.mode ?? task.agent.mode) !== 'real') return null
  const project = realModelSendProject(resources, task)
  const route = realModelRouteBinding(resources, latest.agent?.model ?? task.agent.model)
  const waiting = (conversation?.turns ?? []).filter((turn) => turn.status === 'waiting' && turn.wakeup)
  const turns = waiting.map((turn) => ({ id: turn.id, source: turn.source.kind, target: turn.target, text: turn.text }))
  const request = realModelWakeConfirmation({
    project: { id: project.id, name: project.name },
    conversationId,
    taskId: task.taskId,
    operation: 'continue',
    model: route.model,
    baseURL: route.baseURL,
    summary: route.summary,
    ...(turns.length ? { turns } : {}),
    ...(task.agent.pendingInputs.length ? { pendingInputs: task.agent.pendingInputs.length } : {}),
  })
  return {
    request,
    binding: canonicalJson({
      action: 'continue',
      projectVersion: action.project_version,
      conversationId,
      taskId: task.taskId,
      taskVersion: task.version,
      taskRevision: task.revision,
      taskAttempt: task.attempt,
      taskPhase: task.phase,
      latestTaskId: latest.taskId,
      latestTaskVersion: latest.version,
      latestTaskAttempt: latest.attempt,
      latestPhase: latest.phase,
      pendingInputs: task.agent.pendingInputs,
      queue: waiting,
      routeState: route.routeState,
    }),
  }
}

/** Inspect a completed/cancelled task resume_queue command and bind queued wake turns. */
export const inspectRealModelResumeQueue = (resources: RealModelCommandGuardResources, input: SendTaskCommandInput, action: ResumeQueueAction): RealModelTurnBinding | null => {
  resources.assertScope(input)
  const task = resources.findTask(input.command.task_id)
  if (!task?.agent) return null
  const conversation = resources.conversations.find(task.taskId)
  if (!conversation) return null
  const root = resources.findTask(conversation.rootTaskId) ?? task
  const latest = resources.findTask(conversation.latestTaskId) ?? task
  if ((root.agent?.mode ?? latest.agent?.mode ?? task.agent.mode) !== 'real') return null
  if (!['completed', 'cancelled'].includes(latest.phase)) return null
  const waiting = conversation.turns.filter((turn) => turn.status === 'waiting' && turn.wakeup)
  if (!waiting.length) return null
  const project = realModelSendProject(resources, task)
  const route = realModelRouteBinding(resources, latest.agent?.model ?? task.agent.model)
  const turns = waiting.map((turn) => ({ id: turn.id, source: turn.source.kind, target: turn.target, text: turn.text }))
  const request = realModelWakeConfirmation({
    project: { id: project.id, name: project.name },
    conversationId: conversation.id,
    taskId: latest.taskId,
    operation: 'resume_queue',
    model: route.model,
    baseURL: route.baseURL,
    summary: route.summary,
    turns,
  })
  return {
    request,
    binding: canonicalJson({
      action: 'resume_queue',
      projectVersion: action.project_version,
      conversationId: conversation.id,
      conversationRevision: conversation.revision,
      taskId: task.taskId,
      latestTaskId: latest.taskId,
      latestTaskVersion: latest.version,
      latestTaskAttempt: latest.attempt,
      latestPhase: latest.phase,
      queue: waiting,
      routeState: route.routeState,
    }),
  }
}

/** Inspect a running-turn steer command and bind the waiting turn revision and route. */
export const inspectRealModelSteer = (resources: RealModelCommandGuardResources, input: SendTaskCommandInput, action: SteerTurnAction): RealModelTurnBinding | null => {
  resources.assertScope(input)
  const task = resources.findTask(input.command.task_id)
  if (!task?.agent) return null
  const conversation = resources.conversations.find(task.taskId)
  if (!conversation) return null
  const turn = findSteerTurn(conversation, action)
  if (!turn) return null
  const latest = steerTargetAllowed(resources, task, conversation)
  if (!latest) return null
  const project = realModelSendProject(resources, task)
  const route = realModelRouteBinding(resources, latest.agent?.model ?? task.agent.model)
  const request = realModelWakeConfirmation({
    project: { id: project.id, name: project.name },
    conversationId: conversation.id,
    taskId: latest.taskId,
    operation: 'steer_turn',
    model: route.model,
    baseURL: route.baseURL,
    summary: route.summary,
    turn: { id: turn.id, revision: turn.revision, text: turn.text },
  })
  return {
    request,
    binding: canonicalJson({
      action: 'steer_turn',
      conversationId: conversation.id,
      conversationRevision: conversation.revision,
      taskId: task.taskId,
      latestTaskId: latest.taskId,
      latestTaskVersion: latest.version,
      latestTaskAttempt: latest.attempt,
      latestPhase: latest.phase,
      turn,
      routeState: route.routeState,
    }),
  }
}

const findSteerTurn = (conversation: GuardConversation, action: SteerTurnAction): GuardTurn | null => {
  const turn = conversation.turns.find((row) => row.id === action.turn_id)
  if (!turn || turn.revision !== action.turn_revision || turn.status !== 'waiting' || turn.source.kind !== 'user' || turn.target !== 'next-turn') return null
  return turn
}

const steerTargetAllowed = (resources: RealModelCommandGuardResources, task: GuardTask, conversation: GuardConversation): GuardTask | null => {
  const root = resources.findTask(conversation.rootTaskId) ?? task
  const latest = resources.findTask(conversation.latestTaskId) ?? task
  if ((root.agent?.mode ?? latest.agent?.mode ?? task.agent?.mode) !== 'real') return null
  if (latest.phase !== 'running' || conversation.held) return null
  return latest
}
