/** Runtime input selection, compaction listener wiring and lifecycle context helpers for model requests. */
import type { AgentMessage } from '@earendil-works/pi-agent-core'
import type { BlobRef } from '@workspace/shared/common'
import { createContextCompactor, modelTranscript } from '../agent/context-compaction.ts'
import type { RequestErrorContext, RequestLifecycleContext } from '../agent/pi-lifecycle.ts'
import { parsePiLog, parsePiTranscript } from '../agent/pi-recovery.ts'
import { subagentSettlementText } from '../agent/subagent-settlements.ts'
import { hasInboxStep, pendingInboxIds, prepareInboxDelivery } from '../../sessions/inbox-execution.ts'
import type { LoadInputs, ModelRequestContext, StepInputs } from './pi-model-requests-contract.ts'
import type { PiReply } from '../runtime/runtime-protocol.ts'

const inputText = (ctx: ModelRequestContext, ref: BlobRef): string => {
  const saved = ctx.state()
  const input = ctx.childId ? saved.children.find((child) => child.id === ctx.childId)?.work?.inputs?.find((input) => input.content.id === ref.id) : undefined
  return input?.settlement ? subagentSettlementText(ctx.resources, saved, input.settlement, ctx.childId) : ctx.resources.readArtifact(ctx.task.projectId, ref)
}

/** Build lifecycle context with the active model route and committed context projection. */
export const createLifecycleContext = (ctx: ModelRequestContext, context?: AgentMessage[], attemptId?: string): RequestLifecycleContext => {
  const saved = ctx.state()
  return {
    sessionId: ctx.sessionId,
    turnId: ctx.turnId,
    stepId: saved.agent.execution?.stepId,
    attemptId,
    model: attemptId ? ctx.requestRoutes.get(attemptId) : ctx.preparedModel,
    context: context ?? parsePiTranscript(saved.agent.context.map((ref) => ctx.resources.readArtifact(ctx.task.projectId, ref)).join('')),
    signal: ctx.signal,
    state: saved,
    checkpoint: async (stage): Promise<void> => ctx.record({ type: 'turn/checkpoint', stage }),
  }
}

/** Create the Host compaction transaction bound to this model request context. */
export const createRequestCompactor = (ctx: ModelRequestContext) =>
  createContextCompactor({
    resources: ctx.resources,
    state: ctx.state,
    save: (update, check) => ctx.save(update, undefined, check),
    boundary: ctx.gate,
    signal: ctx.signal,
    sessionId: ctx.sessionId,
    turnId: ctx.turnId,
    actorId: ctx.actorId,
  })

/** Compact before a model request when route switches or context pressure crosses policy thresholds. */
export const prepareRequestCompaction = async (ctx: ModelRequestContext, compactor: ReturnType<typeof createRequestCompactor>, input: RequestLifecycleContext): Promise<AgentMessage[] | void> => {
  if (input.sessionId !== ctx.sessionId || input.turnId !== ctx.turnId || !input.model) return
  const pending = pendingInboxIds(ctx.resources, ctx.task.taskId)
  const previous = ctx.state().agent.requestModel
  return compactor.compact(input.context, input.model, previous && (previous.id !== input.model.id || previous.provider !== input.model.provider) ? 'model-switch' : 'pressure', pending)
}

const attemptOverflowCompaction = async (ctx: ModelRequestContext, compactor: ReturnType<typeof createRequestCompactor>, input: RequestErrorContext, retries: number): Promise<'retry' | 'fail'> => {
  const generation = ctx.state().agent.contextGeneration ?? 0
  try {
    await compactor.compact(modelTranscript(ctx.resources, ctx.state()), input.model!, 'overflow')
  } catch {
    if (ctx.signal.aborted || (ctx.state().agent.contextGeneration ?? 0) === generation) return 'fail'
  }
  if (ctx.signal.aborted || (ctx.state().agent.contextGeneration ?? 0) === generation) return 'fail'
  await ctx.save(
    (current) => ({ ...current, agent: { ...current.agent, contextOverflow: { stepId: input.stepId!, retries: retries + 1 } } }),
    undefined,
    () => ctx.signal.throwIfAborted(),
  )
  return 'retry'
}

/** Bound context-overflow recovery retries and return the lifecycle recovery decision. */
export const handleOverflowRequestError = async (ctx: ModelRequestContext, compactor: ReturnType<typeof createRequestCompactor>, input: RequestErrorContext): Promise<'retry' | 'fail' | undefined> => {
  if (input.sessionId !== ctx.sessionId || input.turnId !== ctx.turnId || input.failure?.code !== 'CONTEXT_OVERFLOW' || !input.model || !input.stepId) return undefined
  const previous = ctx.state().agent.contextOverflow
  const retries = previous?.stepId === input.stepId ? previous.retries : 0
  const limit = input.model.compaction?.maxOverflowRetries ?? 1
  if (retries >= limit) {
    await ctx.save((current) => ({ ...current, agent: { ...current.agent, notice: `上下文溢出恢复已达到 ${limit} 次上限；请调整模型或压缩设置。` } }))
    return 'fail'
  }
  return attemptOverflowCompaction(ctx, compactor, input, retries)
}

