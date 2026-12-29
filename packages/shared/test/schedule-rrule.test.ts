import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  RRULE_MAX_COUNT,
  ScheduleInputError,
  ScheduleLogError,
  canonicalizeRruleExpression,
  createRruleScheduleRecord,
  isRecurringScheduleRecord,
  nextRruleTarget,
  normalizeScheduleCreate,
  parseRruleExpression,
  parseRruleInput,
  renewRecurringScheduleRecord,
  resolveRecurringOccurrence,
  resolveRruleOccurrence,
  resolveRruleOccurrenceFrom,
  resolveScheduleTiming,
  sameScheduleTiming,
  scheduleSelector,
  type RruleScheduleRecord,
} from '@workspace/shared/schedules'

const base = { id: 'sched', title: 'Title', prompt: 'Prompt' }
const record = (expression: string, dtstart: string, scheduledAt = dtstart, timeZone = 'UTC'): RruleScheduleRecord => ({
  ...base,
  kind: 'rrule',
  expression: canonicalizeRruleExpression(expression),
  timeZone,
  dtstart,
  scheduledAt,
})

const invalidRule =
  (pattern: RegExp, code: ScheduleInputError['code'] = 'invalid_rule') =>
  (error: unknown): boolean => {
    assert.ok(error instanceof ScheduleInputError)
    assert.equal(error.code, code)
    assert.match(error.message, pattern)
    return true
  }

test('rrule canonicalization is case-insensitive, default-free and deterministic', () => {
  assert.equal(canonicalizeRruleExpression('freq=weekly;interval=1;byday=tu,mo;wkst=MO'), 'FREQ=WEEKLY;BYDAY=MO,TU')
  assert.equal(canonicalizeRruleExpression('FREQ=MONTHLY;BYMONTHDAY=-1,1;BYHOUR=9,10;BYMINUTE=30;INTERVAL=2;WKST=SU'), 'FREQ=MONTHLY;INTERVAL=2;BYMONTHDAY=-1,1;BYHOUR=9,10;BYMINUTE=30;WKST=SU')
  assert.equal(canonicalizeRruleExpression('FREQ=YEARLY;BYMONTH=2;BYDAY=+1MO;COUNT=3'), 'FREQ=YEARLY;BYMONTH=2;BYDAY=1MO;COUNT=3')
  assert.equal(canonicalizeRruleExpression('FREQ=DAILY;UNTIL=20260131T235959z'), 'FREQ=DAILY;UNTIL=20260131T235959Z')
  const parsed = parseRruleExpression('FREQ=HOURLY;INTERVAL=2;BYMINUTE=0,30;BYHOUR=9,10')
  assert.equal(parsed.freq, 'HOURLY')
  assert.equal(parsed.interval, 2)
  assert.deepEqual(parsed.byMinute, [0, 30])
  assert.deepEqual(parsed.byHour, [9, 10])
  assert.equal(parsed.wkst, 1)
  assert.equal(canonicalizeRruleExpression('FREQ=DAILY;COUNT=2'), 'FREQ=DAILY;COUNT=2')
})

