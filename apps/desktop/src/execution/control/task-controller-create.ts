/** Task creation pipeline: model confirmation, structured submission admission, worktree setup and first turn start. */
import { canonicalJson } from '@workspace/shared/common'
import type { CreateWorktree, InboxSource } from '@workspace/shared/sessions'
import { type CreatedTask, type PiCreate, type TaskState, parsePlanCommand } from '@workspace/shared/tasks'
import { modelRouteState } from '../../kernel/policy/index.ts'
import { admitChatInput, buildChatContext, readChatSubmission, type ChatSubmission } from '../../sessions/chat-service.ts'
import type { ConversationState } from '../../sessions/conversation-store.ts'
import { createForkTask } from '../../sessions/session-fork.ts'
import { LocalOperationError } from '../../storage/local-error.ts'
import { transcriptHasImages } from '../agent/context-compaction.ts'
import { projectPiActor } from '../agent/pi-actor.ts'
import { initializeTaskAgent } from './task-agent-initialization.ts'
import type { ConfirmedModelSelection, TaskControllerResources } from './task-controller-types.ts'
import type { TaskCreateOptions } from './task-controller-create-options.ts'
import { setupSubmissionConversation, type SubmissionPlan } from './task-controller-submission.ts'

/** Explicit dependencies for task creation and wakeup after durable admission. */
export interface TaskCreateContext {
  resources: TaskControllerResources
  deviceId: string
  allowFakeModel?: boolean | undefined
  wake: () => void
}

interface InitialTaskInput {
  projectId: string
  deviceId: string
  agent: PiCreate
  allowFakeModel?: boolean | undefined
  branchId?: string | undefined
  session?: ConversationState | undefined
  headVersion: number
  chat?: ChatSubmission | undefined
  chatContext?: ReturnType<typeof buildChatContext> | undefined
  taskId?: string | undefined
  source?: InboxSource | undefined
}

const resolveSubmissionSession = (
  resources: TaskControllerResources,
  projectId: string,
  id: string | undefined,
  deviceId: string,
): { entry?: ReturnType<TaskControllerResources['conversations']['catalog']>['entries'][number] | undefined; session?: ConversationState | undefined } => {
  const entry = id ? resources.conversations.catalog().entries.find((row) => row.id === id && row.projectId === projectId) : undefined
  const session = entry ? resources.conversations.findById(entry.id) : undefined
  if (id && (!entry || entry.archived || !session || session.ownerDeviceId !== deviceId)) throw new LocalOperationError('会话不存在、已归档或不属于当前执行设备，请刷新工作区后重试。')
  return { entry, session }
}

const prepareCreateModel = async (context: TaskCreateContext, projectId: string, agent: PiCreate, prepared?: ConfirmedModelSelection): Promise<void> => {
  if (agent.mode !== 'real') return
  // Main IPC confirms the exact real-model send before calling create(); this mode is not an authority boundary.
  if (prepared) {
    if (canonicalJson(agent.model ?? null) !== canonicalJson(prepared.selection)) throw new LocalOperationError('模型选择与已确认配置不一致。')
    const providers = context.resources.models.view().providers
    const current = context.resources.models.resolve(prepared.selection).model
    const expected = prepared.binding ?? modelRouteState(providers, prepared.route)
    if (canonicalJson(modelRouteState(providers, current)) !== canonicalJson(expected)) throw new LocalOperationError('模型端点已在确认期间变化，请刷新后重试。')
  } else await context.resources.models.prepare(agent.model)
  await context.resources.runtimeKey(context.resources.scope, projectId, agent.model)
}

const resolveBranchId = (forkId: string | undefined, entry: { id: string; source?: unknown } | undefined): string | undefined => forkId ?? (entry?.source ? entry.id : undefined)

const returnableExistingSubmission = (resources: TaskControllerResources, existing: TaskState | undefined): TaskState | undefined =>
  existing?.agent && existing.phase !== 'ready' && !resources.conversations.find(existing.taskId)?.pendingWorktree ? existing : undefined

const resolveSubmissionChat = (resources: TaskControllerResources, projectId: string, id: string | undefined, agent: PiCreate, prepared?: ConfirmedModelSelection): ChatSubmission | undefined => {
  const chat = agent.chatInputId ? readChatSubmission(resources, projectId, agent.chatInputId, id ?? 'new', agent.prompt) : undefined
  if (prepared?.chatDocument !== undefined && (prepared.chatDocument ?? null) !== (chat ? canonicalJson(chat.document) : null))
    throw new LocalOperationError('会话结构化输入上下文已变化，请刷新后重新确认。')
  return chat
}

const findExistingSubmission = (
  resources: TaskControllerResources,
  session: ConversationState | undefined,
  branchId: string | undefined,
  chat: ChatSubmission | undefined,
  taskId: string | undefined,
): TaskState | undefined => (taskId ? resources.findTask(taskId) : branchId ? undefined : session ? resources.findTask(session.rootTaskId) : chat ? resources.findTask(chat.taskId) : undefined)

