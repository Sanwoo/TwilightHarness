import type { ConversationTurn, ConversationView, TaskAck, TaskCommand, TaskState } from '@workspace/shared'
import { isCompactCommand, isTaskCommandRetry, parsePlanCommand, selectPlanMode, taskTerminal } from '@workspace/shared/tasks'
import { chatInputContent, isConversationAction } from '@workspace/shared/sessions'
import { randomUUID } from 'node:crypto'
import type { ProfileResources } from '../../app/profile-resources.ts'
import { GoalError, goalHost } from '../../automation/goals/goal-host.ts'
import { readChatSubmission } from '../../sessions/chat-service.ts'
import type { ConversationState } from '../../sessions/conversation-store.ts'
import { readHistoryPin } from '../../sessions/history-pin.ts'
import { appendInbox, prepareInboxSend } from '../../sessions/inbox-execution.ts'
import { ModelUnavailableError } from '../../storage/local-error.ts'
import { captureInputs } from '../agent/input-dependencies.ts'
import { piLimits } from '../agent/pi-policy.ts'
import { committedPiTranscript, pendingPiCalls, restorePiTranscript } from '../agent/pi-recovery.ts'
import { verifyPiInputs } from '../agent/pi-verifier.ts'

/** A fresh input or explicit queue resume authorizes the next Turn after this terminal attempt. */
export const hasReviewWake = (state: ConversationState, task: TaskState): boolean =>
  ['requires_review', 'cancelled'].includes(task.phase) && state.reviewWake?.taskId === task.taskId && state.reviewWake.version === task.version && state.reviewWake.attempt === task.attempt

/** Project bounded Session Inbox facts; acceptance never stands in for model execution. */
export const conversationView = (state: ConversationState, goals?: ReturnType<typeof goalHost>): ConversationView => ({
  id: state.id,
  rootTaskId: state.rootTaskId,
  firstTurnId: state.firstTurnId,
  latestTaskId: state.latestTaskId,
  revision: state.revision,
  held: state.held,
  turnCount: state.turns.length,
  turns: [...new Map([...state.turns.filter((turn) => ['waiting', 'claimed', 'processing'].includes(turn.status)).slice(0, 50), ...state.turns.slice(-50)].map((turn) => [turn.id, turn])).values()],
  questions: state.questions,
  ...(state.goal ? { goal: goals?.get(state) ?? { ...state.goal, activation: 'disarmed' as const } } : {}),
  ...(state.plan ? { plan: { active: state.plan.active, pending: state.plan.pending } } : {}),
})

