import { type BlobRef, parseDto } from '@workspace/shared/common'
import type { ForkSessionRequest, SessionEvent } from '@workspace/shared/sessions'
import { type HistoryPin, type PiCreate, type TaskState, projectTurnExecution } from '@workspace/shared/tasks'
import { randomUUID } from 'node:crypto'
import type { Static } from 'typebox'
import type { ConversationResources, ModelChatResources, PluginRuntime, ProfileScopeResources, TaskApi, WorkspaceResources } from '../kernel/contracts/profile.ts'
import { captureInputs } from '../execution/agent/input-dependencies.ts'
import { projectPiActor } from '../execution/agent/pi-actor.ts'
import { initialCapabilities } from '../execution/agent/pi-capabilities.ts'
import { committedPiTranscript, pendingPiCalls, piTranscriptSegments, restorePiTranscript } from '../execution/agent/pi-recovery.ts'
import { materializePiTailResults, planPiTailRepair } from '../execution/agent/pi-tail-plan.ts'
import { verifyPiInputs } from '../execution/agent/pi-verifier.ts'
import { verifyConversationHistory } from '../execution/control/conversation-execution.ts'
import { transcriptHasImages } from '../execution/agent/context-compaction.ts'
import { LocalOperationError } from '../storage/local-error.ts'
import { ForkSeedSchema, readHistoryPin } from './history-pin.ts'
import { readForkPrefix, type ForkPrefixResources } from './session-fork-prefix.ts'

export type CreateForkTaskResources = Pick<ProfileScopeResources, 'scope' | 'projectSnapshot'> &
  Pick<TaskApi, 'createTurnTask' | 'findTask' | 'readTaskVersion'> &
  Pick<ConversationResources, 'conversations'> &
  Pick<WorkspaceResources, 'readArtifact' | 'writeArtifact' | 'readText'> &
  Pick<ModelChatResources, 'models'> &
  Partial<Pick<ModelChatResources, 'verifyChatInput'>> &
  Pick<PluginRuntime, 'registry' | 'trustedSkills'>

export type BuildForkSeedResources = ForkPrefixResources &
  Pick<WorkspaceResources, 'writeArtifact' | 'readText'> &
  Pick<PluginRuntime, 'registry'> &
  Partial<Pick<ModelChatResources, 'verifyChatInput'>>

type ConversationEntry = ReturnType<CreateForkTaskResources['conversations']['catalog']>['entries'][number]
type ConversationRecord = NonNullable<ReturnType<CreateForkTaskResources['conversations']['findById']>>
type ForkProject = NonNullable<ReturnType<CreateForkTaskResources['projectSnapshot']>>
type ForkSeed = Static<typeof ForkSeedSchema>
type ForkChat = ReturnType<ModelChatResources['buildChatContext']> | undefined

/** Load the branch seed and verify its persisted source identity before creating or reusing a task. */
const resolveForkTarget = (resources: CreateForkTaskResources, projectId: string, id: string) => {
  const entry = resources.conversations.catalog().entries.find((row): boolean => row.id === id && row.projectId === projectId)
  const conversation = entry && resources.conversations.findById(entry.id)
  if (!entry?.source || !conversation || entry.archived) throw new Error('分支不可用，请先取消归档。')
  if (!entry.source.seed) throw new Error('分支缺少已确认的持久种子，请重新创建分支。')
  const seed = parseDto(ForkSeedSchema, JSON.parse(resources.readArtifact(projectId, entry.source.seed)) as unknown)
  const source = seed.task
  if (
    source.taskId !== entry.source.taskId ||
    source.version !== entry.source.version ||
    source.attempt !== entry.source.attempt ||
    source.revision !== entry.source.revision ||
    seed.boundary !== entry.source.boundary
  )
    throw new Error('分支来源身份无法核验。')
  return { entry, conversation, seed, source }
}

/** Return an already materialized root task after verifying the submitted branch intent. */
const reuseSubmittedFork = async (
  resources: CreateForkTaskResources,
  entry: ConversationEntry,
  conversation: ConversationRecord,
  agent: PiCreate,
  projectId: string,
): Promise<TaskState | undefined> => {
  const previous = resources.findTask(entry.rootTaskId)
  if (!previous) return undefined
  if (previous.agent?.mode !== agent.mode || previous.agent.chatInputId !== agent.chatInputId || resources.readArtifact(projectId, previous.agent.prompt) !== agent.prompt)
    throw new Error('分支已提交，请打开现有会话。')
  if (previous.phase === 'ready' && conversation.held && !conversation.turns.length) await resources.conversations.update(conversation.id, (saved) => ({ ...saved, held: false }))
  return previous
}

