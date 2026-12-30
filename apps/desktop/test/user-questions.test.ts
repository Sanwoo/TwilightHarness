import assert from 'node:assert/strict'
import { test } from 'node:test'
import { userQuestions } from '../src/execution/control/user-questions.ts'
import { createPiFixture } from './fixtures/pi.ts'

test('explicit timed user questions accept config timeout and settle pending without pausing the task', async (): Promise<void> => {
  const f = await createPiFixture()
  const task = f.current()
  const questions = [{ id: 'q1', question: 'Choose' }]
  const service = userQuestions(f.resources)
  await assert.rejects(service.ask({ task, callId: 'bad-timeout', signal: f.abort.signal, questions, config: { mode: 'timed', timeout: 0 } }), /Timeout must be -1 or a positive integer/)
  const pending = await service.ask({ task, callId: 'timed', signal: f.abort.signal, questions, config: { mode: 'timed', timeout: 1 } })
  assert.equal('pending' in pending && pending.pending, true)
  const timed = f.resources.conversations.find(task.taskId)?.questions?.find((row) => row.callId === 'timed')
  assert.equal(timed?.mode, 'timed')
  assert.equal(timed?.status, 'pending')
  assert.equal(typeof timed?.deadline, 'number')
  assert.equal(typeof timed?.timedOutAt, 'number')
  assert.equal(f.current().phase, 'running')
})
