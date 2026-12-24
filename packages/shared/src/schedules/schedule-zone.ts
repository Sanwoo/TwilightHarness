/**
 * Module: schedules/schedule-zone
 * Responsibility: Temporal-backed civil arithmetic, IANA zone conversion and bounded resolution caches.
 * Boundary: thin Temporal and memoization helpers preserving the schedule field contracts.
 */
import { Temporal } from '@js-temporal/polyfill'

/** Civil date without zone information. */
export interface CivilDate {
  readonly year: number
  readonly month: number
  readonly day: number
}

/** Parsed local calendar date-time fields without zone information. */
export interface LocalCalendarTime extends CivilDate {
  readonly hour: number
  readonly minute: number
  readonly second: number
  readonly millisecond: number
}

/** Clock fields shared by daily, weekly and cron occurrence resolution. */
export interface ClockTime {
  readonly hour: number
  readonly minute: number
  readonly second: number
  readonly millisecond: number
}

/** Resolved time-zone argument: IANA name or fixed UTC offset. */
export type TimeZoneSpec = { readonly kind: 'named'; readonly name: string } | { readonly kind: 'offset'; readonly milliseconds: number }

const DAY_MS = 86_400_000
const MAX_CACHE_ENTRIES = 4_096
const MAX_ZONE_DAY_CACHE_ENTRIES = 1_024
const MAX_CLOCK_CACHE_ENTRIES = 256
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
const MIN_CIVIL_YEAR = -271_821
const MAX_CIVIL_YEAR = 275_760
const MIN_CIVIL_DAYS = -100_000_001
const MAX_CIVIL_DAYS = 100_000_000

const isLeapYear = (year: number): boolean => year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)

const civilDayCount = (year: number, month: number, day: number): number => {
  const shiftedYear = month <= 2 ? year - 1 : year
  const era = Math.floor(shiftedYear / 400)
  const yearOfEra = shiftedYear - era * 400
  const dayOfYear = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1
  const dayOfEra = yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear
  return era * 146097 + dayOfEra - 719468
}

const validatedCivilDays = (year: number, month: number, day: number): number => {
  const lastDay = month === 2 && isLeapYear(year) ? 29 : (MONTH_DAYS[month - 1] ?? 0)
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day) || year < MIN_CIVIL_YEAR || year > MAX_CIVIL_YEAR || month < 1 || month > 12 || day < 1 || day > lastDay) {
    throw new RangeError(`invalid ISO calendar date: ${year}-${month}-${day}`)
  }
  const days = civilDayCount(year, month, day)
  if (days < MIN_CIVIL_DAYS || days > MAX_CIVIL_DAYS) throw new RangeError(`ISO calendar date out of supported range: ${year}-${month}-${day}`)
  return days
}

/** Days since 1970-01-01 in the proleptic Gregorian calendar. */
export const daysFromCivil = (year: number, month: number, day: number): number => validatedCivilDays(year, month, day)

/** Inverse of daysFromCivil. */
export const civilFromDays = (days: number): CivilDate => {
  if (!Number.isInteger(days) || days < MIN_CIVIL_DAYS || days > MAX_CIVIL_DAYS) throw new RangeError(`invalid ISO day count: ${days}`)
  const shifted = days + 719468
  const era = Math.floor(shifted / 146097)
  const dayOfEra = shifted - era * 146097
  const yearOfEra = Math.floor((dayOfEra - Math.floor(dayOfEra / 1460) + Math.floor(dayOfEra / 36524) - Math.floor(dayOfEra / 146096)) / 365)
  const year = yearOfEra + era * 400
  const dayOfYear = dayOfEra - (365 * yearOfEra + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100))
  const monthIndex = Math.floor((5 * dayOfYear + 2) / 153)
  const day = dayOfYear - Math.floor((153 * monthIndex + 2) / 5) + 1
  const month = monthIndex < 10 ? monthIndex + 3 : monthIndex - 9
  return { year: year + (month <= 2 ? 1 : 0), month, day }
}

/** ISO weekday number (1 = Monday through 7 = Sunday) for a day count. */
export const weekdayFromDayNumber = (days: number): number => ((((days + 3) % 7) + 7) % 7) + 1

/** Add years with Temporal's default `constrain` overflow for February 29. */
export const addCivilYears = (date: CivilDate, years: number): CivilDate => {
  validatedCivilDays(date.year, date.month, date.day)
  const year = date.year + years
  const day = date.month === 2 && date.day === 29 && !isLeapYear(year) ? 28 : date.day
  validatedCivilDays(year, date.month, day)
  return { year, month: date.month, day }
}

export const MAX_INSTANT_MS = 8_640_000_000_000_000
/** Pad a non-negative integer to a fixed width. */
export const pad = (value: number, width: number): string => String(value).padStart(width, '0')

/** Clock time as milliseconds since local midnight. */
export const clockMilliseconds = (time: ClockTime): number => time.hour * 3_600_000 + time.minute * 60_000 + time.second * 1000 + time.millisecond

/** Time-zone offset in milliseconds at one instant, derived through Temporal. */
export const zoneOffsetAt = (timeZone: string, epoch: number): number => {
  if (timeZone === 'UTC') return 0
  return Temporal.Instant.fromEpochMilliseconds(epoch).toZonedDateTimeISO(timeZone).offsetNanoseconds / 1_000_000
}

const plainDateTime = (time: LocalCalendarTime): Temporal.PlainDateTime => Temporal.PlainDateTime.from(time, { overflow: 'reject' })

const samePlainDateTime = (left: Temporal.PlainDateTime, time: LocalCalendarTime): boolean =>
  left.year === time.year &&
  left.month === time.month &&
  left.day === time.day &&
  left.hour === time.hour &&
  left.minute === time.minute &&
  left.second === time.second &&
  left.millisecond === time.millisecond