const assertStableWorktreeCompatible = (conversation: ConversationState | undefined, worktree: CreateWorktree | undefined): void => {
  const pending = conversation?.pendingWorktree
  const created = conversation?.worktree
  if (!worktree) {
    if (pending || created) throw new LocalOperationError('已存在的会话包含 Worktree，不能用无 Worktree 请求复用。')
    return
  }
  if (pending) {
    if (canonicalJson(pending) !== canonicalJson(worktree)) throw new LocalOperationError('已存在的会话 Worktree 请求不一致。')
    if (created && created.repositoryRoot !== worktree.repository) throw new LocalOperationError('已存在的会话 Worktree 仓库不一致。')
    return
  }
  if (!created) throw new LocalOperationError('已存在的任务没有匹配的 Worktree，不能用 Worktree 请求复用。')
  if (created.repositoryRoot !== worktree.repository) throw new LocalOperationError('已存在的会话 Worktree 仓库不一致。')
  const pinnedCommit = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(worktree.from)
  if (!pinnedCommit || worktree.from.toLowerCase() !== created.baseCommit) throw new LocalOperationError('已存在的会话 Worktree 起点无法核验一致，不能复用。')
}

const validateExistingSubmission = (
  resources: TaskControllerResources,
  projectId: string,
  agent: PiCreate,
  session: ConversationState | undefined,
  branchId: string | undefined,
  existing: TaskState | undefined,
  chat: ChatSubmission | undefined,
  taskId: string | undefined,
  worktree: CreateWorktree | undefined,
): void => {
  if (session && !branchId && chat && chat.taskId !== session.rootTaskId) throw new LocalOperationError('提交所属的会话已变化，请刷新后重试。')
  if (session && !branchId && !existing && session.turns.length) throw new LocalOperationError('此会话已经受理输入，请打开原会话。')
  if (taskId && existing) {
    if (existing.projectId !== projectId) throw new LocalOperationError('已存在的任务不属于该项目。')
    if (!existing.agent) throw new LocalOperationError('已存在的任务缺少 Agent 状态，不能复用。')
    if (existing.agent.mode !== 'real') throw new LocalOperationError('已存在的任务不是真实模型任务，不能复用。')
    if (canonicalJson(existing.agent.model ?? null) !== canonicalJson(agent.model ?? null)) throw new LocalOperationError('已存在的任务模型配置不一致。')
    if (resources.readArtifact(projectId, existing.agent.prompt) !== agent.prompt) throw new LocalOperationError('已存在的任务提示词不一致。')
    const conversation = resources.conversations.find(taskId)
    assertStableWorktreeCompatible(conversation, worktree)
  }
  if (existing?.agent && (existing.agent.chatInputId !== agent.chatInputId || existing.agent.mode !== agent.mode || resources.readArtifact(projectId, existing.agent.prompt) !== agent.prompt))
    throw new LocalOperationError('提交与原任务不匹配，请刷新后重试。')
}

const prepareSubmissionPlan = (resources: TaskControllerResources, agent: PiCreate, chat: ChatSubmission | undefined, literalPrompt: boolean): SubmissionPlan => {
  const chatContext = chat ? admitChatInput(resources, chat, agent.mode, agent.model) : undefined
  const planMode = literalPrompt ? undefined : parsePlanCommand(chat?.document.parts ?? agent.prompt)
  const hasAttachments = !!chat && (chat.document.attachments.length > 0 || chat.document.parts.some((part) => part.kind !== 'text'))
  if (planMode && !planMode.active && hasAttachments) throw new LocalOperationError('/plan off 不能携带附件；输入已保留。')
  const modeOnly = !!planMode && !planMode.message && !hasAttachments
  return { chatContext, planMode, modeOnly }
}

const createInitialTaskState = async (resources: TaskControllerResources, input: InitialTaskInput): Promise<TaskState> => {
  const { projectId, deviceId, agent, allowFakeModel, branchId, session, headVersion, chat, chatContext, taskId } = input
  if (branchId) return createForkTask(resources, projectId, branchId, agent, headVersion, chatContext, { allowFakeModel })
  if (session)
    return resources.createTurnTask({
      taskId: session.rootTaskId,
      projectId,
      owner_device_id: deviceId,
      conversation: { id: session.id, turnId: session.firstTurnId, history: [] },
      version: 1,
      attempt: 1,
      revision: 0,
      sequence: 0,
      generation: resources.scope.generation,
      phase: 'ready',
      children: [],
      tools: [],
      messages: [],
      usage: { requests: 0, outputTokens: 0 },
      control: { project_version: headVersion, question_id: null, in_flight: false, receipts: [] },
    })
  return resources.createTask({
    ...resources.scope,
    expectedRevision: resources.revision(),
    projectId,
    ...(chat ? { taskId: chat.taskId } : taskId ? { taskId } : {}),
    control: { project_version: headVersion, question_id: null, in_flight: false, receipts: [] },
  })
}

