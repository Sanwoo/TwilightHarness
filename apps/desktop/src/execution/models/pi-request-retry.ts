import { randomUUID } from 'node:crypto'
import { setTimeout } from 'node:timers/promises'
import { boundedModelRetry, retryableModelFailureCodes, type LifecycleEvent, type ModelFailure, type ModelRetry, type RetryPolicy } from '@workspace/shared/tasks'
import type { PiLifecycle, RequestLifecycleContext } from '../agent/pi-lifecycle.ts'

type Recovery = Awaited<ReturnType<PiLifecycle['requestError']>>
export interface RetryTiming {
  random?: () => number
  wait?: (delayMs: number, signal: AbortSignal) => Promise<void>
}
const retryPolicy: RetryPolicy = { mode: 'normal' }
const isRetryableFailure = (failure: ModelFailure): boolean => (retryableModelFailureCodes as readonly ModelFailure['code'][]).includes(failure.code)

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
  if (!isRetryableFailure(input.failure)) return next()
  const policyKey = buildRetryPolicyKey()
  const previous = input.state.agent?.execution?.retries?.find((entry) => entry.provider === input.model!.provider && entry.policyKey === policyKey)
  const retry = nextRetryNumber(previous?.retry ?? 0, input.failure.providerRetryAfterMs)
  if (retry === null) return next()
  const delayMs = computeRetryDelay(input.failure.providerRetryAfterMs, retry, timing)
  const fact = buildRetryFact(input, input.failure, policyKey, previous, retry, delayMs)
  return waitAndPublishRetry(input, append, boundary, fact, delayMs, timing)
}

type RetryRecord = NonNullable<NonNullable<NonNullable<RequestLifecycleContext['state']['agent']>['execution']>['retries']>[number]

const buildRetryPolicyKey = (): string =>
  JSON.stringify(['normal', boundedModelRetry.maxRetries, [...retryableModelFailureCodes].sort(), boundedModelRetry.baseDelayMs, boundedModelRetry.maxDelayMs, boundedModelRetry.jitter])

const nextRetryNumber = (previousRetry: number, providerDelay: number | undefined): number | null => {
  if (previousRetry >= boundedModelRetry.maxRetries) return null
  if (providerDelay !== undefined && providerDelay > boundedModelRetry.maxDelayMs) return null
  return previousRetry + 1
}

const computeRetryDelay = (providerDelay: number | undefined, retry: number, timing: RetryTiming): number =>
  providerDelay !== undefined && providerDelay > 0 && providerDelay <= boundedModelRetry.maxDelayMs
    ? providerDelay
    : Math.min(
        Math.min(boundedModelRetry.baseDelayMs * 2 ** Math.min(retry - 1, 1024), boundedModelRetry.maxDelayMs) *
          (1 - boundedModelRetry.jitter + 2 * boundedModelRetry.jitter * (timing.random ?? Math.random)()),
        boundedModelRetry.maxDelayMs,
      )

const buildRetryFact = (input: RequestLifecycleContext, failure: ModelFailure, policyKey: string, previous: RetryRecord | undefined, retry: number, delayMs: number): ModelRetry => ({
  retryId: previous?.retryId ?? randomUUID(),
  provider: input.model!.provider,
  policy: retryPolicy,
  policyKey,
  retry,
  maxRetries: boundedModelRetry.maxRetries,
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
