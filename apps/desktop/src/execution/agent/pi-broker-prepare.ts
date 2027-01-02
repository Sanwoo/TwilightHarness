/** Runtime prepare reconciliation and failure freezing for the Pi broker. */
import { taskTerminal } from '@workspace/shared/tasks'
import { ModelUnavailableError } from '../../kernel/errors/domain-error.ts'
import { operationApprovals } from '../approvals/operation-approvals.ts'
import { pendingPiCalls, committedPiTranscript, hasUnknownPiEffects } from './pi-recovery.ts'
import { prepareFailureState } from './pi-boundary.ts'
import { repairPiTail } from './pi-tail-repair.ts'
import type { PiActorState } from './pi-actor.ts'
import { brokerCapabilities } from './pi-broker-authority.ts'
import type { PiBrokerContext } from './pi-broker-contract.ts'
import {
  brokerCancellationOutcome,
  brokerEndTurn,
  brokerRequestLifecycleContext,
  brokerRootState,
  brokerSegments,
  brokerState,
  brokerTranscript,
  recordBrokerEvent,
  saveBrokerState,
} from './pi-broker-core.ts'
import { captureInputs } from './input-dependencies.ts'
import { verifyPiInputs } from './pi-verifier.ts'

const prepareFailureNotice = (error: unknown): string => (error instanceof ModelUnavailableError ? error.message : '恢复记录、输入版本或权限无法核验，或存在未知工具效果；保留记录，禁止自动重放。')

const handlePrepareFailure = async (ctx: PiBrokerContext, error: unknown): Promise<never> => {
  if (brokerState(ctx).agent.execution?.outcome === 'interrupted') {
    ctx.flags.fatal = true
    throw error
  }
  await saveBrokerState(ctx, (value) =>
    prepareFailureState(value, {
      terminal: taskTerminal(value.phase),
      aborted: ctx.signal.aborted,
      modelUnavailable: error instanceof ModelUnavailableError,
      notice: prepareFailureNotice(error),
    }),
  )
  ctx.flags.fatal = true
  await brokerEndTurn(ctx, ctx.signal.aborted ? brokerCancellationOutcome(ctx) : 'error')
  throw error
}

/** Main reconciles durable messages/results before a fresh Runtime can issue any request. */
export const prepareBroker = async (ctx: PiBrokerContext): Promise<void> => {
  if (ctx.flags.prepared) return
  try {
    await ctx.admit()
    const initial = brokerState(ctx)
    await ctx.requests!.prepareModel()
    if (initial.agent.execution?.outcome === 'interrupted') throw new Error('Interrupted turn requires new input')
    if (pendingPiCalls(committedPiTranscript(brokerTranscript(ctx, initial))).length || initial.tools.some((tool) => !tool.result && (!tool.actorId || tool.actorId === ctx.actorId))) {
      await repairPiTail(ctx.resources, brokerRootState(ctx), ctx.binding)
      throw new Error(hasUnknownPiEffects(brokerState(ctx), ctx.actorId) ? 'Unknown tool effect requires review' : 'Interrupted turn requires new input')
    }
    const execution = brokerState(ctx).agent.execution
    if (!execution || execution.turnId !== ctx.turnId) {
      await recordBrokerEvent(ctx, { type: 'turn/start' })
      await ctx.lifecycle.stage('beforeTurn', brokerRequestLifecycleContext(ctx))
    } else await recordBrokerEvent(ctx, { type: 'turn/status', status: 'running' })
    await operationApprovals(ctx.resources).initialize(brokerRootState(ctx), ctx.sessionId, !!ctx.childId)
    await brokerCapabilities(ctx)
    let saved = brokerState(ctx)
    if (!saved.agent!.inputs) {
      if (saved.agent!.context.length || saved.messages.length) throw new Error('Missing saved input versions')
      await saveBrokerState(ctx, (value): PiActorState => ({
        ...value,
        agent: { ...value.agent!, inputs: captureInputs(value, ctx.resources.projectSnapshot(ctx.task.projectId), ctx.allowedInputs) },
      }))
      saved = brokerState(ctx)
    }
    verifyPiInputs(ctx.registry, saved, saved.agent!, ctx.resources.projectSnapshot(ctx.task.projectId))
    if (saved.agent.checkpointMessages !== saved.messages.length) {
      const messages = committedPiTranscript(brokerTranscript(ctx, saved))
      const context = brokerSegments(ctx, JSON.stringify(messages))
      await saveBrokerState(ctx, (value): PiActorState => ({
        ...value,
        agent: { ...value.agent, context, checkpointMessages: value.messages.length, contextVersion: value.agent.contextVersion + 1 },
      }))
    }
    ctx.flags.prepared = true
  } catch (error: unknown) {
    await handlePrepareFailure(ctx, error)
  }
}
