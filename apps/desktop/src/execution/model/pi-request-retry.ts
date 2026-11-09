import { randomUUID } from 'node:crypto'
import { setTimeout } from 'node:timers/promises'
import type { LifecycleEvent, ModelFailure, ModelRetry } from '@workspace/shared'
import type { PiLifecycle, RequestLifecycleContext } from '../agent/pi-lifecycle.ts'

type Recovery = Awaited<ReturnType<PiLifecycle['requestError']>>
export interface RetryTiming {
  random?: () => number
  wait?: (delayMs: number, signal: AbortSignal) => Promise<void>
}
const retryableCodes: ModelFailure['code'][] = ['EMPTY_RESPONSE', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT']

/** Recover only a failed provider attempt. Main commits both facts before permitting another dispatch. */
export const recoverModelRequest = async (
  input: RequestLifecycleContext & { failure?: ModelFailure },
  next: () => Promise<Recovery>,
  append: (event: Omit<LifecycleEvent, 'namespace' | 'id' | 'sessionId' | 'turnId'>) => Promise<void>,
  boundary: () => Promise<void>,
  timing: RetryTiming = {},
): Promise<Recovery> => {
  if (input.signal.aborted) return
  if (!input.model || !input.stepId || !input.failure) return next()
  const policy = input.model.retryPolicy ?? { mode: 'normal' }
  if (policy.mode === 'always') {
    let decision: Recovery = undefined
    try {
      decision = await next()
    } catch {
      // A specialized recovery failure may fall back; boundary still rejects lost persistence/authority.
      await boundary()
    }
    if (input.signal.aborted) return
    if (decision === 'retry') return decision
  } else if (!retryableCodes.includes(input.failure.code)) return next()

  const policyKey = JSON.stringify(policy.mode === 'always' ? ['always', 500, 10000, 0.1] : ['normal', 5, [...retryableCodes].sort(), 500, 10000, 0.1])
  const previous = input.state.agent?.execution?.retries?.find((entry) => entry.provider === input.model!.provider && entry.policyKey === policyKey)
  if (policy.mode === 'normal' && (previous?.retry ?? 0) >= 5) return next()
  const retry = (previous?.retry ?? 0) + 1
  const providerDelay = input.failure.providerRetryAfterMs
  if (policy.mode === 'normal' && providerDelay !== undefined && providerDelay > 10000) return next()
  const delayMs =
    providerDelay !== undefined && providerDelay > 0 && providerDelay <= 10000
      ? providerDelay
      : Math.min(Math.min(500 * 2 ** Math.min(retry - 1, 1024), 10000) * (0.9 + 0.2 * (timing.random ?? Math.random)()), 10000)
  const fact: ModelRetry = {
    retryId: previous?.retryId ?? randomUUID(),
    provider: input.model.provider,
    policy,
    policyKey,
    retry,
    ...(policy.mode === 'normal' ? { maxRetries: 5 } : {}),
    delayMs,
    failure: input.failure,
  }
  await boundary()
  await append({ type: 'llm/retry', stepId: input.stepId, attemptId: input.attemptId, retry: fact })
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
  await append({ type: 'llm/retry-started', stepId: input.stepId, attemptId: input.attemptId, retry: fact })
  if (!input.signal.aborted) return 'retry'
}