/** Resolve a local calendar time in a zone with `earlier` disambiguation; gaps return undefined. */
export const resolveZoneLocal = (timeZone: string, time: LocalCalendarTime): number | undefined => {
  const plain = plainDateTime(time)
  if (timeZone === 'UTC') return plain.toZonedDateTime('UTC').epochMilliseconds
  try {
    const zoned = Temporal.ZonedDateTime.from(
      { timeZone, year: time.year, month: time.month, day: time.day, hour: time.hour, minute: time.minute, second: time.second, millisecond: time.millisecond },
      { disambiguation: 'earlier' },
    )
    return samePlainDateTime(zoned.toPlainDateTime(), time) ? zoned.epochMilliseconds : undefined
  } catch {
    return undefined
  }
}

const dayInfos = new Map<string, Map<number, { readonly offset: number; readonly stable: boolean }>>()
const resolvedDays = new Map<string, Map<number, Map<number, number | null>>>()

const zoneDayCache = (timeZone: string): Map<number, { readonly offset: number; readonly stable: boolean }> => {
  let days = dayInfos.get(timeZone)
  if (days === undefined) {
    if (dayInfos.size >= 64) dayInfos.clear()
    days = new Map()
    dayInfos.set(timeZone, days)
  }
  return days
}

const dayInfo = (timeZone: string, day: number): { readonly offset: number; readonly stable: boolean } => {
  const days = zoneDayCache(timeZone)
  let info = days.get(day)
  if (info === undefined) {
    const midnight = day * DAY_MS
    const clamp = (epoch: number): number => Math.min(MAX_INSTANT_MS, Math.max(-MAX_INSTANT_MS, epoch))
    const before = zoneOffsetAt(timeZone, clamp(midnight - DAY_MS))
    const at = zoneOffsetAt(timeZone, clamp(midnight))
    const after = zoneOffsetAt(timeZone, clamp(midnight + DAY_MS))
    info = { offset: at, stable: before === at && at === after }
    if (!days.has(day) && days.size >= MAX_ZONE_DAY_CACHE_ENTRIES) days.clear()
    days.set(day, info)
  }
  return info
}

const resultCache = (timeZone: string, day: number): Map<number, number | null> => {
  let zoneDays = resolvedDays.get(timeZone)
  if (zoneDays === undefined) {
    if (resolvedDays.size >= 64) resolvedDays.clear()
    zoneDays = new Map()
    resolvedDays.set(timeZone, zoneDays)
  }
  let clocks = zoneDays.get(day)
  if (clocks === undefined) {
    clocks = new Map()
    if (zoneDays.size >= MAX_CACHE_ENTRIES) zoneDays.clear()
    zoneDays.set(day, clocks)
  }
  return clocks
}

/** Resolve a local date and clock time in a zone, memoizing per calendar day and clock. */
export const resolveZoneInstant = (timeZone: string, date: CivilDate, time: ClockTime): number | undefined => {
  const day = daysFromCivil(date.year, date.month, date.day)
  if (timeZone === 'UTC') return day * DAY_MS + clockMilliseconds(time)
  const clockMs = clockMilliseconds(time)
  const clocks = resultCache(timeZone, day)
  if (clocks.has(clockMs)) {
    const cached = clocks.get(clockMs)
    return cached === null ? undefined : cached!
  }
  if (clocks.size >= MAX_CLOCK_CACHE_ENTRIES) clocks.clear()
  const civil: LocalCalendarTime = { year: date.year, month: date.month, day: date.day, ...time }
  const info = dayInfo(timeZone, day)
  const fast = info.stable ? day * DAY_MS + clockMs - info.offset : undefined
  const value = fast !== undefined && samePlainDateTime(Temporal.Instant.fromEpochMilliseconds(fast).toZonedDateTimeISO(timeZone).toPlainDateTime(), civil) ? fast : resolveZoneLocal(timeZone, civil)
  clocks.set(clockMs, value ?? null)
  return value
}

const clockFromUtcEpoch = (epoch: number, day: number): LocalCalendarTime => {
  const time = epoch - day * DAY_MS
  return {
    ...civilFromDays(day),
    hour: Math.floor(time / 3_600_000),
    minute: Math.floor((time % 3_600_000) / 60_000),
    second: Math.floor((time % 60_000) / 1000),
    millisecond: time % 1000,
  }
}

/** Local civil date and wall clock at an instant, matching Temporal's zoned conversion. */
export const civilDateTimeAt = (timeZone: string, epoch: number): LocalCalendarTime => {
  if (timeZone === 'UTC') return clockFromUtcEpoch(epoch, utcDayNumber(epoch))
  const plain = Temporal.Instant.fromEpochMilliseconds(epoch).toZonedDateTimeISO(timeZone).toPlainDateTime()
  return { year: plain.year, month: plain.month, day: plain.day, hour: plain.hour, minute: plain.minute, second: plain.second, millisecond: plain.millisecond }
}

/** Local civil date at an instant. */
export const civilDateAt = (timeZone: string, epoch: number): CivilDate => {
  const date = civilDateTimeAt(timeZone, epoch)
  return { year: date.year, month: date.month, day: date.day }
}

/** Local day number of the civil date at an instant. */
export const localDayNumber = (timeZone: string, epoch: number): number => {
  if (timeZone === 'UTC') return utcDayNumber(epoch)
  const date = civilDateAt(timeZone, epoch)
  return daysFromCivil(date.year, date.month, date.day)
}

/** UTC civil date day number for an instant. */
export const utcDayNumber = (epoch: number): number => Math.floor(epoch / DAY_MS)
