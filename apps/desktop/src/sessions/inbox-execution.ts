import { type BlobRef, canonicalJson, parseDto } from '@workspace/shared/common'
import { type ConversationTurn, type InboxReceipt, type InboxSend, InboxSendSchema, TeamInboxSendSchema, chatText } from '@workspace/shared/sessions'
import { type TaskState } from '@workspace/shared/tasks'
import { createHash } from 'node:crypto'

import type { AgentMessage } from '@earendil-works/pi-agent-core'
import type { ConversationResources, ModelChatResources, ProfileScopeResources, TaskApi, WorkspaceResources } from '../kernel/contracts/profile.ts'
import { goalHost } from '../automation/goals/goal-host.ts'
import type { PiReply } from '../execution/runtime/runtime-protocol.ts'
import { LocalOperationError } from '../kernel/errors/domain-error.ts'
import { type ChatServiceResources, type ChatSubmission } from './chat-service.ts'
import type { ConversationState } from './conversation-store.ts'
import { inboxPiMessage } from './inbox-message.ts'
import { prepareInbox } from './inbox-validation.ts'

export type InboxExecutionResources = ChatServiceResources & Pick<TaskApi, 'readTask'> & Pick<ProfileScopeResources, 'revision'> & Partial<Pick<ModelChatResources, 'verifyChatInput'>>

/** Resolve staged content at the Host boundary; callers cannot introduce arbitrary file references. */
export const prepareInboxSend = (resources: InboxExecutionResources, task: TaskState, value: InboxSend, staged?: ChatSubmission): InboxSend =>
  prepareInbox(resources, task, parseDto(InboxSendSchema, value), false, staged)

interface InboxAdmission {
  team: boolean
  authorize: (task: TaskState) => void
  maintaining: (taskId: string) => boolean
}

/** Replay accepted identities before live admission checks; only a newly committed input can wake execution. */
export const receiveInbox = async (resources: InboxExecutionResources, sessionId: string, value: InboxSend, admission: InboxAdmission): Promise<{ receipt: InboxReceipt; shouldWake: boolean }> => {
  const conversation = resources.conversations.findById(sessionId)
  if (!conversation) throw new Error('Unknown Session')
  const task = resources.readTask(conversation.latestTaskId)
  const incoming = parseDto(admission.team ? TeamInboxSendSchema : InboxSendSchema, value)
  if (conversation.turns.some((input) => input.id === incoming.id || input.requestId === incoming.requestId))
    return { receipt: inboxReceipt(appendInbox(conversation, task, incoming, resources.revision()).message), shouldWake: false }
  admission.authorize(task)
  if (resources.conversations.catalog().entries.some((row) => row.id === sessionId && row.archived)) throw new Error('Session archived')
  const input = prepareInbox(resources, task, incoming, admission.team)
  if (admission.maintaining(task.taskId)) throw new LocalOperationError('模型维护中，请稍后重试；输入尚未接纳。')
  const goals = goalHost(resources.conversations)
  let inserted = false
  const saved = await resources.conversations.update(sessionId, (state) => {
    const result = appendInbox(state, task, input, resources.revision())
    inserted = result.inserted
    if (input.source.kind === 'goal' && !goals.valid(state, result.message)) throw new Error('Goal reservation is no longer valid')
    return state
  })
  goals.compete(saved)
  return { receipt: inboxReceipt(saved.turns.find((row) => row.id === input.id)!), shouldWake: inserted && input.wakeup }
}

/** Associate the first input inside its existing Session transaction, before the Task becomes runnable. */
export const startInboxTurn = async (resources: InboxExecutionResources, task: TaskState, value: InboxSend, projectVersion: number): Promise<boolean> => {
  const conversation = resources.conversations.find(task.taskId)!
  if (conversation.turns.some((input) => input.taskId === task.taskId)) return false
  const input = prepareInboxSend(resources, task, value)
  await resources.conversations.update(conversation.id, (state) => {
    const { message } = appendInbox(state, task, input, projectVersion)
    message.taskId = task.taskId
    message.status = 'processing'
    message.claimedAt = Date.now()
    message.step = { taskId: task.taskId, version: task.version, attempt: task.attempt }
    return state
  })
  return true
}

/** One Session-owned row retains pending, claimed and history identity across all input sources. */
export const appendInbox = (state: ConversationState, task: TaskState, input: InboxSend, projectVersion: number): { message: ConversationTurn; inserted: boolean } => {
  const inputHash = createHash('sha256').update(canonicalJson(input)).digest('hex')
  const old = state.turns.find((row) => row.requestId === input.requestId || row.id === input.id)
  if (old) {
    if (old.inputHash !== inputHash) throw new Error('Inbox request identity reused with changed input')
    return { message: old, inserted: false }
  }
  const now = Date.now()
  const afterAbort = input.wakeup && (task.phase === 'cancelled' || task.agent?.execution?.status === 'stopping' || task.agent?.execution?.outcome === 'aborted')
  const message: ConversationTurn = {
    ...structuredClone(input),
    ...(afterAbort ? { target: 'next-turn' } : {}),
    inputHash,
    acceptedAt: now,
    acceptedRevision: state.revision + 1,
    queueOrder: state.revision + 1,
    included: [],
    submittedTaskId: task.taskId,
    submittedTaskVersion: task.version,
    previousTaskId: null,
    revision: 1,
    text: chatText({ version: 1, parts: input.content, attachments: [] }).slice(0, 2000),
    status: 'waiting',
    notice: '',
    createdAt: now,
    projectVersion,
  }
  state.turns.push(message)
  if (input.wakeup && (afterAbort || ['completed', 'requires_review'].includes(task.phase))) {
    state.held = false
    // Existing durable wake latch: queued work from before Stop cannot set it retroactively.
    if (task.phase !== 'completed') state.reviewWake = { taskId: task.taskId, version: task.version, attempt: task.attempt }
  }
  return { message, inserted: true }
}