/** Commit a user intent and its receipt together; edit/withdraw checks run in the same queue as claims. */
export const receiveConversation = async (resources: ProfileResources, task: TaskState, command: TaskCommand, rejection: () => string | null): Promise<TaskAck> => {
  const conversation = await resources.conversations.ensure(task)
  const previous = conversation.receipts.find((row): boolean => row.command.command_id === command.command_id)
  if (previous) {
    if (!isTaskCommandRetry(previous.command, command)) throw new Error('Command id reused')
    return previous.result
  }
  const action = command.action
  if (!isConversationAction(action)) throw new Error('Not a conversation command')
  const staged = action.kind === 'submit_turn' && action.chatInputId ? readChatSubmission(resources, task.projectId, action.chatInputId, conversation.id, action.text) : undefined
  const compact = action.kind === 'submit_turn' && isCompactCommand(action.text)
  const plan = action.kind === 'submit_turn' ? parsePlanCommand(staged?.document.parts ?? action.text) : undefined
  const attachments = !!staged && (staged.document.attachments.length > 0 || staged.document.parts.some((part) => part.kind !== 'text'))
  const input =
    action.kind === 'submit_turn' && !compact && (!plan || (plan.active && (plan.message || attachments)))
      ? prepareInboxSend(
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
      : undefined
  const goals = goalHost(resources.conversations)
  const epoch = goals.runtime(conversation.id).epoch
  let activation: import('@workspace/shared').GoalActivation = 'disarmed'
  const saved = await resources.conversations.update(conversation.id, (state): ConversationState => {
    const duplicate = state.receipts.find((row) => row.command.command_id === command.command_id)
    if (duplicate) {
      if (!isTaskCommandRetry(duplicate.command, command)) throw new Error('Command id reused')
      return state
    }
    const latest = resources.readTask(state.latestTaskId)
    let reason = rejection()
    let messageId: string | undefined
    if (!reason && action.kind === 'manage_goal') {
      try {
        activation = goals.activationAfter(state, action.change)
        state.goal = goals.apply(state, action.change)
        if (action.change.operation === 'resume') Object.assign(state, goals.resumeState(state, latest))
      } catch (error: unknown) {
        if (!(error instanceof GoalError)) throw error
        reason = error.message
      }
    } else if (!reason && action.kind === 'submit_turn') {
      if (!latest.agent) reason = 'local_review_required'
      else if (action.project_version !== resources.revision()) reason = 'project_version_changed'
      else if (compact && attachments) reason = 'compact_attachments'
      else if (plan && !plan.active && attachments) reason = 'plan_off_attachments'
      else {
        if (input) messageId = appendInbox(state, latest, input, action.project_version).message.id
        if (plan) state.plan = selectPlanMode(state.plan, plan.active, !!latest.agent.execution && !latest.agent.execution.outcome && latest.agent.execution.status !== 'idle')
      }
    } else if (!reason && action.kind === 'set_plan_mode') {
      state.plan = selectPlanMode(state.plan, action.active, !!latest.agent?.execution && !latest.agent.execution.outcome && latest.agent.execution.status !== 'idle')
    } else if (!reason && (action.kind === 'edit_turn' || action.kind === 'withdraw_turn' || action.kind === 'steer_turn')) {
      const turn = state.turns.find((row) => row.id === action.turn_id)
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
    } else if (!reason && action.kind === 'resume_queue') {
      if (action.project_version !== resources.revision()) reason = 'project_version_changed'
      else if (!['completed', 'cancelled'].includes(latest.phase)) reason = 'finish_or_review_current_task_first'
      else if (!state.turns.some((turn) => turn.status === 'waiting' && turn.wakeup)) reason = 'no_pending_inputs'
      else {
        state.held = false
        if (latest.phase === 'cancelled') state.reviewWake = { taskId: latest.taskId, version: latest.version, attempt: latest.attempt }
      }
    }
    const result: TaskAck = {
      command_id: command.command_id,
      ...(command.delivery ? { delivery: command.delivery } : {}),
      ...(messageId ? { messageId } : {}),
      status: reason ? 'rejected' : 'applied',
      reason,
      applied_at: Date.now(),
      revision: state.revision + 1,
      phase: task.phase,
    }
    return { ...state, receipts: [...state.receipts, { command, result }] }
  })
  const receipt = saved.receipts.find((row) => row.command.command_id === command.command_id)!.result
  if (receipt.status === 'applied' && action.kind === 'manage_goal') goals.committed(saved, activation, epoch)
  goals.compete(saved)
  return receipt
}

/** Advance one root while the controller retains serial admission and flight ownership. */
export const advanceConversation = async (
  resources: ProfileResources,
  root: TaskState,
  { isTurnIdle, verify, wake }: { isTurnIdle: (taskId: string) => boolean; verify: () => Promise<void>; wake: () => void },
): Promise<void> => {
  const goals = goalHost(resources.conversations)
  let conversation = resources.conversations.find(root.taskId)
  if (!conversation || conversation.rootTaskId !== root.taskId) return
  if (
    conversation.turns.some(
      (turn) =>
        !turn.taskId &&
        !!turn.step &&
        taskTerminal(resources.readTask(turn.step.taskId).phase) &&
        (turn.status === 'claimed' || (turn.status === 'consumed' && resources.readTask(turn.step.taskId).phase !== 'completed')),
    )
  ) {
    conversation = await resources.conversations.update(conversation.id, (saved) => ({
      ...saved,
      turns: saved.turns.map((turn) => {
        if (turn.taskId || !turn.step || !['claimed', 'consumed'].includes(turn.status)) return turn
        const target = resources.readTask(turn.step.taskId)
        if (!taskTerminal(target.phase) || (turn.consumedAt !== undefined && target.phase === 'completed')) return turn
        return {
          ...turn,
          revision: turn.revision + 1,
          status: 'failed' as const,
          notice:
            turn.consumedAt === undefined
              ? turn.included.length
                ? '请求已构建，模型提交未确认；记录已保留，请核验后显式重发。'
                : '输入尚未进入模型请求；原文与领取记录已保留，请核验后显式重发。'
              : '输入已提交请求，但本轮执行失败或停止；提交记录已保留，请核验后显式重发。',
        }
      }),
    }))
  }
  const current = conversation.turns.find((turn): boolean => turn.status === 'processing')
  const executed = current?.taskId ? resources.findTask(current.taskId) : undefined
  if (current && executed && taskTerminal(executed.phase) && isTurnIdle(executed.taskId)) {
    conversation = await resources.conversations.update(conversation.id, (saved) => ({
      ...saved,
      held: saved.held || (executed.phase !== 'completed' && executed.phase !== 'cancelled' && executed.agent?.execution?.outcome !== 'aborted' && !hasReviewWake(saved, executed)),
      turns: saved.turns.map((turn) =>
        turn.id === current.id
          ? {
              ...turn,
              revision: turn.revision + 1,
              status: executed.phase === 'completed' ? ('completed' as const) : ('failed' as const),
              notice: executed.phase === 'completed' ? '' : '执行已停止或需要核验；要求已保留。',
            }
          : turn,
      ),
    }))
  }
  if (!isTurnIdle(conversation.latestTaskId) || resources.readTask(conversation.latestTaskId).phase === 'running' || conversation.held || !resources.projectSnapshot(root.projectId)) return
  if (conversation.turns.some((turn): boolean => turn.status === 'processing')) return
  if (!conversation.turns.some((turn): boolean => (turn.wakeup && turn.status === 'waiting') || (!!turn.taskId && turn.status === 'claimed'))) return
  const latest = resources.readTask(conversation.latestTaskId)
  if (latest.phase !== 'completed' && !hasReviewWake(conversation, latest)) return
  const turn = await claimConversationTurn(resources, conversation)
  if (!turn || turn.status === 'processing') return
  if (turn.source.kind === 'goal' && !goals.valid(resources.conversations.findById(conversation.id)!, turn)) {
    wake()
    return
  }
  try {
    await verify()
  } catch (error) {
    goals.fail(resources.conversations.findById(conversation.id)!, turn.source)
    await resources.conversations.update(conversation.id, (saved) => ({ ...saved, held: true, reviewWake: undefined }))
    throw error
  }
  if (resources.readTask(turn.submittedTaskId).version !== turn.submittedTaskVersion || resources.revision() !== turn.projectVersion) {
    goals.fail(resources.conversations.findById(conversation.id)!, turn.source)
    await resources.conversations.update(conversation.id, (saved) => ({
      ...saved,
      held: true,
      reviewWake: undefined,
      turns: saved.turns.map((row) => (row.id === turn.id ? { ...row, status: 'failed' as const, revision: row.revision + 1, notice: '授权或项目版本已改变；要求已保留，未启动。' } : row)),
    }))
    return
  }
  let next = resources.findTask(turn.taskId!)
  if (!next) {
    let candidate: TaskState
    try {
      candidate = buildConversationTask(resources, conversation, turn)
      if (candidate.agent?.mode === 'real') {
        await resources.models.prepare(candidate.agent.model)
        await resources.runtimeKey(resources.scope, root.projectId, candidate.agent.model)
      }
    } catch (error: unknown) {
      goals.fail(resources.conversations.findById(conversation.id)!, turn.source)
      await resources.conversations.update(conversation.id, (saved) => ({
        ...saved,
        held: true,
        reviewWake: undefined,
        turns: saved.turns.map((row) =>
          row.id === turn.id
            ? { ...row, status: 'failed' as const, revision: row.revision + 1, notice: error instanceof ModelUnavailableError ? error.message : '历史、来源权限或上下文额度无法核验；要求已保留。' }
            : row,
        ),
      }))
      return
    }
    next = await resources.createTurnTask(candidate)
  }
  // The ready checkpoint is never runnable until its claim is durably associated with this head.
  await resources.conversations.update(conversation.id, (saved) => ({
    ...saved,
    latestTaskId: next!.taskId,
    reviewWake: undefined,
    turns: saved.turns.map((row) => (row.id === turn.id ? { ...row, revision: row.revision + 1, status: 'processing' as const } : row)),
  }))
  await resources.updateTask(next.taskId, (saved): TaskState => ({ ...saved, phase: 'running' }))
  wake()
}

/** Recheck pinned history before assembling context or admitting a new request. */
export const verifyConversationHistory = (
  resources: Pick<ProfileResources, 'registry' | 'readTaskVersion' | 'projectSnapshot' | 'readArtifact' | 'scope' | 'writeArtifact' | 'readText'> & Partial<Pick<ProfileResources, 'verifyChatInput'>>,
  task: TaskState,
): TaskState[] => {
  return (task.conversation?.history ?? []).map((pin): TaskState => {
    const old = readHistoryPin(resources, task.projectId, pin)
    if (!old.agent || old.projectId !== task.projectId || old.owner_device_id !== task.owner_device_id || (!pin.snapshot && !taskTerminal(old.phase)))
      throw new Error('Unverified conversation history')
    if (old.agent.chatInputId) {
      if (!resources.verifyChatInput) throw new Error('Chat reference verifier unavailable')
      resources.verifyChatInput(old.projectId, old.agent.chatInputId)
    }
    verifyPiInputs(resources.registry, old, old.agent, resources.projectSnapshot(old.projectId))
    return old
  })
}

/** Retain Session context while giving the next Turn its own execution and effect ledger. */
export const buildConversationTask = (resources: ProfileResources, conversation: ConversationState, turn: ConversationTurn): TaskState => {
  const previous = resources.readTask(turn.previousTaskId!)
  const root = resources.readTask(conversation.rootTaskId)
  if (!previous.agent || !root.agent || (previous.phase !== 'completed' && !hasReviewWake(conversation, previous))) throw new Error('Previous turn is not complete or woken for followup')
  const history = [...(previous.conversation?.history ?? []), { taskId: previous.taskId, version: previous.version }]
  const base: TaskState = {
    authorization: root.authorization ?? { fileAccess: !!root.agent.inputIds?.length, browserAccess: false, modelSend: root.agent.mode === 'real' },
    conversation: { id: conversation.id, turnId: turn.id, history },
    revision: 0,
    sequence: 0,
    taskId: turn.taskId!,
    projectId: previous.projectId,
    version: 1,
    attempt: 1,
    generation: resources.scope.generation,
    owner_device_id: previous.owner_device_id,
    phase: 'ready',
    children: [],
    tools: [],
    messages: [],
    usage: { ...previous.usage },
    control: { project_version: turn.projectVersion, question_id: null, in_flight: false, receipts: [] },
  }
  verifyConversationHistory(resources, base)
  const chat = turn.chatInputId ? resources.buildChatContext(base.projectId, turn.chatInputId, root.agent.mode, previous.agent.model) : undefined
  if (chat?.inputIds.length && !base.authorization?.fileAccess) throw new Error('Original task has no file authority')
  const inputIds = [...new Set([...previous.agent.inputIds, ...(chat?.inputIds ?? [])])]
  const context = committedPiTranscript(restorePiTranscript(previous.agent, previous.messages, (ref) => resources.readArtifact(base.projectId, ref)))
  if (pendingPiCalls(context).length || previous.tools.some((tool) => !tool.result && (!tool.actorId || tool.actorId === previous.taskId)))
    throw new Error('Unresolved Session tool effects require review')
  if (Buffer.byteLength(JSON.stringify(context)) > piLimits.contextBytes) throw new Error('Conversation context limit reached')
  const historyContext = resources.writeArtifact({ ...resources.scope, projectId: base.projectId }, Buffer.from(JSON.stringify(context)))
  const prompt = resources.writeArtifact({ ...resources.scope, projectId: base.projectId }, Buffer.from(turn.text))
  return {
    ...base,
    agent: {
      inputs: captureInputs(base, resources.projectSnapshot(base.projectId), inputIds),
      sessionId: previous.agent.sessionId,
      inputIds,
      mode: root.agent.mode,
      ...(previous.agent.model ? { model: previous.agent.model } : {}),
      ...(turn.chatInputId ? { chatInputId: turn.chatInputId } : {}),
      status: 'idle',
      prompt,
      context: [historyContext],
      contextVersion: 0,
      requestModel: previous.agent.requestModel,
      compaction: previous.agent.compaction,
      contextGeneration: previous.agent.contextGeneration,
      contextResources: previous.agent.contextResources,
      checkpointMessages: 0,
      sources: [],
      pendingInputs: [],
      draft: null,
      capabilities: previous.agent.capabilities,
      corrections: previous.agent.corrections + previous.children.reduce((sum, child): number => sum + (child.work?.agent.corrections ?? 0), 0),
      elapsedMs: previous.agent.elapsedMs,
      notice: '',
    },
  }
}

/** Claim a Turn seed without creating a Task; next-Step messages remain Session-owned until a boundary. */
export const claimConversationTurn = async (resources: ProfileResources, conversation: ConversationState): Promise<ConversationTurn | undefined> => {
  let claimed: ConversationTurn | undefined
  await resources.conversations.update(conversation.id, (state): ConversationState => {
    if (state.held) return state
    const active = state.turns.find((turn) => !!turn.taskId && (turn.status === 'claimed' || turn.status === 'processing'))
    if (active && (active.source.kind !== 'goal' || goalHost(resources.conversations).valid(state, active))) {
      claimed = active
      return state
    }
    const goals = goalHost(resources.conversations)
    for (const input of state.turns.filter((row) => row.source.kind === 'goal' && ['waiting', 'claimed'].includes(row.status))) {
      if (goals.valid(state, input)) continue
      input.status = 'withdrawn'
      input.notice = '目标续轮已失效，未执行。'
      input.revision++
    }
    const previous = resources.readTask(state.latestTaskId)
    if (previous.phase !== 'completed' && !hasReviewWake(state, previous)) return state
    const next =
      state.turns.find((turn) => turn.target === 'next-turn' && turn.status === 'waiting') ??
      state.turns.toSorted((a, b) => a.queueOrder - b.queueOrder).find((turn) => turn.target === 'next-step' && turn.wakeup && turn.status === 'waiting')
    if (!next) return state
    if (next.source.kind === 'goal' && !goals.claim(state, next)) return state
    next.status = 'claimed'
    next.claimedAt = Date.now()
    next.revision++
    next.taskId = randomUUID()
    next.previousTaskId = previous.taskId
    next.step = { taskId: next.taskId, version: 1, attempt: 1 }
    claimed = next
    return state
  })
  return claimed
}
