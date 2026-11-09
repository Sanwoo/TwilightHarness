import { createPiModelRequests } from '../model/pi-model-requests.ts'
import { createPiToolBatch } from './pi-tool-batch.ts'

import { teamIdentity } from '../../sessions/agent-team.ts'
import {
  teamToolSchemas,
  projectTurnExecution,
  projectTodos,
  type LifecycleEvent,
  type TurnOutcome,
  canonicalJson,
  questionParameters,
  selectPlanMode,
  ptcToolParameters,
  defaultPtcSettings,
  taskTerminal,
  type TaskState,
  type CapabilityState,
} from '@workspace/shared'

import { goalHost } from '../../goals/goal-host.ts'
import { ContextCompactionError } from './context-compaction.ts'
import { webCapabilities, webToolAvailable } from '../../web/web-tools.ts'

import { inboxPiMessage } from '../../sessions/inbox-execution.ts'
import { actorActivations } from './actor-activations.ts'

import { userQuestions } from '../control/user-questions.ts'
import { operationApprovals } from '../../approvals/operation-approvals.ts'
import { claimConversationStep, verifyConversationHistory } from '../control/conversation-execution.ts'
import { projectPiActor, applyPiActorChange, type PiActor, type PiActorState, type PiActorChange } from './pi-actor.ts'
import type { PiLoad, PiOperation, PiReply, PiResponse } from '../runtime/runtime-protocol.ts'
import { toolReply as reply } from '../../tools/pi-content-tools.ts'
import { readReportedUsage } from './pi-observability.ts'
import { browserAutomationPaused } from '../../browser/browser-handoff.ts'
import { captureInputs } from './input-dependencies.ts'
import { createHash, randomUUID } from 'node:crypto'

import type { PiResources } from './pi-resources.ts'
import type { BlobRef } from '../../storage/local-schema.ts'
import { allowedTools, initialCapabilities, verifyCapabilities, activeCapabilities, toolPin, type ToolName } from './pi-capabilities.ts'
import type { SkillProvider } from '../../skills/skill-provider.ts'
import type { TrustedSkills } from '../../skills/trusted-skills.ts'
import type { BrowserSession } from '../../browser/browser-session.ts'
import type { AgentMessage } from '@earendil-works/pi-agent-core'
import { verifyPiCompletion, verifyPiInputs } from './pi-verifier.ts'

import { parsePiTranscript, restorePiTranscript, committedPiTranscript, pendingPiCalls, piTranscriptSegments, hasUnknownPiEffects } from './pi-recovery.ts'
import { repairPiTail } from './pi-tail-repair.ts'
import type { ToolRegistry } from '../../tools/tool-registry.ts'
import { createPiLifecycle, type PiLifecycle, type RequestLifecycleContext } from './pi-lifecycle.ts'
import { subagentSettlementText } from './subagent-settlements.ts'

import { todoCapabilities, todoDescription } from '../../tools/todo-tool.ts'
import { ModelUnavailableError } from '../../storage/local-error.ts'
import type { RetryTiming } from '../model/pi-request-retry.ts'
import { sameModelRoute } from '../../models/model-route-snapshot.ts'

/** Evaluation-only policy injection; never exposed to Runtime, renderer or remote commands. */
export interface PiEvaluationPolicy {
  runId?: string
  stall?: 'detect' | 'budget-only'
  requestLimit?: number
}
export interface PiBroker {
  appendEvent: (event: Omit<LifecycleEvent, 'namespace' | 'id' | 'sessionId' | 'turnId'>) => Promise<void>
  prepare: () => Promise<void>
  handle: (operation: PiOperation) => Promise<PiResponse>
  close: (force?: boolean) => Promise<void>
}

interface PiBrokerOptions {
  resources: PiResources
  task: TaskState
  admit: () => Promise<void>
  signal: AbortSignal
  childId?: string
  skills?: TrustedSkills
  closeBrowser?: () => Promise<void>
  browserFactory?: (signal: AbortSignal) => Promise<BrowserSession>
  evaluation?: PiEvaluationPolicy
  lifecycle?: PiLifecycle
  registry?: ToolRegistry
  retryTiming?: RetryTiming
}

