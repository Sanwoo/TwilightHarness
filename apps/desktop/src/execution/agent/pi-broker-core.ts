/** Broker lifetime setup, actor projection, persistence latches and shared event helpers. */
import { randomUUID } from 'node:crypto'
import { goalHost } from '../../automation/goals/goal-host.ts'
import type { AgentMessage } from '@earendil-works/pi-agent-core'
import type { BlobRef } from '@workspace/shared/common'
import { projectTodos, projectTurnExecution, type TaskState, type TurnOutcome } from '@workspace/shared/tasks'
import { actorActivations } from './actor-activations.ts'
import { applyPiActorChange, projectPiActor, type PiActor, type PiActorChange, type PiActorState } from './pi-actor.ts'
import { createPiLifecycle, type RequestLifecycleContext } from './pi-lifecycle.ts'
import { piTranscriptSegments, restorePiTranscript } from './pi-recovery.ts'
import type { CapabilityRole } from '../../extensions/skills/trusted-skills.ts'
import type { BrokerEvent, PiBrokerContext, PiBrokerOptions } from './pi-broker-contract.ts'

interface BrokerTurnIdentity {
  initialChild: TaskState['children'][number] | undefined
  role: CapabilityRole
  sessionId: string
  turnId: string
}

const resolveBrokerTurn = (resources: PiBrokerContext['resources'], task: TaskState, childId: string | undefined): BrokerTurnIdentity => {
  const initialChild = childId ? task.children.find((row): boolean => row.id === childId) : undefined
  if (childId && !initialChild?.work) throw new Error('Unknown child actor')
  const role = initialChild?.work?.role ?? 'main'
  const conversation = childId ? undefined : resources.conversations.find(task.taskId)
  const sessionId = childId ? initialChild!.work!.agent.sessionId : (conversation?.id ?? task.conversation?.id ?? task.taskId)
  const previousExecution = initialChild?.work?.agent.execution
  const turnId = childId
    ? previousExecution?.sessionId === sessionId && !previousExecution.outcome
      ? previousExecution.turnId
      : randomUUID()
    : (task.conversation?.turnId ?? conversation?.firstTurnId ?? `${task.taskId}-${task.version}`)
  return { initialChild, role, sessionId, turnId }
}

const resolveBrokerScope = (
  task: TaskState,
  childId: string | undefined,
  initialChild: TaskState['children'][number] | undefined,
): { actorId: string; actorAttempt: number; step: number; allowedInputs: string[]; binding: PiActor } => {
  const actorId = childId ?? task.taskId
  const actorAttempt = initialChild?.attempt ?? task.attempt
  const step = (initialChild?.work?.delegation ?? task.delegation)?.step ?? 0
  const allowedInputs = (initialChild?.work?.agent ?? task.agent)?.inputIds ?? []
  const binding = initialChild?.work ? { kind: 'child' as const, id: initialChild.id, attempt: actorAttempt, role: initialChild.work.role } : { kind: 'main' as const }
  return { actorId, actorAttempt, step, allowedInputs, binding }
}

/** Build the derived identity, configuration and mutable latches for one broker lifetime. */
export const createBrokerContext = (options: PiBrokerOptions): PiBrokerContext => {
  const { resources, task, admit, signal: ownerSignal, childId, browserFactory, closeBrowser, evaluation = {}, retryTiming } = options
  const registry = options.registry ?? resources.registry
  const lifecycle = options.lifecycle ?? resources.lifecycle ?? createPiLifecycle()
  const builtinSkills = options.skills ?? resources.trustedSkills
  const skills = resources.skills?.filesystem.provider(task.projectId, builtinSkills) ?? builtinSkills
  const closing = new AbortController()
  const signal = AbortSignal.any([ownerSignal, closing.signal])
  const runId = evaluation.runId ?? randomUUID()
  const questionConfig = resources.executionSettings().settings.userQuestions ?? { mode: 'legacy' as const }
  const allowParallelInProgress = resources.executionSettings().settings.allowParallelInProgress ?? true
  const activations = actorActivations(resources.scope)
  const turn = resolveBrokerTurn(resources, task, childId)
  const scope = resolveBrokerScope(task, childId, turn.initialChild)
  return {
    resources,
    task,
    admit,
    childId,
    initialChild: turn.initialChild,
    builtinSkills,
    skills,
    closing,
    signal,
    runId,
    questionConfig,
    allowParallelInProgress,
    activations,
    role: turn.role,
    sessionId: turn.sessionId,
    turnId: turn.turnId,
    ...scope,
    browserFactory,
    closeBrowser,
    evaluation,
    registry,
    lifecycle,
    retryTiming,
    flags: { fatal: false, concluded: false, prepared: false, lastTime: Date.now() },
  }
}

/** Read the original task/version/attempt scope for this run. */
export const brokerRootState = (ctx: PiBrokerContext): TaskState => {
  const value = ctx.resources.readTask(ctx.task.taskId)
  if (!value.agent || value.version !== ctx.task.version || value.attempt !== ctx.task.attempt || value.generation !== ctx.task.generation || value.owner_device_id !== ctx.task.owner_device_id)
    throw new Error('Stale Pi run')
  return value
}

