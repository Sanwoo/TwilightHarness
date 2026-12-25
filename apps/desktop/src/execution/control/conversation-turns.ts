/** Conversation turn lifecycle: history verification, task building and serial turn claiming. */
import type { ConversationTurn } from '@workspace/shared/sessions'
import { type TaskState, taskTerminal } from '@workspace/shared/tasks'
import { randomUUID } from 'node:crypto'
import type { PluginRuntime, ProfileScopeResources, TaskApi, WorkspaceResources } from '../../kernel/contracts/profile.ts'
import type { ModelChatResources } from '../../kernel/contracts/profile.ts'
import { goalHost } from '../../automation/goals/goal-host.ts'
import type { ConversationState } from '../../sessions/conversation-store.ts'
import { readHistoryPin } from '../../sessions/history-pin.ts'
import { captureInputs } from '../agent/input-dependencies.ts'
import { piLimits } from '../agent/pi-policy.ts'
import { committedPiTranscript, pendingPiCalls, restorePiTranscript } from '../agent/pi-recovery.ts'
import { verifyPiInputs } from '../agent/pi-verifier.ts'
import type { ConversationExecutionResources } from './conversation-execution.ts'

/** A fresh input or explicit queue resume authorizes the next Turn after this terminal attempt. */
export const hasReviewWake = (state: ConversationState, task: TaskState): boolean =>
  ['requires_review', 'cancelled'].includes(task.phase) && state.reviewWake?.taskId === task.taskId && state.reviewWake.version === task.version && state.reviewWake.attempt === task.attempt

/** Recheck pinned history before assembling context or admitting a new request. */
export const verifyConversationHistory = (
  resources: Pick<PluginRuntime, 'registry'> &
    Pick<TaskApi, 'readTaskVersion'> &
    Pick<ProfileScopeResources, 'scope' | 'projectSnapshot'> &
    Pick<WorkspaceResources, 'readArtifact' | 'writeArtifact' | 'readText'> &
    Partial<Pick<ModelChatResources, 'verifyChatInput'>>,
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
const conversationTaskBase = (resources: ConversationExecutionResources, conversation: ConversationState, turn: ConversationTurn, previous: TaskState, root: TaskState): TaskState => {
  const history = [...(previous.conversation?.history ?? []), { taskId: previous.taskId, version: previous.version }]
  return {
    authorization: root.authorization ?? { fileAccess: !!root.agent!.inputIds?.length, browserAccess: false, modelSend: root.agent!.mode === 'real' },
    conversation: { id: conversation.id, turnId: turn.id, history },
    revision: 0,
    sequence: 0,
    taskId: turn.taskId!,
    projectId: previous.projectId,
    version: 1,
    attempt: 1,
    generation: resources.scope.generation,
    ...(previous.owner_device_id ? { owner_device_id: previous.owner_device_id } : {}),
    phase: 'ready',
    children: [],
    tools: [],
    messages: [],
    usage: { ...previous.usage },
    control: { project_version: turn.projectVersion, question_id: null, in_flight: false, receipts: [] },
  }
}

const resolveConversationPredecessor = (
  resources: ConversationExecutionResources,
  conversation: ConversationState,
  turn: ConversationTurn,
): { previous: TaskState; root: TaskState; base: TaskState } => {
  const previous = resources.readTask(turn.previousTaskId!)
  const root = resources.readTask(conversation.rootTaskId)
  if (!previous.agent || !root.agent || (previous.phase !== 'completed' && !hasReviewWake(conversation, previous))) throw new Error('Previous turn is not complete or woken for followup')
  const base = conversationTaskBase(resources, conversation, turn, previous, root)
  verifyConversationHistory(resources, base)
  return { previous, root, base }
}

const resolveConversationInputs = (
  resources: ConversationExecutionResources,
  base: TaskState,
  previous: TaskState,
  turn: ConversationTurn,
  chat: ReturnType<ModelChatResources['buildChatContext']> | undefined,
): { inputIds: string[]; historyContext: ReturnType<WorkspaceResources['writeArtifact']> } => {
  if (chat?.inputIds.length && !base.authorization?.fileAccess) throw new Error('Original task has no file authority')
  const inputIds = [...new Set([...previous.agent!.inputIds, ...(chat?.inputIds ?? [])])]
  const context = committedPiTranscript(restorePiTranscript(previous.agent!, previous.messages, (ref) => resources.readArtifact(base.projectId, ref)))
  if (pendingPiCalls(context).length || previous.tools.some((tool) => !tool.result && (!tool.actorId || tool.actorId === previous.taskId)))
    throw new Error('Unresolved Session tool effects require review')
  const serialized = JSON.stringify(context)
  if (Buffer.byteLength(serialized) > piLimits.contextBytes) throw new Error('Conversation context limit reached')
  const historyContext = resources.writeArtifact({ ...resources.scope, projectId: base.projectId }, Buffer.from(serialized))
  return { inputIds, historyContext }
}

const conversationAgent = (
  resources: ConversationExecutionResources,
  base: TaskState,
  root: TaskState,
  previous: TaskState,
  turn: ConversationTurn,
  inputIds: string[],
  historyContext: ReturnType<WorkspaceResources['writeArtifact']>,
  prompt: ReturnType<WorkspaceResources['writeArtifact']>,
): NonNullable<TaskState['agent']> => ({
  inputs: captureInputs(base, resources.projectSnapshot(base.projectId), inputIds),
  sessionId: previous.agent!.sessionId,
  inputIds,
  mode: root.agent!.mode,
  ...(previous.agent!.model ? { model: previous.agent!.model } : {}),
  ...(turn.chatInputId ? { chatInputId: turn.chatInputId } : {}),
  status: 'idle',
  prompt,
  context: [historyContext],
  contextVersion: 0,
  ...(previous.agent!.requestModel ? { requestModel: previous.agent!.requestModel } : {}),
  ...(previous.agent!.compaction ? { compaction: previous.agent!.compaction } : {}),
  ...(previous.agent!.contextGeneration !== undefined ? { contextGeneration: previous.agent!.contextGeneration } : {}),
  ...(previous.agent!.contextResources ? { contextResources: previous.agent!.contextResources } : {}),
  checkpointMessages: 0,
  sources: [],
  pendingInputs: [],
  draft: null,
  ...(previous.agent!.capabilities ? { capabilities: previous.agent!.capabilities } : {}),
  corrections: previous.agent!.corrections + previous.children.reduce((sum, child): number => sum + (child.work?.agent.corrections ?? 0), 0),
  elapsedMs: previous.agent!.elapsedMs,
  notice: '',
})

/** Build the next Turn Task while preserving verified Session context and tool-effect boundaries. */
export const buildConversationTask = (resources: ConversationExecutionResources, conversation: ConversationState, turn: ConversationTurn): TaskState => {
  const { previous, root, base } = resolveConversationPredecessor(resources, conversation, turn)
  const chat = turn.chatInputId ? resources.buildChatContext(base.projectId, turn.chatInputId, root.agent!.mode, previous.agent!.model) : undefined
  const { inputIds, historyContext } = resolveConversationInputs(resources, base, previous, turn, chat)
  const prompt = resources.writeArtifact({ ...resources.scope, projectId: base.projectId }, Buffer.from(turn.text))
  return { ...base, agent: conversationAgent(resources, base, root, previous, turn, inputIds, historyContext, prompt) }
}

/** Claim a Turn seed without creating a Task; next-Step messages remain Session-owned until a boundary. */
export const claimConversationTurn = async (resources: ConversationExecutionResources, conversation: ConversationState): Promise<ConversationTurn | undefined> => {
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
