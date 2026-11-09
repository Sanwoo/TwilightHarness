import { buildChatContext } from './chat-service.ts'
import { randomUUID } from 'node:crypto'
import { parseDto, projectTurnExecution, type PiCreate, type TaskState, type HistoryPin, type BlobRef, type ForkSessionRequest, type SessionEvent } from '@workspace/shared'
import type { ProfileResources } from '../app/profile-services.ts'
import { verifyConversationHistory } from '../execution/control/conversation-execution.ts'
import { ForkSeedSchema, readHistoryPin } from './history-pin.ts'
import { readForkPrefix } from './session-fork-prefix.ts'
import { planPiTailRepair, materializePiTailResults } from '../execution/agent/pi-tail-plan.ts'
import { projectPiActor } from '../execution/agent/pi-actor.ts'
import { committedPiTranscript, restorePiTranscript, pendingPiCalls, piTranscriptSegments } from '../execution/agent/pi-recovery.ts'
import { verifyPiInputs } from '../execution/agent/pi-verifier.ts'
import { captureInputs } from '../execution/agent/input-dependencies.ts'
import { initialCapabilities } from '../execution/agent/pi-capabilities.ts'

/** Materialize an explicitly submitted branch with fresh authority and usage counters; no old executor state is copied. */
export const createForkTask = async (resources: ProfileResources, projectId: string, id: string, agent: PiCreate, projectVersion: number): Promise<TaskState> => {
  const entry = resources.conversations.catalog().entries.find((row): boolean => row.id === id && row.projectId === projectId)
  const conversation = entry && resources.conversations.find(entry.rootTaskId)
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
  const previous = resources.findTask(entry.rootTaskId)
  if (previous) {
    if (previous.agent?.mode !== agent.mode || previous.agent.chatInputId !== agent.chatInputId || resources.readArtifact(projectId, previous.agent.prompt) !== agent.prompt)
      throw new Error('分支已提交，请打开现有会话。')
    if (previous.phase === 'ready' && conversation.held && !conversation.turns.length) await resources.conversations.update(conversation.id, (saved) => ({ ...saved, held: false }))
    return previous
  }
  const project = resources.projectSnapshot(projectId)
  if (!project) throw new Error('本地项目不可用。')
  const base: TaskState = {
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
    authorization: { ...project.permissions, modelSend: agent.mode === 'real' && agent.confirmModelSend },
    usage: { requests: 0, outputTokens: 0 },
    control: { project_version: projectVersion, question_id: null, in_flight: false, receipts: [] },
  }
  verifyConversationHistory(resources, base)
  verifyPiInputs(resources.registry, source, source.agent!, project)
  const messages = committedPiTranscript(restorePiTranscript(source.agent!, source.messages, (ref) => resources.readArtifact(projectId, ref))).filter((message) => message.role !== 'system')
  if (pendingPiCalls(messages).length) throw new Error('分支工具历史尚未闭合。')
  const contextText = JSON.stringify(messages)
  if (Buffer.byteLength(contextText) > 128000) throw new Error('分支历史超过上下文额度。')
  const context = piTranscriptSegments(contextText, (text) => resources.writeArtifact({ ...resources.scope, projectId }, Buffer.from(text)))
  const chat = agent.chatInputId ? buildChatContext(resources, projectId, agent.chatInputId, agent.mode, agent.model) : undefined
  const prompt = resources.writeArtifact({ ...resources.scope, projectId }, Buffer.from(agent.prompt))
  const inputIds = project.files
    .filter((file): boolean => file.readable && (!file.mediaType || source.agent!.inputIds.includes(file.id) || !!chat?.inputIds.includes(file.id)))
    .map((file): string => file.id)
  const task = await resources.createTurnTask({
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
      contextResources: source.agent!.contextResources,
      checkpointMessages: 0,
      sources: [],
      pendingInputs: [],
      draft: null,
      corrections: 0,
      elapsedMs: 0,
      notice: '',
    },
  })
  await resources.conversations.update(conversation.id, (saved) => ({ ...saved, held: false }))
  return task
}

/** Freeze the selected durable prefix and close only its open tail, without touching the source writer. */
export const buildForkSeed = (
  resources: ProfileResources,
  input: ForkSessionRequest,
): { source: TaskState; boundary: number; seed: BlobRef; log: SessionEvent[]; workspace: ReturnType<typeof readForkPrefix>['workspace'] } => {
  const prefix = readForkPrefix(resources, input)
  const source = prefix.source
  verifyPiInputs(resources.registry, source, source.agent!, resources.projectSnapshot(source.projectId))
  const write = (text: string): BlobRef => resources.writeArtifact({ ...resources.scope, projectId: source.projectId }, Buffer.from(text))
  const pins: HistoryPin[] = []
  for (const pin of source.conversation?.history ?? []) {
    const old = pin.snapshot ? readHistoryPin(resources, source.projectId, pin) : prefix.history.get(`task:${pin.taskId}/${pin.version}`)
    if (!old) throw new Error('分支历史轮次不可用。')
    const frozen = { ...old, ...(old.conversation ? { conversation: { ...old.conversation, history: [...pins] } } : {}) }
    const boundary = pin.boundary ?? prefix.events.findLast((event) => event.key === `task:${pin.taskId}/${pin.version}`)?.seq
    pins.push({ taskId: pin.taskId, version: pin.version, boundary, snapshot: write(JSON.stringify(frozen)) })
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