/** Build the fresh root task era, pinning the frozen source snapshot into its history. */
const buildForkBase = (
  resources: CreateForkTaskResources,
  entry: ConversationEntry,
  conversation: ConversationRecord,
  projectId: string,
  project: ForkProject,
  source: TaskState,
  seed: ForkSeed,
  agent: PiCreate,
  projectVersion: number,
): TaskState => ({
  taskId: entry.rootTaskId,
  projectId,
  owner_device_id: conversation.ownerDeviceId,
  version: 1,
  attempt: 1,
  revision: 0,
  sequence: 0,
  generation: resources.scope.generation,
  conversation: {
    id: conversation.id,
    turnId: conversation.firstTurnId,
    history: [
      ...(source.conversation?.history ?? []),
      { taskId: source.taskId, version: source.version, boundary: seed.boundary, snapshot: resources.writeArtifact({ ...resources.scope, projectId }, Buffer.from(JSON.stringify(source))) },
    ],
  },
  phase: 'ready',
  children: [],
  tools: [],
  messages: [],
  // Main-owned confirmation authorizes real-model sends before creation; keep the captured authority least-privileged.
  authorization: { ...project.permissions, modelSend: agent.mode === 'real' && project.permissions.modelSend },
  usage: { requests: 0, outputTokens: 0 },
  control: { project_version: projectVersion, question_id: null, in_flight: false, receipts: [] },
})

/** Verify the fork history and model capabilities, then write bounded transcript context segments. */
const buildForkContext = (resources: CreateForkTaskResources, source: TaskState, project: ForkProject, agent: PiCreate): BlobRef[] => {
  verifyPiInputs(resources.registry, source, source.agent!, project)
  const messages = committedPiTranscript(restorePiTranscript(source.agent!, source.messages, (ref) => resources.readArtifact(source.projectId, ref))).filter((message) => message.role !== 'system')
  if (pendingPiCalls(messages).length) throw new Error('分支工具历史尚未闭合。')
  if (agent.mode === 'real') {
    const selection = agent.model ?? resources.models.view().selection
    if (selection && !resources.models.resolve(selection).model.input.includes('image') && transcriptHasImages(resources, projectPiActor(source, { kind: 'main' })))
      throw new LocalOperationError('MODEL_IMAGE_UNSUPPORTED: 当前上下文包含图片，请选择支持图片的模型。')
  }
  const contextText = JSON.stringify(messages)
  if (Buffer.byteLength(contextText) > 128000) throw new Error('分支历史超过上下文额度。')
  return piTranscriptSegments(contextText, (text) => resources.writeArtifact({ ...resources.scope, projectId: source.projectId }, Buffer.from(text)))
}

const forkInputIds = (project: ForkProject, source: TaskState, chat: ForkChat): string[] =>
  project.files.filter((file): boolean => file.readable && (!file.mediaType || source.agent!.inputIds.includes(file.id) || !!chat?.inputIds.includes(file.id))).map((file): string => file.id)

/** Assemble the claimed task candidate with fresh capabilities, identity and optional chat context. */
const buildForkCandidate = (
  resources: CreateForkTaskResources,
  projectId: string,
  agent: PiCreate,
  base: TaskState,
  source: TaskState,
  project: ForkProject,
  prompt: BlobRef,
  context: BlobRef[],
  inputIds: string[],
  chat: ForkChat,
): TaskState => ({
  ...base,
  agent: {
    mode: agent.mode,
    ...(agent.mode === 'real' ? { model: agent.model ?? resources.models.view().selection! } : {}),
    ...(agent.chatInputId ? { chatInputId: agent.chatInputId } : {}),
    sessionId: randomUUID(),
    inputs: captureInputs(base, project, inputIds),
    inputIds,
    status: 'idle',
    capabilities: initialCapabilities('main', project.permissions.fileAccess, resources.trustedSkills, project.permissions.browserAccess, resources.registry),
    prompt,
    context: chat?.context.length
      ? [
          resources.writeArtifact(
            { ...resources.scope, projectId },
            Buffer.from(
              JSON.stringify([
                ...(JSON.parse(context.map((ref) => resources.readArtifact(projectId, ref)).join('')) as unknown[]),
                ...chat.context.flatMap((ref): unknown[] => JSON.parse(resources.readArtifact(projectId, ref)) as unknown[]),
              ]),
            ),
          ),
        ]
      : context,
    contextVersion: 0,
    ...(source.agent!.contextResources === undefined ? {} : { contextResources: source.agent!.contextResources }),
    checkpointMessages: 0,
    sources: [],
    pendingInputs: [],
    draft: null,
    corrections: 0,
    elapsedMs: 0,
    notice: '',
  },
})

