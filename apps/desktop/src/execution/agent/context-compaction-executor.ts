/** Host transaction orchestration for pressure, overflow, manual maintenance and model-switch compaction. */
import type { AgentMessage } from '@earendil-works/pi-agent-core'
import type { ModelRoute } from '@workspace/shared/capabilities'
import { canonicalJson } from '@workspace/shared/common'
import { type CompactionEvent, resolveCompactionPolicy } from '@workspace/shared/tasks'
import { randomUUID } from 'node:crypto'
import { LocalOperationError } from '../../storage/local-error.ts'
import {
  ContextCompactionError,
  type CompactionExecutionContext,
  type CompactionHost,
  type CompactionResources,
  type CompactionTransaction,
  type ConfirmedCompactionRoute,
} from './context-compaction-contract.ts'
import { assertStableContext, compactableEnd, contextTokens, matchesConfirmedRoute, offloadContext, publishContext } from './context-compaction-helpers.ts'
import { summarizeUntilFit } from './context-compaction-summary.ts'
import { piTranscriptSegments } from './pi-recovery.ts'
import type { PiActorState } from './pi-actor.ts'

const createExecutionContext = (host: CompactionHost): CompactionExecutionContext => {
  const blob = (text: string): ReturnType<typeof host.resources.writeArtifact> => host.resources.writeArtifact({ ...host.resources.scope, projectId: host.state().projectId }, Buffer.from(text))
  return {
    ...host,
    blob,
    segments: (text: string) => piTranscriptSegments(text, blob),
    check: (): void => host.signal.throwIfAborted(),
  }
}

const initialCompactionEvent = (ctx: CompactionExecutionContext, state: PiActorState, source: CompactionEvent['source'], beforeTokens: number): CompactionEvent => ({
  namespace: 'harness.compaction',
  type: 'context/compaction',
  id: randomUUID(),
  sessionId: ctx.sessionId,
  source,
  status: 'running',
  startedAt: Date.now(),
  beforeTokens,
  afterTokens: beforeTokens,
  messages: 0,
  toolResults: 0,
  images: 0,
  summaries: 0,
  generation: state.agent.contextGeneration ?? 0,
})

const validateConfirmedRoute = (resources: CompactionResources, state: () => PiActorState, target: ModelRoute, pinned: ConfirmedCompactionRoute): void => {
  if (!matchesConfirmedRoute(target, pinned)) throw new LocalOperationError('模型端点已改变，请重新确认。')
  if (state().agent.mode === 'real' && resources.models) {
    const live = resources.models.resolve({ provider: target.provider, model: target.id }).model
    if (!matchesConfirmedRoute(live, pinned)) throw new LocalOperationError('模型端点已改变，请重新确认。')
  }
}

const persistCompactionEvent = async (ctx: CompactionExecutionContext, tx: CompactionTransaction): Promise<void> => {
  await ctx.save((current) => {
    assertStableContext(ctx, tx, current)
    return { ...current, agent: { ...current.agent, compaction: tx.event } }
  }, ctx.check)
}

interface CompactRequest {
  input: AgentMessage[]
  target: ModelRoute
  source: CompactionEvent['source']
  protectedInputs: Set<string>
  confirmedRoute?: ConfirmedCompactionRoute
}

interface CompactionRouteState {
  pinned: ConfirmedCompactionRoute | undefined
  currentTarget: ModelRoute
  policy: ReturnType<typeof resolveCompactionPolicy>
  forced: boolean
}

const resolveCompactionRoute = (ctx: CompactionExecutionContext, target: ModelRoute, source: CompactionEvent['source'], confirmedRoute: ConfirmedCompactionRoute | undefined): CompactionRouteState => {
  const real = ctx.state().agent.mode === 'real'
  const pinned = source === 'model-switch' && real ? confirmedRoute : undefined
  if (pinned) validateConfirmedRoute(ctx.resources, ctx.state, target, pinned)
  const currentTarget = real && ctx.resources.models ? (pinned ? target : ctx.resources.models.resolve({ provider: target.provider, model: target.id }).model) : target
  return { pinned, currentTarget, policy: resolveCompactionPolicy(currentTarget), forced: source === 'manual' || source === 'overflow' }
}

