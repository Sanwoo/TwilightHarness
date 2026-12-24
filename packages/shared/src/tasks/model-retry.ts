import { Type, type Static } from 'typebox'
import { exact } from '../common/identity.js'

const id = Type.String({ minLength: 1, maxLength: 160 })
export const RetryPolicySchema = Type.Object({ mode: Type.Enum(['normal', 'always']) }, exact)
export type RetryPolicy = Static<typeof RetryPolicySchema>
/** Bounded transient retry policy; `always` remains readable only in historical events/profiles. */
export const boundedModelRetry = { baseDelayMs: 500, maxDelayMs: 10000, maxRetries: 5, jitter: 0.1 } as const
export const retryableModelFailureCodes = ['EMPTY_RESPONSE', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT'] as const
export const ModelFailureSchema = Type.Object(
  {
    code: Type.Enum(['EMPTY_RESPONSE', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT', 'AUTH', 'INVALID_REQUEST', 'CONTEXT_OVERFLOW', 'PROTOCOL', 'UNKNOWN']),
    message: Type.String({ maxLength: 2000 }),
    status: Type.Optional(Type.Integer({ minimum: 100, maximum: 599 })),
    providerRetryAfterMs: Type.Optional(Type.Number({ minimum: 0 })),
  },
  exact,
)
export type ModelFailure = Static<typeof ModelFailureSchema>
export const ModelRetrySchema = Type.Object(
  {
    retryId: id,
    provider: id,
    policy: RetryPolicySchema,
    policyKey: Type.String({ maxLength: 1000 }),
    retry: Type.Integer({ minimum: 1 }),
    maxRetries: Type.Optional(Type.Integer({ minimum: 0 })),
    delayMs: Type.Number({ minimum: 0, maximum: 10000 }),
    failure: ModelFailureSchema,
  },
  exact,
)
export type ModelRetry = Static<typeof ModelRetrySchema>
export const ModelRetryStateSchema = Type.Object({ ...ModelRetrySchema.properties, status: Type.Enum(['waiting', 'started', 'settled']) }, exact)