test('rrule validation rejects unsupported parts, malformed values and unbounded frequencies', () => {
  const cases: [string, RegExp, ScheduleInputError['code']?][] = [
    ['', /non-empty trimmed string/],
    [' FREQ=DAILY', /non-empty trimmed string/],
    ['FREQ=DAILY;', /empty rule parts/],
    ['FREQ=DAILY; FREQ=DAILY', /must not contain whitespace/],
    ['INTERVAL=2', /must include FREQ/],
    ['FREQ=SECONDLY', /at least HOURLY \(60 seconds\)/, 'frequency_too_high'],
    ['FREQ=MINUTELY', /at least HOURLY \(60 seconds\)/, 'frequency_too_high'],
    ['FREQ=BOGUS', /FREQ must be one of/],
    ['FREQ=DAILY;FREQ=DAILY', /must not repeat rule part FREQ/],
    ['FREQ=DAILY;BYSETPOS=1', /BYSETPOS is not supported/],
    ['FREQ=DAILY;BYYEARDAY=1', /BYYEARDAY is not supported/],
    ['FREQ=DAILY;BYWEEKNO=1', /BYWEEKNO is not supported/],
    ['FREQ=DAILY;BYSECOND=1', /BYSECOND is not supported/],
    ['FREQ=DAILY;INTERVAL=0', /INTERVAL must be a positive/],
    ['FREQ=DAILY;INTERVAL=01', /INTERVAL must be a positive/],
    [`FREQ=DAILY;COUNT=${RRULE_MAX_COUNT + 1}`, /COUNT must be at most/],
    ['FREQ=DAILY;COUNT=0', /COUNT must be a positive/],
    ['FREQ=DAILY;COUNT=1;UNTIL=20260101', /COUNT and UNTIL must not both/],
    ['FREQ=DAILY;UNTIL=20260230', /real calendar date/],
    ['FREQ=DAILY;UNTIL=20260101T000000', /YYYYMMDD or YYYYMMDDTHHMMSSZ/],
    ['FREQ=WEEKLY;BYDAY=1MO', /numeric BYDAY ordinals/],
    ['FREQ=WEEKLY;BYMONTHDAY=1', /BYMONTHDAY is not supported with FREQ=WEEKLY/],
    ['FREQ=MONTHLY;BYDAY=0MO', /BYDAY (entry|ordinal)/],
    ['FREQ=MONTHLY;BYDAY=54MO', /ordinal must be between -53 and 53/],
    ['FREQ=DAILY;BYDAY=MO,MO', /must not repeat entry MO/],
    ['FREQ=DAILY;BYMONTHDAY=0', /BYMONTHDAY values must be between/],
    ['FREQ=DAILY;BYMONTH=13', /BYMONTH values must be between/],
    ['FREQ=DAILY;BYHOUR=24', /BYHOUR values must be between/],
    ['FREQ=DAILY;BYMINUTE=60', /BYMINUTE values must be between/],
    ['FREQ=DAILY;WKST=1MO', /weekday/],
    ['FREQ=DAILY;=1', /must use NAME=VALUE/],
    ['FREQ=DAILY;COUNT=', /must use NAME=VALUE/],
  ]
  for (const [expression, pattern, code] of cases) {
    assert.throws(() => canonicalizeRruleExpression(expression), invalidRule(pattern, code))
  }
})

test('rrule input parsing resolves canonical zone, expression and start_at forms', () => {
  assert.deepEqual(parseRruleInput({ expression: 'freq=daily;byhour=9;byminute=0', time_zone: 'US/Eastern', start_at: '2026-01-01T09:00:00-05:00' }), {
    expression: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
    timeZone: 'America/New_York',
    dtstart: Date.parse('2026-01-01T14:00:00Z'),
  })
  assert.equal(
    parseRruleInput({ expression: 'FREQ=DAILY', time_zone: 'Asia/Shanghai', start_at: { date: '2026-01-01', time: '09:00:00', time_zone: 'Asia/Shanghai' } }).dtstart,
    Date.parse('2026-01-01T01:00:00Z'),
  )
  assert.throws(() => parseRruleInput({ expression: 'FREQ=DAILY', time_zone: 'UTC', start_at: { date: '2026-03-08', time: '02:30:00', time_zone: 'America/New_York' } }), /does not exist/)
  assert.throws(() => parseRruleInput({ expression: 'FREQ=DAILY', start_at: '2026-01-01T00:00:00Z' } as never), /rrule must contain exactly/)
  assert.throws(() => parseRruleInput({ expression: 'FREQ=DAILY', time_zone: 1, start_at: '2026-01-01T00:00:00Z' } as never), invalidRule(/time_zone must be a string/, 'invalid_time_zone'))
  assert.throws(() => parseRruleInput({ expression: 'FREQ=NOPE', time_zone: 'UTC', start_at: '2026-01-01T00:00:00Z' }), invalidRule(/FREQ must be one of/))
})

