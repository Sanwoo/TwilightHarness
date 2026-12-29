import { Type, type Static } from 'typebox'
import { exact } from '../common/identity.js'
import { parseDto } from '../common/validation.js'
import { ScheduleInstantSchema, canonicalScheduleInstant } from './schedule-instant-schema.js'
import type { ScheduleTarget } from './schedule-target.js'
import { ScheduleInputError } from './schedule-validation.js'

export const SCHEDULE_JITTER_MAX_SECONDS = 3600

export const SchedulePolicyRetrySchema = Type.Object(
  {
    maxRetries: Type.Integer({ minimum: 0, maximum: 5 }),
    backoffSeconds: Type.Integer({ minimum: 30, maximum: 86400 }),
  },
  exact,
)
export type SchedulePolicyRetry = Static<typeof SchedulePolicyRetrySchema>

export const SchedulePolicyOverlapSchema = Type.Enum(['skip', 'parallel'])
export type SchedulePolicyOverlap = Static<typeof SchedulePolicyOverlapSchema>

/** Optional scheduling policy; an empty object explicitly clears all policy fields. */
export const SchedulePolicySchema = Type.Object(
  {
    jitterSeconds: Type.Optional(Type.Integer({ minimum: 0, maximum: SCHEDULE_JITTER_MAX_SECONDS })),
    expiresAt: Type.Optional(ScheduleInstantSchema),
    maxRuns: Type.Optional(Type.Integer({ minimum: 1, maximum: 1_000_000 })),
    overlap: Type.Optional(SchedulePolicyOverlapSchema),
    retry: Type.Optional(SchedulePolicyRetrySchema),
  },
  exact,
)
export type SchedulePolicy = Static<typeof SchedulePolicySchema>

/** Validate policy schema bounds and canonical expiresAt instant for direct service reuse. */
export const validateSchedulePolicy = (value: unknown): SchedulePolicy => {
  const policy = parseDto(SchedulePolicySchema, value)
  if (policy.expiresAt !== undefined && !canonicalScheduleInstant(policy.expiresAt)) throw new Error('Invalid Schedule policy expiresAt instant')
  return policy
}

/** Command/script targets only support jitter/expiresAt/maxRuns; overlap and retry must be rejected. */
export const assertSchedulePolicyForTarget = (policy: SchedulePolicy | undefined, target: ScheduleTarget): void => {
  if (policy === undefined || (target.kind !== 'command' && target.kind !== 'script')) return
  const label = target.kind === 'command' ? '固定命令日程' : '固定脚本日程'
  if (policy.retry !== undefined) throw new ScheduleInputError('invalid_rule', `${label}不支持 policy.retry。`)
  if (policy.overlap !== undefined) throw new ScheduleInputError('invalid_rule', `${label}不支持 policy.overlap。`)
}

const fnv1a = (text: string): number => {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash
}

/** Deterministic FNV-1a jitter offset in [0, jitterSeconds * 1000); non-positive jitterSeconds returns 0. */
export const scheduleJitterOffsetMs = (scheduleId: string, occurrenceAt: string, jitterSeconds: number): number => {
  if (typeof scheduleId !== 'string' || scheduleId.length === 0) throw new TypeError('scheduleId must be a non-empty string.')
  if (typeof occurrenceAt !== 'string' || !canonicalScheduleInstant(occurrenceAt)) {
    throw new TypeError('occurrenceAt must be a canonical four-digit-year schedule instant string.')
  }
  if (typeof jitterSeconds !== 'number' || !Number.isFinite(jitterSeconds) || !Number.isInteger(jitterSeconds)) {
    throw new TypeError('jitterSeconds must be a finite integer.')
  }
  if (jitterSeconds <= 0) return 0
  if (jitterSeconds > SCHEDULE_JITTER_MAX_SECONDS) throw new RangeError(`jitterSeconds must be at most ${SCHEDULE_JITTER_MAX_SECONDS}.`)
  const span = jitterSeconds * 1000
  return fnv1a(`${scheduleId}\u0000${occurrenceAt}`) % span
}
