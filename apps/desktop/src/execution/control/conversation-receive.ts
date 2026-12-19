/** Conversation command receipting: staged input validation, action mutation and durable acknowledgement. */
import { chatInputContent, isConversationAction, type ConversationAction, type InboxSend } from '@workspace/shared/sessions'
import { type GoalActivation, type TaskAck, type TaskCommand, type TaskState, isCompactCommand, isTaskCommandRetry, parsePlanCommand, selectPlanMode } from '@workspace/shared/tasks'
import { GoalError, goalHost } from '../../automation/goals/goal-host.ts'
import { readChatSubmission, type ChatSubmission } from '../../sessions/chat-service.ts'
import type { ConversationState } from '../../sessions/conversation-store.ts'
import { appendInbox, prepareInboxSend } from '../../sessions/inbox-execution.ts'
import type { ConversationExecutionResources } from './conversation-execution.ts'

interface ConversationSubmission {
  staged?: ChatSubmission | undefined
  compact: boolean
  plan?: ReturnType<typeof parsePlanCommand> | undefined
  attachments: boolean
}

interface ConversationActionOutcome {
  reason?: string | undefined
  messageId?: string | undefined
  activation?: GoalActivation | undefined
}

const parseConversationSubmission = (resources: ConversationExecutionResources, task: TaskState, action: ConversationAction, conversation: ConversationState): ConversationSubmission => {
  const staged = action.kind === 'submit_turn' && action.chatInputId ? readChatSubmission(resources, task.projectId, action.chatInputId, conversation.id, action.text) : undefined
  const compact = action.kind === 'submit_turn' && isCompactCommand(action.text)
  const plan = action.kind === 'submit_turn' ? parsePlanCommand(staged?.document.parts ?? action.text) : undefined
  const attachments = !!staged && (staged.document.attachments.length > 0 || staged.document.parts.some((part) => part.kind !== 'text'))
  return { staged, compact, plan, attachments }
}

const prepareConversationInbox = (
  resources: ConversationExecutionResources,
  task: TaskState,
  command: TaskCommand,
  action: ConversationAction,
  parsed: ConversationSubmission,
): InboxSend | undefined => {
  if (!(action.kind === 'submit_turn' && !parsed.compact && (!parsed.plan || (parsed.plan.active && (parsed.plan.message || parsed.attachments))))) return undefined
  const { staged, plan } = parsed
  return prepareInboxSend(
    resources,
    task,
    {
      id: action.chatInputId ?? command.command_id,
      requestId: action.chatInputId ?? command.command_id,
      source: { kind: 'user' },
      content: staged ? chatInputContent(staged.document) : [{ kind: 'text', text: action.text }],
      target: plan || action.mode === 'steer' ? 'next-step' : 'next-turn',
      wakeup: true,
      ...(action.chatInputId ? { chatInputId: action.chatInputId } : {}),
    },
    staged,
  )
}

const isAgentRunning = (agent: TaskState['agent']): boolean => !!agent?.execution && !agent.execution.outcome && agent.execution.status !== 'idle'

const applyManageGoal = (state: ConversationState, latest: TaskState, action: Extract<ConversationAction, { kind: 'manage_goal' }>, goals: ReturnType<typeof goalHost>): ConversationActionOutcome => {
  try {
    const activation = goals.activationAfter(state, action.change)
    state.goal = goals.apply(state, action.change)
    if (action.change.operation === 'resume') Object.assign(state, goals.resumeState(state, latest))
    return { activation }
  } catch (error: unknown) {
    if (!(error instanceof GoalError)) throw error
    return { reason: error.message }
  }
}

const applySubmitTurn = (
  resources: ConversationExecutionResources,
  state: ConversationState,
  latest: TaskState,
  action: Extract<ConversationAction, { kind: 'submit_turn' }>,
  input: InboxSend | undefined,
  parsed: ConversationSubmission,
): ConversationActionOutcome => {
  let messageId: string | undefined
  let reason: string | undefined
  if (!latest.agent) reason = 'local_review_required'
  else if (action.project_version !== resources.revision()) reason = 'project_version_changed'
  else if (parsed.compact && parsed.attachments) reason = 'compact_attachments'
  else if (parsed.plan && !parsed.plan.active && parsed.attachments) reason = 'plan_off_attachments'
  else {
    if (input) messageId = appendInbox(state, latest, input, action.project_version).message.id
    if (parsed.plan) state.plan = selectPlanMode(state.plan, parsed.plan.active, isAgentRunning(latest.agent))
  }
  return { reason, messageId }
}

const applySetPlanMode = (state: ConversationState, latest: TaskState, action: Extract<ConversationAction, { kind: 'set_plan_mode' }>): void => {
  state.plan = selectPlanMode(state.plan, action.active, isAgentRunning(latest.agent))
}