/** Bind one actor's model/tool requests to the main-owned task and durable commit boundary. */
export const createPiBroker = ({
  resources,
  task,
  admit,
  signal: ownerSignal,
  childId,
  skills: builtinSkills = resources.trustedSkills,
  browserFactory,
  closeBrowser,
  evaluation = {},
  registry = resources.registry,
  lifecycle = resources.lifecycle ?? createPiLifecycle(),
  retryTiming,
}: PiBrokerOptions): PiBroker => {
  const skills: SkillProvider = resources.skills?.filesystem.provider(task.projectId, builtinSkills) ?? builtinSkills
  const closing = new AbortController()
  const signal = AbortSignal.any([ownerSignal, closing.signal])
  const runId = evaluation.runId ?? randomUUID()
  const questionConfig = resources.executionSettings?.().settings.userQuestions ?? { mode: 'legacy' as const }
  const allowParallelInProgress = resources.executionSettings?.().settings.allowParallelInProgress ?? true
  const activations = actorActivations(resources.scope)
  const initialChild = childId ? task.children.find((row): boolean => row.id === childId) : undefined
  if (childId && !initialChild?.work) throw new Error('Unknown child actor')
  const role = initialChild?.work?.role ?? 'main'
  const conversation = childId ? undefined : resources.conversations?.find(task.taskId)
  const sessionId = childId ? initialChild!.work!.agent.sessionId : (conversation?.id ?? task.conversation?.id ?? task.taskId)
  const previousExecution = initialChild?.work?.agent.execution
  const turnId = childId
    ? previousExecution?.sessionId === sessionId && !previousExecution.outcome
      ? previousExecution.turnId
      : randomUUID()
    : (task.conversation?.turnId ?? conversation?.firstTurnId ?? `${task.taskId}-${task.version}`)
  const actorId = childId ?? task.taskId
  const actorAttempt = initialChild?.attempt ?? task.attempt
  const step = (initialChild?.work?.delegation ?? task.delegation)?.step ?? 0
  const allowedInputs = (initialChild?.work?.agent ?? task.agent)?.inputIds ?? []
  const binding: PiActor = initialChild?.work ? { kind: 'child', id: initialChild.id, attempt: actorAttempt, role: initialChild.work.role } : { kind: 'main' }
  /** Project only the bound actor while exposing the current shared task facts as readonly. */
  const actor = (root: TaskState): PiActorState => projectPiActor(root, binding)
  let fatal = false
  let concluded = false
  let prepared = false
  let lastTime = Date.now()
  /** Read only the original task/version/attempt and scope for this run. */
  const rootState = (): TaskState => {
    const value = resources.readTask(task.taskId)
    if (!value.agent || value.version !== task.version || value.attempt !== task.attempt || value.generation !== task.generation || value.owner_device_id !== task.owner_device_id)
      throw new Error('Stale Pi run')
    return value
  }
  /** Derive the current actor from one detached, generation-checked root snapshot. */
  const state = (): PiActorState => actor(rootState())
  const inputText = (ref: BlobRef): string => {
    const root = rootState()
    const input = childId ? root.children.find((child) => child.id === childId)?.work?.inputs?.find((input) => input.content.id === ref.id) : undefined
    return input?.settlement ? subagentSettlementText(resources, root, input.settlement, childId) : resources.readArtifact(task.projectId, ref)
  }
  /** Commit a main-owned transition; keep elapsed execution time across answers and retries. */
  const save = async (update: (value: PiActorState) => PiActorChange, event?: Omit<LifecycleEvent, 'namespace' | 'id' | 'sessionId' | 'turnId'>, beforeCommit?: () => void): Promise<PiActorState> => {
    const now = Date.now()
    const elapsed = Math.max(0, now - lastTime)
    const saved = await resources.updateTask(
      task.taskId,
      (value): TaskState => {
        if (value.version !== task.version || value.attempt !== task.attempt || value.generation !== task.generation || value.owner_device_id !== task.owner_device_id)
          throw new Error('Stale Pi commit')
        const next = update(actor(value))
        const fact: LifecycleEvent | undefined = event ? { ...event, namespace: 'harness.lifecycle', id: randomUUID(), sessionId, turnId } : undefined
        const changed = fact
          ? { ...next, agent: { ...next.agent, sessionId, lifecycle: fact, execution: projectTurnExecution(next.agent.execution, fact), todos: projectTodos(next.agent.todos ?? null, fact) } }
          : next
        const summary = childId && next.phase === 'completed' && next.agent.draft ? resources.readArtifact(task.projectId, next.agent.draft).slice(0, 2000) : undefined
        return applyPiActorChange(value, binding, changed, elapsed, summary)
      },
      beforeCommit,
    )
    lastTime = now
    return actor(saved)
  }
  const record = async (event: Omit<LifecycleEvent, 'namespace' | 'id' | 'sessionId' | 'turnId'>): Promise<void> => {
    await save((value) => value, event)
  }
  const transcript = (value: PiActorState): AgentMessage[] => restorePiTranscript(value.agent, value.messages, (ref) => resources.readArtifact(task.projectId, ref))
  const lifecycleContext = (context?: AgentMessage[], attemptId?: string): RequestLifecycleContext => requests.lifecycleContext(context, attemptId)
  const endTurn = async (outcome: TurnOutcome): Promise<void> => {
    if (state().agent.execution?.turnId !== turnId || state().agent.execution?.outcome) return
    await record({ type: 'turn/end', outcome })
    if (!childId && resources.conversations && ['error', 'length', 'empty'].includes(outcome)) {
      const session = resources.conversations.find(task.taskId)
      if (session) goalHost(resources.conversations).disarm(session.id)
    }
    await lifecycle.stage('afterTurn', lifecycleContext())
  }
  const cancellationOutcome = (): TurnOutcome => {
    const reason: unknown = signal.reason
    return reason && typeof reason === 'object' && 'kind' in reason && reason.kind === 'user' ? 'aborted' : 'cancelled'
  }
  const segments = (text: string): BlobRef[] => piTranscriptSegments(text, blob)
  /** Write a completed private file before any snapshot can refer to it. */
  const blob = (text: string): BlobRef => resources.writeArtifact({ ...resources.scope, projectId: task.projectId }, Buffer.from(text))
  /** Corrections across every actor consume one task-version allowance; retries do not replenish it. */
  const corrections = (): number => {
    const root = resources.readTask(task.taskId)
    return root.agent!.corrections + root.children.reduce((sum, child): number => sum + (child.work?.agent.corrections ?? 0), 0)
  }
  /** Read permissions from the executing computer on every boundary and tool effect. */
  const permissions = (): { file: boolean; browser: boolean } => {
    const permission = resources.projectSnapshot(task.projectId)?.permissions
    const authorization = initialChild?.work?.subagent?.authorization ?? task.authorization
    return {
      file: permission?.fileAccess === true && authorization?.fileAccess !== false,
      browser:
        !!browserFactory &&
        resources.executionSettings?.().settings.browserEnabled === true &&
        permission?.browserAccess === true &&
        permission.fileAccess &&
        authorization?.browserAccess !== false &&
        authorization?.fileAccess !== false,
    }
  }
  /** Pin first use, or preserve the existing catalog exactly; never silently upgrade a restored Run. */
  const capabilities = async (): Promise<CapabilityState> => {
    await resources.mcp?.ready(signal)
    signal.throwIfAborted()
    const saved = state().agent!
    let current = saved.capabilities
    try {
      if (!current) {
        if (saved.context.length) throw new Error('旧检查点没有能力版本；请保留记录并创建新任务。')
        const access = permissions()
        current = initialCapabilities(role, access.file, skills, access.browser, registry)
        const initial = current
        await save((value): PiActorState => ({ ...value, agent: { ...value.agent!, capabilities: initial } }))
      }
      const access = permissions()
      verifyCapabilities(current, role, access.file, builtinSkills, access.browser, registry)
      return current
    } catch {
      signal.throwIfAborted()
      await save((value): PiActorState => ({ ...value, phase: 'paused', agent: { ...value.agent!, notice: '能力版本、技能完整性或本机权限不匹配；已保留检查点，请核验后创建新任务。' } }))
      throw new Error('Capability restore or integrity mismatch')
    }
  }
  /** Check role, current project permissions and the acknowledged request tool set independently. */
  const permits = (name: ToolName): boolean => {
    const access = permissions()
    return webToolAvailable(name, resources.web) && allowedTools(role, access.file, access.browser, registry).includes(name) && !!state().agent!.capabilities?.enabled.includes(name)
  }
  /** Recheck all pinned turns at admission and completion, including sources revoked during a model stream. */
  const verifyHistory = (root: TaskState): void => {
    if (root.agent?.chatInputId) {
      if (!resources.verifyChatInput) throw new Error('Chat reference verifier unavailable')
      resources.verifyChatInput(root.projectId, root.agent.chatInputId)
    }
    for (const input of resources.conversations?.find(root.taskId)?.turns ?? []) {
      if (input.step?.taskId !== root.taskId || input.step.version !== root.version || !input.chatInputId || !['claimed', 'consumed'].includes(input.status)) continue
      if (!resources.verifyChatInput) throw new Error('Steering reference verifier unavailable')
      resources.verifyChatInput(root.projectId, input.chatInputId)
    }
    if (!root.conversation) return
    if (!resources.readTaskVersion) throw new Error('Historical task reader unavailable')
    verifyConversationHistory({ ...resources, readTaskVersion: resources.readTaskVersion }, root)
  }
  /** Check every authority boundary; only the Step receiver may continue a successfully stopped draft. */
  const gate = async (completedStep = false): Promise<void> => {
    if (signal.aborted || fatal || browserAutomationPaused(resources.scope, task, childId)) throw new Error('Run stopped')
    await admit()
    const root = rootState()
    const inherited = initialChild?.work?.subagent
    if (inherited && state().agent.mode === 'real') {
      if (!inherited.authorization.modelSend) throw new Error('Child model authority not inherited')
      if (!resources.models || !sameModelRoute(resources.models.resolve(state().agent.model).model, inherited.modelRoute)) throw new Error('Saved child model configuration unavailable')
    }
    verifyHistory(root)
    const saved = actor(root)
    const project = resources.projectSnapshot(task.projectId)!
    if (saved.agent!.sources.some((id): boolean => !project.files.some((file): boolean => file.id === id && file.readable))) throw new Error('Previously used text authorization revoked')
    if (
      (!childId && root.phase !== 'running') ||
      (childId && !root.children.some((row): boolean => row.id === childId && row.phase === 'running')) ||
      signal.aborted ||
      saved.phase !== 'running' ||
      saved.agent!.status === 'waiting_input' ||
      saved.agent!.status === 'waiting_human' ||
      (saved.agent!.status === 'stopped' && !(completedStep && saved.agent!.draft)) ||
      saved.agent!.status === 'waiting_children'
    )
      throw new Error('Run stopped')
  }
  /** Mark an admission failure without turning a lost connection into successful completion. */
  const blocked = async (): Promise<PiReply> => {
    await save((saved): PiActorState => ({
      ...saved,
      phase: taskTerminal(saved.phase) || saved.phase === 'waiting' ? saved.phase : 'paused',
      agent: { ...saved.agent!, notice: saved.agent!.status === 'waiting_human' ? saved.agent!.notice : '执行已暂停：连接、授权、控制状态或执行状态不再允许新步骤。' },
    }))
    return reply('Execution blocked; no new operation started.', true, true)
  }
  const requests = createPiModelRequests({
    resources,
    task,
    childId,
    initialChild,
    actorId,
    actorAttempt,
    sessionId,
    turnId,
    runId,
    signal,
    skills,
    role,
    lifecycle,
    evaluation,
    retryTiming,
    state,
    save,
    record,
    gate,
    permissions,
    capabilities,
    transcript,
    blob,
    segments,
    blocked,
    cancellationOutcome,
  })
  /** Freeze tool admission and mode together before each Step, never during a tool batch or retry. */
  const prepareStepCapabilities = async (commitPlan = false): Promise<PiReply> => {
    const observation = await skills.observe?.(signal)
    const pinned = await capabilities()
    const admitted = { ...pinned, tools: pinned.tools.filter((pin) => !registry.isWithdrawn(pin) || (!registry.get(pin.name) && pinned.usedTools.includes(pin.name))) }
    const current = observation
      ? { ...admitted, skills: skills.summaries(role), skillsIncomplete: !observation.complete, skillDiagnostics: observation.diagnostics }
      : { ...admitted, skills: activeCapabilities(pinned, registry, skills).skills }
    let session = childId ? undefined : resources.conversations?.find(task.taskId)
    if (commitPlan && session?.plan?.pending)
      session = await resources.conversations!.update(
        session.id,
        (saved) => ({
          ...saved,
          plan: saved.plan?.pending ? selectPlanMode(saved.plan, !saved.plan.active, false) : saved.plan,
        }),
        () => signal.throwIfAborted(),
      )
    const access = permissions()
    const added = initialChild?.work?.subagent
      ? []
      : allowedTools(role, access.file, access.browser, registry).filter((name) => (name !== 'exit_plan_mode' || session?.plan?.entered) && !current.tools.some((tool) => tool.name === name))
    const next: CapabilityState = {
      ...current,
      tools: [...current.tools, ...added.map((name) => toolPin(name, registry))],
      enabled: [...new Set([...current.enabled, ...current.pending, ...added.filter((name) => registry.get(name)?.initial)])].filter((name) => !!registry.get(name)),
      pending: [],
    }
    if (canonicalJson(pinned) !== canonicalJson(next))
      await save((value): PiActorState => ({
        ...value,
        agent: {
          ...value.agent!,
          capabilities: next,
          // Earlier Steps retain their original pins; current validation follows exact Host-owned replacements.
          ...(value.agent!.inputs ? { inputs: { ...value.agent!.inputs, tools: value.agent!.inputs.tools.filter((pin) => !registry.isWithdrawn(pin) || !registry.get(pin.name)) } } : {}),
        },
      }))
    const available = webCapabilities(activeCapabilities(next, registry, skills), resources.web)
    const member = teamIdentity(resources, rootState(), childId)
    const visible = {
      ...available,
      tools: available.tools.filter((tool) => member || !(tool.name in teamToolSchemas)),
      enabled: available.enabled.filter((name) => member || !(name in teamToolSchemas)),
    }
    const stepTools = tools.pinStepTools(visible.enabled)
    return {
      ...reply(JSON.stringify(todoCapabilities(visible, allowParallelInProgress))),
      planActive: session?.plan?.active ?? false,
      declarations: stepTools.map((tool) => ({
        name: tool.name,
        description: tool.name === 'todo_write' ? todoDescription(allowParallelInProgress) : tool.description,
        parameters: Object.fromEntries(
          Object.entries(
            tool.name === 'ask_user_question'
              ? questionParameters(questionConfig)
              : tool.name === 'run_code'
                ? ptcToolParameters(resources.executionSettings?.().settings.ptc ?? defaultPtcSettings())
                : tool.parameters,
          ),
        ),
      })),
    }
  }
  const tools = createPiToolBatch({
    resources,
    task,
    state,
    save,
    gate,
    signal,
    corrections,
    role,
    allowedInputs,
    blob,
    sessionId,
    turnId,
    registry,
    permits,
    lifecycle,
    lifecycleContext,
    evaluation,
    rootState,
    permissions,
    skills,
    step,
    actorId,
    actorAttempt,
    activations,
    childId,
    questionConfig,
    allowParallelInProgress,
    runId,
    capabilities,
    browserFactory,
    concluded: () => concluded,
    conclude: (): void => {
      concluded = true
    },
  })
  /** Main reconciles durable messages/results before a fresh Runtime can issue any request. */
  const prepare = async (): Promise<void> => {
    if (prepared) return
    try {
      await admit()
      const initial = state()
      await requests.prepareModel()
      if (initial.agent.execution?.outcome === 'interrupted') throw new Error('Interrupted turn requires new input')
      if (pendingPiCalls(committedPiTranscript(transcript(initial))).length || initial.tools.some((tool) => !tool.result && (!tool.actorId || tool.actorId === actorId))) {
        await repairPiTail(resources, rootState(), binding)
        throw new Error(hasUnknownPiEffects(state(), actorId) ? 'Unknown tool effect requires review' : 'Interrupted turn requires new input')
      }
      if (!state().agent.execution || state().agent.execution?.turnId !== turnId) {
        await record({ type: 'turn/start' })
        await lifecycle.stage('beforeTurn', lifecycleContext())
      } else await record({ type: 'turn/status', status: 'running' })
      await operationApprovals(resources).initialize(rootState(), sessionId, !!childId)
      await capabilities()
      let saved = state()
      if (!saved.agent!.inputs) {
        if (saved.agent!.context.length || saved.messages.length) throw new Error('Missing saved input versions')
        await save((value): PiActorState => ({
          ...value,
          agent: { ...value.agent!, inputs: captureInputs(value, resources.projectSnapshot(task.projectId), allowedInputs) },
        }))
        saved = state()
      }
      verifyPiInputs(registry, saved, saved.agent!, resources.projectSnapshot(task.projectId))
      const messages = committedPiTranscript(transcript(saved))
      if (saved.agent.checkpointMessages !== saved.messages.length) {
        const context = segments(JSON.stringify(messages))
        await save((value): PiActorState => ({
          ...value,
          agent: { ...value.agent, context, checkpointMessages: value.messages.length, contextVersion: value.agent.contextVersion + 1 },
        }))
      }
      prepared = true
    } catch (error: unknown) {
      if (state().agent.execution?.outcome === 'interrupted') {
        fatal = true
        throw error
      }
      await save((value): PiActorState => ({
        ...value,
        phase: taskTerminal(value.phase) ? value.phase : signal.aborted ? 'cancelled' : error instanceof ModelUnavailableError ? 'paused' : 'requires_review',
        agent: { ...value.agent!, notice: error instanceof ModelUnavailableError ? error.message : '恢复记录、输入版本或权限无法核验，或存在未知工具效果；保留记录，禁止自动重放。' },
      }))
      fatal = true
      await endTurn(signal.aborted ? cancellationOutcome() : 'error')
      throw error
    }
  }
  const startStep = async (operation: Extract<PiOperation, { kind: 'step' }>): Promise<PiResponse> => {
    await gate()
    await lifecycle.stage('modelSelection', { ...lifecycleContext(), stepId: operation.stepId, model: operation.model })
    await gate()
    const prepared = await prepareStepCapabilities(true)
    if (!childId && resources.conversations && !(await goalHost(resources.conversations).admit(rootState(), operation.stepId, signal))) {
      await save((saved) => ({ ...saved, phase: 'cancelled', agent: { ...saved.agent, notice: '目标续轮已失效，未调用模型。' } }))
      await endTurn('cancelled')
      return reply('Goal reservation rejected', true, true)
    }
    await record({ type: 'step/start', stepId: operation.stepId })
    await record({ type: 'model/selected', stepId: operation.stepId, model: operation.model })
    return prepared
  }

  const loadCapabilities = async (): Promise<PiResponse> => {
    try {
      await gate()
    } catch {
      return await blocked()
    }
    return await prepareStepCapabilities()
  }

  const loadActor = async (): Promise<PiResponse> => {
    await prepare()
    await gate()
    if (!childId) activations.attach(rootState())
    const current = await capabilities()
    await save((value): PiActorState => ({
      ...value,
      runs: value.runs?.some((run): boolean => run.runId === runId)
        ? value.runs
        : [...(value.runs ?? []), { runId, actorId, parentId: initialChild?.work?.parentId ?? null, attempt: actorAttempt, startedAt: Date.now(), status: 'running' }],
      agent: { ...value.agent!, inputs: captureInputs(value, resources.projectSnapshot(task.projectId), allowedInputs) },
    }))
    const saved = state()
    const agent = saved.agent!
    const pendingBatch = agent.pendingInputs.slice(0, 64)
    requests.loadInputs(pendingBatch)
    // Inherited Session history does not mean this execution has submitted its own input.
    const entryMode =
      pendingBatch.length > 0 ||
      !parsePiTranscript(
        `[${saved.messages
          .slice(initialChild?.work?.messageStart ?? 0)
          .map((ref) => resources.readArtifact(task.projectId, ref))
          .join('')
          .split('\n')
          .filter(Boolean)
          .join(',')}]`,
      ).some((message) => message.role === 'user')
        ? 'prompt'
        : 'continue'
    const batch =
      !childId && resources.conversations
        ? await claimConversationStep({ conversations: resources.conversations, readTask: resources.readTask, revision: resources.revision, verifyChatInput: resources.verifyChatInput }, rootState())
        : []
    const primary = !childId
      ? resources.conversations
          ?.find(task.taskId)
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
    const savedContext = agent.context.map((ref): string => resources.readArtifact(task.projectId, ref)).join('')
    const messages = parsePiTranscript(savedContext)
    const restoredInbox = new Map(messages.flatMap((message) => (message.role === 'user' && 'inboxId' in message && typeof message.inboxId === 'string' ? [[message.inboxId, message] as const] : [])))
    const checked = inputs.map((input) => {
      if (!resources.buildChatContext) throw new Error('Inbox content builder unavailable')
      return {
        id: input.id,
        text: input.text,
        timestamp: input.createdAt,
        message: JSON.stringify(restoredInbox.get(input.id) ?? inboxPiMessage({ ...resources, buildChatContext: resources.buildChatContext }, rootState(), input)),
      }
    })
    const incoming = checked.filter((input) => !restoredInbox.has(input.id))
    const incomingInputIds = inputs.flatMap((input) =>
      input.chatInputId && resources.buildChatContext ? resources.buildChatContext(task.projectId, input.chatInputId, agent.mode, agent.model).inputIds : [],
    )
    if (incomingInputIds.length && !permissions().file) throw new Error('Original task has no file authority')
    if (incomingInputIds.length) {
      for (const id of incomingInputIds) if (!allowedInputs.includes(id)) allowedInputs.push(id)
      await save((value) => ({ ...value, agent: { ...value.agent, inputIds: [...allowedInputs], inputs: captureInputs(value, resources.projectSnapshot(task.projectId), allowedInputs) } }))
    }
    requests.steer(checked)
    const context = entryMode === 'continue' && incoming.length ? JSON.stringify([...messages, ...incoming.flatMap((input) => parsePiTranscript(`[${input.message}]`))]) : savedContext
    if (context !== savedContext)
      await save((value) => ({ ...value, agent: { ...value.agent, context: segments(context), checkpointMessages: value.messages.length, contextVersion: value.agent.contextVersion + 1 } }))
    const prompt = pendingBatch.length
      ? [...(childId ? [resources.readArtifact(task.projectId, agent.prompt)] : []), ...pendingBatch.map(inputText)].join('\n\n')
      : resources.readArtifact(task.projectId, agent.prompt)
    const files = resources
      .projectSnapshot(task.projectId)!
      .files.filter((row): boolean => row.readable && !row.mediaType && allowedInputs.includes(row.id))
      .map(({ id, name }) => ({ id, name }))
    return reply(
      JSON.stringify({
        context,
        entryMode,
        ...(entryMode === 'prompt' && incoming.length
          ? {
              promptMessages: JSON.stringify([
                ...incoming.flatMap((input) => parsePiTranscript(`[${input.message}]`)),
                ...(!primary ? [{ role: 'user', content: prompt, timestamp: Date.now() }] : []),
              ]),
            }
          : {}),
        prompt: saved.browser?.status === 'active' ? `${prompt}\nbrowser_resumed: observe current page; discard every previous plan.` : prompt,
        files,
        ...(permissions().file && resources.workspace?.cwd(task.projectId, task.taskId, sessionId) ? { cwd: resources.workspace.cwd(task.projectId, task.taskId, sessionId) } : {}),
        ...(agent.mode === 'real' && resources.models
          ? { model: resources.models.resolve(agent.model).model, ...(agent.model?.reasoningEffort ? { reasoningEffort: agent.model.reasoningEffort } : {}) }
          : {}),
        role: initialChild?.work?.role ?? 'main',
        ...(teamIdentity(resources, rootState(), childId) ? { team: teamIdentity(resources, rootState(), childId) } : {}),
        ...(initialChild?.work?.activation?.outputSchema ? { outputSchema: initialChild.work.activation.outputSchema } : {}),
        ...(initialChild?.work?.activation ? { activationId: initialChild.work.activation.id } : {}),
        sessionId: agent.sessionId,
        turnId,
        capabilities: todoCapabilities(webCapabilities(activeCapabilities(current, registry, skills), resources.web), allowParallelInProgress),
        requestPrefix: createHash('sha256').update(`${task.taskId}/${task.version}/${actorId}/${actorAttempt}/${agent.sessionId}/${agent.contextVersion}`).digest('hex'),
      } satisfies PiLoad),
    )
  }

  const commitMessage = async (operation: Extract<PiOperation, { kind: 'message' }>): Promise<PiResponse> => {
    if (operation.requestId && Buffer.byteLength(operation.text) > 16000000) {
      await save(
        (value): PiActorState => ({
          ...value,
          phase: 'requires_review',
          reservations: value.reservations?.map((row) => (row.requestId === operation.requestId ? { ...row, status: 'failed', outcome: 'length' } : row)),
          agent: { ...value.agent!, status: 'stopped', notice: '模型输出超过硬上限；保留请求记录，停止后续工具。' },
        }),
        { type: 'step/end', stepId: state().agent.execution?.stepId, attemptId: operation.requestId, outcome: 'length' },
      )
      await endTurn('length')
      throw new Error('Model output limit exceeded')
    }
    const usage = readReportedUsage(operation.text)
    const message = parsePiTranscript(`[${operation.text}]`)[0]!
    await tools.beforeMessage(message)
    const committed =
      committedPiTranscript([message]).length > 0 &&
      !(signal.aborted && message.role === 'assistant') &&
      (message.role !== 'toolResult' || pendingPiCalls(transcript(state())).some((call) => call.id === message.toolCallId && call.name === message.toolName))
    const outcome: TurnOutcome =
      signal.aborted || (message.role === 'assistant' && message.stopReason === 'aborted')
        ? cancellationOutcome()
        : message.role === 'assistant' && message.stopReason === 'length'
          ? 'length'
          : operation.failed
            ? 'error'
            : !committed
              ? 'empty'
              : 'completed'
    const finalText =
      !operation.failed && operation.requestId && message.role === 'assistant' && message.stopReason === 'stop'
        ? message.content
            .flatMap((part): string[] => (part.type === 'text' ? [part.text] : []))
            .join('\n')
            .trim()
        : undefined
    const response = finalText ? blob(finalText) : undefined
    const refs = committed ? segments(operation.text + '\n') : []
    const responseRecord = operation.requestId ? blob(operation.text) : undefined
    const messageId = `${message.role === 'assistant' ? 'assistant' : 'message'}-${createHash('sha256').update(operation.text).digest('hex').slice(0, 32)}`
    const previousReservation = state().reservations?.find((row) => row.requestId === operation.requestId && row.actorId === actorId)
    const inputSource = message.role === 'user' && 'inboxId' in message ? resources.conversations?.find(task.taskId)?.turns.find((input) => input.id === message.inboxId)?.source : undefined
    await save(
      (saved): PiActorState => {
        const reservation = saved.reservations?.find((row): boolean => row.requestId === operation.requestId && row.actorId === actorId)
        const final = reservation?.status === 'reserved' && operation.outputTokens !== undefined
        const tokens = operation.outputTokens ?? 0
        return {
          ...saved,
          usage: { requests: saved.usage.requests, outputTokens: saved.usage.outputTokens + (final ? tokens : 0) },
          reservations: saved.reservations?.map((row) =>
            row === reservation && final
              ? {
                  ...row,
                  ...(committed ? { messageId } : {}),
                  ...(row.timing ? { timing: { ...row.timing, endedAt: Date.now() } } : {}),
                  ...(usage ? { usage } : {}),
                  response: responseRecord,
                  outcome,
                  status: committed ? ('completed' as const) : ('failed' as const),
                }
              : row,
          ),
          messages: [...saved.messages, ...refs],
          agent: response && final && committed ? { ...saved.agent, draft: response } : saved.agent,
        }
      },
      !committed && previousReservation?.status === 'failed'
        ? undefined
        : {
            type: committed ? 'message/committed' : 'attempt/end',
            stepId: state().agent.execution?.stepId,
            attemptId: operation.requestId,
            outcome: operation.requestId ? outcome : undefined,
            messageId: committed ? messageId : undefined,
            role: message.role,
            source:
              message.role === 'assistant'
                ? 'model'
                : message.role === 'toolResult'
                  ? 'tool'
                  : message.role === 'user' && (!inputSource || inputSource.kind === 'user' || inputSource.kind === 'user-question-reply')
                    ? 'user'
                    : 'runtime',
          },
    )
    if (committed && message.role === 'assistant') await tools.acceptAssistant(message)
    return { ...reply('Saved'), committed }
  }

  const admitIntent = async (operation: Extract<PiOperation, { kind: 'intent' }>): Promise<PiResponse> => {
    try {
      await gate()
    } catch {
      return await blocked()
    }
    const requestCapabilities = webCapabilities(await capabilities(), resources.web)
    return await tools.admitIntent(operation, requestCapabilities.enabled)
  }

  const settleBoundary = async (operation: Extract<PiOperation, { kind: 'turn' | 'settle' }>): Promise<PiResponse> => {
    const entered: NonNullable<PiReply['steering']> = []
    const enteredInputIds: string[] = []
    if (operation.kind === 'turn' && !concluded && !operation.failed && !signal.aborted && !childId && resources.conversations) {
      const conversation = resources.conversations.find(task.taskId)
      if (conversation?.turns.some((input) => input.target === 'next-step' && !input.taskId && (input.status === 'waiting' || (input.status === 'claimed' && input.consumedAt === undefined)))) {
        try {
          await gate(true)
        } catch {
          return await blocked()
        }
        const batch = await claimConversationStep(
          { conversations: resources.conversations, readTask: resources.readTask, revision: resources.revision, verifyChatInput: resources.verifyChatInput },
          rootState(),
        )
        const messages = transcript(state())
        for (const input of batch) {
          if (!resources.buildChatContext) throw new Error('Inbox content builder unavailable')
          const chat = input.chatInputId ? resources.buildChatContext(task.projectId, input.chatInputId, state().agent.mode, state().agent.model) : undefined
          if (chat?.inputIds.length && !permissions().file) throw new Error('Original task has no file authority')
          enteredInputIds.push(...(chat?.inputIds ?? []))
          const existing = messages.find((message) => message.role === 'user' && 'inboxId' in message && message.inboxId === input.id)
          const checked = {
            id: input.id,
            text: input.text,
            timestamp: input.createdAt,
            message: JSON.stringify(existing ?? inboxPiMessage({ ...resources, buildChatContext: resources.buildChatContext }, rootState(), input)),
          }
          requests.steer([checked])
          if (!existing) entered.push(checked)
        }
      }
    }
    if (operation.kind === 'turn' && !operation.failed && !signal.aborted) {
      for (const ref of state()
        .agent.pendingInputs.filter(
          (ref) =>
            !requests.hasLoadedInput(ref.id) &&
            (!childId ||
              rootState()
                .children.find((child) => child.id === childId)
                ?.work?.inputs?.find((input) => input.content.id === ref.id)?.delivery !== 'queue'),
        )
        .slice(0, Math.max(0, 200 - entered.length))) {
        const input = childId
          ? rootState()
              .children.find((child) => child.id === childId)
              ?.work?.inputs?.find((input) => input.content.id === ref.id)
          : undefined
        const timestamp = Date.now()
        entered.push({
          id: ref.id,
          text: resources.readArtifact(task.projectId, ref),
          timestamp,
          ...(input?.settlement ? { message: JSON.stringify({ role: 'user', content: inputText(ref), timestamp, steeringId: ref.id }) } : {}),
        })
        requests.includeInput(ref.id)
      }
    }
    let verificationFailed = false
    if (operation.kind === 'settle' && state().agent!.draft) {
      try {
        await admit()
        verifyHistory(rootState())
        await capabilities()
        verifyPiCompletion(registry, state(), childId ?? null, resources.projectSnapshot(task.projectId), (ref): string => resources.readArtifact(task.projectId, ref))
      } catch {
        verificationFailed = true
      }
    }
    if (operation.kind === 'turn') {
      const outcome: TurnOutcome =
        signal.aborted || operation.stopReason === 'aborted'
          ? cancellationOutcome()
          : operation.stopReason === 'length'
            ? 'length'
            : operation.failed
              ? 'error'
              : operation.noProgress && !state().agent.draft
                ? 'empty'
                : 'completed'
      await record({ type: 'step/end', stepId: state().agent.execution?.stepId, outcome })
    }
    const context = operation.kind === 'turn' ? segments(JSON.stringify(committedPiTranscript(transcript(state())))) : null
    const saved = await save((value): PiActorState => {
      if (operation.kind === 'settle' && value.agent.pendingInputs.length && value.phase === 'running') return { ...value, agent: { ...value.agent, status: 'idle', draft: null } }
      const ownChildren = value.children.filter((child) => child.work?.parentId === actorId && (!childId || child.work.parentAttempt === actorAttempt) && (childId || !child.work.subagent))
      const waitingForChildren =
        ownChildren.some((child) => !['completed', 'cancelled', 'requires_review'].includes(child.phase) && !(child.work?.subagent && child.phase === 'paused')) ||
        (!!initialChild?.work?.subagent && activations.awaitingChildren(value, actorId)) ||
        value.delegation?.batches.some((batch) => batch.children.length > 0 && !batch.join)
      if ((operation.kind === 'settle' || (operation.kind === 'turn' && operation.noProgress)) && !operation.failed && !signal.aborted && waitingForChildren)
        return {
          ...value,
          phase: 'running',
          agent: { ...value.agent, status: 'waiting_children', ...(context ? { context, checkpointMessages: value.messages.length, contextVersion: value.agent.contextVersion + 1 } : {}) },
          runs: value.runs?.map((run) => (run.runId === runId ? { ...run, endedAt: Date.now(), status: 'waiting_children' } : run)),
        }
      const unfinished = value.phase === 'running' && (value.agent!.status !== 'waiting_children' || !waitingForChildren)
      if (operation.kind === 'settle' && value.agent!.draft && !verificationFailed) {
        try {
          verifyHistory(rootState())
          verifyPiCompletion(registry, value, childId ?? null, resources.projectSnapshot(task.projectId), (ref): string => resources.readArtifact(task.projectId, ref))
        } catch {
          verificationFailed = true
        }
      }
      const completed = operation.kind === 'settle' && (!!value.agent!.draft || concluded) && !operation.failed && !verificationFailed && !signal.aborted
      const failed =
        verificationFailed || operation.failed || (operation.kind === 'turn' && operation.noProgress && !entered.length && !value.agent!.draft) || (operation.kind === 'settle' && !completed)
      return {
        ...value,
        runs:
          operation.kind === 'settle'
            ? value.runs?.map((run) =>
                run.runId === runId
                  ? {
                      ...run,
                      endedAt: Date.now(),
                      status: completed
                        ? 'completed'
                        : ['waiting_children', 'waiting_input', 'waiting_human'].includes(value.agent!.status)
                          ? value.agent!.status
                          : failed
                            ? 'error'
                            : value.agent!.status,
                    }
                  : run,
              )
            : value.runs,
        phase: unfinished && completed ? 'completed' : unfinished && failed ? 'requires_review' : value.phase,
        agent: {
          ...value.agent!,
          ...(operation.kind === 'settle' && (completed || failed) && !['waiting_input', 'waiting_human'].includes(value.agent.status) ? { status: 'idle' as const } : {}),
          ...(entered.length ? { draft: null, status: 'running' as const } : {}),
          ...(enteredInputIds.length
            ? {
                inputIds: [...new Set([...allowedInputs, ...enteredInputIds])],
                inputs: captureInputs(value, resources.projectSnapshot(task.projectId), enteredInputIds),
              }
            : {}),
          ...(context ? { context, checkpointMessages: value.messages.length, contextVersion: value.agent!.contextVersion + 1 } : {}),
          ...(operation.kind === 'settle'
            ? {
                completion: {
                  modelEnded: true,
                  subtasksTerminal: value.children.every((child): boolean => ['completed', 'cancelled', 'requires_review'].includes(child.phase)),
                  verified: completed,
                  delivery: 'unconfirmed' as const,
                },
              }
            : {}),
          notice:
            unfinished && failed
              ? operation.failed && value.agent!.mode === 'real'
                ? value.agent.notice || value.agent.compaction?.error || '模型调用失败，请检查模型、Key 或网络后重试。文件与历史仍可使用。'
                : '本次 Run 未产生有效回复，请检查错误或补充任务要求；不会把 agent_end 当作成功。'
              : value.agent!.notice,
        },
      }
    })
    if (operation.kind === 'settle') {
      if (saved.phase === 'paused') await record({ type: 'turn/status', status: 'idle' })
      else if (signal.aborted || saved.phase === 'cancelled') await endTurn(cancellationOutcome())
      else if (['completed', 'requires_review'].includes(saved.phase)) {
        const outcome =
          saved.phase === 'completed' ? (saved.tools.some((tool) => !tool.actorId || tool.actorId === actorId) ? 'tool_completed' : 'completed') : (saved.agent.execution?.stepOutcome ?? 'error')
        await endTurn(outcome === 'completed' && saved.phase !== 'completed' ? 'error' : outcome)
      } else await record({ type: 'turn/status', status: 'idle' })
    }
    for (const id of enteredInputIds) if (!allowedInputs.includes(id)) allowedInputs.push(id)
    return {
      ...reply('Boundary saved', saved.phase !== 'running' || saved.agent!.status === 'stopped' || saved.agent!.status === 'waiting_children'),
      ...(operation.kind === 'turn' ? { context: JSON.stringify(committedPiTranscript(transcript(saved))) } : {}),
      ...(entered.length ? { steering: entered } : {}),
    }
  }

  return {
    appendEvent: record,
    prepare,
    /** Retain a paused human session; release only finished or cancelled automation. */
    close: async (force = false): Promise<void> => {
      const cancelled = signal.aborted || tools.active() || requests.recovering() || force
      closing.abort()
      requests.stopObserving()
      if (!childId && resources.conversations && (cancelled || userQuestions(resources).waiting(sessionId))) await userQuestions(resources).cancel(sessionId, cancelled ? 'cancelled' : 'unavailable')
      await tools.drain()
      if (cancelled) await resources.ptc?.invalidate({ sessionId })
      await requests.drain()
      if (state().phase === 'paused' && state().agent.execution) await record({ type: 'turn/status', status: 'idle' })
      else if (cancelled) await endTurn(cancellationOutcome())
      else if (['requires_review', 'cancelled'].includes(state().phase) && state().agent.execution) await endTurn(state().phase === 'cancelled' ? 'cancelled' : 'error')
      if (cancelled) {
        if (closeBrowser) await closeBrowser()
        else await tools.closeBrowser()
      }
    },
    /** Process one finite private RPC and latch every persistence failure until explicit recovery. */
    handle: async (operation: PiOperation): Promise<PiResponse> => {
      if (fatal) throw new Error('Pi persistence failed; run frozen')
      try {
        if (operation.kind === 'step') return await startStep(operation)
        if (operation.kind === 'request-error') return await requests.requestError(operation)
        if (operation.kind === 'dispatch') return await requests.dispatch(operation)
        if (operation.kind === 'credentials') return await requests.credentials()
        if (operation.kind === 'capabilities') return await loadCapabilities()
        if (operation.kind === 'load') return await loadActor()
        if (operation.kind === 'message') return await commitMessage(operation)
        if (operation.kind === 'tool') return await tools.execute(operation.callId)
        if (operation.kind === 'result') return await tools.readResult(operation.callId)
        if (operation.kind === 'request') return await requests.admit(operation)
        if (operation.kind === 'intent') return await admitIntent(operation)
        return await settleBoundary(operation)
      } catch (error: unknown) {
        if (error instanceof ModelUnavailableError || error instanceof ContextCompactionError) {
          await save((value): PiActorState => ({
            ...value,
            phase: error instanceof ModelUnavailableError ? 'paused' : signal.aborted ? 'cancelled' : 'requires_review',
            agent: { ...value.agent, notice: error.message },
          }))
        }
        fatal = true
        throw error
      }
    },
  }
}
