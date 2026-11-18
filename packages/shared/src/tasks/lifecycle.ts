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

/** The same reducer is used for live facts and replayed lifecycle records. */
export const projectTurnExecution = (previous: TurnExecution | undefined, event: LifecycleEvent): TurnExecution => {
  const current: TurnExecution = previous?.turnId === event.turnId ? previous : { sessionId: event.sessionId, turnId: event.turnId, status: 'idle', stepCount: 0 }
  if (event.type === 'turn/start') return { ...current, status: 'running', outcome: undefined }
  if (event.type === 'turn/end') return { ...current, status: 'idle', outcome: event.outcome, retries: settledRetries(current.retries) }
  if (event.type === 'turn/status') return { ...current, status: event.status ?? current.status }
  if (event.type === 'step/start') return { ...current, status: 'running', stepCount: current.stepCount + 1, stepId: event.stepId, stepOutcome: undefined, retries: [] }
  if (event.type === 'step/end') return { ...current, stepOutcome: event.outcome, retries: settledRetries(current.retries) }
  if (event.type === 'message/committed' && event.role === 'assistant') return { ...current, retries: settledRetries(current.retries) }
  if (event.type === 'request/dispatched') return { ...current, requestCount: (current.requestCount ?? 0) + 1 }
  if ((event.type === 'llm/retry' || event.type === 'llm/retry-started') && event.retry) {
    const retry = event.retry
    return {
      ...current,
      retries: [
        ...(current.retries ?? []).filter((entry) => entry.provider !== retry.provider || entry.policyKey !== retry.policyKey),
        { ...retry, status: event.type === 'llm/retry' ? 'waiting' : 'started' },
      ],
    }
  }
  return current
}

const settledRetries = (retries: TurnExecution['retries']): TurnExecution['retries'] => retries?.map((retry) => ({ ...retry, status: 'settled' }))
