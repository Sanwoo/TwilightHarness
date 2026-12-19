/** Task control receipt admission: form answers, conversation commands and serialized task transitions. */
import { type BlobRef, type TaskAck, type TaskCommand, type TaskState, isCompactCommand } from '@workspace/shared/tasks'
import { isConversationAction } from '@workspace/shared/sessions'
import { canonicalJson } from '@workspace/shared/common'
import { goalHost } from '../../automation/goals/goal-host.ts'
import { compactTaskContext } from '../agent/context-maintenance.ts'
import { receiveSubagentContinuation } from '../agent/managed-subagent-continuation.ts'
import { hasUnknownPiEffects } from '../agent/pi-recovery.ts'
import { actorActivations } from '../agent/actor-activations.ts'
import { receiveConversation } from './conversation-execution.ts'
import { applyTaskCommand } from './task-transition.ts'
import { userQuestions } from './user-questions.ts'
import type { TaskControllerResources, TaskFlight } from './task-controller-types.ts'

type ChildState = TaskState['children'][number]

/** Explicit dependencies for task command receipting and its post-commit effects. */
export interface TaskReceiveContext {
  resources: TaskControllerResources
  flights: Map<string, TaskFlight>
  goals: ReturnType<typeof goalHost>
  verify: () => Promise<void>
  maintenance: <T>(task: TaskState, action: (task: TaskState, signal: AbortSignal, admit: () => Promise<void>) => Promise<T>, purpose?: 'workspace') => Promise<T>
  reason: (state: TaskState, command: TaskCommand) => string | null
  maintenanceReason: (task: TaskState, purpose?: 'workspace') => string | null
}

const reconcileGoalReceipt = async (context: TaskReceiveContext, state: TaskState, command: TaskCommand, receipt: TaskAck): Promise<void> => {
  if (receipt.status === 'applied' && command.action.kind === 'manage_goal' && command.action.change.operation === 'pause') {
    const latest = context.resources.conversations.find(state.taskId)!.latestTaskId
    context.flights.get(latest)?.turn.abort({ kind: 'user' })
  }
  if (receipt.status === 'applied' && command.action.kind === 'manage_goal' && command.action.change.operation === 'resume') {
    const session = context.resources.conversations.find(state.taskId)!
    const latest = context.resources.readTask(session.latestTaskId)
    // A restored claim may have allocated its Task without ever opening a Turn. Retire only that old seed.
    if (
      latest.phase === 'paused' &&
      !latest.agent?.execution &&
      !context.flights.has(latest.taskId) &&
      session.turns.some((row) => row.taskId === latest.taskId && row.source.kind === 'goal' && !row.goalAdmission)
    ) {
      const retired = await context.resources.updateTask(latest.taskId, (saved) => ({ ...saved, phase: 'cancelled' }))
      await context.resources.conversations.update(session.id, (saved) => context.goals.resumeState(saved, retired))
    }
  }
}

const receiveConversationCommand = async (context: TaskReceiveContext, state: TaskState, command: TaskCommand): Promise<void> => {
  const compact = command.action.kind === 'submit_turn' && isCompactCommand(command.action.text)
  const receipt = await receiveConversation(context.resources, state, command, (): string | null => {
    const current = context.resources.readTask(state.taskId)
    return context.reason(current, command) ?? (compact ? context.maintenanceReason(current) : null)
  })
  await reconcileGoalReceipt(context, state, command, receipt)
  if (compact && receipt.status === 'applied') {
    const compactScope = { ...context.resources.scope }
    void context
      .maintenance(context.resources.readTask(state.taskId), (task, signal, admit) =>
        compactTaskContext(context.resources, task, signal, admit, undefined, undefined, () => context.resources.assertScope(compactScope)),
      )
      .catch((): void => {})
  }
}

const reserveTaskCapacity = (
  context: TaskReceiveContext,
  cold: boolean,
  child: ChildState | undefined,
  reserve: (id: string, parentId: string, attempt: number, capacity: number) => boolean,
): string | null => {
  const reserved = cold && reserve(child!.id, child!.work!.parentId, child!.attempt, context.resources.executionSettings().settings.maxActiveSubagents)
  if (!cold) return null
  if (child!.work!.depth > context.resources.executionSettings().settings.maxDepth) return 'depth_limit_reached'
  return reserved ? null : 'activation_limit_reached'
}

const continueChildMessage = (
  context: TaskReceiveContext,
  state: TaskState,
  command: TaskCommand,
  action: TaskCommand['action'],
  accepted: { content: BlobRef } | undefined,
  capacityRejection: string | null,
): BlobRef | null =>
  context.reason(state, command) === null && !capacityRejection && action.kind === 'continue_child'
    ? (accepted?.content ?? context.resources.writeArtifact({ ...context.resources.scope, projectId: state.projectId }, Buffer.from(action.text)))
    : null

const cancelStopFlights = (context: TaskReceiveContext, rootTaskId: string, saved: TaskState): void => {
  const session = context.resources.conversations.find(saved.taskId)
  const goalTaskId = session && context.goals.stop(session)
  if (goalTaskId) context.flights.get(goalTaskId)?.turn.abort({ kind: 'user' })
  if (!saved.agent?.execution?.outcome || context.flights.get(rootTaskId)?.maintenance) context.flights.get(rootTaskId)?.turn.abort({ kind: 'user' })
}

