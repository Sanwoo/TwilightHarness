/**
 * Module: schedules/schedule-validation
 * Responsibility: schedule input errors, title/time-zone/rule validation and calendar error translation.
 * Boundary: pure validation over shared schedule inputs; calendar parsing is delegated to schedule-calendar.
 */
import { LOCAL_CLOCK_PATTERN, MAX_TITLE_LENGTH } from './schedule-constants.js'
import type { LocalAtInput } from './schedule.js'
import { pad, type ClockTime } from './schedule-zone.js'
import {
  MAX_FOUR_DIGIT_YEAR_MS,
  MIN_FOUR_DIGIT_YEAR_MS,
  formatFourDigitYearInstant,
  formatScheduleLocalDateTime,
  inFourDigitYearRange,
  parseLocalCalendar,
  parseOffsetInstant,
  parseScheduleTimeZone,
  resolveLocalInstant,
  type LocalCalendarRejection,
  type LocalCalendarTime,
  type TimeZoneRejection,
} from './schedule-calendar.js'
export { MAX_TITLE_LENGTH, MIN_EVERY_INTERVAL_SECONDS } from './schedule-constants.js'
export { MAX_FOUR_DIGIT_YEAR_MS, MIN_FOUR_DIGIT_YEAR_MS, formatScheduleLocalDateTime, inFourDigitYearRange, resolveLocalInstant }

export const CRON_SEARCH_HORIZON_YEARS = 400

const LOCAL_CLOCK_TIME = new RegExp(LOCAL_CLOCK_PATTERN)

/** Error raised when a persisted schedule log cannot be accepted as a schedule fact. */
export class ScheduleLogError extends Error {
  readonly code = 'corrupt_schedule_log' as const
  constructor(message: string) {
    super(message)
    this.name = 'ScheduleLogError'
  }
}

/** Typed validation failure for user-supplied schedule selectors and fields. */
export class ScheduleInputError extends Error {
  readonly code:
    'invalid_prompt' | 'invalid_selector' | 'invalid_rule' | 'invalid_time_zone' | 'not_future' | 'time_out_of_range' | 'frequency_too_high' | 'subagent_session' | 'api_input_unsupported_target'
  constructor(code: ScheduleInputError['code'], message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'ScheduleInputError'
    this.code = code
  }
}

/** Return whether an unknown value is a non-null, non-array record. */
export const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Return whether a record contains every required key and no additional keys. */
export const hasExactKeys = (value: Record<string, unknown>, expected: readonly string[]): boolean => {
  const allowed = new Set(expected)
  return expected.every((key) => key in value) && Object.keys(value).every((key) => allowed.has(key))
}

export const REQUIRED_TITLE_MESSAGE = 'title is required and must be non-empty after trimming.'

/** Validate and normalize a non-empty, bounded schedule title. */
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

/** Validate and canonicalize a schedule time zone. */
export const canonicalizeTimeZone = (value: string): string => {
  const resolved = parseScheduleTimeZone(value)
  if (resolved.kind === 'rejected') throw timeZoneError(resolved.reason, resolved.cause)
  return resolved.timeZone
}

/** Validate a local schedule date-time input and return its calendar fields. */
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

/** Resolve a parsed local time in the given zone, rejecting nonexistent local times. */
export const resolveLocalAt = (parts: LocalCalendarTime, timeZone: string): number => {
  const target = resolveLocalInstant(parts, timeZone)
  if (target === undefined) {
    throw new ScheduleInputError('invalid_rule', 'The local at time does not exist in the selected time zone.')
  }
  return target
}

/** Format a future epoch as RFC 3339 while enforcing the four-digit-year and now constraints. */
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

/** Parse an explicit-offset RFC 3339 instant into epoch milliseconds. */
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

/** Validated local clock time with Temporal-compatible three-digit millisecond formatting. */
export interface PlainTimeValue extends ClockTime {
  toString(options?: { readonly fractionalSecondDigits?: number }): string
}

const clockText = (time: ClockTime, fractionalSecondDigits?: number): string => {
  const base = `${pad(time.hour, 2)}:${pad(time.minute, 2)}:${pad(time.second, 2)}`
  if (fractionalSecondDigits === 0 || (fractionalSecondDigits === undefined && time.millisecond === 0)) return base
  const fraction = pad(time.millisecond, 3)
  return fractionalSecondDigits !== undefined ? `${base}.${fraction.slice(0, fractionalSecondDigits)}` : `${base}.${fraction.replace(/0+$/u, '')}`
}

/** Parse a regex-validated HH:mm:ss[.fraction] value into a Temporal-compatible PlainTime substitute. */
const parseClockTime = (value: string): PlainTimeValue => {
  const hour = Number(value.slice(0, 2))
  const minute = Number(value.slice(3, 5))
  const second = Number(value.slice(6, 8))
  const millisecond = value.length > 8 ? Number(value.slice(9).padEnd(3, '0')) : 0
  const time: ClockTime = { hour, minute, second, millisecond }
  return Object.freeze({
    ...time,
    toString: (options?: { readonly fractionalSecondDigits?: number }): string => clockText(time, options?.fractionalSecondDigits),
  })
}

const localClockTime = (value: string, selector: string): PlainTimeValue => {
  if (!LOCAL_CLOCK_TIME.test(value)) {
    throw new ScheduleInputError('invalid_rule', `${selector}.time must use HH:mm:ss with optional 1-3 fractional digits, without leap seconds or 24:00.`)
  }
  return parseClockTime(value)
}

/** Validate a daily schedule local clock time. */
export const dailyTime = (value: string): PlainTimeValue => {
  return localClockTime(value, 'daily')
}

/** Validate a weekly schedule local clock time. */
export const weeklyTime = (value: string): PlainTimeValue => {
  return localClockTime(value, 'weekly')
}

/** Validate, deduplicate and sort ISO weekday numbers. */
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
