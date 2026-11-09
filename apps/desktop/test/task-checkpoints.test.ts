import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openTaskCheckpoints } from '../src/sessions/task-checkpoints.ts'
import { openSessionJournal } from '../src/sessions/session-journal.ts'
import { newLocalProject } from '../src/storage/project-state.ts'

test('task prefix and revision boundaries use exact journal entries and preserve historical revisions', async (): Promise<void> => {
  const directory = mkdtempSync(join(tmpdir(), 'TwilightHarness-checkpoints-'))
  const journal = openSessionJournal(directory)
  let listings = 0
  let lookups = 0
  const checkpoints = await openTaskCheckpoints({
    directory,
    journal: {
      ...journal,
      entries: (prefix) => {
        listings++
        return journal.entries(prefix)
      },
      entry: (key) => {
        lookups++
        return journal.entry(key)
      },
    },
    scope: { scopeId: 'scope', generation: 'generation' },
    identity: { profileId: 'default', deviceId: 'device' },
    project: (id) => newLocalProject('Project', id),
    projectRevision: () => 0,
    guard: () => {},
    publish: () => {},
  })
  try {
    const task = await checkpoints.api.createTask({
      scopeId: 'scope',
      generation: 'generation',
      expectedRevision: 0,
      projectId: 'project',
      control: { project_version: 1, question_id: null, in_flight: false, receipts: [] },
    })
    const first = checkpoints.api.taskBoundary(task.taskId, task.version, task.revision)
    const updated = await checkpoints.api.updateTask(task.taskId, (saved) => ({ ...saved, phase: 'running' }))
    const before = listings
    const reads = lookups
    const latest = checkpoints.api.taskBoundary(updated.taskId, updated.version, updated.revision)
    assert.ok(latest > first)
    assert.deepEqual(checkpoints.api.readTaskPrefix(task.taskId, task.version, first).task, task)
    assert.deepEqual(checkpoints.api.readTaskPrefix(task.taskId, task.version).task, updated)
    assert.equal(listings, before, 'single-record reads must not enumerate the journal directory')
    assert.equal(lookups - reads, 3)
    assert.throws(() => checkpoints.api.taskBoundary(task.taskId, task.version, 1000), /no committed boundary/)
    assert.throws(() => checkpoints.api.readTaskPrefix('missing', 1), /unavailable/)
    assert.throws(() => checkpoints.api.readTaskPrefix(task.taskId, 1, -1), /Invalid fork boundary/)
  } finally {
    await checkpoints.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
