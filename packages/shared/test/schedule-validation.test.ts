import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  ScheduleInputError,
  canonicalizeCronExpression,
  canonicalizeTimeZone,
  createAfterScheduleRecord,
  normalizeScheduleCreate,
  normalizeWeekdays,
  parseCronInput,
  parseDailyInput,
  parseWeeklyInput,
  resolveScheduleTiming,
  scheduleTitle,
} from '@workspace/shared/schedules'

const ruleError =
  (pattern: RegExp) =>
  (error: unknown): boolean => {
    assert.ok(error instanceof ScheduleInputError)
    assert.equal(error.code, 'invalid_rule')
    assert.match(error.message, pattern)
    return true
  }

const promptError =
  (code: ScheduleInputError['code'], pattern: RegExp) =>
  (error: unknown): boolean => {
    assert.ok(error instanceof ScheduleInputError)
    assert.equal(error.code, code)
    assert.match(error.message, pattern)
    return true
  }

test('cron canonicalization normalizes spacing, steps, lists and Sunday aliases', (): void => {
  assert.equal(canonicalizeCronExpression('0  9 * * 1-5'), '0 9 * * 1-5')
  assert.equal(canonicalizeCronExpression('*/15 * * * 7'), '*/15 * * * 0')
  assert.equal(canonicalizeCronExpression('5,10,15 * * * *'), '5-15/5 * * * *')
  assert.equal(canonicalizeCronExpression('0 0 1,15 * 1-5/2'), '0 0 1-15/14 * 1-5/2')
  assert.deepEqual(parseCronInput({ expression: '0 9 * * 1-5', time_zone: 'US/Eastern' }), { expression: '0 9 * * 1-5', timeZone: 'America/New_York' })
})

test('cron validation rejects malformed fields, ranges, steps and empty list elements', (): void => {
  const cases: [string, RegExp][] = [
    ['', /non-empty trimmed string/],
    [' 0 9 * * *', /non-empty trimmed string/],
    ['0 9 * *', /exactly five/],
    ['60 9 * * *', /minute field value 60 is outside 0-59/],
    ['0 9 * * 8', /day-of-week field value 8 is outside 0-7/],
    ['*/0 * * * *', /minute field step must be a positive integer/],
    ['0 9 * * 5-1', /day-of-week field range 5-1 is inverted/],
    ['0 9 * * 1,,2', /must not contain an empty list element/],
    ['0 9 * * 1-', /must be \*, a value, a-b/],
  ]
  for (const [expression, pattern] of cases) assert.throws(() => canonicalizeCronExpression(expression), ruleError(pattern))
  assert.throws(() => parseCronInput({ expression: '0 9 * * *', time_zone: 'Not/AZone' }), promptError('invalid_time_zone', /UTC or a valid IANA/))
})

test('time zones and weekdays normalize to canonical sorted values and reject malformed input', (): void => {
  assert.equal(canonicalizeTimeZone('UTC'), 'UTC')
  assert.equal(canonicalizeTimeZone('Etc/UTC'), 'UTC')
  assert.equal(canonicalizeTimeZone('US/Eastern'), 'America/New_York')
  assert.equal(canonicalizeTimeZone('Asia/Shanghai'), 'Asia/Shanghai')
  for (const zone of ['', ' UTC', 'UTC ', 'Mars/Phobos', 'GMT']) assert.throws(() => canonicalizeTimeZone(zone), promptError('invalid_time_zone', /UTC or a valid IANA/))
  assert.deepEqual(normalizeWeekdays([7, 1, 3]), [1, 3, 7])
  assert.equal(Object.isFrozen(normalizeWeekdays([2, 1])), true)
  for (const weekdays of [[], [0], [1.5], ['1'], null]) assert.throws(() => normalizeWeekdays(weekdays), ruleError(/weekly\.weekdays/))
  assert.throws(() => normalizeWeekdays([1, 1]), ruleError(/must not repeat weekday 1/))
})

