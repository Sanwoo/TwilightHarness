/** Task controller lifecycle: pause, maintenance, wake scheduling, flight stepping and inbox delivery. */
import { type InboxReceipt, type InboxSend } from '@workspace/shared/sessions'
import { type TaskCommand, type TaskState, type TaskView, taskTerminal } from '@workspace/shared/tasks'
import { LocalOperationError } from '../../storage/local-error.ts'
import { actorActivations } from '../agent/actor-activations.ts'
import { advanceConversation } from './conversation-execution.ts'
import { receiveInbox } from '../../sessions/inbox-execution.ts'
import { isReadOnlyFakeSession, isReadOnlyFakeTask } from './legacy-fake.ts'
import { taskCommandReason, taskMaintenanceReason, type TaskCommandReasonContext, type TaskMaintenanceReasonContext } from './task-controller-reason.ts'
import { serialTaskControl, type TaskControllerContext } from './task-controller-runtime.ts'
import { pauseTaskState, stepFailurePauseState, stepInterruptionState } from './task-state-transitions.ts'

const reasonContext = (context: TaskControllerContext): TaskCommandReasonContext => ({
  resources: context.resources,
  flights: context.flights,
  isConnected: () => context.state.connected,
  deleted: context.deleted,
})

const maintenanceReasonContext = (context: TaskControllerContext): TaskMaintenanceReasonContext => ({
  ...reasonContext(context),
  deviceId: context.deviceId,
})

/** Keep only tasks whose original profile/device authority still matches this installation's session. */
const ownedTaskStates = (context: TaskControllerContext): TaskState[] => {
  const pending = new Set(
    context.resources.conversations
      .identities()
      .filter((row) => row.pending)
      .map((row) => row.rootTaskId),
  )
  return context.resources
    .taskSummaries()
    .filter((row) => row.owner === context.deviceId && (!taskTerminal(row.phase as TaskState['phase']) || pending.has(row.taskId)))
    .map((row) => context.resources.readTask(row.taskId))
    .filter((state) => !!state.control && state.owner_device_id === context.deviceId && !isReadOnlyFakeTask(context.resources, state.taskId, context.options.allowFakeModel))
}

const activeTaskStates = (context: TaskControllerContext): TaskState[] => ownedTaskStates(context).filter((state): boolean => !context.deleted(state.projectId))

/** Fail closed on connectivity loss while preserving known results and unresolved external intents. */
export const pauseTaskControl = async (context: TaskControllerContext, disconnect = true, projectId?: string): Promise<void> => {
  context.goals.disarm()
  if (disconnect) context.state.connected = false
  for (const [id, flight] of context.flights) if (!projectId || context.resources.readTask(id).projectId === projectId) flight.abort.abort()
  for (const identity of context.resources.conversations
    .identities()
    .filter((row) => row.pending && (!projectId || row.projectId === projectId) && !isReadOnlyFakeSession(context.resources, row, context.options.allowFakeModel))) {
    const conversation = context.resources.conversations.findById(identity.id)!
    await context.resources.conversations.update(conversation.id, (saved) => {
      const next = { ...saved, held: true }
      delete next.reviewWake
      return next
    })
  }
  for (const state of ownedTaskStates(context).filter((state): boolean => !projectId || state.projectId === projectId)) {
    if (!taskTerminal(state.phase) && state.phase !== 'paused') await context.resources.updateTask(state.taskId, pauseTaskState)
  }
}

/** Reject commands against the local committed boundary; text never becomes a tool or permission request. */
export const taskCommandReasonFor = (context: TaskControllerContext, state: TaskState, command: TaskCommand): string | null => taskCommandReason(reasonContext(context), state, command)

/** Admit context maintenance only for connected, owned, idle sessions without active work. */
export const taskMaintenanceReasonFor = (context: TaskControllerContext, task: TaskState, purpose?: 'workspace'): string | null =>
  taskMaintenanceReason(maintenanceReasonContext(context), task, purpose)

/** Run context maintenance as an owned flight with serial admission checks. */
export const maintenanceTaskControl = <T>(
  context: TaskControllerContext,
  task: TaskState,
  action: (task: TaskState, signal: AbortSignal, admit: () => Promise<void>) => Promise<T>,
  purpose?: 'workspace',
): Promise<T> => {
  const rejected = taskMaintenanceReasonFor(context, task, purpose)
  if (rejected) throw new LocalOperationError('会话需要空闲且没有待执行输入，才能进行上下文维护。')
  const abort = new AbortController()
  const turn = new AbortController()
  const signal = AbortSignal.any([abort.signal, turn.signal])
  const { promise: done, resolve: finish } = Promise.withResolvers<void>()
  context.flights.set(task.taskId, { abort, turn, turnIdle: false, done, maintenance: true })
  const admit = async (): Promise<void> => {
    signal.throwIfAborted()
    await context.options.verify()
    const current = context.resources.readTask(task.taskId)
    if (!context.state.connected || current.version !== task.version || current.attempt !== task.attempt || current.owner_device_id !== context.deviceId || context.deleted(current.projectId))
      throw new LocalOperationError('上下文维护的会话权限已改变。')
    signal.throwIfAborted()
  }
  return action(task, signal, admit).finally(() => {
    context.flights.delete(task.taskId)
    finish()
    wakeTaskControl(context)
  })
}

/** Reconcile durable claims and completion before admitting each independent root. */
export const advanceTaskConversations = async (context: TaskControllerContext): Promise<void> => {
  for (const root of activeTaskStates(context)) {
    await advanceConversation(context.resources, root, {
      isTurnIdle: (taskId) => !context.flights.has(taskId) || !!context.flights.get(taskId)?.turnIdle,
      verify: context.options.verify,
      wake: () => wakeTaskControl(context),
      allowFakeModel: context.options.allowFakeModel,
    })
  }
}

