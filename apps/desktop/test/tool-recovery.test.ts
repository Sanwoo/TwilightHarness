import type { PiOperation, PiReply } from '../src/execution/runtime/runtime-protocol.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fixture } from './fixtures/pi.ts'
import { createPiBroker } from '../src/execution/agent/pi-broker.ts'
import { createPiRuntimeHost } from '../src/execution/runtime/pi-agent-runtime.ts'
import { createFakeModel } from '../src/execution/model/pi-model.ts'

test('unknown tool effects require review without replaying the operation', async (): Promise<void> => {
  const f = await fixture()
  const broker = createPiBroker({ resources: f.resources, task: f.current(), admit: async (): Promise<void> => {}, signal: f.abort.signal })
  await assert.rejects(
    createPiRuntimeHost({
      mode: 'fake',
      signal: f.abort.signal,
      partial: (): void => {},
      stream: createFakeModel([{ calls: [{ name: 'ask_user_question', args: { questions: [{ id: 'output', question: 'Which output?' }] } }] }]),
      request: async (operation: PiOperation): Promise<PiReply> => {
        const result = await broker.handle(operation)
        if (operation.kind === 'intent') throw new Error('Lost ACK')
        return result
      },
    }).run(),
    /acknowledgement/,
  )
  const restored = createPiBroker({ resources: f.resources, task: f.current(), admit: async (): Promise<void> => {}, signal: f.abort.signal })
  await assert.rejects(restored.prepare(), /Unknown tool effect/)
  assert.equal(f.current().phase, 'requires_review')
  assert.equal(f.current().control!.question_id, null)
  assert.equal(f.current().tools[0]!.recovery!.code, 'TOOL_OUTCOME_UNKNOWN')
  assert.ok(f.current().tools[0]!.result)
  assert.equal(f.current().tools[0]!.executionStartedAt, undefined)
  assert.equal(f.current().agent!.execution!.outcome, 'interrupted')
})
