import { type ParsedCronExpression, parseCronExpression } from './cron-expression.js'
import { parseRruleExpression, resolveRruleOccurrenceFrom } from './rrule-expression.js'
import {
  CRON_SEARCH_HORIZON_YEARS,
  MAX_FOUR_DIGIT_YEAR_MS,
  MIN_FOUR_DIGIT_YEAR_MS,
  ScheduleLogError,
  dailyTime,
  inFourDigitYearRange,
  normalizeWeekdays,
  weeklyTime,
  type PlainTimeValue,
} from './schedule-validation.js'
import type {
  CronScheduleRecord,
  DailyScheduleRecord,
  EveryScheduleRecord,
  RecurringOccurrence,
  RecurringScheduleRecord,
  RruleScheduleRecord,
  ScheduleRecord,
  WeeklyScheduleRecord,
} from './schedule.js'
import {
  addCivilYears,
  civilDateAt,
  civilDateTimeAt,
  civilFromDays,
  clockMilliseconds,
  daysFromCivil,
  localDayNumber,
  resolveZoneInstant,
  utcDayNumber,
  weekdayFromDayNumber,
  type CivilDate,
  type ClockTime,
} from './schedule-zone.js'

type EveryOccurrenceInput = Pick<EveryScheduleRecord, 'everySeconds' | 'scheduledAt'>

type DayMatch = (day: number, date: CivilDate) => boolean

const toClock = (time: PlainTimeValue): ClockTime => ({ hour: time.hour, minute: time.minute, second: time.second, millisecond: time.millisecond })
const dayOfCivil = (date: CivilDate): number => daysFromCivil(date.year, date.month, date.day)
const maxSearchDay = (): number => daysFromCivil(10000, 1, 1)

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

const EVERY_DATE: DayMatch = () => true

const weekdaySet = (weekdays: readonly number[]): DayMatch => {
  const selected = new Set(weekdays)
  return (day) => selected.has(weekdayFromDayNumber(day))
}

const nextMatchingTarget = (clock: ClockTime, timeZone: string, now: number, matches: DayMatch, afterDay?: number): string | undefined => {
  const first = civilDateAt(timeZone, now)
  const lastDay = maxSearchDay()
  let day = dayOfCivil(first)
  if (afterDay !== undefined && day <= afterDay) day = afterDay + 1
  for (; day <= lastDay; day += 1) {
    const date = civilFromDays(day)
    if (!matches(day, date)) continue
    const target = resolveZoneInstant(timeZone, date, clock)
    if (target === undefined) continue
    if (target > MAX_FOUR_DIGIT_YEAR_MS) return undefined
    if (target >= MIN_FOUR_DIGIT_YEAR_MS && target > now) return new Date(target).toISOString()
  }
  return undefined
}

const latestDueOccurrence = (timeZone: string, matches: DayMatch, clock: ClockTime, acceptedAt: number, savedTarget: number): number => {
  let day = utcDayNumber(acceptedAt) + 1
  for (;;) {
    const date = civilFromDays(day)
    if (matches(day, date)) {
      const candidate = resolveZoneInstant(timeZone, date, clock)
      if (candidate !== undefined && candidate <= acceptedAt) return Math.max(candidate, savedTarget)
    }
    day -= 1
  }
}

const acceptedDecision = (selector: string, acceptedAt: number): number => {
  if (!inFourDigitYearRange(acceptedAt)) {
    throw new ScheduleLogError(`${selector} acceptedAt must be a representable four-digit-year instant`)
  }
  return acceptedAt
}

export const nextDailyTarget = (time: PlainTimeValue, timeZone: string, now: number, afterDate?: CivilDate): string | undefined => {
  return nextMatchingTarget(toClock(time), timeZone, now, EVERY_DATE, afterDate === undefined ? undefined : dayOfCivil(afterDate))
}

const resolveCalendarOccurrence = (record: DailyScheduleRecord | WeeklyScheduleRecord, acceptedAt: number): RecurringOccurrence => {
  const decision = acceptedDecision(record.kind, acceptedAt)
  const savedTarget = Date.parse(record.scheduledAt)
  if (decision < savedTarget) throw new ScheduleLogError(`${record.kind} dispatch cannot precede the active scheduledAt`)
  const clock = toClock(record.kind === 'daily' ? dailyTime(record.time) : weeklyTime(record.time))
  const matches = record.kind === 'daily' ? EVERY_DATE : weekdaySet(normalizeWeekdays(record.weekdays))
  const occurrence = latestDueOccurrence(record.timeZone, matches, clock, decision, savedTarget)
  const occurrenceAt = new Date(occurrence).toISOString()
  const nextScheduledAt = nextMatchingTarget(clock, record.timeZone, decision, matches, localDayNumber(record.timeZone, occurrence))
  return Object.freeze(nextScheduledAt === undefined ? { occurrenceAt } : { occurrenceAt, nextScheduledAt })
}

export const resolveDailyOccurrence = (record: DailyScheduleRecord, acceptedAt: number): RecurringOccurrence => resolveCalendarOccurrence(record, acceptedAt)

export const nextWeeklyTarget = (time: PlainTimeValue, timeZone: string, weekdays: readonly number[], now: number, afterDate?: CivilDate): string | undefined =>
  nextMatchingTarget(toClock(time), timeZone, now, weekdaySet(weekdays), afterDate === undefined ? undefined : dayOfCivil(afterDate))

