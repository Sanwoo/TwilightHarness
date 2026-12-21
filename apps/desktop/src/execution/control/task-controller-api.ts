/** Task controller public API: serialized command submission, creation, lifecycle and projection methods. */
import { type TaskCommand, type TaskReceipt, type TaskState, type TaskView, type CreatedTask, type PiCreate, isTaskCommandRetry, safeCommandText } from '@workspace/shared/tasks'
import { type CreateWorktree, type InboxReceipt, isConversationAction } from '@workspace/shared/sessions'
import { admitChatInput, readChatSubmission } from '../../sessions/chat-service.ts'
import { LocalOperationError } from '../../storage/local-error.ts'
import { actorActivations } from '../agent/actor-activations.ts'
import { subagentHost } from '../agent/subagent-host.ts'
import { isReadOnlyFakeSession } from './legacy-fake.ts'
import { userQuestions } from './user-questions.ts'
import { createTaskSubmission, type TaskCreateContext } from './task-controller-create.ts'
import { maintenanceTaskControl, pauseTaskControl, reconnectTaskControl, sendInboxInput, taskCommandReasonFor, taskMaintenanceReasonFor, wakeTaskControl } from './task-controller-lifecycle.ts'
import { receiveTaskCommand, type TaskReceiveContext } from './task-controller-receive.ts'
import { serialTaskControl, type TaskControllerContext } from './task-controller-runtime.ts'
import type { ConfirmedModelSelection, TaskController } from './task-controller-types.ts'

const receiveContextFor = (context: TaskControllerContext): TaskReceiveContext => ({
  resources: context.resources,
  flights: context.flights,
  goals: context.goals,
  verify: context.options.verify,
  maintenance: <T>(task: TaskState, action: (task: TaskState, signal: AbortSignal, admit: () => Promise<void>) => Promise<T>, purpose?: 'workspace'): Promise<T> =>
    maintenanceTaskControl(context, task, action, purpose),
  reason: (state, command): string | null => taskCommandReasonFor(context, state, command),
  maintenanceReason: (task, purpose): string | null => taskMaintenanceReasonFor(context, task, purpose),
})

const createContextFor = (context: TaskControllerContext): TaskCreateContext => ({
  resources: context.resources,
  deviceId: context.deviceId,
  allowFakeModel: context.options.allowFakeModel,
  wake: (): void => wakeTaskControl(context),
})

const assertTaskWritable = (context: TaskControllerContext, taskId: string): void => {
  if (context.options.allowFakeModel === true) return
  const conversation = context.resources.conversations.find(taskId)
  if (
    context.resources.findTask(taskId)?.agent?.mode === 'fake' ||
    (conversation && isReadOnlyFakeSession(context.resources, { rootTaskId: conversation.rootTaskId, latestTaskId: conversation.latestTaskId }, context.options.allowFakeModel))
  )
    throw new LocalOperationError('演示会话仅用于开发与测试，不能继续执行。')
}

const maintainTask = <T>(context: TaskControllerContext, taskId: string, action: (task: TaskState, signal: AbortSignal, admit: () => Promise<void>) => Promise<T>, purpose?: 'workspace'): Promise<T> =>
  serialTaskControl(context, async () => {
    await context.options.verify()
    assertTaskWritable(context, taskId)
    return { work: maintenanceTaskControl(context, context.resources.readTask(taskId), action, purpose) }
  }).then(({ work }) => work)

const viewTaskControl = (context: TaskControllerContext, taskId?: string): Promise<TaskView> =>
  serialTaskControl(context, async (): Promise<TaskView> => {
    await context.options.verify()
    return context.observe(taskId)
  })

const createSubmissionFor = (
  context: TaskControllerContext,
  projectId: string,
  agent: PiCreate,
  forkId?: string,
  worktree?: CreateWorktree,
  sessionId?: string,
  prepared?: ConfirmedModelSelection,
): Promise<CreatedTask> =>
  serialTaskControl(context, async (): Promise<CreatedTask> => {
    await context.options.verify()
    return createTaskSubmission(createContextFor(context), projectId, agent, forkId, worktree, sessionId, prepared)
  })

