import { randomUUID } from 'node:crypto'
import { setTimeout } from 'node:timers/promises'
import type { LifecycleEvent, ModelFailure, ModelRetry, RetryPolicy } from '@workspace/shared/tasks'
import type { PiLifecycle, RequestLifecycleContext } from '../agent/pi-lifecycle.ts'

type Recovery = Awaited<ReturnType<PiLifecycle['requestError']>>
export interface RetryTiming {
  random?: () => number
  wait?: (delayMs: number, signal: AbortSignal) => Promise<void>
}
const retryPolicy = { baseDelayMs: 500, maxDelayMs: 10000, maxRetries: 5, jitter: 0.1 } as const
const retryableCodes: ModelFailure['code'][] = ['EMPTY_RESPONSE', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT']

/** Recover only a failed provider attempt. Main commits both facts before permitting another dispatch. */
export const recoverModelRequest = async (
  input: RequestLifecycleContext & { failure?: ModelFailure | undefined },
  next: () => Promise<Recovery>,
  append: (event: Omit<LifecycleEvent, 'namespace' | 'id' | 'sessionId' | 'turnId'>) => Promise<void>,
  boundary: () => Promise<void>,
  timing: RetryTiming = {},
): Promise<Recovery> => {
  if (input.signal.aborted) return
  if (!input.model || !input.stepId || !input.failure) return next()
  const policy = input.model.retryPolicy ?? { mode: 'normal' }
  const decision = await decideRecoveryMode(input, input.failure, policy, next, boundary)
  if (!decision.schedule) return decision.value
  const policyKey = buildRetryPolicyKey(policy)
  const previous = input.state.agent?.execution?.retries?.find((entry) => entry.provider === input.model!.provider && entry.policyKey === policyKey)
  const retry = nextRetryNumber(policy, previous, input.failure.providerRetryAfterMs)
  if (retry === null) return next()
  const delayMs = computeRetryDelay(input.failure.providerRetryAfterMs, retry, timing)
  const fact = buildRetryFact(input, input.failure, policy, policyKey, previous, retry, delayMs)
  return waitAndPublishRetry(input, append, boundary, fact, delayMs, timing)
}

const decideRecoveryMode = async (
  input: RequestLifecycleContext,
  failure: ModelFailure,
  policy: RetryPolicy,
  next: () => Promise<Recovery>,
  boundary: () => Promise<void>,
): Promise<{ schedule: boolean; value?: Recovery }> => {
  if (policy.mode === 'always') {
    let decision: Recovery = undefined
    try {
      decision = await next()
    } catch {
      // A specialized recovery failure may fall back; boundary still rejects lost persistence/authority.
      await boundary()
    }
    if (input.signal.aborted) return { schedule: false }
    if (decision === 'retry') return { schedule: false, value: decision }
    return { schedule: true }
  }
  if (!retryableCodes.includes(failure.code)) return { schedule: false, value: await next() }
  return { schedule: true }
}

const buildRetryPolicyKey = (policy: RetryPolicy): string =>
  JSON.stringify(
    policy.mode === 'always'
      ? ['always', retryPolicy.baseDelayMs, retryPolicy.maxDelayMs, retryPolicy.jitter]
      : ['normal', retryPolicy.maxRetries, [...retryableCodes].sort(), retryPolicy.baseDelayMs, retryPolicy.maxDelayMs, retryPolicy.jitter],
  )

const nextRetryNumber = (policy: RetryPolicy, previous: NonNullable<NonNullable<TaskStateAgentExecution>['retries']>[number] | undefined, providerDelay: number | undefined): number | null => {
  if (policy.mode === 'normal' && (previous?.retry ?? 0) >= retryPolicy.maxRetries) return null
  if (policy.mode === 'normal' && providerDelay !== undefined && providerDelay > retryPolicy.maxDelayMs) return null
  return (previous?.retry ?? 0) + 1
}

type TaskStateAgentExecution = NonNullable<NonNullable<NonNullable<RequestLifecycleContext['state']['agent']>['execution']>>

const computeRetryDelay = (providerDelay: number | undefined, retry: number, timing: RetryTiming): number =>
  providerDelay !== undefined && providerDelay > 0 && providerDelay <= retryPolicy.maxDelayMs
    ? providerDelay
    : Math.min(
        Math.min(retryPolicy.baseDelayMs * 2 ** Math.min(retry - 1, 1024), retryPolicy.maxDelayMs) * (1 - retryPolicy.jitter + 2 * retryPolicy.jitter * (timing.random ?? Math.random)()),
        retryPolicy.maxDelayMs,
      )

const buildRetryFact = (
  input: RequestLifecycleContext,
  failure: ModelFailure,
  policy: RetryPolicy,
  policyKey: string,
  previous: NonNullable<NonNullable<TaskStateAgentExecution>['retries']>[number] | undefined,
  retry: number,
  delayMs: number,
): ModelRetry => ({
  retryId: previous?.retryId ?? randomUUID(),
  provider: input.model!.provider,
  policy,
  policyKey,
  retry,
  ...(policy.mode === 'normal' ? { maxRetries: retryPolicy.maxRetries } : {}),
  delayMs,
  failure,
})

const waitAndPublishRetry = async (
  input: RequestLifecycleContext,
  append: (event: Omit<LifecycleEvent, 'namespace' | 'id' | 'sessionId' | 'turnId'>) => Promise<void>,
  boundary: () => Promise<void>,
  fact: ModelRetry,
  delayMs: number,
  timing: RetryTiming,
): Promise<Recovery> => {
  await boundary()
  await append({
    type: 'llm/retry',
    ...(input.stepId !== undefined ? { stepId: input.stepId } : {}),
    ...(input.attemptId !== undefined ? { attemptId: input.attemptId } : {}),
    retry: fact,
  })
  if (input.signal.aborted) return
  try {
    if (timing.wait) await timing.wait(delayMs, input.signal)
    else await setTimeout(delayMs, undefined, { signal: input.signal })
  } catch (error: unknown) {
    if (input.signal.aborted) return
    throw error
  }
  if (input.signal.aborted) return
  await boundary()
  await append({
    type: 'llm/retry-started',
    ...(input.stepId !== undefined ? { stepId: input.stepId } : {}),
    ...(input.attemptId !== undefined ? { attemptId: input.attemptId } : {}),
    retry: fact,
  })
  if (!input.signal.aborted) return 'retry'
}