/** Subscribe compaction listeners to the request lifecycle and return their disposers. */
export const registerCompactionListeners = (ctx: ModelRequestContext, compactor: ReturnType<typeof createRequestCompactor>): (() => void)[] => [
  ctx.lifecycle.on('prepareRequest', (input) => prepareRequestCompaction(ctx, compactor, input)),
  ctx.lifecycle.on('requestError', (input) => handleOverflowRequestError(ctx, compactor, input)),
]

/** Prepare the real model route once before the initial Runtime load. */
export const prepareModelRequest = async (ctx: ModelRequestContext): Promise<void> => {
  const initial = ctx.state()
  if (initial.agent.mode === 'real') ctx.preparedModel = (await ctx.resources.models?.prepare(initial.agent.model))?.model
}

/** Assemble load-time context, prompt and Inbox deliveries without committing execution state. */
export const prepareLoadInputs = async (ctx: ModelRequestContext): Promise<LoadInputs> => {
  const saved = ctx.state()
  const agent = saved.agent
  const pendingBatch = agent.pendingInputs.slice(0, 64)
  ctx.selectedInputs = new Set(pendingBatch.map((ref) => ref.id))
  // Inherited Session history does not mean this execution has submitted its own input.
  const entryMode =
    pendingBatch.length > 0 ||
    !parsePiLog(
      saved.messages
        .slice(ctx.initialChild?.work?.messageStart ?? 0)
        .map((ref) => ctx.resources.readArtifact(ctx.task.projectId, ref))
        .join(''),
    ).some((message) => message.role === 'user')
      ? 'prompt'
      : 'continue'
  const savedContext = agent.context.map((ref) => ctx.resources.readArtifact(ctx.task.projectId, ref)).join('')
  const messages = parsePiTranscript(savedContext)
  const delivery = ctx.childId ? { messages: [], incoming: [], inputIds: [], primary: false } : await prepareInboxDelivery(ctx.resources, ctx.state(), messages, 'load')
  ctx.pendingInboxMessages.push(...delivery.messages)
  const context = entryMode === 'continue' && delivery.incoming.length ? JSON.stringify([...messages, ...delivery.incoming.flatMap((input) => parsePiTranscript(`[${input.message}]`))]) : savedContext
  const prompt = pendingBatch.length
    ? [...(ctx.childId ? [ctx.resources.readArtifact(ctx.task.projectId, agent.prompt)] : []), ...pendingBatch.map((ref) => inputText(ctx, ref))].join('\n\n')
    : ctx.resources.readArtifact(ctx.task.projectId, agent.prompt)
  return {
    context,
    contextChanged: context !== savedContext,
    entryMode,
    prompt,
    ...(entryMode === 'prompt' && delivery.incoming.length
      ? {
          promptMessages: JSON.stringify([
            ...delivery.incoming.flatMap((input) => parsePiTranscript(`[${input.message}]`)),
            ...(!delivery.primary ? [{ role: 'user', content: prompt, timestamp: Date.now() }] : []),
          ]),
        }
      : {}),
    inputIds: delivery.inputIds,
  }
}

/** Collect Inbox and pending steering inputs admitted at a Step boundary. */
export const prepareStepInputs = async (ctx: ModelRequestContext, allowInbox: boolean): Promise<StepInputs> => {
  const entered: NonNullable<PiReply['steering']> = []
  const inputIds: string[] = []
  if (allowInbox && !ctx.childId && hasInboxStep(ctx.resources, ctx.task.taskId)) {
    try {
      await ctx.gate(true)
    } catch {
      return { kind: 'blocked', reply: await ctx.blocked() }
    }
    const saved = ctx.state()
    const delivery = await prepareInboxDelivery(ctx.resources, saved, ctx.transcript(saved), 'step')
    inputIds.push(...delivery.inputIds)
    ctx.pendingInboxMessages.push(...delivery.messages)
    entered.push(...delivery.incoming)
  }
  if (!ctx.signal.aborted) {
    const saved = ctx.state()
    const inputs = ctx.childId ? saved.children.find((child) => child.id === ctx.childId)?.work?.inputs : undefined
    for (const ref of saved.agent.pendingInputs
      .filter((ref) => !ctx.selectedInputs.has(ref.id) && (!ctx.childId || inputs?.find((input) => input.content.id === ref.id)?.delivery !== 'queue'))
      .slice(0, Math.max(0, 200 - entered.length))) {
      const input = inputs?.find((input) => input.content.id === ref.id)
      const timestamp = Date.now()
      entered.push({
        id: ref.id,
        text: ctx.resources.readArtifact(ctx.task.projectId, ref),
        timestamp,
        ...(input?.settlement ? { message: JSON.stringify({ role: 'user', content: inputText(ctx, ref), timestamp, steeringId: ref.id }) } : {}),
      })
      ctx.selectedInputs.add(ref.id)
    }
  }
  return { kind: 'ready', steering: entered, inputIds }
}

/** Wait for any in-flight recovery decision and clear per-request route state. */
export const drainModelRequests = async (ctx: ModelRequestContext): Promise<void> => {
  if (ctx.recovery) await ctx.recovery
  ctx.requestRoutes.clear()
}
