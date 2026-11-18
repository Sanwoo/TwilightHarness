import { parseDto } from '@workspace/shared/common'
import { TaskCommandSchema, type TaskCommand } from '@workspace/shared/tasks'
import assert from 'node:assert/strict'
import { test } from 'node:test'

const command: TaskCommand = {
  command_id: 'cmd',
  task_id: 'task',
  task_version: 1,
  expected_revision: 1,
  expected_state: 'paused',
  expires_at: 1000,
  action: { kind: 'stop' },
}

test('control DTO rejects arbitrary execution and injected authority', (): void => {
  assert.deepEqual(parseDto(TaskCommandSchema, command), command)
  assert.throws(() => parseDto(TaskCommandSchema, { ...command, action: { kind: 'shell', command: 'x' } }))
  const action = { kind: 'submit_turn', text: 'x', mode: 'queue', project_version: 1, confirm: 'inherit_authority', modelSend: true }
  assert.throws(() => parseDto(TaskCommandSchema, { ...command, action }))
  assert.throws(() => parseDto(TaskCommandSchema, { ...command, owner_device_id: 'B' }))
})
