import { Temporal } from '@js-temporal/polyfill'
import { LOCAL_CLOCK_PATTERN, MAX_TITLE_LENGTH } from './schedule-constants.js'
import type { LocalAtInput } from './schedule.js'
export { MAX_TITLE_LENGTH, MIN_EVERY_INTERVAL_SECONDS } from './schedule-constants.js'

export const MIN_FOUR_DIGIT_YEAR_MS = Date.parse('0001-01-01T00:00:00.000Z')

export const MAX_FOUR_DIGIT_YEAR_MS = Date.parse('9999-12-31T23:59:59.999Z')

/** Fill a local date-time control without reinterpreting UTC clock fields in another zone. */
export const formatScheduleLocalDateTime = (instant: string, timeZone: string): string =>
  Temporal.Instant.from(instant).toZonedDateTimeISO(timeZone).toPlainDateTime().toString({ smallestUnit: 'millisecond' })

const UTC_INSTANT = /^(?!0000)\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d\.\d{3}Z$/

const OFFSET_INSTANT = new RegExp(
  String.raw`^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})` +
    String.raw`T(?<hour>\d{2}):(?<minute>\d{2}):(?<second>\d{2})` +
    String.raw`(?:\.(?<fraction>\d{1,3}))?(?<zone>Z|(?<sign>[+-])` +
    String.raw`(?<offsetHour>\d{2}):(?<offsetMinute>\d{2}))$`,
)

const LOCAL_DATE = /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})$/

const LOCAL_TIME = /^(?<hour>\d{2}):(?<minute>\d{2}):(?<second>\d{2})(?:\.(?<fraction>\d{1,3}))?$/

const IANA_TIME_ZONE = /^[A-Za-z][A-Za-z0-9_+.-]*(?:\/[A-Za-z0-9_+.-]+)+$/

interface LocalCalendarTime {
  readonly year: number
  readonly month: number
  readonly day: number
  readonly hour: number
  readonly minute: number
  readonly second: number
  readonly millisecond: number
}

type InstantRejection = 'not_rfc3339' | 'out_of_range' | 'not_a_calendar_date' | 'invalid_numeric_offset'

type LocalCalendarRejection = 'malformed' | 'out_of_range' | 'not_a_calendar_date'

type TimeZoneRejection = 'blank' | 'padded' | 'not_area_location' | 'unsupported' | 'not_canonical_shape'

type InstantResult =
  | {
      readonly kind: 'accepted'
      readonly epoch: number
    }
  | {
      readonly kind: 'rejected'
      readonly reason: InstantRejection
    }

type LocalCalendarResult =
  | {
      readonly kind: 'accepted'
      readonly time: LocalCalendarTime
    }
  | {
      readonly kind: 'rejected'
      readonly reason: LocalCalendarRejection
    }

type TimeZoneResult =
  | {
      readonly kind: 'accepted'
      readonly timeZone: string
    }
  | {
      readonly kind: 'rejected'
      readonly reason: TimeZoneRejection
      readonly cause?: unknown
    }

export const rejected = <Reason extends string>(
  reason: Reason,
): {
  kind: 'rejected'
  reason: Reason
} => {
  return Object.freeze({ kind: 'rejected', reason } as const)
}

const groupNumber = (groups: Record<string, string | undefined>, name: string): number => {
  const value = groups[name]
  if (value === undefined) throw new TypeError(`missing required regex group ${name}`)
  return Number(value)
}

const fractionalMilliseconds = (value: string | undefined): number => {
  return value === undefined ? 0 : Number(value.padEnd(3, '0'))
}

export const inFourDigitYearRange = (epoch: number): boolean => {
  return Number.isSafeInteger(epoch) && epoch >= MIN_FOUR_DIGIT_YEAR_MS && epoch <= MAX_FOUR_DIGIT_YEAR_MS
}

const plainDateTime = (time: LocalCalendarTime): Temporal.PlainDateTime | undefined => {
  try {
    return Temporal.PlainDateTime.from(time, { overflow: 'reject' })
  } catch (error: unknown) {
    if (error instanceof RangeError) return undefined
    throw error
  }
}

const calendarFields = (dateGroups: Record<string, string | undefined>, timeGroups: Record<string, string | undefined>): LocalCalendarTime => ({
  year: groupNumber(dateGroups, 'year'),
  month: groupNumber(dateGroups, 'month'),
  day: groupNumber(dateGroups, 'day'),
  hour: groupNumber(timeGroups, 'hour'),
  minute: groupNumber(timeGroups, 'minute'),
  second: groupNumber(timeGroups, 'second'),
  millisecond: fractionalMilliseconds(timeGroups['fraction']),
})

