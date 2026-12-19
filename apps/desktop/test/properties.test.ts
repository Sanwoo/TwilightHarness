import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as fc from 'fast-check'
import { posix } from 'node:path'
import type { TaskState } from '@workspace/shared/tasks'
import { containsPath } from '../src/storage/path-containment.ts'
import { pauseTaskState, stepFailurePauseState, stepInterruptionState } from '../src/execution/control/task-state-transitions.ts'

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

test('property: lexical path containment accepts safe descendants and rejects escape or absolute candidates', () => {
  const segment = fc.stringMatching(/^[a-z0-9_-]{1,12}$/)
  fc.assert(
    fc.property(fc.array(segment, { minLength: 0, maxLength: 5 }), (segments) => {
      const root = '/authorized/root'
      const candidate = segments.length ? posix.join(root, ...segments) : root
      assert.equal(containsPath(root, candidate), true)
      assert.equal(containsPath(root, `${root}/../outside`), false)
      assert.equal(containsPath(root, '/authorized/sibling'), false)
      assert.equal(containsPath(root, '/authorized/other'), false)
    }),
    { numRuns: 150 },
  )
})

test('property: stale task versions are ignored and matched running attempts transition safely', () => {
  const identity = fc.record({ version: fc.integer({ min: 1, max: 5 }), attempt: fc.integer({ min: 1, max: 5 }) })
  fc.assert(
    fc.property(identity, identity, ({ version, attempt }, expected) => {
      const task = baseTask({ version, attempt, phase: 'running' })
      const matches = version === expected.version && attempt === expected.attempt
      const paused = stepFailurePauseState(task, expected)
      if (matches) assert.equal(paused.phase, 'paused')
      else assert.equal(paused, task)
      const interrupted = stepInterruptionState(task, expected)
      assert.equal(interrupted.phase, matches ? 'paused' : 'running')
    }),
    { numRuns: 120 },
  )
})

test('property: pausing a simple active task is idempotent', () => {
  const phase = fc.constantFrom('running', 'paused', 'waiting')
  fc.assert(
    fc.property(phase, fc.integer({ min: 1, max: 10 }), (current, version) => {
      const task = baseTask({ phase: current, version })
      const once = pauseTaskState(task)
      const twice = pauseTaskState(once)
      assert.deepEqual(twice, once)
      assert.equal(once.phase, 'paused')
    }),
    { numRuns: 120 },
  )
})