const belowCompactionThreshold = (source: CompactionEvent['source'], beforeTokens: number, policy: CompactionRouteState['policy']): boolean =>
  (source === 'pressure' || source === 'model-switch') && beforeTokens < policy.thresholdTokens

const offloadCompactionContext = async (
  ctx: CompactionExecutionContext,
  tx: CompactionTransaction,
  policy: CompactionRouteState['policy'],
  forced: boolean,
  protectedInputs: Set<string>,
): Promise<{ completed: boolean; hasReferences: boolean }> => {
  const keep = compactableEnd(tx.messages, forced ? 0 : policy.retainTokens, protectedInputs)
  const { reduced, references } = offloadContext(ctx.resources, ctx.state, tx.messages, keep, tx.event, ctx.segments)
  if (references.length) await publishContext(ctx, tx, reduced, references)
  if (!forced && contextTokens(tx.messages) < policy.thresholdTokens) {
    tx.event = { ...tx.event, status: 'completed', endedAt: Date.now() }
    await persistCompactionEvent(ctx, tx)
    return { completed: true, hasReferences: references.length > 0 }
  }
  return { completed: false, hasReferences: references.length > 0 }
}

const handleCompactionFailure = async (ctx: CompactionExecutionContext, tx: CompactionTransaction, error: unknown): Promise<never> => {
  const aborted = ctx.signal.aborted
  const message = aborted ? '上下文压缩已取消。' : error instanceof Error ? error.message : '上下文压缩失败。'
  tx.event = { ...tx.event, status: aborted ? 'cancelled' : 'failed', endedAt: Date.now(), error: message.slice(0, 500), afterTokens: contextTokens(tx.messages) }
  await ctx.save((current) => ({ ...current, agent: { ...current.agent, compaction: tx.event } }))
  throw new ContextCompactionError(tx.event.error!)
}

const compactContext = async (ctx: CompactionExecutionContext, request: CompactRequest): Promise<AgentMessage[]> => {
  const { input, target, source, protectedInputs, confirmedRoute } = request
  const beforeTokens = contextTokens(input)
  const current = ctx.state()
  const tx: CompactionTransaction = {
    event: initialCompactionEvent(ctx, current, source, beforeTokens),
    messages: input,
    expectedContext: canonicalJson(current.agent.context),
    expectedCursor: current.agent.checkpointMessages,
    expectedMessages: current.messages.length,
  }
  try {
    await ctx.boundary()
    const route = resolveCompactionRoute(ctx, target, source, confirmedRoute)
    if (belowCompactionThreshold(source, beforeTokens, route.policy)) return input
    await persistCompactionEvent(ctx, tx)
    const { completed, hasReferences } = await offloadCompactionContext(ctx, tx, route.policy, route.forced, protectedInputs)
    if (completed) return tx.messages
    if (!route.forced && contextTokens(tx.messages.filter((message) => message.role === 'system')) >= route.policy.thresholdTokens)
      throw new LocalOperationError('系统指引和工具声明已超过上下文预算，无法通过历史摘要缩减。')
    await summarizeUntilFit(ctx, tx, {
      currentTarget: route.currentTarget,
      policy: route.policy,
      forced: route.forced,
      ...(route.pinned ? { pinned: route.pinned } : {}),
      protectedInputs,
      hasReferences,
    })
    tx.event = { ...tx.event, status: 'completed', endedAt: Date.now(), afterTokens: contextTokens(tx.messages) }
    await persistCompactionEvent(ctx, tx)
    return tx.messages
  } catch (error: unknown) {
    return await handleCompactionFailure(ctx, tx, error)
  }
}

/** One host transaction path for pressure, overflow, manual maintenance and model switches. */
export const createContextCompactor = (
  host: CompactionHost,
): {
  compact: (context: AgentMessage[], target: ModelRoute, source: CompactionEvent['source'], protectedInputs?: Set<string>, confirmedRoute?: ConfirmedCompactionRoute) => Promise<AgentMessage[]>
} => {
  const ctx = createExecutionContext(host)
  return {
    compact: (input, target, source, protectedInputs = new Set(), confirmedRoute) => compactContext(ctx, { input, target, source, protectedInputs, ...(confirmedRoute ? { confirmedRoute } : {}) }),
  }
}
