/** Broker close draining, operation dispatch and fatal persistence failure latching. */
import { userQuestions } from '../control/user-questions.ts'
import { ContextCompactionError } from './context-compaction.ts'
import { operationFailureState } from './pi-boundary.ts'
import type { PiOperation, PiResponse } from '../runtime/runtime-protocol.ts'
import type { PiBrokerContext } from './pi-broker-contract.ts'
import { brokerCancellationOutcome, brokerEndTurn, brokerState, recordBrokerEvent, saveBrokerState } from './pi-broker-core.ts'
import { loadBrokerActor } from './pi-broker-load.ts'
import { ModelUnavailableError } from '../../kernel/errors/domain-error.ts'
import { settleBrokerBoundary } from './pi-broker-settlement.ts'
import { admitBrokerIntent, commitBrokerMessage, loadBrokerCapabilities, startBrokerStep } from './pi-broker-step.ts'

const closeCancelled = (ctx: PiBrokerContext, force: boolean): boolean => ctx.signal.aborted || !!ctx.tools!.active() || ctx.requests!.recovering() || force

const finishCloseTurn = async (ctx: PiBrokerContext, cancelled: boolean): Promise<void> => {
  const current = brokerState(ctx)
  if (current.phase === 'paused' && current.agent.execution) await recordBrokerEvent(ctx, { type: 'turn/status', status: 'idle' })
  else if (cancelled) await brokerEndTurn(ctx, brokerCancellationOutcome(ctx))
  else if (['requires_review', 'cancelled'].includes(current.phase) && current.agent.execution) await brokerEndTurn(ctx, current.phase === 'cancelled' ? 'cancelled' : 'error')
}

/** Retain a paused human session; release only finished or cancelled automation. */
export const closeBroker = async (ctx: PiBrokerContext, force = false): Promise<void> => {
  const cancelled = closeCancelled(ctx, force)
  ctx.closing.abort()
  ctx.requests!.stopObserving()
  if (!ctx.childId && (cancelled || userQuestions(ctx.resources).waiting(ctx.sessionId))) await userQuestions(ctx.resources).cancel(ctx.sessionId, cancelled ? 'cancelled' : 'unavailable')
  await ctx.tools!.drain()
  if (cancelled) await ctx.resources.ptc?.invalidate({ sessionId: ctx.sessionId })
  await ctx.requests!.drain()
  await finishCloseTurn(ctx, cancelled)
  if (cancelled) {
    if (ctx.closeBrowser) await ctx.closeBrowser()
    else await ctx.tools!.closeBrowser()
  }
}

const runBrokerOperation = async (ctx: PiBrokerContext, operation: PiOperation): Promise<PiResponse> => {
  if (operation.kind === 'step') return await startBrokerStep(ctx, operation)
  if (operation.kind === 'request-error') return await ctx.requests!.requestError(operation)
  if (operation.kind === 'dispatch') return await ctx.requests!.dispatch(operation)
  if (operation.kind === 'credentials') return await ctx.requests!.credentials()
  if (operation.kind === 'capabilities') return await loadBrokerCapabilities(ctx)
  if (operation.kind === 'load') return await loadBrokerActor(ctx)
  if (operation.kind === 'message') return await commitBrokerMessage(ctx, operation)
  if (operation.kind === 'tool') return await ctx.tools!.execute(operation.callId)
  if (operation.kind === 'result') return await ctx.tools!.readResult(operation.callId)
  if (operation.kind === 'request') return await ctx.requests!.admit(operation)
  if (operation.kind === 'intent') return await admitBrokerIntent(ctx, operation)
  return await settleBrokerBoundary(ctx, operation)
}

/** Process one finite private RPC and latch every persistence failure until explicit recovery. */
export const handleBroker = async (ctx: PiBrokerContext, operation: PiOperation): Promise<PiResponse> => {
  if (ctx.flags.fatal) throw new Error('Pi persistence failed; run frozen')
  try {
    return await runBrokerOperation(ctx, operation)
  } catch (error: unknown) {
    if (error instanceof ModelUnavailableError || error instanceof ContextCompactionError) {
      await saveBrokerState(ctx, (value) =>
        operationFailureState(value, {
          modelUnavailable: error instanceof ModelUnavailableError,
          aborted: ctx.signal.aborted,
          notice: error.message,
        }),
      )
    }
    ctx.flags.fatal = true
    throw error
  }
}
