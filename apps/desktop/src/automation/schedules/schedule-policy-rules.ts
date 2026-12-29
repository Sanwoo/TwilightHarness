import {
  type RecurringScheduleRecord,
  type SchedulePolicy,
  type ScheduleRetryState,
  type ScheduleTarget,
  type ScheduleTask,
  ScheduleInputError,
  assertSchedulePolicyForTarget,
  isRecurringScheduleRecord,
  resolveRecurringOccurrence,
  scheduleJitterOffsetMs,
  validateScheduleEventPolicy,
  validateSchedulePolicy,
} from '@workspace/shared/schedules'

const isCanonicalInstant = (text: string): boolean => {
  const epoch = Date.parse(text)
  return Number.isFinite(epoch) && new Date(epoch).toISOString() === text
}

/** Validate and normalize one create/update policy payload; an empty object clears the stored policy. */
export const normalizeSchedulePolicyInput = (policy: SchedulePolicy | undefined, now: number): SchedulePolicy | undefined => {
  if (policy === undefined) return undefined
  if (policy.expiresAt !== undefined) {
    if (typeof policy.expiresAt !== 'string' || !isCanonicalInstant(policy.expiresAt) || Date.parse(policy.expiresAt) <= now) {
      throw new ScheduleInputError('invalid_rule', 'policy.expiresAt 必须是晚于当前时间的规范 UTC 时间。')
    }
  }
  let validated: SchedulePolicy
  try {
    validated = validateSchedulePolicy(policy)
  } catch (error: unknown) {
    throw new ScheduleInputError('invalid_rule', error instanceof Error ? `policy 无效：${error.message}` : 'policy 无效。')
  }
  const normalized: SchedulePolicy = {
    ...(validated.jitterSeconds !== undefined ? { jitterSeconds: validated.jitterSeconds } : {}),
    ...(validated.expiresAt !== undefined ? { expiresAt: validated.expiresAt } : {}),
    ...(validated.maxRuns !== undefined ? { maxRuns: validated.maxRuns } : {}),
    ...(validated.overlap !== undefined ? { overlap: validated.overlap } : {}),
    ...(validated.retry !== undefined ? { retry: { maxRetries: validated.retry.maxRetries, backoffSeconds: validated.retry.backoffSeconds } } : {}),
  }
  return Object.keys(normalized).length > 0 ? normalized : undefined
}

/** Event trigger policy uses the same replacement semantics but only permits expiresAt/maxRuns. */
export const normalizeEventPolicyInput = (policy: SchedulePolicy | undefined, now: number): SchedulePolicy | undefined => {
  if (policy === undefined) return undefined
  if (policy.expiresAt !== undefined) {
    if (typeof policy.expiresAt !== 'string' || !isCanonicalInstant(policy.expiresAt) || Date.parse(policy.expiresAt) <= now) {
      throw new ScheduleInputError('invalid_rule', '事件触发器 policy.expiresAt 必须是晚于当前时间的规范 UTC 时间。')
    }
  }
  let validated: SchedulePolicy
  try {
    validated = validateScheduleEventPolicy(policy)
  } catch (error: unknown) {
    throw new ScheduleInputError('invalid_rule', error instanceof Error ? `事件触发器策略无效：${error.message}` : '事件触发器策略无效。')
  }
  const normalized: SchedulePolicy = {
    ...(validated.expiresAt !== undefined ? { expiresAt: validated.expiresAt } : {}),
    ...(validated.maxRuns !== undefined ? { maxRuns: validated.maxRuns } : {}),
  }
  return Object.keys(normalized).length > 0 ? normalized : undefined
}

/** Update policy is replacement-on-present, preserve-on-absent; `{}` explicitly removes it. */
export const applyPolicyUpdate = (current: SchedulePolicy | undefined, requestPolicy: SchedulePolicy | undefined, now: number): SchedulePolicy | undefined =>
  requestPolicy === undefined ? current : normalizeSchedulePolicyInput(requestPolicy, now)

export const PROCESS_TIMEOUT_MAX_SECONDS = 300

export const assertProcessTargetLimits = (target: ScheduleTarget): void => {
  if (target.kind !== 'command' && target.kind !== 'script') return
  if (!Number.isInteger(target.timeoutSeconds) || target.timeoutSeconds < 1 || target.timeoutSeconds > PROCESS_TIMEOUT_MAX_SECONDS) {
    throw new ScheduleInputError('invalid_rule', `${target.kind} timeoutSeconds 必须为 1-300 的整数。`)
  }
}