/** Materialize an explicitly submitted branch with fresh authority and usage counters; no old executor state is copied. */
export const createForkTask = async (
  resources: CreateForkTaskResources,
  projectId: string,
  id: string,
  agent: PiCreate,
  projectVersion: number,
  chat: ForkChat,
  options: { allowFakeModel?: boolean | undefined } = {},
): Promise<TaskState> => {
  const { entry, conversation, seed, source } = resolveForkTarget(resources, projectId, id)
  if (source.agent?.mode === 'fake' && options.allowFakeModel !== true) throw new LocalOperationError('演示会话仅用于开发与测试，不能作为分支来源。')
  const previous = await reuseSubmittedFork(resources, entry, conversation, agent, projectId)
  if (previous) return previous
  const project = resources.projectSnapshot(projectId)
  if (!project) throw new Error('本地项目不可用。')
  const base = buildForkBase(resources, entry, conversation, projectId, project, source, seed, agent, projectVersion)
  verifyConversationHistory(resources, base)
  const context = buildForkContext(resources, source, project, agent)
  const prompt = resources.writeArtifact({ ...resources.scope, projectId }, Buffer.from(agent.prompt))
  const inputIds = forkInputIds(project, source, chat)
  const task = await resources.createTurnTask(buildForkCandidate(resources, projectId, agent, base, source, project, prompt, context, inputIds, chat))
  await resources.conversations.update(conversation.id, (saved) => ({ ...saved, held: false }))
  return task
}

/** Freeze the selected durable prefix and close only its open tail, without touching the source writer. */
export const buildForkSeed = (
  resources: BuildForkSeedResources,
  input: ForkSessionRequest,
  options: { allowFakeModel?: boolean } = {},
): { source: TaskState; boundary: number; seed: BlobRef; log: SessionEvent[]; workspace: ReturnType<typeof readForkPrefix>['workspace'] } => {
  const prefix = readForkPrefix(resources, input)
  const source = prefix.source
  if (source.agent?.mode === 'fake' && options.allowFakeModel !== true) throw new LocalOperationError('演示会话仅用于开发与测试，不能作为分支来源。')
  verifyPiInputs(resources.registry, source, source.agent!, resources.projectSnapshot(source.projectId))
  const write = (text: string): BlobRef => resources.writeArtifact({ ...resources.scope, projectId: source.projectId }, Buffer.from(text))
  const pins: HistoryPin[] = []
  for (const pin of source.conversation?.history ?? []) {
    const old = pin.snapshot ? readHistoryPin(resources, source.projectId, pin) : prefix.history.get(`task:${pin.taskId}/${pin.version}`)
    if (!old) throw new Error('分支历史轮次不可用。')
    const frozen = { ...old, ...(old.conversation ? { conversation: { ...old.conversation, history: [...pins] } } : {}) }
    const boundary = pin.boundary ?? prefix.events.findLast((event) => event.key === `task:${pin.taskId}/${pin.version}`)?.seq
    pins.push({ taskId: pin.taskId, version: pin.version, ...(boundary === undefined ? {} : { boundary }), snapshot: write(JSON.stringify(frozen)) })
  }
  const base = { ...source, ...(source.conversation ? { conversation: { ...source.conversation, history: pins } } : {}) }
  verifyConversationHistory(resources, base)
  const saved = projectPiActor(base, { kind: 'main' })
  const time = prefix.events.at(-1)!.time
  const plan = planPiTailRepair(saved, source.taskId, (ref) => resources.readArtifact(source.projectId, ref), 'forked', time)
  let task = materializePiTailResults(saved, plan, source.taskId, source.attempt, write)
  for (const event of plan.events)
    task = { ...task, phase: 'requires_review', agent: { ...task.agent, status: 'idle', lifecycle: event, execution: projectTurnExecution(task.agent.execution, event) } }
  const context = committedPiTranscript(restorePiTranscript(task.agent, task.messages, (ref) => resources.readArtifact(source.projectId, ref)))
  if (Buffer.byteLength(JSON.stringify(context.filter((message) => message.role !== 'system'))) > 128000) throw new Error('分支历史超过上下文额度。')
  const snapshot = { ...task }
  // Actor projections expose browser at the top level; durable TaskState keeps it inside agent.
  delete snapshot.browser
  const data = parseDto(ForkSeedSchema, { boundary: prefix.boundary, inheritedEventCount: prefix.boundary + 1, task: snapshot, events: plan.events })
  const seed = write(JSON.stringify(data))
  const marker: SessionEvent = {
    type: 'session/commit',
    seq: prefix.boundary + 1,
    time,
    key: 'fork:seed',
    revision: 1,
    metadata: { revision: 1 },
    operations: [
      { type: 'record/created', data: { revision: 1, seed, ...data } },
      ...plan.results
        .filter((result) => result.recovery)
        .map((result): SessionEvent['operations'][number] => ({ type: 'tool/result', data: { collection: 'tools', record: task.tools.find((tool) => tool.recovery?.callId === result.call.id) } })),
      ...plan.events.map((event): SessionEvent['operations'][number] => ({ type: 'domain/event', data: event })),
    ],
  }
  return { source, boundary: prefix.boundary, seed, log: [...prefix.events, marker], workspace: prefix.workspace }
}