/** Project only the bound actor from one detached root snapshot. */
export const brokerActor = (ctx: PiBrokerContext, root: TaskState): PiActorState => projectPiActor(root, ctx.binding)

/** Derive the current actor from one detached, generation-checked root snapshot. */
export const brokerState = (ctx: PiBrokerContext): PiActorState => brokerActor(ctx, brokerRootState(ctx))

/** Commit a main-owned transition; keep elapsed execution time across answers and retries. */
export const saveBrokerState = async (ctx: PiBrokerContext, update: (value: PiActorState) => PiActorChange, event?: BrokerEvent, beforeCommit?: () => void): Promise<PiActorState> => {
  const now = Date.now()
  const elapsed = Math.max(0, now - ctx.flags.lastTime)
  const saved = await ctx.resources.updateTask(
    ctx.task.taskId,
    (value): TaskState => {
      if (value.version !== ctx.task.version || value.attempt !== ctx.task.attempt || value.generation !== ctx.task.generation || value.owner_device_id !== ctx.task.owner_device_id)
        throw new Error('Stale Pi commit')
      const next = update(brokerActor(ctx, value))
      const fact = event ? { ...event, namespace: 'harness.lifecycle' as const, id: randomUUID(), sessionId: ctx.sessionId, turnId: ctx.turnId } : undefined
      const changed = fact
        ? {
            ...next,
            agent: {
              ...next.agent,
              sessionId: ctx.sessionId,
              lifecycle: fact,
              execution: projectTurnExecution(next.agent.execution, fact),
              todos: projectTodos(next.agent.todos ?? null, fact),
            },
          }
        : next
      const summary = ctx.childId && next.phase === 'completed' && next.agent.draft ? ctx.resources.readArtifact(ctx.task.projectId, next.agent.draft).slice(0, 2000) : undefined
      return applyPiActorChange(value, ctx.binding, changed, elapsed, summary)
    },
    beforeCommit,
  )
  ctx.flags.lastTime = now
  return brokerActor(ctx, saved)
}

/** Append one lifecycle event without changing execution facts. */
export const recordBrokerEvent = async (ctx: PiBrokerContext, event: BrokerEvent): Promise<void> => {
  await saveBrokerState(ctx, (value) => value, event)
}

/** Restore the bound actor's transcript from Host artifacts. */
export const brokerTranscript = (ctx: PiBrokerContext, value: PiActorState): AgentMessage[] =>
  restorePiTranscript(value.agent, value.messages, (ref) => ctx.resources.readArtifact(ctx.task.projectId, ref))

/** Write a completed private file before any snapshot can refer to it. */
export const brokerBlob = (ctx: PiBrokerContext, text: string): BlobRef => ctx.resources.writeArtifact({ ...ctx.resources.scope, projectId: ctx.task.projectId }, Buffer.from(text))

/** Split text into artifact blob references using the broker project scope. */
export const brokerSegments = (ctx: PiBrokerContext, text: string): BlobRef[] => piTranscriptSegments(text, (value) => brokerBlob(ctx, value))

/** Corrections across every actor consume one task-version allowance; retries do not replenish it. */
export const brokerCorrections = (ctx: PiBrokerContext): number => {
  const root = ctx.resources.readTask(ctx.task.taskId)
  return root.agent!.corrections + root.children.reduce((sum, child): number => sum + (child.work?.agent.corrections ?? 0), 0)
}

/** Attribute cancellation to explicit user stop when the abort reason carries that fact. */
export const brokerCancellationOutcome = (ctx: PiBrokerContext): TurnOutcome => {
  const reason: unknown = ctx.signal.reason
  return reason && typeof reason === 'object' && 'kind' in reason && reason.kind === 'user' ? 'aborted' : 'cancelled'
}

/** Build lifecycle context from the active request context. */
export const brokerRequestLifecycleContext = (ctx: PiBrokerContext, context?: AgentMessage[], attemptId?: string): RequestLifecycleContext => ctx.requests!.lifecycleContext(context, attemptId)

/** Close the current turn, disarm failed root goals and run after-turn hooks. */
export const brokerEndTurn = async (ctx: PiBrokerContext, outcome: TurnOutcome): Promise<void> => {
  const execution = brokerState(ctx).agent.execution
  if (execution?.turnId !== ctx.turnId || execution?.outcome) return
  await recordBrokerEvent(ctx, { type: 'turn/end', outcome })
  if ((outcome === 'aborted' || outcome === 'cancelled') && ctx.resources.plugins) {
    const cwd = ctx.resources.conversations.find(ctx.task.taskId)?.cwd ?? ctx.resources.projectSnapshot(ctx.task.projectId)?.folder?.path ?? ''
    await ctx.resources.plugins.runHooks('Interrupt', { session_id: ctx.sessionId, cwd, turn_id: ctx.turnId, outcome }, { signal: AbortSignal.timeout(3000) }).catch((): void => {})
  }
  if (!ctx.childId && ['error', 'length', 'empty'].includes(outcome)) {
    const session = ctx.resources.conversations.find(ctx.task.taskId)
    if (session) goalHost(ctx.resources.conversations).disarm(session.id)
  }
  await ctx.lifecycle.stage('afterTurn', brokerRequestLifecycleContext(ctx))
}