const submitTaskCommand = (context: TaskControllerContext, command: TaskCommand, retain: boolean): Promise<TaskReceipt> =>
  serialTaskControl(context, async (): Promise<TaskReceipt> => {
    await context.options.verify()
    assertTaskWritable(context, command.task_id)
    if (command.action.kind === 'submit_turn' && context.flights.get(command.task_id)?.maintenance) throw new LocalOperationError('模型维护中，请稍后重试；输入已保留。')
    const text = 'text' in command.action ? command.action.text : ''
    if (!safeCommandText(text)) throw new Error('Sensitive command input')
    const conversation = isConversationAction(command.action) || command.action.kind === 'submit_form' ? context.resources.conversations.find(command.task_id) : undefined
    const previous = conversation?.receipts.find((row) => row.command.command_id === command.command_id)
    if (previous) {
      if (!isTaskCommandRetry(previous.command, command)) throw new Error('Command id reused')
      if (!retain) await context.resources.conversations.forget(command.command_id, previous.result.status === 'rejected')
      return previous
    }
    if (command.action.kind === 'submit_turn' && command.action.chatInputId) {
      const task = context.resources.readTask(command.task_id)
      const chat = readChatSubmission(context.resources, task.projectId, command.action.chatInputId, conversation?.id, command.action.text)
      admitChatInput(context.resources, chat, task.agent?.mode, task.agent?.model)
    }
    const pending = await context.resources.conversations.remember(command)
    const accepted = context.resources.conversations.find(pending.task_id)?.receipts.find((row) => row.command.command_id === pending.command_id)
    await receiveTaskCommand(receiveContextFor(context), pending)
    const state = context.resources.readTask(pending.task_id)
    const receipt =
      context.resources.conversations.find(state.taskId)?.receipts.find((row) => row.command.command_id === pending.command_id) ??
      state.control!.receipts.find((row) => row.command.command_id === pending.command_id)
    if (!receipt) throw new Error('Missing durable task receipt')
    // Delivery-only acknowledgement keeps the acceptance revision; a fresh acceptance may wake execution.
    if (receipt.result.status === 'applied' && !accepted && (!receipt.result.messageId || !conversation?.turns.some((input) => input.id === receipt.result.messageId))) wakeTaskControl(context)
    if (!retain) await context.resources.conversations.forget(pending.command_id, receipt.result.status === 'rejected')
    return receipt
  })

const confirmSubmissionFor = (context: TaskControllerContext, commandId: string, rejected: boolean): Promise<null> =>
  serialTaskControl(context, async (): Promise<null> => {
    await context.resources.conversations.forget(commandId, rejected)
    return null
  })

const cancelQuestions = async (context: TaskControllerContext): Promise<void> => {
  const questions = userQuestions(context.resources)
  const identities = context.resources.conversations.identities()
  const hasReadOnlyFake = context.options.allowFakeModel !== true && identities.some((identity) => isReadOnlyFakeSession(context.resources, identity, context.options.allowFakeModel))
  if (!hasReadOnlyFake) {
    await questions.cancel()
    return
  }
  for (const identity of identities) {
    if (isReadOnlyFakeSession(context.resources, identity, context.options.allowFakeModel)) continue
    await questions.cancel(identity.id)
  }
}

const disconnectTaskControl = (context: TaskControllerContext, mode: 'pause' | 'recover'): Promise<void> => {
  context.state.connected = false
  context.goals.disarm()
  for (const flight of context.flights.values()) flight.abort.abort()
  return serialTaskControl(context, async (): Promise<void> => {
    // Recovery reconciles frozen files after Runtime stops; it cannot persist a pause first.
    if (mode === 'recover') return
    await cancelQuestions(context)
    await pauseTaskControl(context)
  })
}

const closeTaskControl = (context: TaskControllerContext): Promise<void> => {
  if (context.state.closed) return Promise.resolve()
  if (context.state.closing) return context.state.closing
  context.state.connected = false
  context.goals.disarm()
  for (const flight of context.flights.values()) flight.abort.abort()
  context.state.closing = (async (): Promise<void> => {
    await context.driver?.close()
    context.goals.notify = (): void => {}
    await cancelQuestions(context)
    await serialTaskControl(context, () => pauseTaskControl(context))
    await Promise.allSettled([...context.flights.values()].map((flight) => flight.done))
    await actorActivations(context.resources.scope).dispose()
    await context.queue.drain()
    actorActivations(context.resources.scope).detach()
    context.state.closed = true
  })().finally((): void => {
    context.state.closing = undefined
  })
  return context.state.closing
}

/** Build the public task controller API bound to one explicit controller context. */
export const createTaskControllerApi = (context: TaskControllerContext): TaskController => ({
  maintain: <T>(taskId: string, action: (task: TaskState, signal: AbortSignal, admit: () => Promise<void>) => Promise<T>, purpose?: 'workspace'): Promise<T> =>
    maintainTask(context, taskId, action, purpose),
  subagents: subagentHost(context.resources),
  wake: (): void => wakeTaskControl(context),
  send: (sessionId, value): Promise<InboxReceipt> => sendInboxInput(context, sessionId, value, false),
  sendTeam: (sessionId, value): Promise<InboxReceipt> => sendInboxInput(context, sessionId, value, true),
  confirmed: (): boolean => !context.state.closed && context.state.connected,
  view: (taskId?: string): Promise<TaskView> => viewTaskControl(context, taskId),
  create: (projectId, agent, forkId, worktree, sessionId, prepared): Promise<CreatedTask> => createSubmissionFor(context, projectId, agent, forkId, worktree, sessionId, prepared),
  submit: (command, retain = false): Promise<TaskReceipt> => submitTaskCommand(context, command, retain),
  confirmSubmission: (commandId, rejected): Promise<null> => confirmSubmissionFor(context, commandId, rejected),
  reconnect: (): Promise<TaskView> => serialTaskControl(context, () => reconnectTaskControl(context)),
  disconnect: (mode = 'pause'): Promise<void> => disconnectTaskControl(context, mode),
  close: (): Promise<void> => closeTaskControl(context),
})
