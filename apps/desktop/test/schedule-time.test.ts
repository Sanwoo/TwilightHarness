import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createCronScheduleRecord, normalizeScheduleCreate, scheduleSelector } from '@workspace/shared'

test('schedule admission normalizes one rule without changing its external selector', (): void => {
  for (const selector of [
    { after_seconds: 3 },
    { at: '2027-01-01T00:00:00Z' },
    { every_seconds: 60 },
    { daily: { time: '09:00:00', time_zone: 'UTC' } },
    { weekly: { time: '09:00:00', time_zone: 'UTC', weekdays: [1] } },
    { cron: { expression: '0 9 * * *', time_zone: 'UTC' } },
  ]) {
    const value = normalizeScheduleCreate({ title: 'test', prompt: 'test', ...selector })
    assert.deepEqual(scheduleSelector(value.timing), selector)
  }
  assert.throws(() => normalizeScheduleCreate({ title: 'test', prompt: 'test' }))
  assert.throws(() => normalizeScheduleCreate({ title: 'test', prompt: 'test', after_seconds: 3, every_seconds: 60 }))
})

test('cron retains skipped DST gaps and star-based day matching', (): void => {
  const create = (expression: string, timeZone: string, now: string): string => createCronScheduleRecord('id', ' prompt ', { expression, time_zone: timeZone }, Date.parse(now), 'title').scheduledAt
  assert.equal(create('30 2 * * *', 'America/New_York', '2026-03-08T05:00:00Z'), '2026-03-09T06:30:00.000Z')
  assert.equal(create('0 0 */2 * 1', 'UTC', '2026-11-01T00:00:00Z'), '2026-11-09T00:00:00.000Z')
  assert.equal(create('0 0 29 2 *', 'UTC', '2097-01-01T00:00:00Z'), '2104-02-29T00:00:00.000Z')
  assert.throws(() => createCronScheduleRecord('id', ' ', { expression: 'invalid', time_zone: 'invalid' }, NaN, ''), { code: 'invalid_prompt', message: 'prompt must be non-empty after trimming.' })
})