const parseLocalCalendar = (date: string, time: string): LocalCalendarResult => {
  const dateMatch = LOCAL_DATE.exec(date)
  const timeMatch = LOCAL_TIME.exec(time)
  const dateGroups = dateMatch?.groups
  const timeGroups = timeMatch?.groups
  if (dateGroups === undefined || timeGroups === undefined) return rejected('malformed')
  const parts = calendarFields(dateGroups, timeGroups)
  if (parts.year === 0 || parts.hour > 23 || parts.minute > 59 || parts.second > 59) {
    return rejected('out_of_range')
  }
  if (plainDateTime(parts) === undefined) return rejected('not_a_calendar_date')
  return Object.freeze({ kind: 'accepted', time: parts })
}

const parseOffsetInstant = (value: string): InstantResult => {
  const groups = OFFSET_INSTANT.exec(value)?.groups
  if (groups === undefined) return rejected('not_rfc3339')
  const parts = calendarFields(groups, groups)
  if (parts.year === 0 || parts.hour > 23 || parts.minute > 59 || parts.second > 59) {
    return rejected('out_of_range')
  }
  const local = plainDateTime(parts)
  if (local === undefined) return rejected('not_a_calendar_date')
  const localEpoch = local.toZonedDateTime('UTC').epochMilliseconds
  if (groups['zone'] === 'Z') return Object.freeze({ kind: 'accepted', epoch: localEpoch })
  const offsetHour = groupNumber(groups, 'offsetHour')
  const offsetMinute = groupNumber(groups, 'offsetMinute')
  if (offsetHour > 23 || offsetMinute > 59 || (groups['sign'] === '-' && offsetHour === 0 && offsetMinute === 0)) {
    return rejected('invalid_numeric_offset')
  }
  const direction = groups['sign'] === '+' ? 1 : -1
  return Object.freeze({
    kind: 'accepted',
    epoch: localEpoch - direction * (offsetHour * 60 + offsetMinute) * 60000,
  })
}

const formatFourDigitYearInstant = (epoch: number): string | undefined => {
  if (!inFourDigitYearRange(epoch)) return undefined
  const instant = new Date(epoch).toISOString()
  if (!UTC_INSTANT.test(instant)) return undefined
  return instant
}

const parseScheduleTimeZone = (value: string): TimeZoneResult => {
  if (value.length === 0) return rejected('blank')
  if (value.trim() !== value) return rejected('padded')
  if (value !== 'UTC' && !IANA_TIME_ZONE.test(value)) return rejected('not_area_location')
  let canonical: string
  try {
    canonical = new Intl.DateTimeFormat('en-US', { timeZone: value }).resolvedOptions().timeZone
  } catch (error: unknown) {
    return Object.freeze({ kind: 'rejected', reason: 'unsupported', cause: error } as const)
  }
  if (canonical !== 'UTC' && !IANA_TIME_ZONE.test(canonical)) return rejected('not_canonical_shape')
  return Object.freeze({ kind: 'accepted', timeZone: canonical })
}

export const resolveLocalInstant = (time: LocalCalendarTime | Temporal.PlainDateTime, timeZone: string): number | undefined => {
  const local = time instanceof Temporal.PlainDateTime ? time : Temporal.PlainDateTime.from(time, { overflow: 'reject' })
  const zoned = local.toZonedDateTime(timeZone, { disambiguation: 'earlier' })
  return zoned.toPlainDateTime().equals(local) ? zoned.epochMilliseconds : undefined
}

export const CRON_SEARCH_HORIZON_YEARS = 400

const LOCAL_CLOCK_TIME = new RegExp(LOCAL_CLOCK_PATTERN)

export class ScheduleLogError extends Error {
  readonly code = 'corrupt_schedule_log' as const
  constructor(message: string) {
    super(message)
    this.name = 'ScheduleLogError'
  }
}

export class ScheduleInputError extends Error {
  readonly code: 'invalid_prompt' | 'invalid_selector' | 'invalid_rule' | 'invalid_time_zone' | 'not_future' | 'time_out_of_range' | 'frequency_too_high' | 'subagent_session'
  constructor(code: ScheduleInputError['code'], message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'ScheduleInputError'
    this.code = code
  }
}

export const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export const hasExactKeys = (value: Record<string, unknown>, expected: readonly string[]): boolean => {
  const allowed = new Set(expected)
  return expected.every((key) => key in value) && Object.keys(value).every((key) => allowed.has(key))
}

export const REQUIRED_TITLE_MESSAGE = 'title is required and must be non-empty after trimming.'

export const scheduleTitle = (title: string): string => {
  if (typeof title !== 'string' || title.trim().length === 0) {
    throw new ScheduleInputError('invalid_prompt', REQUIRED_TITLE_MESSAGE)
  }
  const normalized = title.trim()
  if (normalized.length > MAX_TITLE_LENGTH) {
    throw new ScheduleInputError('invalid_prompt', `title must be at most ${MAX_TITLE_LENGTH} characters.`)
  }
  return normalized
}

