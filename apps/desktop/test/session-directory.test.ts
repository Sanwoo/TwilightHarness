import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sessionDirectory, type SessionDirectoryResources } from '../src/sessions/session-manager.ts'
import { fixture } from './fixtures/pi.ts'

test('session directory derives attention from task and agent state without reading full tasks', async (): Promise<void> => {
  const f = await fixture()
  const task = f.current()
  const summary = {
    taskId: task.taskId,
    projectId: task.projectId,
    version: task.version,
    revision: task.revision,
    sequence: task.sequence,
    phase: task.phase,
    owner: task.owner_device_id!,
    attempt: task.attempt,
    agentStatus: 'idle',
    failure: false,
  }
  await f.resources.conversations.editCatalog((catalog) => ({
    ...catalog,
    entries: [
      {
        id: task.conversation!.id,
        projectId: task.projectId,
        rootTaskId: task.taskId,
        title: 'Session',
        titleSource: 'manual',
        pinned: false,
        archived: false,
        order: 0,
        updatedAt: 0,
        observed: '',
        seen: '',
      },
    ],
  }))
  const resources: SessionDirectoryResources = {
    ...f.resources,
    taskSummaries: () => [summary],
    findTask: () => {
      throw new Error('Directory must use summary metadata')
    },
  }
  for (const [phase, agentStatus, failure, expected] of [
    ['running', 'idle', false, true],
    ['waiting', 'idle', false, true],
    ['paused', 'waiting_human', false, true],
    ['paused', 'waiting_children', false, true],
    ['paused', 'idle', false, false],
    ['requires_review', 'idle', true, false],
    ['completed', 'idle', false, false],
  ] as const) {
    Object.assign(summary, { phase, agentStatus, failure })
    const entry = (await sessionDirectory(resources)).entries[0]!
    assert.equal(entry.needsAttention, expected, `${phase}/${agentStatus}`)
    assert.equal(entry.unread, phase === 'completed')
    assert.ok(entry.status.length > 0)
  }
})
