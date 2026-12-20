/**
 * Module: schedules/schedule-zone
 * Responsibility: proleptic Gregorian civil arithmetic, cached Intl-backed zone conversion and clock formatting.
 * Boundary: pure arithmetic and Intl helpers preserving the Temporal semantics consumed by schedule modules.
 */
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
const MAX_ZONE_CACHE_ENTRIES = 64
const MAX_ZONE_DAY_CACHE_ENTRIES = 1_024
const MAX_CLOCK_CACHE_ENTRIES = 256
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
const formatters = new Map<string, Intl.DateTimeFormat>()
const dayInfos = new Map<string, Map<number, { readonly offset: number; readonly stable: boolean }>>()
const resolvedDays = new Map<string, Map<number, Map<number, number | null>>>()

const formatter = (timeZone: string): Intl.DateTimeFormat => {
  let cached = formatters.get(timeZone)
  if (cached === undefined) {
    if (timeZone.length === 0 || timeZone.trim() !== timeZone) throw new RangeError(`Invalid time zone: ${timeZone}`)
    try {
      cached = new Intl.DateTimeFormat('en-us', {
        timeZone,
        hour12: false,
        era: 'short',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        second: 'numeric',
      })
    } catch {
      throw new RangeError(`Unrecognized time zone ${timeZone}`)
    }
    if (formatters.size >= MAX_ZONE_CACHE_ENTRIES) formatters.clear()
    formatters.set(timeZone, cached)
  }
  return cached
}

interface WallClock {
  readonly year: number
  readonly month: number
  readonly day: number
  readonly hour: number
  readonly minute: number
  readonly second: number
}

const parseWallClock = (text: string): WallClock => {
  const parts = text.split(/[^\w]+/)
  if (parts.length !== 7) throw new RangeError(`expected 7 parts in "${text}"`)
  const month = Number(parts[0])
  const day = Number(parts[1])
  const era = parts[3]!
  let year = Number(parts[2])
  if (era[0] === 'b' || era[0] === 'B') year = 1 - year
  else if (era[0] !== 'a' && era[0] !== 'A') throw new RangeError(`Unknown era ${era} in "${text}"`)
  const hour = parts[4] === '24' ? 0 : Number(parts[4])
  const minute = Number(parts[5])
  const second = Number(parts[6])
  if (![month, day, year, hour, minute, second].every(Number.isFinite)) throw new RangeError(`Invalid number in "${text}"`)
  return { year, month, day, hour, minute, second }
}

const wallClockAt = (timeZone: string, epoch: number): WallClock => parseWallClock(formatter(timeZone).format(epoch))

/** Whether a proleptic Gregorian year contains February 29. */
export const isLeapYear = (year: number): boolean => year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)

/** Number of days in a proleptic Gregorian month. */
export const daysInMonth = (year: number, month: number): number => {
  if (month === 2) return isLeapYear(year) ? 29 : 28
  return MONTH_DAYS[month - 1]!
}

/** Days since 1970-01-01 for a civil date (Howard Hinnant's algorithm). */
export const daysFromCivil = (year: number, month: number, day: number): number => {
  const shifted = year - (month <= 2 ? 1 : 0)
  const era = Math.floor(shifted / 400)
  const yearOfEra = shifted - era * 400
  const dayOfYear = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1
  const dayOfEra = yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear
  return era * 146097 + dayOfEra - 719468
}

/** Inverse of daysFromCivil. */
export const civilFromDays = (days: number): CivilDate => {
  const shifted = days + 719468
  const era = Math.floor(shifted / 146097)
  const dayOfEra = shifted - era * 146097
  const yearOfEra = Math.floor((dayOfEra - Math.floor(dayOfEra / 1460) + Math.floor(dayOfEra / 36524) - Math.floor(dayOfEra / 146096)) / 365)
  const year = yearOfEra + era * 400
  const dayOfYear = dayOfEra - (365 * yearOfEra + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100))
  const monthPart = Math.floor((5 * dayOfYear + 2) / 153)
  const day = dayOfYear - Math.floor((153 * monthPart + 2) / 5) + 1
  const month = monthPart < 10 ? monthPart + 3 : monthPart - 9
  return { year: year + (month <= 2 ? 1 : 0), month, day }
}

/** ISO weekday number (1 = Monday through 7 = Sunday) for a day count. */
export const weekdayFromDayNumber = (days: number): number => ((((days + 3) % 7) + 7) % 7) + 1

/** Add years with Temporal's default `constrain` overflow for February 29. */
export const addCivilYears = (date: CivilDate, years: number): CivilDate => {
  const year = date.year + years
  return { year, month: date.month, day: Math.min(date.day, daysInMonth(year, date.month)) }
}

export const MAX_INSTANT_MS = 8_640_000_000_000_000
const MIN_LOCAL_TIME_MS = -(MAX_INSTANT_MS + DAY_MS) + 1
const MAX_LOCAL_TIME_MS = MAX_INSTANT_MS + DAY_MS - 1

const inBounds = (value: number, low: number, high: number): boolean => value >= low && value <= high

/** Whether parsed fields describe a valid proleptic Gregorian date-time within Temporal's supported range. */
export const isValidCalendarDateTime = (time: LocalCalendarTime): boolean => {
  if (![time.year, time.month, time.day, time.hour, time.minute, time.second, time.millisecond].every(Number.isInteger)) return false
  return (
    inBounds(time.month, 1, 12) &&
    inBounds(time.day, 1, daysInMonth(time.year, time.month)) &&
    inBounds(time.hour, 0, 23) &&
    inBounds(time.minute, 0, 59) &&
    inBounds(time.second, 0, 59) &&
    inBounds(time.millisecond, 0, 999) &&
    inBounds(civilToEpoch(time), MIN_LOCAL_TIME_MS, MAX_LOCAL_TIME_MS)
  )
}