test('rrule creation, preview, equality, selector normalization and renewal share canonical timing', () => {
  const now = Date.parse('2025-12-31T12:00:00Z')
  const input = { expression: 'freq=daily;byhour=9;byminute=0', time_zone: 'UTC', start_at: '2026-01-01T00:00:00Z' }
  const created = createRruleScheduleRecord('sched', 'Prompt', input, now, 'Title')
  assert.deepEqual(created, {
    id: 'sched',
    title: 'Title',
    prompt: 'Prompt',
    kind: 'rrule',
    expression: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
    timeZone: 'UTC',
    dtstart: '2026-01-01T00:00:00.000Z',
    scheduledAt: '2026-01-01T09:00:00.000Z',
  })
  assert.equal(isRecurringScheduleRecord(created), true)
  const timing = resolveScheduleTiming({ timing: { kind: 'rrule', rrule: input } }, now)
  assert.equal(timing.retained, false)
  assert.deepEqual(timing.timing, {
    kind: 'rrule',
    expression: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
    timeZone: 'UTC',
    dtstart: '2026-01-01T00:00:00.000Z',
    scheduledAt: '2026-01-01T09:00:00.000Z',
  })
  assert.deepEqual(scheduleSelector({ kind: 'rrule', rrule: input }), { rrule: input })
  assert.deepEqual(normalizeScheduleCreate({ title: ' T ', prompt: ' P ', rrule: input }), {
    title: ' T ',
    prompt: ' P ',
    timing: { kind: 'rrule', rrule: input },
  })
  assert.throws(() => normalizeScheduleCreate({ title: 'T', prompt: 'P', cron: { expression: '0 9 * * *', time_zone: 'UTC' }, rrule: input }), /请选择且仅选择一种定时规则/)
  assert.equal(sameScheduleTiming(created, { kind: 'rrule', rrule: { expression: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0', time_zone: 'Etc/UTC', start_at: '2026-01-01T08:00:00+08:00' } }), true)
  assert.equal(sameScheduleTiming(created, { kind: 'rrule', rrule: { expression: 'FREQ=DAILY;BYHOUR=10;BYMINUTE=0', time_zone: 'UTC', start_at: '2026-01-01T00:00:00Z' } }), false)
  assert.equal(sameScheduleTiming(created, { kind: 'every', every_seconds: 60 }), false)
  const renewed = renewRecurringScheduleRecord(created, Date.parse('2026-01-05T08:00:00Z'))
  assert.equal(renewed.kind, 'rrule')
  assert.equal(renewed.scheduledAt, '2026-01-05T09:00:00.000Z')
  if (renewed.kind === 'rrule') assert.equal(renewed.dtstart, created.dtstart)
  assert.throws(
    () => createRruleScheduleRecord('sched', 'Prompt', { expression: 'FREQ=DAILY;UNTIL=20251231T000000Z', time_zone: 'UTC', start_at: '2026-01-01T00:00:00Z' }, now, 'Title'),
    /no future occurrence/,
  )
  const counted = createRruleScheduleRecord('sched', 'Prompt', { expression: 'FREQ=DAILY;COUNT=3', time_zone: 'UTC', start_at: '2026-01-01T09:00:00Z' }, now, 'Title')
  assert.equal(counted.scheduledAt, '2026-01-01T09:00:00.000Z')
  assert.throws(() => renewRecurringScheduleRecord(counted as RruleScheduleRecord, Date.parse('2026-01-10T00:00:00Z')), invalidRule(/no future occurrence/))
})

test('daily, weekly and hourly rules honor interval, BYHOUR, BYMINUTE and WKST', () => {
  const daily = record('FREQ=DAILY;INTERVAL=2;BYHOUR=9;BYMINUTE=30', '2026-01-01T09:30:00.000Z')
  assert.deepEqual(resolveRruleOccurrence(daily, Date.parse('2026-01-04T10:00:00Z')), {
    occurrenceAt: '2026-01-03T09:30:00.000Z',
    nextScheduledAt: '2026-01-05T09:30:00.000Z',
  })
  assert.equal(nextRruleTarget(parseRruleExpression(daily.expression), daily.dtstart, 'UTC', Date.parse('2026-01-01T09:30:00Z')), '2026-01-03T09:30:00.000Z')
  const weekly = record('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;WKST=MO', '2026-01-05T09:00:00.000Z')
  assert.deepEqual(resolveRruleOccurrence(weekly, Date.parse('2026-01-20T10:00:00Z')), {
    occurrenceAt: '2026-01-19T09:00:00.000Z',
    nextScheduledAt: '2026-01-21T09:00:00.000Z',
  })
  const weeklyCount = record('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=4', '2026-01-05T09:00:00.000Z', '2026-01-05T09:00:00.000Z')
  assert.deepEqual(resolveRruleOccurrence(weeklyCount, Date.parse('2026-01-21T10:00:00Z')), { occurrenceAt: '2026-01-21T09:00:00.000Z' })
  const hourly = record('FREQ=HOURLY;INTERVAL=2;BYMINUTE=0,30', '2026-01-01T10:15:00.000Z')
  assert.deepEqual(resolveRruleOccurrence(hourly, Date.parse('2026-01-01T12:10:00Z')), {
    occurrenceAt: '2026-01-01T12:00:00.000Z',
    nextScheduledAt: '2026-01-01T12:30:00.000Z',
  })
})

test('monthly and yearly rules cover month ends, leap dates, quarter intervals and ordinal weekdays', () => {
  const monthEnd = record('FREQ=MONTHLY;BYMONTHDAY=-1', '2026-01-31T09:00:00.000Z')
  assert.deepEqual(resolveRruleOccurrence(monthEnd, Date.parse('2026-02-28T10:00:00Z')), {
    occurrenceAt: '2026-02-28T09:00:00.000Z',
    nextScheduledAt: '2026-03-31T09:00:00.000Z',
  })
  const quarterly = record('FREQ=MONTHLY;INTERVAL=3;BYMONTHDAY=-1', '2026-01-31T09:00:00.000Z')
  assert.equal(nextRruleTarget(parseRruleExpression(quarterly.expression), quarterly.dtstart, 'UTC', Date.parse('2026-01-31T10:00:00Z')), '2026-04-30T09:00:00.000Z')
  const day31 = record('FREQ=MONTHLY;BYMONTHDAY=31', '2026-01-31T09:00:00.000Z')
  assert.equal(nextRruleTarget(parseRruleExpression(day31.expression), day31.dtstart, 'UTC', Date.parse('2026-01-31T10:00:00Z')), '2026-03-31T09:00:00.000Z')
  const lastFridayOfMonth = record('FREQ=MONTHLY;BYDAY=-1FR', '2026-01-01T09:00:00.000Z')
  assert.equal(nextRruleTarget(parseRruleExpression(lastFridayOfMonth.expression), lastFridayOfMonth.dtstart, 'UTC', Date.parse('2026-01-01T09:00:00Z')), '2026-01-30T09:00:00.000Z')
  const secondTuesday = record('FREQ=MONTHLY;BYDAY=2TU', '2026-01-01T09:00:00.000Z')
  assert.equal(nextRruleTarget(parseRruleExpression(secondTuesday.expression), secondTuesday.dtstart, 'UTC', Date.parse('2026-01-01T09:00:00Z')), '2026-01-13T09:00:00.000Z')
  const februaryDaily = record('FREQ=DAILY;BYMONTH=2;BYHOUR=9;BYMINUTE=0', '2026-01-01T09:00:00.000Z')
  assert.equal(nextRruleTarget(parseRruleExpression(februaryDaily.expression), februaryDaily.dtstart, 'UTC', Date.parse('2026-01-01T09:00:00Z')), '2026-02-01T09:00:00.000Z')
  const leap = record('FREQ=YEARLY', '2024-02-29T09:00:00.000Z')
  assert.equal(nextRruleTarget(parseRruleExpression(leap.expression), leap.dtstart, 'UTC', Date.parse('2024-02-29T10:00:00Z')), '2028-02-29T09:00:00.000Z')
  const lastFriday = record('FREQ=YEARLY;BYMONTH=10;BYDAY=-1FR', '2026-01-01T09:00:00.000Z')
  assert.equal(nextRruleTarget(parseRruleExpression(lastFriday.expression), lastFriday.dtstart, 'UTC', Date.parse('2026-01-01T09:00:00Z')), '2026-10-30T09:00:00.000Z')
  const firstMondayOfYear = record('FREQ=YEARLY;BYDAY=1MO', '2026-01-01T09:00:00.000Z')
  assert.equal(nextRruleTarget(parseRruleExpression(firstMondayOfYear.expression), firstMondayOfYear.dtstart, 'UTC', Date.parse('2026-01-01T09:00:00Z')), '2026-01-05T09:00:00.000Z')
  const quarterlyYear = record('FREQ=YEARLY;INTERVAL=2;BYMONTH=3;BYMONTHDAY=15', '2026-03-15T09:00:00.000Z')
  assert.equal(nextRruleTarget(parseRruleExpression(quarterlyYear.expression), quarterlyYear.dtstart, 'UTC', Date.parse('2026-03-15T10:00:00Z')), '2028-03-15T09:00:00.000Z')
})

test('COUNT and UNTIL bound both due and next occurrences', () => {
  const counted = record('FREQ=DAILY;COUNT=3', '2026-01-01T09:00:00.000Z')
  assert.deepEqual(resolveRruleOccurrence(counted, Date.parse('2026-01-02T10:00:00Z')), {
    occurrenceAt: '2026-01-02T09:00:00.000Z',
    nextScheduledAt: '2026-01-03T09:00:00.000Z',
  })
  assert.deepEqual(resolveRruleOccurrence(counted, Date.parse('2026-01-03T10:00:00Z')), { occurrenceAt: '2026-01-03T09:00:00.000Z' })
  assert.deepEqual(resolveRruleOccurrence(counted, Date.parse('2026-01-10T10:00:00Z')), { occurrenceAt: '2026-01-03T09:00:00.000Z' })
  assert.equal(nextRruleTarget(parseRruleExpression(counted.expression), counted.dtstart, 'UTC', Date.parse('2026-01-03T10:00:00Z')), undefined)
  const until = record('FREQ=DAILY;UNTIL=20260103T090000Z', '2026-01-01T09:00:00.000Z')
  assert.deepEqual(resolveRruleOccurrence(until, Date.parse('2026-01-02T10:00:00Z')), {
    occurrenceAt: '2026-01-02T09:00:00.000Z',
    nextScheduledAt: '2026-01-03T09:00:00.000Z',
  })
  assert.deepEqual(resolveRruleOccurrence(until, Date.parse('2026-01-03T10:00:00Z')), { occurrenceAt: '2026-01-03T09:00:00.000Z' })
  assert.deepEqual(resolveRruleOccurrence(until, Date.parse('2026-01-20T10:00:00Z')), { occurrenceAt: '2026-01-03T09:00:00.000Z' })
  assert.equal(nextRruleTarget(parseRruleExpression(until.expression), until.dtstart, 'UTC', Date.parse('2026-01-03T09:00:00Z')), undefined)
  const untilDate = record('FREQ=DAILY;UNTIL=20260103', '2026-01-01T09:00:00.000Z')
  assert.equal(nextRruleTarget(parseRruleExpression(untilDate.expression), untilDate.dtstart, 'UTC', Date.parse('2026-01-02T09:00:00Z')), '2026-01-03T09:00:00.000Z')
  const localUntil = record('FREQ=DAILY;BYHOUR=0;BYMINUTE=30;UNTIL=20260103', '2026-01-01T05:30:00.000Z', '2026-01-01T05:30:00.000Z', 'America/New_York')
  assert.deepEqual(resolveRruleOccurrence(localUntil, Date.parse('2026-01-04T12:00:00Z')), { occurrenceAt: '2026-01-03T05:30:00.000Z' })
})

test('date-only UNTIL caps far-future latest occurrence search without scanning the whole horizon', () => {
  const untilDate = record('FREQ=DAILY;UNTIL=20260103', '2026-01-01T09:00:00.000Z')
  const started = Date.now()
  const far = resolveRruleOccurrence(untilDate, Date.parse('2400-01-01T10:00:00Z'))
  const elapsed = Date.now() - started
  assert.deepEqual(far, { occurrenceAt: '2026-01-03T09:00:00.000Z' })
  assert.ok(elapsed < 1500, `far-future latest occurrence search took ${elapsed}ms`)
  assert.deepEqual(resolveRruleOccurrence(untilDate, Date.parse('9999-12-31T10:00:00Z')), { occurrenceAt: '2026-01-03T09:00:00.000Z' })
})

test('rrule occurrences reuse DST gap skipping and overlap earlier resolution', () => {
  const spring = record('FREQ=DAILY;BYHOUR=2;BYMINUTE=30', '2026-03-07T07:30:00.000Z', '2026-03-07T07:30:00.000Z', 'America/New_York')
  assert.deepEqual(resolveRruleOccurrence(spring, Date.parse('2026-03-08T12:00:00Z')), {
    occurrenceAt: '2026-03-07T07:30:00.000Z',
    nextScheduledAt: '2026-03-09T06:30:00.000Z',
  })
  const overlap = record('FREQ=DAILY;BYHOUR=1;BYMINUTE=30', '2026-10-31T05:30:00.000Z', '2026-10-31T05:30:00.000Z', 'America/New_York')
  assert.deepEqual(resolveRruleOccurrence(overlap, Date.parse('2026-11-01T16:00:00Z')), {
    occurrenceAt: '2026-11-01T05:30:00.000Z',
    nextScheduledAt: '2026-11-02T06:30:00.000Z',
  })
})

test('rrule differs from cron OR-matching and rejects dispatch before scheduledAt', () => {
  const rrule = record('FREQ=MONTHLY;BYDAY=1MO;BYMONTHDAY=1', '2026-06-01T09:00:00.000Z')
  assert.deepEqual(resolveRruleOccurrence(rrule, Date.parse('2026-06-01T10:00:00Z')), {
    occurrenceAt: '2026-06-01T09:00:00.000Z',
    nextScheduledAt: '2027-02-01T09:00:00.000Z',
  })
  assert.throws(
    () => resolveRruleOccurrence(rrule, Date.parse('2026-05-31T09:00:00Z')),
    (error: unknown) => error instanceof ScheduleLogError && /cannot precede the active scheduledAt/.test(error.message),
  )
  assert.throws(
    () => resolveRruleOccurrence(rrule, Number.NaN),
    (error: unknown) => error instanceof ScheduleLogError && /acceptedAt/.test(error.message),
  )
  const impossible = record('FREQ=MONTHLY;BYMONTH=2;BYMONTHDAY=30', '2026-01-01T09:00:00.000Z')
  assert.equal(nextRruleTarget(parseRruleExpression(impossible.expression), impossible.dtstart, 'UTC', Date.parse('2026-01-01T09:00:00Z')), undefined)
  const parsed = parseRruleExpression('FREQ=DAILY;COUNT=2')
  assert.deepEqual(resolveRruleOccurrenceFrom(parsed, Date.parse('2026-01-01T09:00:00Z'), 'UTC', Date.parse('2026-01-02T10:00:00Z'), Date.parse('2026-01-01T09:00:00Z')), {
    occurrenceAt: '2026-01-02T09:00:00.000Z',
  })
})

test('rrule records integrate with recurring resolution dispatch', () => {
  const daily = record('FREQ=DAILY;BYHOUR=9', '2026-01-01T09:00:00.000Z')
  assert.equal(isRecurringScheduleRecord(daily), true)
  assert.deepEqual(resolveRecurringOccurrence(daily, Date.parse('2026-01-02T10:00:00Z')), resolveRruleOccurrence(daily, Date.parse('2026-01-02T10:00:00Z')))
})
