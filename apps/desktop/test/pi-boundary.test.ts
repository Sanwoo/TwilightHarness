import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PiOperation } from '../src/execution/runtime/runtime-protocol.ts'
import { blockedRunState, boundarySettlement, boundaryTurnOutcome, operationFailureState, prepareFailureState } from '../src/execution/agent/pi-boundary.ts'
import type { PiActorState } from '../src/execution/agent/pi-actor.ts'

const actorState = (patch: Partial<PiActorState> = {}): PiActorState =>
  ({
    phase: 'running',
    agent: { status: 'running', draft: 'draft', notice: 'old' },
    ...patch,
  }) as PiActorState

const turn = (patch: Partial<Extract<PiOperation, { kind: 'turn' }>> = {}): Extract<PiOperation, { kind: 'turn' }> =>
  ({ kind: 'turn', stepId: 'step', stopReason: 'stop', failed: false, noProgress: false, ...patch }) as Extract<PiOperation, { kind: 'turn' }>
const settle = (patch: Partial<Extract<PiOperation, { kind: 'settle' }>> = {}): Extract<PiOperation, { kind: 'settle' }> =>
  ({ kind: 'settle', failed: false, ...patch }) as Extract<PiOperation, { kind: 'settle' }>

test('boundaryTurnOutcome maps stop reasons and progress to lifecycle outcomes', (): void => {
  assert.equal(boundaryTurnOutcome(turn(), true, 'cancelled', true), 'cancelled')
  assert.equal(boundaryTurnOutcome(turn({ stopReason: 'aborted' }), false, 'aborted', true), 'aborted')
  assert.equal(boundaryTurnOutcome(turn({ stopReason: 'length' }), false, 'completed', true), 'length')
  assert.equal(boundaryTurnOutcome(turn({ failed: true }), false, 'completed', true), 'error')
  assert.equal(boundaryTurnOutcome(turn({ noProgress: true }), false, 'completed', false), 'empty')
  assert.equal(boundaryTurnOutcome(turn({ noProgress: true }), false, 'completed', true), 'completed')
  assert.equal(boundaryTurnOutcome(turn(), false, 'completed', true), 'completed')
})

test('boundarySettlement enforces verified completion and failure phases', (): void => {
  const state = actorState()
  const context = { concluded: false, verificationFailed: false, aborted: false, entered: false, waitingForChildren: false }
  assert.deepEqual(boundarySettlement(state, settle(), context), {
    completed: true,
    failed: false,
    unfinished: true,
    phase: 'completed',
    status: 'idle',
    runStatus: 'completed',
  })
  assert.deepEqual(boundarySettlement(actorState({ agent: { status: 'running', draft: null } as never }), settle(), context), {
    completed: false,
    failed: true,
    unfinished: true,
    phase: 'requires_review',
    status: 'idle',
    runStatus: 'error',
  })
  const entered = boundarySettlement(actorState({ phase: 'running' }), turn({ noProgress: true }), { ...context, entered: true, waitingForChildren: true })
  assert.equal(entered.failed, false)
  assert.equal(entered.status, 'running')
  assert.equal(entered.phase, 'running')
})

test('broker failure transitions choose explicit recovery phases without mutating input', (): void => {
  const state = actorState({ phase: 'running', agent: { status: 'running', notice: 'old' } as never })
  assert.equal(blockedRunState(state).phase, 'paused')
  const waiting = actorState({ phase: 'waiting', agent: { status: 'waiting_human', notice: 'keep' } as never })
  assert.equal(blockedRunState(waiting).phase, 'waiting')
  assert.equal(blockedRunState(waiting).agent?.notice, 'keep')
  assert.equal(prepareFailureState(state, { terminal: false, aborted: true, modelUnavailable: false, notice: 'x' }).phase, 'cancelled')
  assert.equal(prepareFailureState(state, { terminal: false, aborted: false, modelUnavailable: true, notice: 'x' }).phase, 'paused')
  assert.equal(prepareFailureState(state, { terminal: true, aborted: false, modelUnavailable: false, notice: 'x' }).phase, 'running')
  assert.equal(operationFailureState(state, { modelUnavailable: false, aborted: false, notice: 'x' }).phase, 'requires_review')
  assert.equal(operationFailureState(state, { modelUnavailable: true, aborted: false, notice: 'x' }).phase, 'paused')
})