const inboxReceipt = (message: ConversationTurn): InboxReceipt => ({ requestId: message.requestId, messageId: message.id, acceptedAt: message.acceptedAt, revision: message.acceptedRevision })

type InboxResources = Pick<ConversationResources, 'conversations'> &
  Pick<TaskApi, 'readTask' | 'readTaskVersion'> &
  Pick<WorkspaceResources, 'readArtifact'> &
  Pick<ProfileScopeResources, 'projectSnapshot'> &
  Partial<Pick<ProfileScopeResources, 'revision'>> &
  Partial<Pick<ModelChatResources, 'verifyChatInput' | 'buildChatContext'>>

export interface InboxDelivery {
  messages: NonNullable<PiReply['steering']>
  incoming: NonNullable<PiReply['steering']>
  inputIds: string[]
  primary: boolean
}

export const hasInboxStep = (resources: Pick<InboxResources, 'conversations'>, taskId: string): boolean =>
  resources.conversations
    .find(taskId)
    ?.turns.some((input) => input.target === 'next-step' && !input.taskId && (input.status === 'waiting' || (input.status === 'claimed' && input.consumedAt === undefined))) ?? false

/** Both entry and Step delivery share claim ownership, message identity and current file dependencies. */
export const prepareInboxDelivery = async (resources: InboxResources, task: TaskState, context: AgentMessage[], phase: 'load' | 'step'): Promise<InboxDelivery> => {
  const batch = await claimInboxStep(resources, task)
  const primary =
    phase === 'load'
      ? resources.conversations
          .find(task.taskId)
          ?.turns.find(
            (input) =>
              input.taskId === task.taskId &&
              input.step?.taskId === task.taskId &&
              input.step.version === task.version &&
              input.step.attempt <= task.attempt &&
              input.consumedAt === undefined &&
              ['processing', 'claimed'].includes(input.status),
          )
      : undefined
  const inputs = primary?.target === 'next-turn' ? [...batch, primary] : primary ? [primary, ...batch].sort((a, b) => a.queueOrder - b.queueOrder) : batch
  const restored = new Map(
    (phase === 'load' ? context : context.toReversed()).flatMap((message) =>
      message.role === 'user' && 'inboxId' in message && typeof message.inboxId === 'string' ? [[message.inboxId, message] as const] : [],
    ),
  )
  const inputIds: string[] = []
  const messages = inputs.map((input) => {
    if (!resources.buildChatContext) throw new Error('Inbox content builder unavailable')
    const chat = input.chatInputId ? resources.buildChatContext(task.projectId, input.chatInputId, task.agent!.mode, task.agent!.model) : undefined
    inputIds.push(...(chat?.inputIds ?? []))
    return { id: input.id, text: input.text, timestamp: input.createdAt, message: JSON.stringify(restored.get(input.id) ?? inboxPiMessage(resources, task, input, chat)) }
  })
  if (inputIds.length && (task.authorization?.fileAccess === false || resources.projectSnapshot(task.projectId)?.permissions.fileAccess !== true))
    throw new Error('Original task has no file authority')
  return { messages, incoming: messages.filter((input) => !restored.has(input.id)), inputIds, primary: !!primary }
}

/** A claim retains its original attempt; it does not assert that any model request used the input. */
const claimInboxStep = async (resources: InboxResources, task: TaskState): Promise<ConversationTurn[]> => {
  const claimed: ConversationTurn[] = []
  const conversation = resources.conversations.find(task.taskId)
  if (!conversation || conversation.held) return claimed
  await resources.conversations.update(conversation.id, (state): ConversationState => {
    const current = resources.readTask(task.taskId)
    if (
      state.held ||
      current.phase !== 'running' ||
      current.version !== task.version ||
      current.attempt !== task.attempt ||
      !current.agent ||
      ['waiting_input', 'waiting_children', 'waiting_human'].includes(current.agent.status)
    )
      return state
    for (const input of state.turns) {
      if (input.target !== 'next-step' || input.taskId || input.consumedAt !== undefined) continue
      if (input.status === 'claimed' && input.step?.taskId === task.taskId && input.step.version === task.version && input.step.attempt <= task.attempt) {
        claimed.push(input)
        continue
      }
      if (input.status !== 'waiting') continue
      if (input.projectVersion !== (resources.revision?.() ?? task.control?.project_version ?? 0)) throw new Error('Inbox authority changed')
      if (input.chatInputId) {
        if (!resources.verifyChatInput) throw new Error('Inbox verifier unavailable')
        resources.verifyChatInput(task.projectId, input.chatInputId)
      }
      input.step = { taskId: task.taskId, version: task.version, attempt: task.attempt }
      input.claimedAt = Date.now()
      input.status = 'claimed'
      input.revision++
      claimed.push(input)
    }
    return state
  })
  return claimed.sort((a, b) => a.queueOrder - b.queueOrder)
}

