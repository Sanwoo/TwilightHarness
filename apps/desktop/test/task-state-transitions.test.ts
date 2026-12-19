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

test('pauseTaskState preserves unknown-effect review, human waits, waiting children and precedence', (): void => {
  const normal = baseTask({ children: [{ id: 'child', phase: 'running', work: {} } as never] })
  assert.equal(pauseTaskState(normal).phase, 'paused')
  assert.equal((pauseTaskState(normal).children[0] as { phase: string }).phase, 'paused')
  assert.equal(pauseTaskState(baseTask({ tools: [{ name: 'grep', args: {}, result: null } as never] })).phase, 'requires_review')
  assert.equal(pauseTaskState(baseTask({ agent: { status: 'waiting_human', browser: { status: 'waiting_human' } } as never })).phase, 'waiting')
  assert.equal(pauseTaskState(baseTask({ children: [{ id: 'child', phase: 'waiting', work: { browser: { status: 'waiting_human' } } } as never] })).phase, 'waiting')
  assert.equal(pauseTaskState(baseTask({ children: [{ id: 'child', phase: 'waiting', work: {} } as never] })).phase, 'paused')
  assert.equal(
    pauseTaskState(baseTask({ agent: { status: 'waiting_human', browser: { status: 'waiting_human' } } as never, tools: [{ name: 'grep', args: {}, result: null } as never] })).phase,
    'requires_review',
  )
  assert.equal(pauseTaskState(baseTask({ agent: undefined as never })).phase, 'paused')
  assert.equal(pauseTaskState(baseTask({ children: [{ id: 'child', phase: 'waiting' } as never, { id: 'other', phase: 'waiting', work: undefined } as never] })).phase, 'paused')
  assert.equal(pauseTaskState(baseTask({ agent: { browser: undefined } as never })).phase, 'paused')
})

test('step transitions ignore newer task attempts and respect terminal, human-wait and unknown-effect phases', (): void => {
  const expected = { version: 1, attempt: 1 }
  const task = baseTask({ phase: 'running' })
  assert.equal(stepFailurePauseState(task, expected).phase, 'paused')
  assert.equal(stepFailurePauseState(baseTask({ version: 2, phase: 'running' }), expected).phase, 'running')
  assert.equal(stepFailurePauseState(baseTask({ attempt: 2, phase: 'running' }), expected).phase, 'running')
  assert.equal(stepFailurePauseState(baseTask({ tools: [{ name: 'grep', args: {}, result: null } as never] }), expected).phase, 'paused')
  assert.equal(stepInterruptionState(baseTask({ phase: 'completed' }), expected).phase, 'completed')
  assert.equal(stepInterruptionState(baseTask({ phase: 'requires_review' }), expected).phase, 'requires_review')
  assert.equal(stepInterruptionState(baseTask({ phase: 'paused' }), expected).phase, 'paused')
  assert.equal(stepInterruptionState(baseTask({ children: [{ id: 'child', phase: 'waiting' } as never, { id: 'other', phase: 'waiting', work: undefined } as never] }), expected).phase, 'paused')
  assert.equal(stepInterruptionState(baseTask({ agent: { browser: undefined } as never }), expected).phase, 'paused')
  assert.equal(stepInterruptionState(baseTask({ tools: [{ name: 'grep', args: {}, result: null } as never] }), expected).phase, 'requires_review')
  assert.equal(stepInterruptionState(baseTask({ agent: { status: 'waiting_human', browser: { status: 'waiting_human' } } as never }), expected).phase, 'waiting')
  assert.equal(stepInterruptionState(baseTask({ children: [{ id: 'child', phase: 'waiting', work: { browser: { status: 'waiting_human' } } } as never] }), expected).phase, 'waiting')
  assert.equal(stepInterruptionState(baseTask({ phase: 'completed', agent: { status: 'waiting_human', browser: { status: 'waiting_human' } } as never }), expected).phase, 'completed')
  assert.equal(stepInterruptionState(baseTask({ version: 3, phase: 'running' }), expected).phase, 'running')
  assert.equal(stepInterruptionState(baseTask({ attempt: 2, phase: 'running' }), expected).phase, 'running')
  assert.deepEqual(stepFailurePauseState(baseTask({ attempt: 2, phase: 'running' }), expected), baseTask({ attempt: 2, phase: 'running' }))
  assert.deepEqual(stepInterruptionState(task, expected), baseTask({ phase: 'paused' }))
})

test('maintenanceRejection fails closed for ownership, busy flights, turns, execution and unknown effects', (): void => {
  const task = baseTask()
  const base = { task, connected: true, ownerMatches: true, projectDeleted: false, flightActive: false }
  assert.equal(maintenanceRejection({ ...base, connected: false }), 'maintenance_unavailable')
  assert.equal(maintenanceRejection({ ...base, ownerMatches: false }), 'maintenance_unavailable')
  assert.equal(maintenanceRejection({ ...base, projectDeleted: true }), 'maintenance_unavailable')
  assert.equal(maintenanceRejection({ ...base, task: baseTask({ agent: undefined as never }) }), 'maintenance_unavailable')
  assert.equal(maintenanceRejection({ ...base, flightActive: true }), 'compact_busy')
  assert.equal(maintenanceRejection({ ...base, purpose: 'workspace', task: baseTask({ phase: 'running' }) }), 'compact_busy')
  assert.equal(maintenanceRejection({ ...base, purpose: 'workspace', task: baseTask({ phase: 'completed' }) }), null)
  assert.equal(maintenanceRejection({ ...base, task: baseTask({ phase: 'paused' }) }), 'compact_busy')
  const clean = baseTask({ phase: 'completed', agent: { browser: { status: 'idle' }, execution: { outcome: 'ok' } } as never })
  const cleanBase = { ...base, task: clean }
  const executing = baseTask({ phase: 'completed', agent: { browser: { status: 'idle' }, execution: { outcome: undefined } } as never })
  assert.equal(maintenanceRejection({ ...cleanBase, task: executing }), 'compact_busy')
  assert.equal(maintenanceRejection({ ...cleanBase, task: baseTask({ phase: 'completed', control: { in_flight: true } as never }) }), 'compact_busy')
  assert.equal(maintenanceRejection({ ...cleanBase, conversation: { latestTaskId: 'other', turns: [] } }), 'compact_busy')
  assert.equal(maintenanceRejection({ ...cleanBase, conversation: { latestTaskId: 'task', turns: [] } }), null)
  for (const status of ['waiting', 'claimed', 'processing']) {
    assert.equal(maintenanceRejection({ ...cleanBase, conversation: { latestTaskId: 'task', turns: [{ status }] } }), 'compact_busy')
  }
  for (const status of ['completed', 'failed', 'cancelled']) {
    assert.equal(maintenanceRejection({ ...cleanBase, conversation: { latestTaskId: 'task', turns: [{ status }] } }), null)
  }
  assert.equal(maintenanceRejection({ ...cleanBase, task: baseTask({ phase: 'completed', tools: [{ name: 'grep', args: {}, result: null } as never] }) }), 'unknown_effect_requires_review')
  assert.equal(maintenanceRejection({ ...cleanBase, conversation: { latestTaskId: 'task', turns: [{ status: 'completed' }] } }), null)
  assert.equal(maintenanceRejection({ ...base, purpose: 'workspace', task: baseTask({ phase: 'completed' }) }), null)
  assert.equal(
    maintenanceRejection({ ...cleanBase, task: baseTask({ phase: 'completed', children: [{ id: 'child', phase: 'waiting', work: { browser: { status: 'waiting_human' } } } as never] }) }),
    null,
  )
})
