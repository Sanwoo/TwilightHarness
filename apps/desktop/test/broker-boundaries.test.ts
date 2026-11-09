import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fixture } from './fixtures/pi.ts'
import { createPiBroker } from '../src/execution/agent/pi-broker.ts'
import { createPiRuntimeHost, releasePiAgent } from '../src/execution/runtime/pi-agent-runtime.ts'
import { createFakeModel, piModelRoute } from '../src/execution/model/pi-model.ts'
import type { LifecycleEvent } from '@workspace/shared'
import type { PiReply } from '../src/execution/runtime/runtime-protocol.ts'

test('Broker batches retain durable ACKs after cancellation without repeating tool effects', { timeout: 15000 }, async (): Promise<void> => {
  const f = await fixture()
  const broker = createPiBroker({ resources: f.resources, task: f.current(), admit: async (): Promise<void> => {}, signal: f.abort.signal })
  const replies = new Map<string, PiReply>()
  try {
    await createPiRuntimeHost({
      mode: 'fake',
      signal: f.abort.signal,
      stream: createFakeModel([
        {
          calls: [
            { name: 'read_text', args: { fileId: 'file', offset: 0, length: 10 } },
            { name: 'read_text', args: { fileId: 'file', offset: 10, length: 10 } },
          ],
        },
        { text: 'Finished reading' },
      ]),
      partial: (): void => {},
      request: async (operation) => {
        const result = await broker.handle(operation)
        if (operation.kind === 'tool') replies.set(operation.callId, result)
        return result
      },
    }).run()
    assert.equal(f.current().phase, 'completed')
    assert.equal(f.controls.readCount, 2)
    assert.equal(f.current().tools.length, 2)
    assert.equal(replies.size, 2)
    f.abort.abort()
    for (const [callId, result] of replies) assert.deepEqual(await broker.handle({ kind: 'result', callId }), result)
    assert.equal(f.controls.readCount, 2, 'ACK replay must read the committed result, never execute again')
  } finally {
    await broker.close()
    releasePiAgent(f.current().agent!.sessionId)
  }
})

test('Broker request retry records ordered lifecycle facts and close cancels an owned recovery wait', { timeout: 15000 }, async (): Promise<void> => {
  const f = await fixture()
  const pending = f.resources.writeArtifact({ ...f.resources.scope, projectId: f.current().projectId }, Buffer.from('Pending actor input'))
  await f.resources.updateTask(f.current().taskId, (saved) => ({ ...saved, agent: { ...saved.agent!, pendingInputs: [pending] } }))
  const events: LifecycleEvent[] = []
  const update = f.resources.updateTask
  f.resources.updateTask = async (...args) => {
    const saved = await update(...args)
    const event = saved.agent?.lifecycle
    if (event && event.id !== events.at(-1)?.id) events.push(event)
    return saved
  }
  let waitStarted = (): void => {}
  const waiting = new Promise<void>((resolve) => {
    waitStarted = resolve
  })
  let waitCount = 0
  let waitCancelled = false
  const broker = createPiBroker({
    resources: f.resources,
    task: f.current(),
    admit: async (): Promise<void> => {},
    signal: f.abort.signal,
    retryTiming: {
      random: () => 0.5,
      wait: async (_delay, signal): Promise<void> => {
        if (++waitCount === 1) return
        await new Promise<void>((resolve) => {
          signal.addEventListener(
            'abort',
            (): void => {
              waitCancelled = true
              resolve()
            },
            { once: true },
          )
          waitStarted()
        })
      },
    },
  })
  await broker.handle({ kind: 'load' })
  await broker.handle({ kind: 'step', stepId: 'step', model: piModelRoute })
  const request = async (id: string): Promise<void> => {
    const admitted = await broker.handle({ kind: 'request', requestId: id, attemptId: id, stepId: 'step', model: piModelRoute, context: '[]' })
    assert.equal(admitted.stop, false)
    await broker.handle({ kind: 'dispatch', requestId: id })
    await broker.handle({ kind: 'dispatch', requestId: id })
  }
  await request('attempt-one')
  assert.deepEqual(f.current().agent!.pendingInputs, [], 'only admitted requests consume the input set loaded for this actor')
  const retry = await broker.handle({ kind: 'request-error', requestId: 'attempt-one', text: 'Transient transport failure', failure: { code: 'TRANSPORT', message: 'Offline' } })
  assert.ok('retry' in retry)
  assert.equal(retry.retry, true)
  assert.deepEqual(
    events.filter((event) => event.attemptId === 'attempt-one').map((event) => event.type),
    ['request/prepared', 'request/dispatched', 'attempt/end', 'llm/retry', 'llm/retry-started'],
  )
  await request('attempt-two')
  const recovering = broker.handle({ kind: 'request-error', requestId: 'attempt-two', text: 'Another transport failure', failure: { code: 'TRANSPORT', message: 'Offline' } })
  await waiting
  await broker.close()
  const cancelled = await recovering
  assert.ok('retry' in cancelled)
  assert.equal(cancelled.retry, false)
  assert.equal(waitCancelled, true)
  assert.equal(events.filter((event) => event.attemptId === 'attempt-two' && event.type === 'request/dispatched').length, 1)
  assert.equal(
    events.some((event) => event.attemptId === 'attempt-two' && event.type === 'llm/retry-started'),
    false,
  )
  assert.equal(f.current().reservations?.find((entry) => entry.requestId === 'attempt-two')?.status, 'failed')
})