const timeZoneError = (reason: TimeZoneRejection, cause?: unknown): ScheduleInputError => {
  const options = cause === undefined ? undefined : { cause }
  switch (reason) {
    case 'blank':
    case 'padded':
    case 'not_area_location':
    case 'unsupported':
      return new ScheduleInputError('invalid_time_zone', 'time_zone must be UTC or a valid IANA Area/Location name.', options)
    case 'not_canonical_shape':
      return new ScheduleInputError('invalid_time_zone', 'time_zone must resolve to UTC or an IANA Area/Location name.', options)
    default: {
      const unreachable: never = reason
      return unreachable
    }
  }
}

export const canonicalizeTimeZone = (value: string): string => {
  const resolved = parseScheduleTimeZone(value)
  if (resolved.kind === 'rejected') throw timeZoneError(resolved.reason, resolved.cause)
  return resolved.timeZone
}

export const parseLocalAt = (value: LocalAtInput): LocalCalendarTime => {
  const parsed = parseLocalCalendar(value.date, value.time)
  if (parsed.kind === 'rejected') {
    throw new ScheduleInputError('invalid_rule', localCalendarDiagnostic(parsed.reason))
  }
  return parsed.time
}

const localCalendarDiagnostic = (reason: LocalCalendarRejection): string => {
  switch (reason) {
    case 'malformed':
      return 'Local at requires date YYYY-MM-DD and time HH:mm:ss with optional one-to-three digit milliseconds.'
    case 'not_a_calendar_date':
      return 'The at value must be a real ISO calendar date and time.'
    case 'out_of_range':
      return 'The local at value must be a real ISO calendar date and time.'
    default: {
      const unreachable: never = reason
      throw new Error(`unknown local calendar rejection ${String(unreachable)}`)
    }
  }
}

export const resolveLocalAt = (parts: LocalCalendarTime, timeZone: string): number => {
  const target = resolveLocalInstant(parts, timeZone)
  if (target === undefined) {
    throw new ScheduleInputError('invalid_rule', 'The local at time does not exist in the selected time zone.')
  }
  return target
}

export const futureInstant = (epoch: number, now: number): string => {
  const instant = formatFourDigitYearInstant(epoch)
  if (!Number.isSafeInteger(now) || instant === undefined) {
    throw new ScheduleInputError('time_out_of_range', 'The scheduled time must be representable as a four-digit-year RFC 3339 UTC instant.')
  }
  if (epoch <= now) {
    throw new ScheduleInputError('not_future', 'The scheduled time must be strictly in the future.')
  }
  return instant
}

export const parseAtOffsetInstant = (value: string): number => {
  const parsed = parseOffsetInstant(value)
  if (parsed.kind === 'accepted') return parsed.epoch
  switch (parsed.reason) {
    case 'not_rfc3339':
      throw new ScheduleInputError('invalid_rule', 'at must use YYYY-MM-DDTHH:mm:ss with optional 1-3 digit fractional seconds and an explicit Z or numeric offset.')
    case 'invalid_numeric_offset':
      throw new ScheduleInputError('invalid_rule', 'The at numeric offset is invalid.')
    case 'not_a_calendar_date':
    case 'out_of_range':
      throw new ScheduleInputError('invalid_rule', 'The at value must be a real ISO calendar date and time.')
    default: {
      const unreachable: never = parsed.reason
      throw new Error(`unknown instant rejection ${String(unreachable)}`)
    }
  }
}

const localClockTime = (value: string, selector: string): Temporal.PlainTime => {
  if (!LOCAL_CLOCK_TIME.test(value)) {
    throw new ScheduleInputError('invalid_rule', `${selector}.time must use HH:mm:ss with optional 1-3 fractional digits, without leap seconds or 24:00.`)
  }
  return Temporal.PlainTime.from(value)
}

export const dailyTime = (value: string): Temporal.PlainTime => {
  return localClockTime(value, 'daily')
}

export const weeklyTime = (value: string): Temporal.PlainTime => {
  return localClockTime(value, 'weekly')
}

export const normalizeWeekdays = (weekdays: unknown): number[] => {
  if (!Array.isArray(weekdays) || weekdays.length === 0) {
    throw new ScheduleInputError('invalid_rule', 'weekly.weekdays must be a non-empty array of ISO weekday numbers.')
  }
  const unique = new Set<number>()
  for (const weekday of weekdays as unknown[]) {
    if (typeof weekday !== 'number' || !Number.isInteger(weekday) || weekday < 1 || weekday > 7) {
      throw new ScheduleInputError('invalid_rule', 'Each weekly.weekdays entry must be an integer from 1 (Monday) through 7 (Sunday).')
    }
    if (unique.has(weekday)) {
      throw new ScheduleInputError('invalid_rule', `weekly.weekdays must not repeat weekday ${weekday}.`)
    }
    unique.add(weekday)
  }
  const ordered = [...unique].sort((left, right) => left - right)
  Object.freeze(ordered)
  return ordered
}
