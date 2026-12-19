import { type TaskInput, type TaskReceipt } from '@workspace/shared/tasks'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTaskSubmission, submissionFeedback } from '../src/workbench/execution/task-submission.ts'

test('uncertain submissions retry the original command without acknowledging changed input', async (): Promise<void> => {
  const first = {
    scopeId: 'scope',
    generation: 'generation',
    command: {
      command_id: 'first',
      task_id: 'task',
      task_version: 1,
      expected_revision: 1,
      expected_state: 'paused',
      expires_at: 1000,
      action: { kind: 'submit_turn', text: 'Summarize', mode: 'queue', project_version: 1, confirm: 'inherit_authority' },
    },
  } satisfies TaskInput<'sendTaskCommand'>
  const sent: TaskInput<'sendTaskCommand'>[] = []
  const submit = createTaskSubmission(async (request): Promise<TaskReceipt> => {
    sent.push(structuredClone(request))
    if (sent.length === 1) throw new Error('Acknowledgement lost')
    return {
      command: request.command,
      result: { command_id: request.command.command_id, status: 'applied', reason: null, applied_at: 100, revision: 2, phase: 'running' },
    }
  })
  await assert.rejects(submit(first))
  const receipt = await submit({ ...first, command: { ...first.command, command_id: 'retry', expected_revision: 8 } })
  assert.deepEqual(sent[1], first)
  assert.equal(submissionFeedback(first.command.action, receipt).acknowledgeInput, true)
  assert.equal(submissionFeedback({ ...first.command.action, text: 'Unsaved changes' }, receipt).acknowledgeInput, false)
  assert.equal((await submit({ ...first, command: { ...first.command, command_id: 'next' } })).command.command_id, 'next')
})
