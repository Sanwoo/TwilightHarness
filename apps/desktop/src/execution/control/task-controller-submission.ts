/**
 * Module: execution/control/task-controller-submission
 * Responsibility: task creation conversation/branch/worktree setup and initial inbox turn admission.
 * Boundary: mutates controller resources through explicit context; no IPC or confirmation authority.
 */
import { canonicalJson } from '@workspace/shared/common'
import { chatInputContent, type CreateWorktree, type InboxSource } from '@workspace/shared/sessions'
import { type PiCreate, type TaskState, parsePlanCommand, selectPlanMode } from '@workspace/shared/tasks'
import { buildChatContext, type ChatSubmission } from '../../sessions/chat-service.ts'
import type { ConversationState } from '../../sessions/conversation-store.ts'
import { startInboxTurn } from '../../sessions/inbox-execution.ts'
import { LocalOperationError } from '../../storage/local-error.ts'
import { operationApprovals } from '../approvals/operation-approvals.ts'
import type { TaskSessionPolicy } from './task-controller-create-options.ts'
import type { TaskControllerResources } from './task-controller-types.ts'

/** Planned context and mode flags prepared before task persistence. */
export interface SubmissionPlan {
  chatContext: ReturnType<typeof buildChatContext> | undefined
  planMode: ReturnType<typeof parsePlanCommand>
  modeOnly: boolean
}

/** Session, branch and worktree context supplied to task creation. */
export interface SubmissionSetup {
  session?: ConversationState | undefined
  branchId?: string | undefined
  plan: SubmissionPlan
  chat?: ChatSubmission | undefined
  worktree?: CreateWorktree | undefined
  headVersion: number
  source?: InboxSource | undefined
  sessionPolicy?: TaskSessionPolicy | undefined
}

export const ensureSubmissionConversation = async (
  resources: TaskControllerResources,
  state: TaskState,
  agent: PiCreate,
  session: ConversationState | undefined,
  branchId: string | undefined,
  planMode: ReturnType<typeof parsePlanCommand>,
): Promise<ConversationState> => {
  const conversation = await resources.conversations.ensure(state)
  if (session && !branchId) {
    await resources.conversations.editCatalog((catalog) => {
      const metadata = catalog.entries.find((row) => row.id === session.id)!
      if (metadata.titleSource === 'default') metadata.title = agent.prompt.replace(/\s+/g, ' ').trim().slice(0, 48)
      return catalog
    })
    if (conversation.held && !conversation.pendingWorktree) await resources.conversations.update(conversation.id, (saved) => ({ ...saved, held: false }))
  }
  if (planMode && state.phase === 'ready') await resources.conversations.update(conversation.id, (saved) => ({ ...saved, plan: selectPlanMode(saved.plan, planMode.active, false) }))
  return conversation
}

export const applySubmissionWorktree = async (
  resources: TaskControllerResources,
  state: TaskState,
  projectId: string,
  conversation: ConversationState,
  worktree: CreateWorktree | undefined,
  sessionPolicy?: TaskSessionPolicy,
): Promise<TaskState> => {
  if (!worktree && !conversation.pendingWorktree) return state
  if (!worktree) throw new LocalOperationError('此输入的 Worktree 尚未准备完成，请重新选择工作区并发送。')
  // Main-session broker and workspace policy queries key approval policies by conversation.id.
  await operationApprovals(resources).initialize(state, conversation.id, false, sessionPolicy)
  if (!conversation.worktree) {
    const cwd = conversation.pendingWorktree
      ? (conversation.cwd ?? resources.workspace.processPolicy(projectId, state.taskId, conversation.id, worktree.repository).cwd)
      : resources.workspace.cwd(projectId, state.taskId, conversation.id)
    await resources.conversations.update(conversation.id, (saved) => {
      const next = { ...saved, pendingWorktree: worktree, held: true }
      if (cwd === undefined) delete next.cwd
      else next.cwd = cwd
      return next
    })
    if (!resources.worktrees) throw new LocalOperationError('Worktree 执行宿主不可用。')
    const plan = await resources.worktrees.prepare(state.taskId, worktree, new AbortController().signal)
    await plan.execute()
  } else if (conversation.pendingWorktree && canonicalJson(conversation.pendingWorktree) !== canonicalJson(worktree)) {
    throw new LocalOperationError('已创建的 Worktree 与重试选择不同，请核对原会话工作区。')
  }
  if (!resources.worktrees || (await resources.worktrees.inspect(state.taskId)).status !== 'ready') throw new LocalOperationError('已创建的 Worktree 无法核验，请先显式恢复检出。')
  await resources.conversations.update(conversation.id, (saved) => {
    const next = { ...saved, held: false }
    delete next.pendingWorktree
    return next
  })
  if (state.phase !== 'ready') return resources.updateTask(state.taskId, (saved) => ({ ...saved, phase: 'ready' }))
  return state
}

export const setupSubmissionConversation = async (
  resources: TaskControllerResources,
  state: TaskState,
  agent: PiCreate,
  input: SubmissionSetup,
): Promise<{ state: TaskState; modeCompleted: boolean }> => {
  if (!state.agent) return { state, modeCompleted: false }
  const conversation = await ensureSubmissionConversation(resources, state, agent, input.session, input.branchId, input.plan.planMode)
  if (input.sessionPolicy) await operationApprovals(resources).initialize(state, conversation.id, false, input.sessionPolicy)
  state = await applySubmissionWorktree(resources, state, state.projectId, conversation, input.worktree, input.sessionPolicy)
  if (input.plan.modeOnly && state.phase === 'ready') {
    state = await resources.updateTask(state.taskId, (saved) => ({ ...saved, phase: 'completed' }))
    return { state, modeCompleted: true }
  }
  if (state.phase === 'ready') {
    const started = await startInboxTurn(
      resources,
      state,
      {
        id: conversation.firstTurnId,
        requestId: agent.chatInputId ?? conversation.firstTurnId,
        source: input.source ?? { kind: 'user' },
        content: input.chat ? chatInputContent(input.chat.document) : [{ kind: 'text', text: agent.prompt }],
        target: input.plan.planMode ? 'next-step' : 'next-turn',
        wakeup: true,
        ...(agent.chatInputId ? { chatInputId: agent.chatInputId } : {}),
      },
      input.headVersion,
    )
    if (started && !state.conversation)
      state = await resources.updateTask(state.taskId, (saved) => ({ ...saved, conversation: { id: conversation.id, turnId: conversation.firstTurnId, history: [] } }))
  }
  return { state, modeCompleted: false }
}
