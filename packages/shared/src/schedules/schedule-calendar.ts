/**
 * Module: schedules/schedule-calendar
 * Responsibility: ISO local calendar, offset instant and IANA time-zone parsing for schedule validation.
 * Boundary: pure Intl and proleptic Gregorian parsing/formatting; schedule error translation stays in schedule-validation.
 */
import { civilDateTimeAt, civilToEpoch, formatLocalDateTime, isValidCalendarDateTime, MAX_INSTANT_MS, resolveZoneLocal, type LocalCalendarTime } from './schedule-zone.js'
import { parseInstantEpochMilliseconds, resolveTimeZoneArgument } from './schedule-instant.js'
import { checkDayIndex, checkInstantRange, resolveLocalTimeFields } from './schedule-fields.js'

export type { LocalCalendarTime } from './schedule-zone.js'

/** Minimum representable epoch millisecond for a four-digit RFC 3339 year. */
export const MIN_FOUR_DIGIT_YEAR_MS = Date.parse('0001-01-01T00:00:00.000Z')

/** Maximum representable epoch millisecond for a four-digit RFC 3339 year. */
export const MAX_FOUR_DIGIT_YEAR_MS = Date.parse('9999-12-31T23:59:59.999Z')

/** Fill a local date-time control without reinterpreting UTC clock fields in another zone. */
export const formatScheduleLocalDateTime = (instant: string, timeZone: string): string => {
  const epoch = parseInstantEpochMilliseconds(instant)
  const zone = resolveTimeZoneArgument(timeZone)
  return formatLocalDateTime(zone.kind === 'offset' ? civilDateTimeAt('UTC', epoch + zone.milliseconds) : civilDateTimeAt(zone.name, epoch))
}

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

const DAY_MS = 86_400_000
const MIN_LOCAL_TIME_MS = -(MAX_INSTANT_MS + DAY_MS) + 1
const MAX_LOCAL_TIME_MS = MAX_INSTANT_MS + DAY_MS - 1

/** Rejection reason for an explicit-offset or UTC instant input. */
export type InstantRejection = 'not_rfc3339' | 'out_of_range' | 'not_a_calendar_date' | 'invalid_numeric_offset'

/** Rejection reason for a local calendar date-time input. */
export type LocalCalendarRejection = 'malformed' | 'out_of_range' | 'not_a_calendar_date'

/** Rejection reason for a schedule time-zone input. */
export type TimeZoneRejection = 'blank' | 'padded' | 'not_area_location' | 'unsupported' | 'not_canonical_shape'

/** Result of parsing a UTC or numeric-offset instant. */
export type InstantResult =
  | {
      readonly kind: 'accepted'
      readonly epoch: number
    }
  | {
      readonly kind: 'rejected'
      readonly reason: InstantRejection
    }

/** Result of parsing a local calendar date and clock time. */
export type LocalCalendarResult =
  | {
      readonly kind: 'accepted'
      readonly time: LocalCalendarTime
    }
  | {
      readonly kind: 'rejected'
      readonly reason: LocalCalendarRejection
    }

/** Result of parsing and resolving an IANA time zone. */
export type TimeZoneResult =
  | {
      readonly kind: 'accepted'
      readonly timeZone: string
    }
  | {
      readonly kind: 'rejected'
      readonly reason: TimeZoneRejection
      readonly cause?: unknown
    }

/** Construct a frozen rejection result with its exact reason code. */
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

/** Return whether an epoch millisecond value stays inside the four-digit-year range. */
export const inFourDigitYearRange = (epoch: number): boolean => {
  return Number.isSafeInteger(epoch) && epoch >= MIN_FOUR_DIGIT_YEAR_MS && epoch <= MAX_FOUR_DIGIT_YEAR_MS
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

/** Parse a local ISO calendar date and clock time without applying any time zone. */
export const parseLocalCalendar = (date: string, time: string): LocalCalendarResult => {
  const dateGroups = LOCAL_DATE.exec(date)?.groups
  const timeGroups = LOCAL_TIME.exec(time)?.groups
  if (dateGroups === undefined || timeGroups === undefined) return rejected('malformed')
  const parts = calendarFields(dateGroups, timeGroups)
  if (parts.year === 0 || parts.hour > 23 || parts.minute > 59 || parts.second > 59) return rejected('out_of_range')
  if (!isValidCalendarDateTime(parts)) return rejected('not_a_calendar_date')
  return Object.freeze({ kind: 'accepted', time: parts })
}

/** Parse an RFC 3339 instant with either a Z marker or an explicit numeric offset. */
export const parseOffsetInstant = (value: string): InstantResult => {
  const groups = OFFSET_INSTANT.exec(value)?.groups
  if (groups === undefined) return rejected('not_rfc3339')
  const parts = calendarFields(groups, groups)
  if (parts.year === 0 || parts.hour > 23 || parts.minute > 59 || parts.second > 59) return rejected('out_of_range')
  if (!isValidCalendarDateTime(parts)) return rejected('not_a_calendar_date')
  const localEpoch = civilToEpoch(parts)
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

/** Format an epoch as a UTC RFC 3339 instant when it remains inside the four-digit-year range. */
export const formatFourDigitYearInstant = (epoch: number): string | undefined => {
  if (!inFourDigitYearRange(epoch)) return undefined
  const instant = new Date(epoch).toISOString()
  if (!UTC_INSTANT.test(instant)) return undefined
  return instant
}

/** Parse and canonicalize an IANA Area/Location time zone or UTC. */
export const parseScheduleTimeZone = (value: string): TimeZoneResult => {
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

/** Resolve a local calendar time in a time zone, rejecting gaps and ambiguous mismatches. */
export const resolveLocalInstant = (time: LocalCalendarTime | string, timeZone: string): number | undefined => {
  const fields = resolveLocalTimeFields(time)
  const localEpoch = civilToEpoch(fields)
  if (localEpoch < MIN_LOCAL_TIME_MS || localEpoch > MAX_LOCAL_TIME_MS) throw new RangeError('date/time value is outside of supported range')
  const zone = resolveTimeZoneArgument(timeZone)
  if (zone.kind === 'offset') {
    const instant = localEpoch - zone.milliseconds
    checkDayIndex(instant)
    checkInstantRange(instant)
    return instant
  }
  checkDayIndex(localEpoch)
  if (zone.name === 'UTC') {
    checkInstantRange(localEpoch)
    return localEpoch
  }
  return resolveZoneLocal(zone.name, fields)
}