const applyTurnQueueAction = (state: ConversationState, latest: TaskState, action: Extract<ConversationAction, { kind: 'edit_turn' | 'withdraw_turn' | 'steer_turn' }>): ConversationActionOutcome => {
  const turn = state.turns.find((row) => row.id === action.turn_id)
  let reason: string | undefined
  if (!turn || turn.revision !== action.turn_revision) reason = 'queue_revision_changed'
  else if (turn.status !== 'waiting') reason = 'already_claimed'
  else if (turn.source.kind !== 'user') reason = 'source_owned_input'
  else if (action.kind === 'steer_turn' && (turn.target !== 'next-turn' || latest.phase !== 'running' || state.held)) reason = 'steer_unavailable'
  else {
    turn.revision++
    if (action.kind === 'edit_turn') {
      turn.text = action.text
      turn.content = [{ kind: 'text', text: action.text }]
      delete turn.chatInputId
    } else if (action.kind === 'steer_turn') {
      turn.target = 'next-step'
      turn.queueOrder = state.revision + 1
      turn.wakeup = true
    } else {
      turn.status = 'withdrawn'
      turn.notice = '已撤回，未执行。'
    }
  }
  return { reason }
}

const applyResumeQueue = (
  state: ConversationState,
  latest: TaskState,
  action: Extract<ConversationAction, { kind: 'resume_queue' }>,
  resources: ConversationExecutionResources,
): ConversationActionOutcome => {
  if (action.project_version !== resources.revision()) return { reason: 'project_version_changed' }
  if (!['completed', 'cancelled'].includes(latest.phase)) return { reason: 'finish_or_review_current_task_first' }
  if (!state.turns.some((turn) => turn.status === 'waiting' && turn.wakeup)) return { reason: 'no_pending_inputs' }
  state.held = false
  if (latest.phase === 'cancelled') state.reviewWake = { taskId: latest.taskId, version: latest.version, attempt: latest.attempt }
  return {}
}

const applyConversationAction = (
  context: {
    resources: ConversationExecutionResources
    goals: ReturnType<typeof goalHost>
    action: ConversationAction
    input: InboxSend | undefined
    parsed: ConversationSubmission
    rejection: () => string | null
  },
  state: ConversationState,
): ConversationActionOutcome => {
  const latest = context.resources.readTask(state.latestTaskId)
  const denied = context.rejection()
  if (denied) return { reason: denied }
  const action = context.action
  if (action.kind === 'manage_goal') return applyManageGoal(state, latest, action, context.goals)
  if (action.kind === 'submit_turn') return applySubmitTurn(context.resources, state, latest, action, context.input, context.parsed)
  if (action.kind === 'set_plan_mode') {
    applySetPlanMode(state, latest, action)
    return {}
  }
  if (action.kind === 'edit_turn' || action.kind === 'withdraw_turn' || action.kind === 'steer_turn') return applyTurnQueueAction(state, latest, action)
  if (action.kind === 'resume_queue') return applyResumeQueue(state, latest, action, context.resources)
  return {}
}

const buildConversationAck = (command: TaskCommand, task: TaskState, state: ConversationState, reason: string | undefined, messageId: string | undefined): TaskAck => ({
  command_id: command.command_id,
  ...(command.delivery ? { delivery: command.delivery } : {}),
  ...(messageId ? { messageId } : {}),
  status: reason ? 'rejected' : 'applied',
  reason: reason ?? null,
  applied_at: Date.now(),
  revision: state.revision + 1,
  phase: task.phase,
})

const applyConversationUpdate = (
  context: {
    resources: ConversationExecutionResources
    goals: ReturnType<typeof goalHost>
    command: TaskCommand
    task: TaskState
    action: ConversationAction
    input: InboxSend | undefined
    parsed: ConversationSubmission
    rejection: () => string | null
  },
  state: ConversationState,
): { state: ConversationState; activation?: GoalActivation } => {
  const duplicate = state.receipts.find((row) => row.command.command_id === context.command.command_id)
  if (duplicate) {
    if (!isTaskCommandRetry(duplicate.command, context.command)) throw new Error('Command id reused')
    return { state }
  }
  const outcome = applyConversationAction(context, state)
  const result = buildConversationAck(context.command, context.task, state, outcome.reason, outcome.messageId)
  return {
    state: { ...state, receipts: [...state.receipts, { command: context.command, result }] },
    ...(outcome.activation ? { activation: outcome.activation } : {}),
  }
}

/** Commit a user intent and its receipt together; edit/withdraw checks run in the same queue as claims. */
export const receiveConversation = async (resources: ConversationExecutionResources, task: TaskState, command: TaskCommand, rejection: () => string | null): Promise<TaskAck> => {
  const conversation = await resources.conversations.ensure(task)
  const previous = conversation.receipts.find((row) => row.command.command_id === command.command_id)
  if (previous) {
    if (!isTaskCommandRetry(previous.command, command)) throw new Error('Command id reused')
    return previous.result
  }
  const action = command.action
  if (!isConversationAction(action)) throw new Error('Not a conversation command')
  const parsed = parseConversationSubmission(resources, task, action, conversation)
  const input = prepareConversationInbox(resources, task, command, action, parsed)
  const goals = goalHost(resources.conversations)
  const epoch = goals.runtime(conversation.id).epoch
  let activation: GoalActivation = 'disarmed'
  const saved = await resources.conversations.update(conversation.id, (state): ConversationState => {
    const outcome = applyConversationUpdate({ resources, goals, command, task, action, input, parsed, rejection }, state)
    if (outcome.activation) activation = outcome.activation
    return outcome.state
  })
  const receipt = saved.receipts.find((row) => row.command.command_id === command.command_id)!.result
  if (receipt.status === 'applied' && action.kind === 'manage_goal') goals.committed(saved, activation, epoch)
  goals.compete(saved)
  return receipt
}