const applyCreateAgentState = async (
  context: TaskCreateContext,
  state: TaskState,
  agent: PiCreate,
  branchId: string | undefined,
  chatContext: ReturnType<typeof buildChatContext> | undefined,
  modeOnly: boolean,
): Promise<TaskState> => {
  const { resources } = context
  if (!branchId && !state.agent) {
    const prompt = resources.writeArtifact({ ...resources.scope, projectId: state.projectId }, Buffer.from(agent.prompt))
    return resources.updateTask(state.taskId, (saved): TaskState => initializeTaskAgent(resources, saved, agent, prompt, chatContext, modeOnly))
  }
  if (agent.mode === 'real' && state.agent && state.phase === 'ready') {
    const selection = agent.model ?? resources.models.view().selection
    if (selection && canonicalJson(state.agent.model ?? null) !== canonicalJson(selection)) {
      if (!resources.models.resolve(selection).model.input.includes('image') && transcriptHasImages(resources, projectPiActor(state, { kind: 'main' })))
        throw new LocalOperationError('MODEL_IMAGE_UNSUPPORTED: 当前上下文包含图片，请选择支持图片的模型。')
      return resources.updateTask(state.taskId, (saved): TaskState => ({ ...saved, agent: { ...saved.agent!, model: selection } }))
    }
  }
  return state
}

const assertSubmissionPolicy = (context: TaskCreateContext, agent: PiCreate, branchId: string | undefined, entry: { source?: { mode?: 'fake' | 'real' } } | undefined): void => {
  if (context.allowFakeModel === true) return
  if (agent.mode === 'fake') throw new LocalOperationError('演示会话仅用于开发与测试，不能继续执行。')
  if (branchId && entry?.source?.mode === 'fake') throw new LocalOperationError('演示会话不能作为正式任务的分支来源。')
}

/** Run one serialized task creation after main has verified the caller scope. */
export const createTaskSubmission = async (
  context: TaskCreateContext,
  projectId: string,
  agent: PiCreate,
  forkId?: string,
  worktree?: CreateWorktree,
  sessionId?: string,
  prepared?: ConfirmedModelSelection,
  options?: TaskCreateOptions,
): Promise<CreatedTask> => {
  const { resources, deviceId } = context
  if (!resources.projectSnapshot(projectId)) throw new LocalOperationError('项目不存在或已删除，请刷新工作区后重试。')
  if (forkId && sessionId) throw new LocalOperationError('不能同时指定已有会话与分支来源。')
  const taskId = options?.taskId
  if (taskId && (forkId || sessionId || agent.chatInputId)) throw new LocalOperationError('指定 taskId 仅适用于没有分支、已有会话或结构化输入的新会话。')
  if (options?.sessionPolicy && (forkId || sessionId || agent.chatInputId)) throw new LocalOperationError('会话策略覆盖仅适用于没有分支、已有会话或结构化输入的新会话。')
  const id = sessionId ?? forkId
  const { entry, session } = resolveSubmissionSession(resources, projectId, id, deviceId)
  const branchId = resolveBranchId(forkId, entry)
  assertSubmissionPolicy(context, agent, branchId, entry)
  const headVersion = resources.revision()
  await prepareCreateModel(context, projectId, agent, prepared)
  const chat = resolveSubmissionChat(resources, projectId, id, agent, prepared)
  const existing = findExistingSubmission(resources, session, branchId, chat, taskId)
  validateExistingSubmission(resources, projectId, agent, session, branchId, existing, chat, taskId, worktree)
  const returnable = returnableExistingSubmission(resources, existing)
  if (returnable) {
    if (chat) buildChatContext(resources, chat, agent.mode, agent.model)
    return { taskId: returnable.taskId, projectId }
  }
  const plan = prepareSubmissionPlan(resources, agent, chat, options?.literalPrompt === true)
  let state = await createInitialTaskState(resources, {
    projectId,
    deviceId,
    agent,
    allowFakeModel: context.allowFakeModel,
    branchId,
    session,
    headVersion,
    chat,
    chatContext: plan.chatContext,
    taskId,
    source: options?.source,
  })
  state = await applyCreateAgentState(context, state, agent, branchId, plan.chatContext, plan.modeOnly)
  const setup = await setupSubmissionConversation(resources, state, agent, {
    session,
    branchId,
    plan,
    chat,
    worktree,
    headVersion,
    ...(options?.source ? { source: options.source } : {}),
    ...(options?.sessionPolicy ? { sessionPolicy: options.sessionPolicy } : {}),
  })
  state = setup.state
  if (setup.modeCompleted) return { taskId: state.taskId, projectId: state.projectId }
  // A retried branch submission may outlive its first execution; never register or reconnect it again.
  if (branchId && state.phase !== 'ready') return { taskId: state.taskId, projectId: state.projectId }
  if (state.agent && state.phase === 'ready') await resources.updateTask(state.taskId, (saved) => ({ ...saved, phase: 'running' }))
  context.wake()
  return { taskId: state.taskId, projectId: state.projectId }
}
