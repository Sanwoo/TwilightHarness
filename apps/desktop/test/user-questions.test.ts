import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseDto } from '@workspace/shared/common'
import { UserQuestionStateSchema } from '@workspace/shared/tasks'
import { userQuestions } from '../src/execution/control/user-questions.ts'
import { createPiFixture } from './fixtures/pi.ts'

test('foreground user questions open a wait, pause the task and continue after the answer commits', async (): Promise<void> => {
  const f = await createPiFixture()
  const service = userQuestions(f.resources)
  const questions = [{ id: 'q1', question: 'Choose' }]
  await assert.rejects(service.ask({ task: f.current(), callId: 'child', signal: f.abort.signal, questions, childId: 'child-1' }), /Human interaction is unavailable/)
  await assert.rejects(service.ask({ task: f.current(), callId: 'empty', signal: f.abort.signal, questions: [] }), /Question IDs must be distinct/)
  const pending = service.ask({ task: f.current(), callId: 'call-1', signal: f.abort.signal, questions })
  for (let attempt = 0; attempt < 200 && f.current().phase !== 'waiting'; attempt++) await new Promise((resolve) => setTimeout(resolve, 1))
  const waiting = f.current()
  assert.equal(waiting.phase, 'waiting')
  const question = f.resources.conversations.find(waiting.taskId)?.questions?.[0]
  assert.equal(question?.status, 'open')
  assert.equal(waiting.control?.question_id, question?.questionId)
  assert.throws(() => parseDto(UserQuestionStateSchema, { ...question!, mode: 'timed', deadline: Date.now(), timedOutAt: Date.now() }))
  const command = {
    command_id: 'answer-1',
    task_id: waiting.taskId,
    task_version: waiting.version,
    expected_revision: waiting.revision,
    expected_state: waiting.phase,
    expires_at: Date.now() + 60_000,
    action: {
      kind: 'submit_form' as const,
      task: waiting.taskId,
      version: waiting.version,
      form: question!.questionId,
      sessionId: question!.sessionId,
      values: { answers: [{ id: 'q1', selected: [] }] },
    },
  }
  const receipt = await service.answer(waiting, command, () => null)
  assert.equal(receipt.result.status, 'applied')
  assert.deepEqual(await pending, { answers: [{ id: 'q1', selected: [] }] })
  assert.equal(f.current().phase, 'running')
  assert.equal(f.current().control?.question_id, null)
})
