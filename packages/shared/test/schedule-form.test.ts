import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createAfterScheduleRecord,
  createAtScheduleRecord,
  createCronScheduleRecord,
  createDailyScheduleRecord,
  createEveryScheduleRecord,
  createWeeklyScheduleRecord,
  formatScheduleLocalDateTime,
  parseAtInput,
  resolveScheduleTiming,
  sameScheduleTiming,
  type ScheduleTiming,
} from '@workspace/shared/schedules'

test('all six rules resolve their first occurrence against the supplied clock', (): void => {
  const now = Date.parse('2026-01-01T00:00:00Z')
  const cases: [ScheduleTiming, string][] = [
    [{ kind: 'after', after_seconds: 10 }, '2026-01-01T00:00:10.000Z'],
    [{ kind: 'at', at: { date: '2026-11-01', time: '01:30:00', time_zone: 'America/New_York' } }, '2026-11-01T05:30:00.000Z'],
    [{ kind: 'every', every_seconds: 600 }, '2026-01-01T00:10:00.000Z'],
    [{ kind: 'daily', daily: { time: '09:00:00', time_zone: 'Asia/Shanghai' } }, '2026-01-01T01:00:00.000Z'],
    [{ kind: 'weekly', weekly: { time: '09:00:00', time_zone: 'UTC', weekdays: [1] } }, '2026-01-05T09:00:00.000Z'],
    [{ kind: 'cron', cron: { expression: '15 10 * * *', time_zone: 'UTC' } }, '2026-01-01T10:15:00.000Z'],
  ]
  for (const [timing, expected] of cases) {
    const result = resolveScheduleTiming({ timing }, now)
    assert.equal(result.retained, false)
    assert.equal(result.timing.kind, timing.kind)
    assert.equal(result.timing.scheduledAt, expected)
  }
})

test('schedule forms preserve their instant in Shanghai, UTC and across calendar dates', (): void => {
  const instant = '2026-11-17T20:35:12.123Z'
  assert.equal(formatScheduleLocalDateTime(instant, 'Asia/Shanghai'), '2026-11-18T04:35:12.123')
  assert.equal(formatScheduleLocalDateTime(instant, 'UTC'), '2026-11-17T20:35:12.123')
  for (const zone of ['Asia/Shanghai', 'UTC', 'America/Los_Angeles']) {
    const [date, time] = formatScheduleLocalDateTime(instant, zone).split('T')
    assert.equal(parseAtInput({ date: date!, time: time!, time_zone: zone }), Date.parse(instant))
  }
})

test('local schedule input retains DST gap rejection and earlier-overlap resolution', (): void => {
  assert.throws(() => parseAtInput({ date: '2026-03-08', time: '02:30:00', time_zone: 'America/New_York' }))
  assert.equal(parseAtInput({ date: '2026-11-01', time: '01:30:00', time_zone: 'America/New_York' }), Date.parse('2026-11-01T05:30:00Z'))
})

test('equivalent schedule rules retain their occurrence across normalized time, zones, weekdays and cron', (): void => {
  const now = Date.parse('2026-01-01T00:00:00Z')
  const after = createAfterScheduleRecord('after', 'prompt', 60, now, 'title')
  assert.equal(sameScheduleTiming(after, { kind: 'at', at: '2026-01-01T08:01:00+08:00' }), true)
  const at = createAtScheduleRecord('at', 'prompt', '2026-01-02T09:00:00Z', now, 'title')
  assert.equal(sameScheduleTiming(at, { kind: 'at', at: { date: '2026-01-02', time: '17:00:00', time_zone: 'Asia/Shanghai' } }), true)
  const every = createEveryScheduleRecord('every', 'prompt', 600, now, 'title')
  assert.equal(sameScheduleTiming(every, { kind: 'every', every_seconds: 600 }), true)
  assert.equal(sameScheduleTiming(every, { kind: 'every', every_seconds: 601 }), false)
  const daily = createDailyScheduleRecord('daily', 'prompt', { time: '09:00:00', time_zone: 'US/Eastern' }, now, 'title')
  assert.equal(sameScheduleTiming(daily, { kind: 'daily', daily: { time: '09:00:00.000', time_zone: 'America/New_York' } }), true)
  assert.equal(sameScheduleTiming(daily, { kind: 'daily', daily: { time: '10:00:00', time_zone: 'America/New_York' } }), false)
  const weekly = createWeeklyScheduleRecord('weekly', 'prompt', { time: '09:00:00', time_zone: 'UTC', weekdays: [1, 3] }, now, 'title')
  assert.equal(sameScheduleTiming(weekly, { kind: 'weekly', weekly: { time: '09:00:00.000', time_zone: 'Etc/UTC', weekdays: [3, 1] } }), true)
  const cron = createCronScheduleRecord('cron', 'prompt', { expression: '0 9 * * 1-5', time_zone: 'UTC' }, now, 'title')
  assert.equal(sameScheduleTiming(cron, { kind: 'cron', cron: { expression: '0  9 * * 1-5', time_zone: 'Etc/UTC' } }), true)
  assert.equal(sameScheduleTiming(cron, { kind: 'every', every_seconds: 60 }), false)
  assert.throws(() => sameScheduleTiming(at, { kind: 'at', at: { date: '2026-03-08', time: '02:30:00', time_zone: 'America/New_York' } }))
})
