import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  canonicalizeCronExpression,
  formatScheduleLocalDateTime,
  parseAtInput,
  resolveCronOccurrence,
  resolveDailyOccurrence,
  type CronScheduleRecord,
  type DailyScheduleRecord,
} from '@workspace/shared/schedules'
import { addCivilYears, civilFromDays, daysFromCivil } from '../dist/schedules/schedule-zone.js'

const base = { id: 'sched', title: 'Title', prompt: 'Prompt' }

test('Temporal substitution keeps DST gap skipping, overlap earlier resolution and RFC 9557 formatting', (): void => {
  assert.equal(parseAtInput({ date: '2026-11-01', time: '01:30:00', time_zone: 'America/New_York' }), Date.parse('2026-11-01T05:30:00Z'))
  assert.throws(() => parseAtInput({ date: '2026-03-08', time: '02:30:00', time_zone: 'America/New_York' }), /does not exist/)
  assert.equal(formatScheduleLocalDateTime('2026-11-17T20:35:12Z', '2026-01-01T00:00+08:00'), '2026-11-18T04:35:12.000')
  const daily: DailyScheduleRecord = { ...base, kind: 'daily', time: '02:30:00.000', timeZone: 'America/New_York', scheduledAt: '2026-03-07T07:30:00.000Z' }
  assert.deepEqual(resolveDailyOccurrence(daily, Date.parse('2026-03-08T12:00:00Z')), {
    occurrenceAt: '2026-03-07T07:30:00.000Z',
    nextScheduledAt: '2026-03-09T06:30:00.000Z',
  })
})

test('cron substitution keeps OR day matching, canonical forms and DST gaps skipped', (): void => {
  assert.equal(canonicalizeCronExpression('0 0 1,15 * 1-5/2'), '0 0 1-15/14 * 1-5/2')
  assert.equal(canonicalizeCronExpression('*/15 * * * 7'), '*/15 * * * 0')
  const cron: CronScheduleRecord = { ...base, kind: 'cron', expression: '30 2 * * *', timeZone: 'America/New_York', scheduledAt: '2026-03-07T07:30:00.000Z' }
  assert.deepEqual(resolveCronOccurrence(cron, Date.parse('2026-03-08T07:00:00Z')), {
    occurrenceAt: '2026-03-07T07:30:00.000Z',
    nextScheduledAt: '2026-03-09T06:30:00.000Z',
  })
  const orRecord: CronScheduleRecord = { ...base, kind: 'cron', expression: '0 9 15 * 1', timeZone: 'UTC', scheduledAt: '2026-01-01T09:00:00.000Z' }
  assert.deepEqual(resolveCronOccurrence(orRecord, Date.parse('2026-01-12T12:00:00Z')), {
    occurrenceAt: '2026-01-12T09:00:00.000Z',
    nextScheduledAt: '2026-01-15T09:00:00.000Z',
  })
})

test('civil date helpers match Temporal bounds and keep round-trip consistency', (): void => {
  assert.equal(daysFromCivil(-271821, 4, 19), -100_000_001)
  assert.equal(daysFromCivil(-271821, 4, 20), -100_000_000)
  assert.equal(daysFromCivil(275760, 9, 13), 100_000_000)
  assert.deepEqual(civilFromDays(-100_000_001), { year: -271821, month: 4, day: 19 })
  assert.deepEqual(civilFromDays(100_000_000), { year: 275760, month: 9, day: 13 })
  assert.throws(() => daysFromCivil(-271821, 4, 18), RangeError)
  assert.throws(() => daysFromCivil(275760, 9, 14), RangeError)
  assert.throws(() => daysFromCivil(2023, 2, 29), RangeError)
  assert.throws(() => civilFromDays(-100_000_002), RangeError)
  assert.throws(() => civilFromDays(100_000_001), RangeError)
  assert.deepEqual(addCivilYears({ year: 2024, month: 2, day: 29 }, 1), { year: 2025, month: 2, day: 28 })
  assert.throws(() => addCivilYears({ year: 275760, month: 9, day: 14 }, 0), RangeError)
})
