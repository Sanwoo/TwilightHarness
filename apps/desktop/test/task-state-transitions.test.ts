import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TaskState } from '@workspace/shared/tasks'
import { maintenanceRejection, pauseTaskState, stepFailurePauseState, stepInterruptionState } from '../src/execution/control/task-state-transitions.ts'

const baseTask = (patch: Partial<TaskState> = {}): TaskState =>
  ({
    taskId: 'task',
    projectId: 'project',
    owner_device_id: 'device',
    version: 1,
    attempt: 1,
    phase: 'running',
    children: [],
    tools: [],
    messages: [],
    control: { in_flight: false },
    agent: { browser: { status: 'idle' }, execution: undefined },
    ...patch,
  }) as TaskState

test('pauseTaskState preserves unknown-effect review and human waits', (): void => {
  const normal = baseTask({ children: [{ id: 'child', phase: 'running', work: {} } as never] })
  assert.equal(pauseTaskState(normal).phase, 'paused')
  assert.equal((pauseTaskState(normal).children[0] as { phase: string }).phase, 'paused')
  assert.equal(pauseTaskState(baseTask({ tools: [{ name: 'grep', args: {}, result: null } as never] })).phase, 'requires_review')
  assert.equal(pauseTaskState(baseTask({ agent: { status: 'waiting_human', browser: { status: 'waiting_human' } } as never })).phase, 'waiting')
})

test('step transitions ignore newer task attempts and respect terminal or human-wait phases', (): void => {
  const expected = { version: 1, attempt: 1 }
  const task = baseTask({ phase: 'running' })
  assert.equal(stepFailurePauseState(task, expected).phase, 'paused')
  assert.equal(stepFailurePauseState(baseTask({ version: 2, phase: 'running' }), expected).phase, 'running')
  assert.equal(stepInterruptionState(baseTask({ phase: 'completed' }), expected).phase, 'completed')
  assert.equal(stepInterruptionState(baseTask({ tools: [{ name: 'grep', args: {}, result: null } as never] }), expected).phase, 'requires_review')
  assert.equal(stepInterruptionState(baseTask({ agent: { status: 'waiting_human', browser: { status: 'waiting_human' } } as never }), expected).phase, 'waiting')
  assert.equal(stepInterruptionState(baseTask({ version: 3, phase: 'running' }), expected).phase, 'running')
})

test('maintenanceRejection fails closed for ownership, busy flights and active turns', (): void => {
  const task = baseTask()
  const base = { task, connected: true, ownerMatches: true, projectDeleted: false, flightActive: false }
  assert.equal(maintenanceRejection({ ...base, connected: false }), 'maintenance_unavailable')
  assert.equal(maintenanceRejection({ ...base, ownerMatches: false }), 'maintenance_unavailable')
  assert.equal(maintenanceRejection({ ...base, flightActive: true }), 'compact_busy')
  assert.equal(maintenanceRejection({ ...base, purpose: 'workspace', task: baseTask({ phase: 'running' }) }), 'compact_busy')
  assert.equal(maintenanceRejection({ ...base, conversation: { latestTaskId: 'task', turns: [{ status: 'claimed' }] } }), 'compact_busy')
  assert.equal(maintenanceRejection({ ...base, task: baseTask({ phase: 'completed', tools: [{ name: 'grep', args: {}, result: null } as never] }) }), 'unknown_effect_requires_review')
  assert.equal(maintenanceRejection({ ...base, task: baseTask({ phase: 'completed' }), conversation: { latestTaskId: 'task', turns: [{ status: 'completed' }] } }), null)
})
