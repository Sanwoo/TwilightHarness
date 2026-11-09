import { Temporal } from '@js-temporal/polyfill'
import type { EveryScheduleRecord, CronScheduleRecord, DailyScheduleRecord, WeeklyScheduleRecord, RecurringScheduleRecord, ScheduleRecord, RecurringOccurrence } from './schedule.js'
import {
  MIN_FOUR_DIGIT_YEAR_MS,
  MAX_FOUR_DIGIT_YEAR_MS,
  inFourDigitYearRange,
  resolveLocalInstant,
  CRON_SEARCH_HORIZON_YEARS,
  ScheduleLogError,
  dailyTime,
  weeklyTime,
  normalizeWeekdays,
} from './primitives.js'
import { type ParsedCronExpression, parseCronExpression } from './cron.js'

export type EveryOccurrenceInput = Pick<EveryScheduleRecord, 'everySeconds' | 'scheduledAt'>

export const resolveEveryOccurrence = (record: EveryOccurrenceInput, acceptedAt: number): RecurringOccurrence => {
  const target = Date.parse(record.scheduledAt)
  const interval = record.everySeconds * 1000
  if (!inFourDigitYearRange(acceptedAt)) {
    throw new ScheduleLogError('every acceptedAt must be a representable four-digit-year instant')
  }
  if (!Number.isSafeInteger(interval) || interval <= 0) {
    throw new ScheduleLogError('every interval milliseconds must be a positive safe integer')
  }
  if (acceptedAt < target) {
    throw new ScheduleLogError('every dispatch cannot precede the active scheduledAt')
  }
  const steps = Math.floor((acceptedAt - target) / interval)
  const occurrence = target + steps * interval
  if (!Number.isSafeInteger(occurrence) || occurrence < target || occurrence > acceptedAt) {
    throw new ScheduleLogError('every occurrence arithmetic must stay within the accepted interval')
  }
  const occurrenceAt = new Date(occurrence).toISOString()
  const next = occurrence + interval
  if (!inFourDigitYearRange(next)) {
    return Object.freeze({ occurrenceAt })
  }
  return Object.freeze({
    occurrenceAt,
    nextScheduledAt: new Date(next).toISOString(),
  })
}

export const localDate = (epoch: number, timeZone: string): Temporal.PlainDate => {
  return Temporal.Instant.fromEpochMilliseconds(epoch).toZonedDateTimeISO(timeZone).toPlainDate()
}

export type WeekdayMatch = (date: Temporal.PlainDate) => boolean

export const EVERY_DATE: WeekdayMatch = () => true

export const weekdaySet = (weekdays: readonly number[]): WeekdayMatch => {
  const selected = new Set(weekdays)
  return (date) => selected.has(date.dayOfWeek)
}

export const nextMatchingTarget = (time: Temporal.PlainTime, timeZone: string, now: number, matches: WeekdayMatch, afterDate?: Temporal.PlainDate): string | undefined => {
  let date = localDate(now, timeZone)
  const lastDate = localDate(MAX_FOUR_DIGIT_YEAR_MS, 'UTC').add({ days: 1 })
  if (afterDate !== undefined && Temporal.PlainDate.compare(date, afterDate) <= 0) {
    date = afterDate.add({ days: 1 })
  }
  for (; Temporal.PlainDate.compare(date, lastDate) <= 0; date = date.add({ days: 1 })) {
    if (!matches(date)) continue
    const target = resolveLocalInstant(date.toPlainDateTime(time), timeZone)
    if (target === undefined) continue
    if (target > MAX_FOUR_DIGIT_YEAR_MS) return undefined
    if (target >= MIN_FOUR_DIGIT_YEAR_MS && target > now) return new Date(target).toISOString()
  }
  return undefined
}

export const latestDueOccurrence = (timeZone: string, matches: WeekdayMatch, time: Temporal.PlainTime, acceptedAt: number, savedTarget: number): number => {
  let date = localDate(acceptedAt, 'UTC').add({ days: 1 })
  for (; ; date = date.subtract({ days: 1 })) {
    if (!matches(date)) continue
    const candidate = resolveLocalInstant(date.toPlainDateTime(time), timeZone)
    if (candidate === undefined || candidate > acceptedAt) continue
    return Math.max(candidate, savedTarget)
  }
}

