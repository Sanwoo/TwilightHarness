import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { parseDto } from '@workspace/shared/common'
import { ScheduleStateSchema } from '@workspace/shared/schedules'
import { createScheduleService } from '../src/automation/schedules/schedule-service.ts'
import { scheduleClock } from '../src/automation/schedules/schedule-runtime.ts'
import { openDurableStore } from '../src/storage/durable-store.ts'

test('editing an equivalent rule preserves its persisted occurrence and still enforces version conflicts', async (): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-schedule-editing-'))
  const store = await openDurableStore({ directory, name: 'schedules', limit: 1000000, initial: { revision: 0, tasks: [] }, validate: (value) => parseDto(ScheduleStateSchema, value) })
  let now = Date.parse('2026-01-01T00:00:00Z')
  const schedules = createScheduleService(store, {
    guard: () => {},
    assertTarget: () => {},
    clock: { ...scheduleClock, now: () => now },
    resolve: async () => {
      throw new Error('These schedules are not due')
    },
  })
  const binding = { projectId: 'project', sessionId: 'session' }
  try {
    const original = await schedules.create(binding, { title: 'Original', prompt: 'Prompt', every_seconds: 600 })
    now += 60000
    const renamed = await schedules.update(binding, { id: original.id, expected: original, title: 'Renamed', change: { kind: 'every', every_seconds: 600 } })
    assert.equal(renamed.scheduledAt, original.scheduledAt)
    assert.equal(store.read().tasks[0]!.record.title, 'Renamed')
    assert.equal(store.read().tasks[0]!.record.scheduledAt, original.scheduledAt)
    await assert.rejects(schedules.update(binding, { id: original.id, expected: original, title: 'Stale title' }), /日程已更新/)
    const changed = await schedules.update(binding, { id: original.id, expected: renamed, change: { kind: 'every', every_seconds: 1200 } })
    assert.equal(changed.scheduledAt, new Date(now + 1200000).toISOString())
    const daily = await schedules.create(binding, { title: 'Daily', prompt: 'Prompt', daily: { time: '09:00:00', time_zone: 'US/Eastern' } })
    now += 60000
    const equivalent = await schedules.update(binding, {
      id: daily.id,
      expected: daily,
      title: 'Daily renamed',
      change: { kind: 'daily', daily: { time: '09:00:00.000', time_zone: 'America/New_York' } },
    })
    assert.equal(equivalent.scheduledAt, daily.scheduledAt)
    const after = await schedules.create(binding, { title: 'Once', prompt: 'Prompt', after_seconds: 120 })
    const edited = await schedules.update(binding, { id: after.id, expected: after, title: 'Renamed once' })
    assert.deepEqual(edited, { ...after, title: 'Renamed once' })
    const revision = store.read().revision
    await schedules.update(binding, { id: after.id, expected: edited, change: { kind: 'at', at: after.scheduledAt } })
    assert.equal(store.read().revision, revision)
    const overlap = await schedules.create(binding, { title: 'Later 01:30', prompt: 'Prompt', at: '2026-11-01T01:30:00-05:00' })
    await schedules.update(binding, { id: overlap.id, expected: overlap, prompt: 'Updated prompt' })
    assert.deepEqual(store.read().tasks.find((row) => row.record.id === overlap.id)?.record, { ...overlap, prompt: 'Updated prompt', scheduledAt: '2026-11-01T06:30:00.000Z' })
  } finally {
    await schedules.dispose()
    await store.close()
    await rm(directory, { recursive: true, force: true })
  }
})