/** Reattach owned actors after connectivity recovery and return the committed projection. */
export const reconnectTaskControl = async (context: TaskControllerContext): Promise<TaskView> => {
  context.resources.assertScope(context.resources.scope)
  await pauseTaskControl(context)
  context.state.connected = true
  for (const identity of context.resources.conversations.identities()) {
    const task = context.resources.findTask(identity.rootTaskId)
    if (task?.agent && !isReadOnlyFakeTask(context.resources, task.taskId, context.options.allowFakeModel) && task.owner_device_id === context.deviceId && !context.deleted(task.projectId))
      actorActivations(context.resources.scope).attach(task)
  }
  return context.observe()
}

/** Verify the profile scope and reconcile all active conversations before refresh completes. */
export const refreshTaskControl = async (context: TaskControllerContext): Promise<void> => {
  await context.options.verify()
  await advanceTaskConversations(context)
}

/** Run the trusted local executor after reconciling committed commands and installation ownership. */
export const stepTaskFlight = async (context: TaskControllerContext, taskId: string): Promise<void> => {
  const { resources, flights, options } = context
  if (flights.has(taskId)) return flights.get(taskId)!.done
  if (!context.state.connected || !options.agentExecutor) throw new Error('Local executor unavailable or busy')
  const piTask = resources.readTask(taskId)
  if (isReadOnlyFakeTask(resources, taskId, context.options.allowFakeModel)) return
  if (context.deleted(piTask.projectId)) throw new Error('Shared project deleted')
  const abort = new AbortController()
  const turn = new AbortController()
  const { promise: done, resolve: finish } = Promise.withResolvers<void>()
  const flight = { abort, turn, turnIdle: false, done }
  flights.set(taskId, flight)
  let started = false
  try {
    /** Recheck local scope and committed task state before each model/tool action. */
    const admit = (): Promise<void> =>
      serialTaskControl(context, async (): Promise<void> => {
        await refreshTaskControl(context)
        const state = resources.readTask(taskId)
        if (
          !context.state.connected ||
          context.deleted(state.projectId) ||
          state.version !== piTask.version ||
          state.attempt !== piTask.attempt ||
          abort.signal.aborted ||
          state.owner_device_id !== context.deviceId
        )
          throw new Error('Pi action admission refused')
      })
    await admit()
    started = true
    await options.agentExecutor(piTask, abort.signal, admit, {
      signal: turn.signal,
      onIdle: (): void => {
        flight.turnIdle = true
        wakeTaskControl(context)
      },
    })
    if (context.state.connected)
      await serialTaskControl(context, async (): Promise<void> => {
        wakeTaskControl(context)
      })
  } catch (error: unknown) {
    if (!started)
      await serialTaskControl(context, async () => {
        await resources.updateTask(taskId, (saved) => stepFailurePauseState(saved, piTask))
      })
    if (started)
      await serialTaskControl(context, async (): Promise<void> => {
        await resources.updateTask(taskId, (state): TaskState => stepInterruptionState(state, piTask))
        if (context.state.connected) wakeTaskControl(context)
      })
    throw error
  } finally {
    flights.delete(taskId)
    finish()
    wakeTaskControl(context)
  }
}

/** Schedule wake-driven serial reconciliation and independent root flights. */
export const wakeTaskControl = (context: TaskControllerContext): void => {
  if (context.state.closed || !context.state.connected) return
  actorActivations(context.resources.scope).notify()
  if (context.state.scheduled) return
  context.state.scheduled = true
  setImmediate((): void => {
    context.state.scheduled = false
    void serialTaskControl(context, () => advanceTaskConversations(context))
      .then(async (): Promise<void> => {
        if (!context.state.connected) return
        context.driver?.request()
        const actors = actorActivations(context.resources.scope).taskIds()
        await Promise.allSettled(
          context.resources
            .taskSummaries()
            .filter(
              (row) =>
                !context.flights.has(row.taskId) &&
                !isReadOnlyFakeTask(context.resources, row.taskId, context.options.allowFakeModel) &&
                (row.phase === 'running' ||
                  (actors.has(row.taskId) &&
                    context.resources
                      .readTask(row.taskId)
                      .children.some((child) => ['ready', 'running'].includes(child.phase) && !['waiting_children', 'waiting_human'].includes(child.work?.agent.status ?? '')))),
            )
            .map((row) => stepTaskFlight(context, row.taskId)),
        )
      })
      .catch((): void => {})
  })
}

/** Shared persistence and wakeup; only internal Team admission uses its larger budget. */
export const sendInboxInput = (context: TaskControllerContext, sessionId: string, value: InboxSend, team: boolean): Promise<InboxReceipt> =>
  serialTaskControl(context, async (): Promise<InboxReceipt> => {
    await context.options.verify()
    const conversation = context.resources.conversations.findById(sessionId)
    if (conversation && isReadOnlyFakeSession(context.resources, { rootTaskId: conversation.rootTaskId, latestTaskId: conversation.latestTaskId }, context.options.allowFakeModel))
      throw new LocalOperationError('演示会话仅用于开发与测试，不能继续执行。')
    const result = await receiveInbox(context.resources, sessionId, value, {
      team,
      authorize: (task): void => {
        if (!context.state.connected || context.deleted(task.projectId) || task.owner_device_id !== context.deviceId || !task.agent) throw new Error('Session unavailable')
      },
      maintaining: (taskId) => !!context.flights.get(taskId)?.maintenance,
    })
    if (result.shouldWake) wakeTaskControl(context)
    return result.receipt
  })
