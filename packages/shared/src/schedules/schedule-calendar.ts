/**
 * Module: schedules/schedule-calendar
 * Responsibility: Temporal-backed ISO local calendar, offset instant and IANA time-zone parsing.
 * Boundary: thin Temporal adapters preserving rejection reasons and schedule error translation.
 */
import { Temporal } from '@js-temporal/polyfill'
import { clockMilliseconds, daysFromCivil, MAX_INSTANT_MS, resolveZoneLocal, type LocalCalendarTime } from './schedule-zone.js'
import { resolveTimeZoneArgument } from './schedule-instant.js'
import { checkDayIndex, checkInstantRange, resolveLocalTimeFields } from './schedule-fields.js'

export type { LocalCalendarTime } from './schedule-zone.js'

/** Minimum representable epoch millisecond for a four-digit RFC 3339 year. */
export const MIN_FOUR_DIGIT_YEAR_MS = Date.parse('0001-01-01T00:00:00.000Z')

/** Maximum representable epoch millisecond for a four-digit RFC 3339 year. */
export const MAX_FOUR_DIGIT_YEAR_MS = Date.parse('9999-12-31T23:59:59.999Z')

/** Fill a local date-time control without reinterpreting UTC clock fields in another zone. */
export const formatScheduleLocalDateTime = (instant: string, timeZone: string): string => {
  const instantValue = Temporal.Instant.from(instant)
  const zone = resolveTimeZoneArgument(timeZone)
  if (zone.kind === 'offset') {
    return Temporal.Instant.fromEpochMilliseconds(instantValue.epochMilliseconds + zone.milliseconds)
      .toZonedDateTimeISO('UTC')
      .toPlainDateTime()
      .toString({ smallestUnit: 'millisecond' })
  }
  return instantValue.toZonedDateTimeISO(zone.name).toPlainDateTime().toString({ smallestUnit: 'millisecond' })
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
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

const DAY_MS = 86_400_000
const MIN_LOCAL_TIME_MS = -(MAX_INSTANT_MS + DAY_MS) + 1
const MAX_LOCAL_TIME_MS = MAX_INSTANT_MS + DAY_MS - 1

const validCalendarDate = (year: number, month: number, day: number): boolean => {
  const lastDay = month === 2 && year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : (MONTH_DAYS[month - 1] ?? 0)
  return month >= 1 && month <= 12 && day >= 1 && day <= lastDay
}

/** Rejection reason for an explicit-offset or UTC instant input. */
export type InstantRejection = 'not_rfc3339' | 'out_of_range' | 'not_a_calendar_date' | 'invalid_numeric_offset'

/** Rejection reason for a local calendar date-time input. */
export type LocalCalendarRejection = 'malformed' | 'out_of_range' | 'not_a_calendar_date'

/** Rejection reason for a schedule time-zone input. */
export type TimeZoneRejection = 'blank' | 'padded' | 'not_area_location' | 'unsupported' | 'not_canonical_shape'

/** Result of parsing a UTC or numeric-offset instant. */
export type InstantResult = { readonly kind: 'accepted'; readonly epoch: number } | { readonly kind: 'rejected'; readonly reason: InstantRejection }

/** Result of parsing a local calendar date and clock time. */
export type LocalCalendarResult = { readonly kind: 'accepted'; readonly time: LocalCalendarTime } | { readonly kind: 'rejected'; readonly reason: LocalCalendarRejection }

/** Result of parsing and resolving an IANA time zone. */
export type TimeZoneResult = { readonly kind: 'accepted'; readonly timeZone: string } | { readonly kind: 'rejected'; readonly reason: TimeZoneRejection; readonly cause?: unknown }

/** Construct a frozen rejection result with its exact reason code. */
export const rejected = <Reason extends string>(reason: Reason): { kind: 'rejected'; reason: Reason } => Object.freeze({ kind: 'rejected', reason } as const)

const fractionalMilliseconds = (value: string | undefined): number => (value === undefined ? 0 : Number(value.padEnd(3, '0')))

/** Return whether an epoch millisecond value stays inside the four-digit-year range. */
export const inFourDigitYearRange = (epoch: number): boolean => Number.isSafeInteger(epoch) && epoch >= MIN_FOUR_DIGIT_YEAR_MS && epoch <= MAX_FOUR_DIGIT_YEAR_MS

/** Parse a local ISO calendar date and clock time without applying any time zone. */
export const parseLocalCalendar = (date: string, time: string): LocalCalendarResult => {
  const dateGroups = LOCAL_DATE.exec(date)?.groups
  const timeGroups = LOCAL_TIME.exec(time)?.groups
  if (dateGroups === undefined || timeGroups === undefined) return rejected('malformed')
  const year = Number(dateGroups['year'])
  const month = Number(dateGroups['month'])
  const day = Number(dateGroups['day'])
  const hour = Number(timeGroups['hour'])
  const minute = Number(timeGroups['minute'])
  const second = Number(timeGroups['second'])
  if (year === 0 || hour > 23 || minute > 59 || second > 59) return rejected('out_of_range')
  if (!validCalendarDate(year, month, day)) return rejected('not_a_calendar_date')
  return Object.freeze({
    kind: 'accepted',
    time: { year, month, day, hour, minute, second, millisecond: fractionalMilliseconds(timeGroups['fraction']) },
  })
}

/** Parse an RFC 3339 instant with either a Z marker or an explicit numeric offset. */
export const parseOffsetInstant = (value: string): InstantResult => {
  const groups = OFFSET_INSTANT.exec(value)?.groups
  if (groups === undefined) return rejected('not_rfc3339')
  const year = Number(groups['year'])
  const month = Number(groups['month'])
  const day = Number(groups['day'])
  const hour = Number(groups['hour'])
  const minute = Number(groups['minute'])
  const second = Number(groups['second'])
  if (year === 0 || hour > 23 || minute > 59 || second > 59) return rejected('out_of_range')
  const offsetHour = groups['zone'] === 'Z' ? 0 : Number(groups['offsetHour'])
  const offsetMinute = groups['zone'] === 'Z' ? 0 : Number(groups['offsetMinute'])
  if (offsetHour > 23 || offsetMinute > 59 || (groups['sign'] === '-' && offsetHour === 0 && offsetMinute === 0)) return rejected('invalid_numeric_offset')
  if (!validCalendarDate(year, month, day)) return rejected('not_a_calendar_date')
  const offset = (groups['sign'] === '-' ? -1 : 1) * (offsetHour * 60 + offsetMinute) * 60_000
  const epoch = daysFromCivil(year, month, day) * DAY_MS + clockMilliseconds({ hour, minute, second, millisecond: fractionalMilliseconds(groups['fraction']) }) - offset
  return Object.freeze({ kind: 'accepted', epoch })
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
  const localEpoch = daysFromCivil(fields.year, fields.month, fields.day) * DAY_MS + clockMilliseconds(fields)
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