/** Keep every unconsumed claimed message available to request compaction. */
export const pendingInboxIds = (resources: Pick<InboxResources, 'conversations'>, taskId: string): Set<string> =>
  new Set(
    resources.conversations
      .find(taskId)
      ?.turns.filter((row) => row.consumedAt === undefined && row.step?.taskId === taskId)
      .map((row) => row.id),
  )

export const inboxMessageSource = (resources: Pick<InboxResources, 'conversations'>, taskId: string, message: AgentMessage): InboxSend['source'] | undefined =>
  message.role === 'user' && 'inboxId' in message ? resources.conversations.find(taskId)?.turns.find((input) => input.id === message.inboxId)?.source : undefined

/** Skill selection trusts original human text, never automatic content dressed as a user transport message. */
export const inboxSkillText = (resources: Pick<InboxResources, 'conversations' | 'readArtifact'>, task: TaskState, message: AgentMessage, prompt: BlobRef): string | undefined => {
  if (message.role !== 'user') return undefined
  const input = 'inboxId' in message && typeof message.inboxId === 'string' ? resources.conversations.find(task.taskId)?.turns.find((input) => input.id === message.inboxId) : undefined
  if (input) return input.source.kind === 'user' ? input.content.flatMap((part) => (part.kind === 'text' ? [part.text] : [])).join('\n') : undefined
  return !('source' in message) && typeof message.content === 'string' && message.content === resources.readArtifact(task.projectId, prompt) ? message.content : undefined
}

/** Recheck references even after the input was consumed, including authority revoked while streaming. */
export const verifyInboxReferences = (resources: Pick<InboxResources, 'conversations' | 'verifyChatInput'>, task: TaskState): void => {
  if (task.agent?.chatInputId) {
    if (!resources.verifyChatInput) throw new Error('Chat reference verifier unavailable')
    resources.verifyChatInput(task.projectId, task.agent.chatInputId)
  }
  for (const input of resources.conversations.find(task.taskId)?.turns ?? []) {
    if (input.step?.taskId !== task.taskId || input.step.version !== task.version || !input.chatInputId || !['claimed', 'consumed'].includes(input.status)) continue
    if (!resources.verifyChatInput) throw new Error('Steering reference verifier unavailable')
    resources.verifyChatInput(task.projectId, input.chatInputId)
  }
}

/** A resumed attempt may use an earlier claim; its inclusion names the actual request reservation. */
export const recordInboxRequest = async (
  resources: Pick<ConversationResources, 'conversations'>,
  task: TaskState,
  context: AgentMessage[],
  request: { requestId: string; stepId: string; attemptId: string },
): Promise<void> => {
  const conversation = resources.conversations.find(task.taskId)
  const ids =
    conversation?.turns
      .filter(
        (input) =>
          input.consumedAt === undefined &&
          input.step?.taskId === task.taskId &&
          input.step.version === task.version &&
          input.step.attempt <= task.attempt &&
          context.some((message) => message.role === 'user' && 'inboxId' in message && message.inboxId === input.id),
      )
      .map((input) => input.id) ?? []
  if (!ids.length || !conversation) return
  await resources.conversations.update(conversation.id, (state) => {
    for (const id of ids) {
      const input = state.turns.find((row) => row.id === id)
      if (
        !input ||
        input.step?.taskId !== task.taskId ||
        input.step.version !== task.version ||
        input.step.attempt > task.attempt ||
        input.consumedAt !== undefined ||
        !['claimed', 'processing'].includes(input.status)
      )
        throw new Error('Inbox request claim changed')
      if (!input.included.some((row) => row.requestId === request.requestId))
        input.included.push({ requestId: request.requestId, stepId: request.stepId, attemptId: request.attemptId, at: Date.now() })
    }
    return state
  })
}

export const recordInboxDispatch = async (resources: Pick<ConversationResources, 'conversations'>, task: TaskState, requestId: string): Promise<void> => {
  const conversation = resources.conversations.find(task.taskId)
  if (!conversation?.turns.some((input) => input.included.some((row) => row.requestId === requestId) && input.consumedAt === undefined)) return
  await resources.conversations.update(conversation.id, (state) => {
    for (const input of state.turns.filter((input) => input.included.some((row) => row.requestId === requestId) && input.consumedAt === undefined)) {
      if (input.step?.taskId !== task.taskId || input.step.version !== task.version || input.step.attempt > task.attempt) throw new Error('Inbox dispatch claim changed')
      input.consumedAt = Date.now()
      input.revision++
      if (!input.taskId) input.status = 'consumed'
    }
    return state
  })
}
