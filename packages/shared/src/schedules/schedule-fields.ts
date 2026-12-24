/**
 * Module: schedules/schedule-fields
 * Responsibility: Temporal-backed PlainDateTime coercion, RFC 9557 parsing and schedule range guards.
 * Boundary: validates supported calendars and maps Temporal results to the local calendar contract.
 */
import { Temporal } from '@js-temporal/polyfill'
import { MAX_INSTANT_MS, type LocalCalendarTime } from './schedule-zone.js'

const DAY_MS = 86_400_000
const UNSUPPORTED_CALENDARS = new Set([
  'hebrew',
  'japanese',
  'islamic',
  'persian',
  'indian',
  'chinese',
  'dangi',
  'buddhist',
  'roc',
  'coptic',
  'ethiopic',
  'ethioaa',
  'ethiopic-amete-alem',
  'islamicc',
  'islamic-civil',
  'islamic-umalqura',
  'islamic-tbla',
  'islamic-rgsa',
])
const CALENDAR_DATE = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])(?:$|T)/
const CALENDAR_NAMES = new Set(['iso8601', 'gregory'])
const CALENDAR_ANNOTATION = /\[!?u-ca=([^\]]+)\]/g

const validateCalendar = (value: unknown): void => {
  if (value === undefined) return
  if (typeof value !== 'string') throw new TypeError(`expected a string, not ${String(value)}`)
  if (UNSUPPORTED_CALENDARS.has(value.toLowerCase())) throw new RangeError(`Unsupported calendar: ${value}`)
  if (!CALENDAR_NAMES.has(value.toLowerCase()) && !CALENDAR_DATE.test(value)) throw new RangeError(`invalid RFC 9557 string: ${value}`)
}

const validateAnnotations = (text: string): void => {
  for (const match of text.matchAll(CALENDAR_ANNOTATION)) {
    const value = match[1]!
    if (UNSUPPORTED_CALENDARS.has(value.toLowerCase()) || value.toLowerCase() === 'gregorian' || (!CALENDAR_NAMES.has(value.toLowerCase()) && !CALENDAR_DATE.test(value))) {
      throw new RangeError(`invalid calendar identifier ${value}`)
    }
  }
}

const toLocalCalendarTime = (plain: Temporal.PlainDateTime): LocalCalendarTime => ({
  year: plain.year,
  month: plain.month,
  day: plain.day,
  hour: plain.hour,
  minute: plain.minute,
  second: plain.second,
  millisecond: plain.millisecond,
})

export const checkDayIndex = (epoch: number): void => {
  const day = Math.floor(epoch / DAY_MS)
  if (day < -100_000_000 || day > 100_000_000) throw new RangeError('date/time value is outside the supported range')
}

export const checkInstantRange = (epoch: number): void => {
  if (epoch < -MAX_INSTANT_MS || epoch > MAX_INSTANT_MS) throw new RangeError('date/time value is outside of supported range')
}

/** Parse Temporal-compatible local calendar fields from a record or RFC 9557 string. */
export const resolveLocalTimeFields = (time: unknown): LocalCalendarTime => {
  if (typeof time === 'string') {
    validateAnnotations(time)
    return toLocalCalendarTime(Temporal.PlainDateTime.from(time, { overflow: 'reject' }))
  }
  if (time === null || (typeof time !== 'object' && typeof time !== 'function')) throw new TypeError(`expected a string, not ${String(time)}`)
  validateCalendar((time as { calendar?: unknown }).calendar)
  return toLocalCalendarTime(Temporal.PlainDateTime.from(time as Temporal.PlainDateTimeLike, { overflow: 'reject' }))
}