const applyRejectedFreeTaskEffects = (context: TaskReceiveContext, rootTaskId: string, saved: TaskState, action: TaskCommand['action'], actors: ReturnType<typeof actorActivations>): boolean => {
  if (action.kind === 'stop') cancelStopFlights(context, rootTaskId, saved)
  const childInterrupted = action.kind === 'cancel_child' && !!saved.children.find((child) => child.id === action.childId)?.work?.subagent
  if (!childInterrupted && (action.kind === 'cancel_child' || action.kind === 'retry_child')) actors.cancel(saved, action.childId)
  return childInterrupted
}

const applyAdmittedTaskCommand = (
  context: TaskReceiveContext,
  state: TaskState,
  saved: TaskState,
  command: TaskCommand,
  action: TaskCommand['action'],
  message: BlobRef | null,
  actors: ReturnType<typeof actorActivations>,
  capacityRejection: string | null,
): TaskState => {
  const rejected = capacityRejection ?? context.reason(saved, command)
  const childInterrupted = !rejected && applyRejectedFreeTaskEffects(context, state.taskId, saved, action, actors)
  return applyTaskCommand(!rejected && childInterrupted && action.kind === 'cancel_child' ? actors.interrupt(saved, action.childId) : saved, command, {
    rejected,
    message,
    unknownEffects: !rejected && action.kind === 'stop' && hasUnknownPiEffects(saved, saved.taskId),
    settling: !!context.flights.get(state.taskId) && !context.flights.get(state.taskId)!.turnIdle,
    childInterrupted,
    now: Date.now(),
  })
}

const admitTaskCommand = async (
  context: TaskReceiveContext,
  state: TaskState,
  command: TaskCommand,
  action: TaskCommand['action'],
  accepted: { content: BlobRef } | undefined,
  child: ChildState | undefined,
  cold: boolean,
  actors: ReturnType<typeof actorActivations>,
): Promise<TaskState> =>
  actors.admit(state, async (reserve) => {
    const capacityRejection = reserveTaskCapacity(context, cold, child, reserve)
    const message = continueChildMessage(context, state, command, action, accepted, capacityRejection)
    const saved = await context.resources.updateTask(state.taskId, (current): TaskState => applyAdmittedTaskCommand(context, state, current, command, action, message, actors, capacityRejection))
    return {
      state: saved,
      accepted: saved.control!.receipts.at(-1)?.result.status === 'applied' && action.kind === 'continue_child' ? [action.childId] : [],
    }
  })

const applyTaskReceiptEffects = async (context: TaskReceiveContext, state: TaskState, command: TaskCommand, action: TaskCommand['action'], saved: TaskState): Promise<void> => {
  const sessionId = context.resources.conversations.find(state.taskId)?.id
  if (saved.control!.receipts.at(-1)?.result.status === 'applied' && action.kind === 'stop' && sessionId) await userQuestions(context.resources).cancel(sessionId)
  if (command.action.kind === 'continue' && context.resources.readTask(state.taskId).control!.receipts.at(-1)?.result.status === 'applied') {
    const conversation = context.resources.conversations.find(state.taskId)
    if (conversation) await context.resources.conversations.update(conversation.id, (saved) => ({ ...saved, held: false }))
  }
}

const receiveStandardTaskCommand = async (context: TaskReceiveContext, state: TaskState, command: TaskCommand): Promise<void> => {
  const previous = state.control!.receipts.find((row) => row.command.command_id === command.command_id)
  if (previous) {
    if (canonicalJson(previous.command) !== canonicalJson(command)) throw new Error('Command id reused')
    return
  }
  await context.verify()
  const action = command.action
  if (action.kind === 'continue_child' && state.children.find((row) => row.id === action.childId)?.work?.subagent) {
    await receiveSubagentContinuation(context.resources, {
      task: state,
      action,
      reason: (saved) => context.reason(saved, command),
      apply: (saved, decision) =>
        applyTaskCommand(saved, command, {
          ...decision,
          unknownEffects: false,
          settling: !!context.flights.get(state.taskId) && !context.flights.get(state.taskId)!.turnIdle,
          childInterrupted: false,
          now: Date.now(),
        }),
    })
    return
  }
  const accepted = action.kind === 'continue_child' ? state.children.find((row) => row.id === action.childId)?.work?.inputs?.find((row) => row.requestId === action.requestId) : undefined
  const actors = actorActivations(context.resources.scope)
  const child = action.kind === 'continue_child' ? state.children.find((row) => row.id === action.childId) : undefined
  const cold = !!child?.work && !accepted && context.reason(state, command) === null && !actors.has(state, child.id)
  const saved = await admitTaskCommand(context, state, command, action, accepted, child, cold, actors)
  await applyTaskReceiptEffects(context, state, command, action, saved)
}

/** Replay accepted identities before live admission checks; only a newly committed input can wake execution. */
export const receiveTaskCommand = async (context: TaskReceiveContext, command: TaskCommand): Promise<void> => {
  const state = context.resources.readTask(command.task_id)
  if (command.action.kind === 'submit_form') {
    await context.verify()
    await userQuestions(context.resources).answer(state, command, () => context.reason(context.resources.readTask(state.taskId), command))
    return
  }
  if (isConversationAction(command.action)) {
    await receiveConversationCommand(context, state, command)
    return
  }
  await receiveStandardTaskCommand(context, state, command)
}
