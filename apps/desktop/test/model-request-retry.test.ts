import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { LifecycleEvent, ModelFailure, TaskState } from '@workspace/shared/tasks'
import type { ModelRoute } from '@workspace/shared/capabilities'
import type { RequestLifecycleContext } from '../src/execution/agent/pi-lifecycle.ts'
import { recoverModelRequest } from '../src/execution/models/pi-request-retry.ts'

type RetryEvent = Omit<LifecycleEvent, 'namespace' | 'id' | 'sessionId' | 'turnId'>
const model: ModelRoute = {
  provider: 'provider',
  id: 'model',
  name: 'Model',
  contextWindow: 4096,
  maxTokens: 256,
  input: ['text'],
  reasoning: false,
  baseURL: 'https://example.invalid/v1',
  api: 'openai-completions',
}

const createInput = (failure: ModelFailure, retries: unknown[] = []): RequestLifecycleContext & { failure?: ModelFailure } => ({
  sessionId: 'session',
  turnId: 'turn',
  stepId: 'step',
  attemptId: 'attempt',
  model,
  context: [],
  signal: new AbortController().signal,
  state: { agent: { execution: { retries } } } as unknown as TaskState,
  checkpoint: async (): Promise<void> => {},
  failure,
})

const runRetry = async (input: RequestLifecycleContext & { failure?: ModelFailure }) => {
  const events: RetryEvent[] = []
  const waits: number[] = []
  const result = await recoverModelRequest(
    input,
    async () => 'fail',
    async (event) => {
      events.push(event)
    },
    async () => {},
    {
      random: () => 0,
      wait: async (delayMs) => {
        waits.push(delayMs)
      },
    },
  )
  return { result, events, waits }
}

test('bounded retry emits normal policy facts and stops after five attempts', async (): Promise<void> => {
  const first = await runRetry(createInput({ code: 'RATE_LIMIT', message: 'slow down' }))
  assert.equal(first.result, 'retry')
  assert.deepEqual(
    first.events.map((event) => event.type),
    ['llm/retry', 'llm/retry-started'],
  )
  const retry = first.events[0] as { retry: { policy: unknown; maxRetries?: number; retry: number; provider: string; policyKey: string } }
  assert.deepEqual(retry.retry.policy, { mode: 'normal' })
  assert.equal(retry.retry.maxRetries, 5)
  assert.equal(retry.retry.retry, 1)
  assert.equal(first.waits[0], 450)
  const exhausted = await runRetry(createInput({ code: 'SERVER', message: 'again' }, [{ ...retry.retry, status: 'settled', retry: 5 }]))
  assert.equal(exhausted.result, 'fail')
  assert.equal(exhausted.events.length, 0, 'the bounded retry limit must fall through without another fact')
})

test('bounded normal policy never retries authority failures, request errors or overlong delays', async (): Promise<void> => {
  for (const failure of [
    { code: 'AUTH' as const, message: 'denied', status: 401 },
    { code: 'INVALID_REQUEST' as const, message: 'bad request', status: 400 },
    { code: 'CONTEXT_OVERFLOW' as const, message: 'too large' },
  ]) {
    const result = await runRetry(createInput(failure))
    assert.equal(result.result, 'fail', failure.code)
    assert.equal(result.events.length, 0, failure.code)
    assert.equal(result.waits.length, 0, failure.code)
  }
  const delayed = await runRetry(createInput({ code: 'RATE_LIMIT', message: 'later', providerRetryAfterMs: 10_001 }))
  assert.equal(delayed.result, 'fail')
  assert.equal(delayed.events.length, 0)
})
