import { Type, type Static } from 'typebox'
import { RecordedModelRouteSchema } from '../capabilities/models.js'
import { LocalId, Revision } from '../common/identity.js'
import { ModelRetrySchema, ModelRetryStateSchema } from './model-retry.js'

const exact = { additionalProperties: false }
export const TurnOutcomeSchema = Type.Enum(['completed', 'tool_completed', 'error', 'aborted', 'cancelled', 'length', 'empty', 'blocked', 'interrupted', 'forked'])
export type TurnOutcome = Static<typeof TurnOutcomeSchema>
export const LifecycleEventSchema = Type.Object(
  {
    namespace: Type.Literal('harness.lifecycle'),
    id: LocalId,
    type: Type.Enum([
      'turn/start',
      'turn/checkpoint',
      'turn/status',
      'turn/end',
      'step/start',
      'step/end',
      'model/selected',
      'request/prepared',
      'request/dispatched',
      'attempt/end',
      'message/committed',
      'llm/retry',
      'llm/retry-started',
    ]),
    sessionId: LocalId,
    turnId: LocalId,
    stepId: Type.Optional(LocalId),
    attemptId: Type.Optional(LocalId),
    outcome: Type.Optional(TurnOutcomeSchema),
    status: Type.Optional(Type.Enum(['idle', 'running', 'stopping'])),
    stage: Type.Optional(Type.Enum(['beforeTurn', 'afterTurn'])),
    model: Type.Optional(RecordedModelRouteSchema),
    messageId: Type.Optional(LocalId),
    role: Type.Optional(Type.Enum(['system', 'user', 'assistant', 'toolResult'])),
    source: Type.Optional(Type.Enum(['user', 'model', 'tool', 'runtime'])),
    retry: Type.Optional(ModelRetrySchema),
  },
  exact,
)
export type LifecycleEvent = Static<typeof LifecycleEventSchema>
export const LifecycleRecordSchema = Type.Object({ seq: Revision, time: Revision, event: LifecycleEventSchema }, exact)
export type LifecycleRecord = Static<typeof LifecycleRecordSchema>
export const TurnExecutionSchema = Type.Object(
  {
    sessionId: LocalId,
    turnId: LocalId,
    status: Type.Enum(['idle', 'running', 'stopping']),
    outcome: Type.Optional(TurnOutcomeSchema),
    stepCount: Revision,
    stepId: Type.Optional(LocalId),
    stepOutcome: Type.Optional(TurnOutcomeSchema),
    requestCount: Type.Optional(Revision),
    retries: Type.Optional(Type.Array(ModelRetryStateSchema)),
  },
  exact,
)
export type TurnExecution = Static<typeof TurnExecutionSchema>

const currentTurnExecution = (previous: TurnExecution | undefined, event: LifecycleEvent): TurnExecution =>
  previous?.turnId === event.turnId ? previous : { sessionId: event.sessionId, turnId: event.turnId, status: 'idle', stepCount: 0 }

const applyRetryEvent = (current: TurnExecution, event: LifecycleEvent & { retry: NonNullable<LifecycleEvent['retry']> }): TurnExecution => {
  const retry = event.retry
  return {
    ...current,
    retries: [
      ...(current.retries ?? []).filter((entry) => entry.provider !== retry.provider || entry.policyKey !== retry.policyKey),
      { ...retry, status: event.type === 'llm/retry' ? 'waiting' : 'started' },
    ],
  }
}

const startTurnExecution = (current: TurnExecution): TurnExecution => {
  const { outcome: _outcome, ...rest } = current
  return { ...rest, status: 'running' }
}

const endTurnExecution = (current: TurnExecution, outcome: LifecycleEvent['outcome']): TurnExecution => {
  const { outcome: _outcome, retries: _retries, ...rest } = current
  const retries = settledRetries(_retries)
  return {
    ...rest,
    status: 'idle',
    ...(outcome === undefined ? {} : { outcome }),
    ...(retries === undefined ? {} : { retries }),
  }
}

const startStepExecution = (current: TurnExecution, stepId: LifecycleEvent['stepId']): TurnExecution => {
  const { stepId: _stepId, stepOutcome: _stepOutcome, ...rest } = current
  return {
    ...rest,
    status: 'running',
    stepCount: current.stepCount + 1,
    ...(stepId === undefined ? {} : { stepId }),
    retries: [],
  }
}

const endStepExecution = (current: TurnExecution, outcome: LifecycleEvent['outcome']): TurnExecution => {
  const { stepOutcome: _stepOutcome, retries: _retries, ...rest } = current
  const retries = settledRetries(_retries)
  return {
    ...rest,
    ...(outcome === undefined ? {} : { stepOutcome: outcome }),
    ...(retries === undefined ? {} : { retries }),
  }
}

const commitAssistantMessage = (current: TurnExecution): TurnExecution => {
  const { retries: _retries, ...rest } = current
  const retries = settledRetries(_retries)
  return retries === undefined ? rest : { ...rest, retries }
}

const projectTurnLifecycleEvent = (current: TurnExecution, event: LifecycleEvent): TurnExecution | undefined => {
  switch (event.type) {
    case 'turn/start':
      return startTurnExecution(current)
    case 'turn/end':
      return endTurnExecution(current, event.outcome)
    case 'turn/status':
      return { ...current, status: event.status ?? current.status }
    case 'step/start':
      return startStepExecution(current, event.stepId)
    case 'step/end':
      return endStepExecution(current, event.outcome)
    case 'message/committed':
      return event.role === 'assistant' ? commitAssistantMessage(current) : undefined
    default:
      return undefined
  }
}

/** The same reducer is used for live facts and replayed lifecycle records. */
export const projectTurnExecution = (previous: TurnExecution | undefined, event: LifecycleEvent): TurnExecution => {
  const current = currentTurnExecution(previous, event)
  const projected = projectTurnLifecycleEvent(current, event)
  if (projected) return projected
  if (event.type === 'request/dispatched') return { ...current, requestCount: (current.requestCount ?? 0) + 1 }
  if ((event.type === 'llm/retry' || event.type === 'llm/retry-started') && event.retry) return applyRetryEvent(current, event as LifecycleEvent & { retry: NonNullable<LifecycleEvent['retry']> })
  return current
}

const settledRetries = (retries: TurnExecution['retries']): TurnExecution['retries'] => retries?.map((retry) => ({ ...retry, status: 'settled' }))