export const resolveWeeklyOccurrence = (record: WeeklyScheduleRecord, acceptedAt: number): RecurringOccurrence => resolveCalendarOccurrence(record, acceptedAt)

const cronTimes = (parsed: ParsedCronExpression): readonly ClockTime[] => {
  return parsed.hours.flatMap((hour) => parsed.minutes.map((minute) => ({ hour, minute, second: 0, millisecond: 0 })))
}

interface CronMetadata {
  readonly times: readonly ClockTime[]
  readonly months: Set<number>
  readonly matches: DayMatch
}

const cronMetadataCache = new WeakMap<ParsedCronExpression, CronMetadata>()

const cronMetadata = (parsed: ParsedCronExpression): CronMetadata => {
  const cached = cronMetadataCache.get(parsed)
  if (cached !== undefined) return cached
  const months = new Set(parsed.months)
  const daysOfMonth = new Set(parsed.daysOfMonth)
  const daysOfWeek = new Set(parsed.daysOfWeek)
  const dayOfMonthRestricted = !parsed.dayOfMonthStar
  const dayOfWeekRestricted = !parsed.dayOfWeekStar
  const matches: DayMatch = (day, date) => {
    if (!months.has(date.month)) return false
    const dayOfMonth = daysOfMonth.has(date.day)
    const dayOfWeek = daysOfWeek.has(weekdayFromDayNumber(day) % 7)
    if (dayOfMonthRestricted && dayOfWeekRestricted) return dayOfMonth || dayOfWeek
    return dayOfMonth && dayOfWeek
  }
  const metadata = { times: cronTimes(parsed), months, matches }
  cronMetadataCache.set(parsed, metadata)
  return metadata
}

export const nextCronTarget = (parsed: ParsedCronExpression, timeZone: string, floor: number): string | undefined => {
  const { times, months, matches } = cronMetadata(parsed)
  const first = civilDateAt(timeZone, floor)
  const firstDay = dayOfCivil(first)
  let day = firstDay
  const floorClock = clockMilliseconds(civilDateTimeAt(timeZone, floor))
  const horizon = addCivilYears(first, CRON_SEARCH_HORIZON_YEARS)
  const lastDay = Math.min(dayOfCivil(horizon), maxSearchDay())
  while (day <= lastDay) {
    const date = civilFromDays(day)
    if (!months.has(date.month)) {
      day = daysFromCivil(date.month === 12 ? date.year + 1 : date.year, date.month === 12 ? 1 : date.month + 1, 1)
      continue
    }
    if (matches(day, date)) {
      for (const time of times) {
        if (day === firstDay && clockMilliseconds(time) < floorClock) continue
        const target = resolveZoneInstant(timeZone, date, time)
        if (target === undefined) continue
        if (target > MAX_FOUR_DIGIT_YEAR_MS) return undefined
        if (target >= MIN_FOUR_DIGIT_YEAR_MS && target > floor) return new Date(target).toISOString()
      }
    }
    day += 1
  }
  return undefined
}

const latestCronOccurrence = (parsed: ParsedCronExpression, timeZone: string, decision: number, savedTarget: number): number => {
  const { times, months, matches } = cronMetadata(parsed)
  let day = utcDayNumber(decision) + 1
  const floorDate = civilDateAt(timeZone, MIN_FOUR_DIGIT_YEAR_MS)
  const horizon = addCivilYears(civilFromDays(day), -CRON_SEARCH_HORIZON_YEARS)
  const firstDay = Math.max(dayOfCivil(horizon), dayOfCivil(floorDate))
  while (day >= firstDay) {
    const date = civilFromDays(day)
    if (!months.has(date.month)) {
      day = daysFromCivil(date.year, date.month, 1) - 1
      continue
    }
    if (matches(day, date)) {
      const earliest = times.reduce<number | undefined>((found, time) => found ?? resolveZoneInstant(timeZone, date, time), undefined)
      if (earliest !== undefined && earliest > decision) {
        day -= 1
        continue
      }
      for (let index = times.length - 1; index >= 0; index -= 1) {
        const candidate = resolveZoneInstant(timeZone, date, times[index]!)
        if (candidate === undefined || candidate > decision || candidate < MIN_FOUR_DIGIT_YEAR_MS) continue
        return Math.max(candidate, savedTarget)
      }
    }
    day -= 1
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

export const resolveRruleOccurrence = (record: RruleScheduleRecord, acceptedAt: number): RecurringOccurrence => {
  const decision = acceptedDecision('rrule', acceptedAt)
  const savedTarget = Date.parse(record.scheduledAt)
  if (decision < savedTarget) throw new ScheduleLogError('rrule dispatch cannot precede the active scheduledAt')
  const parsed = parseRruleExpression(record.expression)
  return Object.freeze(resolveRruleOccurrenceFrom(parsed, record.dtstart, record.timeZone, decision, savedTarget))
}

export const isRecurringScheduleRecord = (record: ScheduleRecord): record is RecurringScheduleRecord => {
  return record.kind === 'every' || record.kind === 'daily' || record.kind === 'weekly' || record.kind === 'cron' || record.kind === 'rrule'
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
    case 'rrule':
      return resolveRruleOccurrence(record, acceptedAt)
  }
}