export const acceptedDecision = (selector: string, acceptedAt: number): number => {
  if (!inFourDigitYearRange(acceptedAt)) {
    throw new ScheduleLogError(`${selector} acceptedAt must be a representable four-digit-year instant`)
  }
  return acceptedAt
}

export const nextDailyTarget = (time: Temporal.PlainTime, timeZone: string, now: number, afterDate?: Temporal.PlainDate): string | undefined => {
  return nextMatchingTarget(time, timeZone, now, EVERY_DATE, afterDate)
}

export const resolveDailyOccurrence = (record: DailyScheduleRecord, acceptedAt: number): RecurringOccurrence => {
  const decision = acceptedDecision('daily', acceptedAt)
  const savedTarget = Date.parse(record.scheduledAt)
  if (decision < savedTarget) throw new ScheduleLogError('daily dispatch cannot precede the active scheduledAt')
  const time = dailyTime(record.time)
  const occurrence = latestDueOccurrence(record.timeZone, EVERY_DATE, time, decision, savedTarget)
  const occurrenceAt = new Date(occurrence).toISOString()
  const nextScheduledAt = nextDailyTarget(time, record.timeZone, decision, localDate(occurrence, record.timeZone))
  return Object.freeze(nextScheduledAt === undefined ? { occurrenceAt } : { occurrenceAt, nextScheduledAt })
}

export const nextWeeklyTarget = (time: Temporal.PlainTime, timeZone: string, weekdays: readonly number[], now: number, afterDate?: Temporal.PlainDate): string | undefined => {
  return nextMatchingTarget(time, timeZone, now, weekdaySet(weekdays), afterDate)
}

export const resolveWeeklyOccurrence = (record: WeeklyScheduleRecord, acceptedAt: number): RecurringOccurrence => {
  const decision = acceptedDecision('weekly', acceptedAt)
  const savedTarget = Date.parse(record.scheduledAt)
  if (decision < savedTarget) throw new ScheduleLogError('weekly dispatch cannot precede the active scheduledAt')
  const time = weeklyTime(record.time)
  const weekdays = normalizeWeekdays(record.weekdays)
  const occurrence = latestDueOccurrence(record.timeZone, weekdaySet(weekdays), time, decision, savedTarget)
  const occurrenceAt = new Date(occurrence).toISOString()
  const nextScheduledAt = nextWeeklyTarget(time, record.timeZone, weekdays, decision, localDate(occurrence, record.timeZone))
  return Object.freeze(nextScheduledAt === undefined ? { occurrenceAt } : { occurrenceAt, nextScheduledAt })
}

export const cronDateMatch = (parsed: ParsedCronExpression): WeekdayMatch => {
  const months = new Set(parsed.months)
  const daysOfMonth = new Set(parsed.daysOfMonth)
  const daysOfWeek = new Set(parsed.daysOfWeek)
  const dayOfMonthRestricted = !parsed.dayOfMonthStar
  const dayOfWeekRestricted = !parsed.dayOfWeekStar
  return (date) => {
    if (!months.has(date.month)) return false
    const dayOfMonth = daysOfMonth.has(date.day)
    const dayOfWeek = daysOfWeek.has(date.dayOfWeek % 7)
    if (dayOfMonthRestricted && dayOfWeekRestricted) return dayOfMonth || dayOfWeek
    return dayOfMonth && dayOfWeek
  }
}

export const cronTimes = (parsed: ParsedCronExpression): readonly Temporal.PlainTime[] => {
  const times: Temporal.PlainTime[] = []
  for (const hour of parsed.hours) {
    for (const minute of parsed.minutes) times.push(Temporal.PlainTime.from({ hour, minute }))
  }
  return times
}