/** Pad a non-negative integer to a fixed width. */
export const pad = (value: number, width: number): string => String(value).padStart(width, '0')

/** Local epoch milliseconds for a civil date-time interpreted as UTC. */
export const civilToEpoch = (time: LocalCalendarTime): number =>
  daysFromCivil(time.year, time.month, time.day) * DAY_MS + time.hour * 3_600_000 + time.minute * 60_000 + time.second * 1000 + time.millisecond

/** Local ISO date-time with millisecond precision, matching Temporal's toString({ smallestUnit: 'millisecond' }). */
export const formatLocalDateTime = (time: LocalCalendarTime): string => {
  const year = time.year < 0 || time.year > 9999 ? `${time.year < 0 ? '-' : '+'}${pad(Math.abs(time.year), 6)}` : pad(time.year, 4)
  return `${year}-${pad(time.month, 2)}-${pad(time.day, 2)}T${pad(time.hour, 2)}:${pad(time.minute, 2)}:${pad(time.second, 2)}.${pad(time.millisecond, 3)}`
}

/** Clock time as milliseconds since local midnight. */
export const clockMilliseconds = (time: ClockTime): number => time.hour * 3_600_000 + time.minute * 60_000 + time.second * 1000 + time.millisecond

/** Time-zone offset in milliseconds at one instant, derived from the cached Intl formatter. */
export const zoneOffsetAt = (timeZone: string, epoch: number): number => {
  const wall = wallClockAt(timeZone, epoch)
  const millisecond = ((epoch % 1000) + 1000) % 1000
  return civilToEpoch({ ...wall, millisecond }) - epoch
}

const wallMatches = (timeZone: string, epoch: number, civil: LocalCalendarTime): boolean => {
  const wall = wallClockAt(timeZone, epoch)
  return wall.year === civil.year && wall.month === civil.month && wall.day === civil.day && wall.hour === civil.hour && wall.minute === civil.minute && wall.second === civil.second
}

/** Resolve a local calendar time in a zone with `earlier` disambiguation; gaps return undefined. */
export const resolveZoneLocal = (timeZone: string, time: LocalCalendarTime): number | undefined => {
  if (timeZone === 'UTC') return civilToEpoch(time)
  const base = civilToEpoch(time)
  const clamp = (epoch: number): number => Math.min(MAX_INSTANT_MS, Math.max(-MAX_INSTANT_MS, epoch))
  const offsets = new Set([zoneOffsetAt(timeZone, clamp(base - DAY_MS)), zoneOffsetAt(timeZone, base), zoneOffsetAt(timeZone, clamp(base + DAY_MS))])
  let earliest: number | undefined
  for (const offset of offsets) {
    const candidate = base - offset
    if (wallMatches(timeZone, candidate, time) && (earliest === undefined || candidate < earliest)) earliest = candidate
  }
  return earliest
}

const zoneDayCache = (timeZone: string): Map<number, { readonly offset: number; readonly stable: boolean }> => {
  let days = dayInfos.get(timeZone)
  if (days === undefined) {
    if (dayInfos.size >= MAX_ZONE_CACHE_ENTRIES) dayInfos.clear()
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
    const before = zoneOffsetAt(timeZone, midnight - DAY_MS)
    const at = zoneOffsetAt(timeZone, midnight)
    const after = zoneOffsetAt(timeZone, midnight + DAY_MS)
    info = { offset: at, stable: before === at && at === after }
    if (!days.has(day) && days.size >= MAX_ZONE_DAY_CACHE_ENTRIES) days.clear()
    days.set(day, info)
  }
  return info
}

const resultCache = (timeZone: string, day: number): Map<number, number | null> => {
  let zoneDays = resolvedDays.get(timeZone)
  if (zoneDays === undefined) {
    if (resolvedDays.size >= MAX_ZONE_CACHE_ENTRIES) resolvedDays.clear()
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
  const value = fast !== undefined && wallMatches(timeZone, fast, civil) ? fast : resolveZoneLocal(timeZone, civil)
  clocks.set(clockMs, value ?? null)
  return value
}

/** Local civil date and wall clock at an instant, matching Temporal's zoned conversion. */
export const civilDateTimeAt = (timeZone: string, epoch: number): LocalCalendarTime => {
  const millisecond = ((epoch % 1000) + 1000) % 1000
  const shifted = epoch + (timeZone === 'UTC' ? 0 : zoneOffsetAt(timeZone, epoch)) - millisecond
  const day = Math.floor(shifted / DAY_MS)
  const seconds = (shifted - day * DAY_MS) / 1000
  return {
    ...civilFromDays(day),
    hour: Math.floor(seconds / 3600),
    minute: Math.floor((seconds % 3600) / 60),
    second: seconds % 60,
    millisecond,
  }
}

/** Local civil date at an instant. */
export const civilDateAt = (timeZone: string, epoch: number): CivilDate => {
  const date = civilDateTimeAt(timeZone, epoch)
  return { year: date.year, month: date.month, day: date.day }
}

/** Local day number of the civil date at an instant. */
export const localDayNumber = (timeZone: string, epoch: number): number => {
  const date = civilDateAt(timeZone, epoch)
  return daysFromCivil(date.year, date.month, date.day)
}

/** UTC civil date day number for an instant. */
export const utcDayNumber = (epoch: number): number => Math.floor(epoch / DAY_MS)
