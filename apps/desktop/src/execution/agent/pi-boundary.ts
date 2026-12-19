import type { TurnOutcome } from '@workspace/shared/tasks'
import type { PiOperation } from '../runtime/runtime-protocol.ts'
import type { PiActorState } from './pi-actor.ts'

/** Pure Pi broker phase/status decisions; persistence, admission and lifecycle effects stay in the broker. */
export const boundaryTurnOutcome = (operation: Extract<PiOperation, { kind: 'turn' }>, aborted: boolean, cancellation: TurnOutcome, hasDraft: boolean): TurnOutcome =>
  aborted || operation.stopReason === 'aborted' ? cancellation : operation.stopReason === 'length' ? 'length' : operation.failed ? 'error' : operation.noProgress && !hasDraft ? 'empty' : 'completed'

type SettlementContext = { concluded: boolean; verificationFailed: boolean; aborted: boolean; entered: boolean; waitingForChildren: boolean | undefined }
type SettlementOperation = Extract<PiOperation, { kind: 'turn' | 'settle' }>

/** Derive publication state only after the caller has reverified the current commit candidate. */
export const boundarySettlement = (
  value: PiActorState,
  operation: SettlementOperation,
  context: SettlementContext,
): { completed: boolean; failed: boolean; unfinished: boolean; phase: PiActorState['phase']; status: PiActorState['agent']['status']; runStatus: string } => {
  const unfinished = settlementUnfinished(value, context)
  const completed = settlementCompleted(value, operation, context)
  const failed = settlementFailed(value, operation, context, completed)
  return {
    completed,
    failed,
    unfinished,
    phase: settlementPhase(value, unfinished, completed, failed),
    status: settlementStatus(value, operation, context, completed, failed),
    runStatus: settlementRunStatus(value, completed, failed),
  }
}

const settlementUnfinished = (value: PiActorState, context: SettlementContext): boolean => value.phase === 'running' && (value.agent.status !== 'waiting_children' || !context.waitingForChildren)

const settlementCompleted = (value: PiActorState, operation: SettlementOperation, context: SettlementContext): boolean =>
  operation.kind === 'settle' && (!!value.agent.draft || context.concluded) && !operation.failed && !context.verificationFailed && !context.aborted

const settlementFailed = (value: PiActorState, operation: SettlementOperation, context: SettlementContext, completed: boolean): boolean =>
  context.verificationFailed || operation.failed || (operation.kind === 'turn' && operation.noProgress && !context.entered && !value.agent.draft) || (operation.kind === 'settle' && !completed)

const settlementPhase = (value: PiActorState, unfinished: boolean, completed: boolean, failed: boolean): PiActorState['phase'] =>
  unfinished && completed ? 'completed' : unfinished && failed ? 'requires_review' : value.phase

const settlementStatus = (value: PiActorState, operation: SettlementOperation, context: SettlementContext, completed: boolean, failed: boolean): PiActorState['agent']['status'] =>
  context.entered ? 'running' : operation.kind === 'settle' && (completed || failed) && !['waiting_input', 'waiting_human'].includes(value.agent.status) ? 'idle' : value.agent.status

const settlementRunStatus = (value: PiActorState, completed: boolean, failed: boolean): string =>
  completed ? 'completed' : ['waiting_children', 'waiting_input', 'waiting_human'].includes(value.agent.status) ? value.agent.status : failed ? 'error' : value.agent.status

/** Mark an admission failure without turning a lost connection into successful completion. */
export const blockedRunState = (saved: PiActorState): PiActorState => ({
  ...saved,
  phase: ['completed', 'cancelled', 'requires_review', 'waiting'].includes(saved.phase) ? saved.phase : 'paused',
  agent: { ...saved.agent!, notice: saved.agent!.status === 'waiting_human' ? saved.agent!.notice : '执行已暂停：连接、授权、控制状态或执行状态不再允许新步骤。' },
})

/** Failed preparation cannot replay unknown effects; aborted work is cancelled, unavailable models pause for retry. */
export const prepareFailureState = (value: PiActorState, failure: { terminal: boolean; aborted: boolean; modelUnavailable: boolean; notice: string }): PiActorState => ({
  ...value,
  phase: failure.terminal ? value.phase : failure.aborted ? 'cancelled' : failure.modelUnavailable ? 'paused' : 'requires_review',
  agent: { ...value.agent!, notice: failure.notice },
})

/** Model-unavailable and compaction failures use explicit recovery phases; other persistence failures freeze the run. */
export const operationFailureState = (value: PiActorState, failure: { modelUnavailable: boolean; aborted: boolean; notice: string }): PiActorState => ({
  ...value,
  phase: failure.modelUnavailable ? 'paused' : failure.aborted ? 'cancelled' : 'requires_review',
  agent: { ...value.agent, notice: failure.notice },
})