/** Command/script targets share schema bounds and policy restrictions from shared contracts. */
export const assertProcessTargetPolicy = (target: ScheduleTarget, policy: SchedulePolicy | undefined): void => {
  assertProcessTargetLimits(target)
  assertSchedulePolicyForTarget(policy, target)
}

export const withoutRetryState = <T extends { retryState?: ScheduleRetryState }>(task: T): Omit<T, 'retryState'> => {
  const { retryState: _retry, ...rest } = task
  return rest
}

const MAX_RETRY_BACKOFF_MS = 7 * 86_400_000

export const retryBackoffMs = (backoffSeconds: number, attempts: number): number => Math.min(backoffSeconds * 1000 * 2 ** Math.max(0, attempts - 1), MAX_RETRY_BACKOFF_MS)

/** Retry attempts counts failed attempts; maxRetries=1 allows one initial attempt plus one retry. */
export const nextRetryState = (policy: SchedulePolicy | undefined, occurrenceAt: string, now: number, previousAttempts = 0): ScheduleRetryState | undefined => {
  if (!policy?.retry) return undefined
  const attempts = previousAttempts + 1
  if (attempts > policy.retry.maxRetries) return undefined
  return {
    occurrenceAt,
    attempts,
    dueAt: new Date(now + retryBackoffMs(policy.retry.backoffSeconds, attempts)).toISOString(),
  }
}

export const taskDueAtMs = (task: ScheduleTask): number => {
  if (task.retryState) return Date.parse(task.retryState.dueAt)
  const scheduledAt = task.record.scheduledAt
  const jitterSeconds = task.policy?.jitterSeconds ?? 0
  return Date.parse(scheduledAt) + scheduleJitterOffsetMs(task.record.id, scheduledAt, jitterSeconds)
}

export const taskTimerDeadlineMs = (task: ScheduleTask): number => {
  const dueAt = taskDueAtMs(task)
  const expiresAt = task.policy?.expiresAt === undefined ? undefined : Date.parse(task.policy.expiresAt)
  return expiresAt !== undefined && expiresAt < dueAt ? expiresAt : dueAt
}

export const policySkipReason = (task: ScheduleTask, now: number): 'expired' | 'maxRuns' | undefined => {
  if (task.policy?.expiresAt !== undefined && now >= Date.parse(task.policy.expiresAt)) return 'expired'
  if (task.policy?.maxRuns !== undefined && (task.completedRuns ?? 0) >= task.policy.maxRuns) return 'maxRuns'
  return undefined
}

/** Manual runs execute immediately and ignore jitter; expiry and maxRuns still gate them. */
export const manualPolicySkipReason = (task: ScheduleTask, now: number): 'expired' | 'maxRuns' | undefined => {
  if (task.policy?.expiresAt !== undefined && now >= Date.parse(task.policy.expiresAt)) return 'expired'
  if (task.policy?.maxRuns !== undefined && (task.completedRuns ?? 0) >= task.policy.maxRuns) return 'maxRuns'
  return undefined
}

export const taskOccurrence = (task: ScheduleTask, now: number): { occurrenceAt: string; next?: string } => {
  if (task.retryState) {
    const occurrenceAt = task.retryState.occurrenceAt
    if (!isRecurringScheduleRecord(task.record)) return { occurrenceAt }
    const base: RecurringScheduleRecord = { ...task.record, scheduledAt: occurrenceAt }
    const occurrence = resolveRecurringOccurrence(base, Math.max(now, Date.parse(occurrenceAt)))
    return { occurrenceAt, ...(occurrence.nextScheduledAt ? { next: occurrence.nextScheduledAt } : {}) }
  }
  if (!isRecurringScheduleRecord(task.record)) return { occurrenceAt: task.record.scheduledAt }
  const occurrence = resolveRecurringOccurrence(task.record, now)
  return { occurrenceAt: occurrence.occurrenceAt, ...(occurrence.nextScheduledAt ? { next: occurrence.nextScheduledAt } : {}) }
}

export const acceptTimerRun = (task: ScheduleTask, next?: string): ScheduleTask => {
  if (task.pendingLaunch) throw new Error('Cannot accept a timer run while pendingLaunch already exists.')
  const completedRuns = (task.completedRuns ?? 0) + 1
  const maxReached = task.policy?.maxRuns !== undefined && completedRuns >= task.policy.maxRuns
  return {
    ...(withoutRetryState(task) as ScheduleTask),
    completedRuns,
    status: maxReached ? 'inactive' : next ? 'active' : 'inactive',
    ...(next !== undefined ? { record: { ...task.record, scheduledAt: next } } : {}),
  }
}
