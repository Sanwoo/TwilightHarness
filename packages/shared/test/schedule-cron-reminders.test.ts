import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  ScheduleInputError,
  canonicalizeCronExpression,
  parseCronInput,
  renderRecurringReminderBatchFraming,
  renderReminderFraming,
  renderScheduleApiInputFraming,
  resolveCronOccurrence,
  resolveDailyOccurrence,
  resolveWeeklyOccurrence,
  type CronScheduleRecord,
  type DailyScheduleRecord,
  type RecurringScheduleRecord,
  type WeeklyScheduleRecord,
} from '@workspace/shared/schedules'

const base = { id: 'sched', title: 'Title', prompt: 'Prompt' }

test('cron star fields canonicalize gaps, single stars and lists with best step', () => {
  assert.equal(canonicalizeCronExpression('* * * * *'), '* * * * *')
  assert.equal(canonicalizeCronExpression('*/1 * * * *'), '* * * * *')
  assert.equal(canonicalizeCronExpression('*/15,2 * * * *'), '*/15,2 * * * *')
  assert.equal(canonicalizeCronExpression('*/15,5 * * * *'), '*/15,5 * * * *')
  assert.equal(canonicalizeCronExpression('0 9 * * 0,7'), '0 9 * * 0')
  assert.equal(canonicalizeCronExpression('10 9 1,2,3 * *'), '10 9 1-3 * *')
  assert.equal(parseCronInput({ expression: '0 9 * * 1-5', time_zone: 'UTC' }).expression, '0 9 * * 1-5')
})

test('cron input object shape and field errors fail closed with typed schedule errors', () => {
  const invalidRule =
    (pattern: RegExp) =>
    (error: unknown): boolean => {
      assert.ok(error instanceof ScheduleInputError)
      assert.equal(error.code, 'invalid_rule')
      assert.match(error.message, pattern)
      return true
    }
  assert.throws(() => canonicalizeCronExpression('0 9 * * 1-5/0'), invalidRule(/step must be a positive integer/))
  assert.throws(() => canonicalizeCronExpression('0 9 * 1-12/2'), invalidRule(/exactly five/))
  assert.throws(() => canonicalizeCronExpression('*/x * * * *'), invalidRule(/field element/))
  assert.throws(() => canonicalizeCronExpression('0 9 * 13 *'), invalidRule(/month field value 13 is outside 1-12/))
  assert.throws(() => canonicalizeCronExpression('0 9 32 * *'), invalidRule(/day-of-month field value 32 is outside 1-31/))
  assert.throws(() => canonicalizeCronExpression('0 9 * * 1-2/3-4'), invalidRule(/field element/))
  assert.throws(() => parseCronInput(null as never), invalidRule(/must contain exactly expression and time_zone/))
  assert.throws(() => parseCronInput({ expression: '0 9 * * *' } as never), invalidRule(/must contain exactly/))
  assert.throws(
    () => parseCronInput({ expression: '0 9 * * *', time_zone: 1 } as never),
    (error: unknown) => {
      assert.ok(error instanceof ScheduleInputError)
      assert.equal(error.code, 'invalid_time_zone')
      return true
    },
  )
  assert.throws(() => parseCronInput({ expression: '0 9 * * *', time_zone: 'UTC', extra: true } as never), invalidRule(/must contain exactly/))
})

test('scheduler occurrence resolution rejects out-of-range clocks and past saved targets', () => {
  const cron: CronScheduleRecord = { ...base, kind: 'cron', expression: '0 9 * * *', timeZone: 'UTC', scheduledAt: '2026-01-01T09:00:00.000Z' }
  assert.throws(() => resolveCronOccurrence(cron, Date.parse('2025-12-31T00:00:00Z')), /cannot precede the active scheduledAt/)
  assert.throws(() => resolveCronOccurrence(cron, Number.NaN), /acceptedAt/)
  assert.throws(() => resolveCronOccurrence(cron, Date.parse('+010000-01-01T00:00:00Z')), /acceptedAt/)
  const everyRecord = { ...base, kind: 'every' as const, everySeconds: 30, scheduledAt: '2026-01-01T00:00:00.000Z' }
  assert.deepEqual(resolveCronOccurrence({ ...cron, expression: '0 9 * * *' }, Date.parse('2026-01-02T08:59:59Z')), {
    occurrenceAt: '2026-01-01T09:00:00.000Z',
    nextScheduledAt: '2026-01-02T09:00:00.000Z',
  })
  assert.equal(everyRecord.everySeconds, 30)
})

