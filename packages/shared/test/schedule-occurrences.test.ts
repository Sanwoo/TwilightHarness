import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  ScheduleLogError,
  isRecurringScheduleRecord,
  resolveCronOccurrence,
  resolveDailyOccurrence,
  resolveEveryOccurrence,
  resolveRecurringOccurrence,
  resolveWeeklyOccurrence,
  type CronScheduleRecord,
  type DailyScheduleRecord,
  type EveryScheduleRecord,
  type WeeklyScheduleRecord,
} from '@workspace/shared/schedules'

const recordError =
  (pattern: RegExp) =>
  (error: unknown): boolean => {
    assert.ok(error instanceof ScheduleLogError)
    assert.match(error.message, pattern)
    return true
  }

const base = { id: 'sched', title: 'Title', prompt: 'Prompt' }

test('every occurrences floor to the interval grid and reject times before the saved target', (): void => {
  const record: EveryScheduleRecord = { ...base, kind: 'every', everySeconds: 60, scheduledAt: '2026-01-01T00:00:00.000Z' }
  assert.deepEqual(resolveEveryOccurrence(record, Date.parse('2026-01-01T00:02:35.500Z')), {
    occurrenceAt: '2026-01-01T00:02:00.000Z',
    nextScheduledAt: '2026-01-01T00:03:00.000Z',
  })
  assert.deepEqual(resolveEveryOccurrence(record, Date.parse(record.scheduledAt)), {
    occurrenceAt: '2026-01-01T00:00:00.000Z',
    nextScheduledAt: '2026-01-01T00:01:00.000Z',
  })
  assert.throws(() => resolveEveryOccurrence(record, Date.parse('2025-12-31T23:59:00Z')), recordError(/cannot precede the active scheduledAt/))
})

test('daily occurrences resolve the latest due calendar occurrence and the next future one', (): void => {
  const record: DailyScheduleRecord = { ...base, kind: 'daily', time: '09:00:00.000', timeZone: 'UTC', scheduledAt: '2026-01-01T09:00:00.000Z' }
  assert.deepEqual(resolveDailyOccurrence(record, Date.parse('2026-01-03T10:30:00Z')), {
    occurrenceAt: '2026-01-03T09:00:00.000Z',
    nextScheduledAt: '2026-01-04T09:00:00.000Z',
  })
  assert.deepEqual(resolveDailyOccurrence(record, Date.parse('2026-01-03T08:00:00Z')), {
    occurrenceAt: '2026-01-02T09:00:00.000Z',
    nextScheduledAt: '2026-01-03T09:00:00.000Z',
  })
  assert.throws(() => resolveDailyOccurrence(record, Date.parse('2025-12-31T09:00:00Z')), recordError(/cannot precede the active scheduledAt/))
})

test('weekly occurrences honor the selected weekday set and find the next matching day', (): void => {
  const record: WeeklyScheduleRecord = {
    ...base,
    kind: 'weekly',
    time: '09:00:00.000',
    timeZone: 'UTC',
    weekdays: [1, 3],
    scheduledAt: '2026-01-05T09:00:00.000Z',
  }
  assert.deepEqual(resolveWeeklyOccurrence(record, Date.parse('2026-01-08T10:00:00Z')), {
    occurrenceAt: '2026-01-07T09:00:00.000Z',
    nextScheduledAt: '2026-01-12T09:00:00.000Z',
  })
})

test('cron occurrences use day-of-month/day-of-week OR matching and find the next target', (): void => {
  const record: CronScheduleRecord = {
    ...base,
    kind: 'cron',
    expression: '0 9 15 * 1',
    timeZone: 'UTC',
    scheduledAt: '2026-01-01T09:00:00.000Z',
  }
  assert.deepEqual(resolveCronOccurrence(record, Date.parse('2026-01-12T12:00:00Z')), {
    occurrenceAt: '2026-01-12T09:00:00.000Z',
    nextScheduledAt: '2026-01-15T09:00:00.000Z',
  })
  const daily = { ...record, expression: '15 10 * * *' }
  assert.deepEqual(resolveCronOccurrence(daily, Date.parse('2026-01-01T10:15:00Z')), {
    occurrenceAt: '2026-01-01T10:15:00.000Z',
    nextScheduledAt: '2026-01-02T10:15:00.000Z',
  })
})

test('recurring dispatch selects the matching resolver and distinguishes one-shot records', (): void => {
  const every: EveryScheduleRecord = { ...base, kind: 'every', everySeconds: 60, scheduledAt: '2026-01-01T00:00:00.000Z' }
  const daily: DailyScheduleRecord = { ...base, kind: 'daily', time: '09:00:00.000', timeZone: 'UTC', scheduledAt: '2026-01-01T09:00:00.000Z' }
  const weekly: WeeklyScheduleRecord = { ...base, kind: 'weekly', time: '09:00:00.000', timeZone: 'UTC', weekdays: [1], scheduledAt: '2026-01-05T09:00:00.000Z' }
  const cron: CronScheduleRecord = { ...base, kind: 'cron', expression: '0 9 * * 1-5', timeZone: 'UTC', scheduledAt: '2026-01-01T09:00:00.000Z' }
  for (const record of [every, daily, weekly, cron]) assert.equal(isRecurringScheduleRecord(record), true)
  assert.equal(isRecurringScheduleRecord({ ...base, kind: 'after', afterSeconds: 5, scheduledAt: '2026-01-01T00:00:05.000Z' }), false)
  assert.equal(isRecurringScheduleRecord({ ...base, kind: 'at', scheduledAt: '2026-01-01T00:00:05.000Z' }), false)
  const acceptedAt = Date.parse('2026-01-01T00:02:30Z')
  assert.deepEqual(resolveRecurringOccurrence(every, acceptedAt), resolveEveryOccurrence(every, acceptedAt))
  assert.deepEqual(resolveRecurringOccurrence(cron, Date.parse('2026-01-01T10:30:00Z')), resolveCronOccurrence(cron, Date.parse('2026-01-01T10:30:00Z')))
})