test('daily and weekly selectors normalize fractional seconds, zone aliases and weekday order', (): void => {
  assert.deepEqual(parseDailyInput({ time: '09:00:00', time_zone: 'US/Eastern' }), { time: '09:00:00.000', timeZone: 'America/New_York' })
  assert.deepEqual(parseWeeklyInput({ time: '21:30:05.5', time_zone: 'Etc/UTC', weekdays: [5, 1] }), { time: '21:30:05.500', timeZone: 'UTC', weekdays: [1, 5] })
  assert.throws(() => parseWeeklyInput({ time: '21:30', time_zone: 'UTC', weekdays: [1] }), ruleError(/weekly\.time must use HH:mm:ss/))
  assert.throws(() => parseDailyInput({ time: '09:00:00', time_zone: 1 } as never), promptError('invalid_time_zone', /time_zone must be a string/))
  assert.throws(() => parseWeeklyInput({ time: '09:00:00', time_zone: 'UTC', weekdays: [2, 2] }), ruleError(/must not repeat weekday 2/))
})

test('titles, prompts and selector selection enforce exact trim and single-selector rules', (): void => {
  assert.equal(scheduleTitle('  Daily review  '), 'Daily review')
  const record = createAfterScheduleRecord('id', '  Do work \n', 60, Date.parse('2026-01-01T00:00:00Z'), '  Daily review  ')
  assert.equal(record.prompt, 'Do work')
  assert.equal(record.title, 'Daily review')
  assert.throws(() => scheduleTitle('   '), promptError('invalid_prompt', /title is required and must be non-empty/))
  assert.throws(() => scheduleTitle('x'.repeat(121)), promptError('invalid_prompt', /at most 120 characters/))
  assert.throws(() => createAfterScheduleRecord('id', '   ', 60, Date.parse('2026-01-01T00:00:00Z'), 'title'), promptError('invalid_prompt', /prompt must be non-empty/))
  assert.deepEqual(normalizeScheduleCreate({ title: ' T ', prompt: ' P ', after_seconds: 30 }), {
    title: ' T ',
    prompt: ' P ',
    timing: { kind: 'after', after_seconds: 30 },
  })
  assert.deepEqual(normalizeScheduleCreate({ title: 'T', prompt: 'P', weekly: { time: '09:00:00', time_zone: 'UTC', weekdays: [1] } }), {
    title: 'T',
    prompt: 'P',
    timing: { kind: 'weekly', weekly: { time: '09:00:00', time_zone: 'UTC', weekdays: [1] } },
  })
  assert.throws(() => normalizeScheduleCreate({ title: 'T', prompt: 'P' }), promptError('invalid_selector', /请选择且仅选择一种定时规则/))
  assert.throws(() => normalizeScheduleCreate({ title: 'T', prompt: 'P', after_seconds: 30, every_seconds: 60 }), promptError('invalid_selector', /请选择且仅选择一种定时规则/))
})

test('resolveScheduleTiming retains an equivalent due occurrence and recalculates changed rules', (): void => {
  const now = Date.parse('2026-01-01T00:00:00Z')
  const current = createAfterScheduleRecord('sched', 'prompt', 60, now, 'Title')
  const dueNow = Date.parse('2026-01-01T00:02:00Z')
  const retained = resolveScheduleTiming({ current, change: { kind: 'at', at: '2026-01-01T08:01:00+08:00' } }, dueNow)
  assert.equal(retained.retained, true)
  assert.deepEqual(retained.timing, { kind: 'after', afterSeconds: 60, scheduledAt: current.scheduledAt })
  assert.equal(resolveScheduleTiming({ current }, dueNow).retained, true)
  const changed = resolveScheduleTiming({ current, change: { kind: 'every', every_seconds: 120 } }, dueNow)
  assert.equal(changed.retained, false)
  assert.equal(changed.timing.kind, 'every')
  assert.equal(changed.timing.scheduledAt, '2026-01-01T00:04:00.000Z')
})