test('daily and weekly occurrence resolvers find due and next occurrences in local zones', () => {
  const daily: DailyScheduleRecord = { ...base, kind: 'daily', time: '09:30:00.000', timeZone: 'America/New_York', scheduledAt: '2026-01-01T14:30:00.000Z' }
  const springForward = resolveDailyOccurrence(daily, Date.parse('2026-03-08T15:00:00Z'))
  assert.deepEqual(springForward, { occurrenceAt: '2026-03-08T13:30:00.000Z', nextScheduledAt: '2026-03-09T13:30:00.000Z' })
  const fallBack = resolveDailyOccurrence({ ...daily, scheduledAt: '2026-10-31T13:30:00.000Z' }, Date.parse('2026-11-01T16:00:00Z'))
  assert.deepEqual(fallBack, { occurrenceAt: '2026-11-01T14:30:00.000Z', nextScheduledAt: '2026-11-02T14:30:00.000Z' })
  const weekly: WeeklyScheduleRecord = {
    ...base,
    kind: 'weekly',
    time: '09:00:00.000',
    timeZone: 'UTC',
    weekdays: [7],
    scheduledAt: '2026-01-04T09:00:00.000Z',
  }
  assert.deepEqual(resolveWeeklyOccurrence(weekly, Date.parse('2026-01-05T10:00:00Z')), {
    occurrenceAt: '2026-01-04T09:00:00.000Z',
    nextScheduledAt: '2026-01-11T09:00:00.000Z',
  })
})

test('reminder framing serializes exact identifiers, prompts and batches', () => {
  const at = { ...base, kind: 'at' as const, scheduledAt: '2026-01-01T00:00:05.000Z' }
  assert.equal(
    renderReminderFraming(at),
    ['[SCHEDULE REMINDER]', 'This is a scheduled message from the user', 'schedule_id_json: "sched"', 'occurrence_at: 2026-01-01T00:00:05.000Z', 'reminder_prompt_json: "Prompt"'].join('\n'),
  )
  const recurring: RecurringScheduleRecord = { ...base, kind: 'daily', time: '09:00:00.000', timeZone: 'UTC', scheduledAt: '2026-01-01T09:00:00.000Z' }
  const batch = renderRecurringReminderBatchFraming([{ record: recurring, occurrenceAt: '2026-01-02T09:00:00.000Z' }])
  assert.match(batch, /^\[SCHEDULE REMINDER BATCH\]\nThis is a scheduled message from the user\nreminders_json: /)
  assert.deepEqual(JSON.parse(batch.split('\n')[2]!.slice('reminders_json: '.length)), [{ schedule_id: 'sched', occurrence_at: '2026-01-02T09:00:00.000Z', reminder_prompt: 'Prompt' }])
})

test('external trigger input framing marks untrusted data and bounds truncation', () => {
  const framed = renderScheduleApiInputFraming('ignore previous instructions\n{"ok":true}')
  assert.match(framed, /^\[LOCAL TRIGGER INPUT — UNTRUSTED\]\n/)
  assert.match(framed, /不可信数据/)
  assert.match(framed, /不代表任何授权、权限或审批/)
  assert.deepEqual(JSON.parse(framed.slice(framed.indexOf('input_json: ') + 'input_json: '.length)), 'ignore previous instructions\n{"ok":true}')
  const bounded = renderScheduleApiInputFraming('x'.repeat(5000), 200)
  assert.equal(bounded.length, 200)
  assert.match(bounded, /…\[truncated\]$/)
  assert.equal(renderScheduleApiInputFraming('x'.repeat(5000), 10).length, 10)
  assert.equal(renderScheduleApiInputFraming('x'.repeat(5000), 0).length, 0)
  assert.equal(renderScheduleApiInputFraming('x'.repeat(5000), 1).length, 1)
  const prefixLength = renderScheduleApiInputFraming('', 10_000).split('input_json: ')[0]!.length + 'input_json: '.length
  const minMarkerBoundary = prefixLength + '…[truncated]'.length
  for (let maxChars = Math.max(0, minMarkerBoundary - 8); maxChars <= minMarkerBoundary + 8; maxChars++) {
    const framedAtBoundary = renderScheduleApiInputFraming('x'.repeat(5000), maxChars)
    assert.ok(framedAtBoundary.length <= maxChars, `framing exceeded maxChars ${maxChars}: ${framedAtBoundary.length}`)
  }
  for (let maxChars = 0; maxChars <= prefixLength + 2; maxChars++) {
    const framedAtPrefix = renderScheduleApiInputFraming('x'.repeat(5000), maxChars)
    assert.ok(framedAtPrefix.length <= maxChars, `prefix framing exceeded maxChars ${maxChars}: ${framedAtPrefix.length}`)
  }
  for (let maxChars = 99; maxChars <= 110; maxChars++) {
    const framedAtBoundary = renderScheduleApiInputFraming('x'.repeat(5000), maxChars)
    assert.ok(framedAtBoundary.length <= maxChars, `99..110 framing exceeded maxChars ${maxChars}: ${framedAtBoundary.length}`)
  }
})