export const nextCronTarget = (parsed: ParsedCronExpression, timeZone: string, floor: number): string | undefined => {
  const times = cronTimes(parsed)
  const matches = cronDateMatch(parsed)
  const months = new Set(parsed.months)
  const firstDate = localDate(floor, timeZone)
  let date = firstDate
  const floorTime = Temporal.Instant.fromEpochMilliseconds(floor).toZonedDateTimeISO(timeZone).toPlainTime()
  const ceiling = localDate(MAX_FOUR_DIGIT_YEAR_MS, 'UTC').add({ days: 1 })
  const horizon = date.add({ years: CRON_SEARCH_HORIZON_YEARS })
  const lastDate = Temporal.PlainDate.compare(horizon, ceiling) < 0 ? horizon : ceiling
  while (Temporal.PlainDate.compare(date, lastDate) <= 0) {
    if (!months.has(date.month)) {
      date = date.add({ months: 1 }).with({ day: 1 })
      continue
    }
    if (matches(date)) {
      for (const time of times) {
        if (date.equals(firstDate) && Temporal.PlainTime.compare(time, floorTime) < 0) continue
        const target = resolveLocalInstant(date.toPlainDateTime(time), timeZone)
        if (target === undefined) continue
        if (target > MAX_FOUR_DIGIT_YEAR_MS) return undefined
        if (target >= MIN_FOUR_DIGIT_YEAR_MS && target > floor) return new Date(target).toISOString()
      }
    }
    date = date.add({ days: 1 })
  }
  return undefined
}

export const latestCronOccurrence = (parsed: ParsedCronExpression, timeZone: string, decision: number, savedTarget: number): number => {
  const times = cronTimes(parsed)
  const matches = cronDateMatch(parsed)
  const months = new Set(parsed.months)
  let date = localDate(decision, 'UTC').add({ days: 1 })
  const floorDate = localDate(MIN_FOUR_DIGIT_YEAR_MS, timeZone)
  const horizon = date.subtract({ years: CRON_SEARCH_HORIZON_YEARS })
  const firstDate = Temporal.PlainDate.compare(horizon, floorDate) > 0 ? horizon : floorDate
  while (Temporal.PlainDate.compare(date, firstDate) >= 0) {
    if (!months.has(date.month)) {
      date = date.with({ day: 1 }).subtract({ days: 1 })
      continue
    }
    if (matches(date)) {
      const earliest = times.reduce<number | undefined>((found, time) => found ?? resolveLocalInstant(date.toPlainDateTime(time), timeZone), undefined)
      if (earliest !== undefined && earliest > decision) {
        date = date.subtract({ days: 1 })
        continue
      }
      for (const time of [...times].reverse()) {
        const candidate = resolveLocalInstant(date.toPlainDateTime(time), timeZone)
        if (candidate === undefined || candidate > decision || candidate < MIN_FOUR_DIGIT_YEAR_MS) continue
        return Math.max(candidate, savedTarget)
      }
    }
    date = date.subtract({ days: 1 })
  }
  return savedTarget
}

export const resolveCronOccurrence = (record: CronScheduleRecord, acceptedAt: number): RecurringOccurrence => {
  const decision = acceptedDecision('cron', acceptedAt)
  const savedTarget = Date.parse(record.scheduledAt)
  if (decision < savedTarget) throw new ScheduleLogError('cron dispatch cannot precede the active scheduledAt')
  const parsed = parseCronExpression(record.expression)
  const occurrence = latestCronOccurrence(parsed, record.timeZone, decision, savedTarget)
  const occurrenceAt = new Date(occurrence).toISOString()
  const nextScheduledAt = nextCronTarget(parsed, record.timeZone, decision)
  return Object.freeze(nextScheduledAt === undefined ? { occurrenceAt } : { occurrenceAt, nextScheduledAt })
}

export const isRecurringScheduleRecord = (record: ScheduleRecord): record is RecurringScheduleRecord => {
  return record.kind === 'every' || record.kind === 'daily' || record.kind === 'weekly' || record.kind === 'cron'
}

export const resolveRecurringOccurrence = (record: RecurringScheduleRecord, acceptedAt: number): RecurringOccurrence => {
  switch (record.kind) {
    case 'every':
      return resolveEveryOccurrence(record, acceptedAt)
    case 'daily':
      return resolveDailyOccurrence(record, acceptedAt)
    case 'weekly':
      return resolveWeeklyOccurrence(record, acceptedAt)
    case 'cron':
      return resolveCronOccurrence(record, acceptedAt)
  }
}
