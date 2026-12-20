/**
 * Module: schedules/schedule-fields
 * Responsibility: Temporal-compatible PlainDateTime field coercion and RFC 9557 string parsing for schedule resolution.
 * Boundary: pure field/string validation helpers shared by schedule-calendar; no Intl zone logic.
 */
import { daysInMonth, MAX_INSTANT_MS, type LocalCalendarTime } from './schedule-zone.js'

const rangeMessage = (low: number, high: number, value: number): RangeError => new RangeError(`value out of range: ${low} <= ${value} <= ${high}`)

export const ranged = (value: number, low: number, high: number): number => {
  if (value < low || value > high) throw rangeMessage(low, high, value)
  return value
}

const numberValue = (value: unknown): number => {
  if (typeof value === 'bigint') throw new TypeError('Cannot convert BigInt to number')
  const numeric = Number(value)
  if (Number.isNaN(numeric) || !Number.isFinite(numeric)) throw new RangeError('invalid number value')
  const truncated = Math.trunc(numeric)
  return truncated === 0 ? 0 : truncated
}

const positiveValue = (value: unknown): number => {
  const numeric = numberValue(value)
  if (numeric <= 0) throw new RangeError('Cannot convert a number less than one to a positive integer')
  return numeric
}

const CALENDAR_NAMES = new Set(['iso8601', 'gregory'])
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

const unsupportedCalendar = (value: string): boolean => UNSUPPORTED_CALENDARS.has(value.toLowerCase())
const isCalendarString = (value: string): boolean => CALENDAR_NAMES.has(value.toLowerCase()) || CALENDAR_DATE.test(value)

const validateCalendar = (value: unknown): void => {
  if (value === undefined) return
  if (typeof value !== 'string') throw new TypeError(`expected a string, not ${String(value)}`)
  if (unsupportedCalendar(value)) throw new RangeError(`Unsupported calendar: ${value}`)
  if (!isCalendarString(value)) throw new RangeError(`invalid RFC 9557 string: ${value}`)
}

const validateAnnotationCalendar = (value: unknown): void => {
  if (typeof value !== 'string') throw new TypeError(`expected a string, not ${String(value)}`)
  if (unsupportedCalendar(value) || value.toLowerCase() === 'gregorian' || !isCalendarString(value)) throw new RangeError(`invalid calendar identifier ${value}`)
}

const monthCodeShape = (value: unknown): string => {
  const text = String(value)
  if (!/^M(?:(?!00)\d{2}L?|00L)$/.test(text)) throw new RangeError(`bad month code ${text}; must match M01-M99 or M00L-M99L`)
  return text
}

const monthCodeValue = (text: string, month: number | undefined): number => {
  if (text.length !== 3) throw new RangeError(`Invalid month code: ${text}`)
  const code = Number(text.slice(1))
  if (month !== undefined && month !== code) throw new RangeError(`monthCode ${text} and month ${month} must match if both are present`)
  if (code < 1 || code > 12) throw new RangeError(`Invalid monthCode: ${text}`)
  return code
}

const FIELD_KEYS = ['day', 'hour', 'microsecond', 'millisecond', 'minute', 'month', 'monthCode', 'nanosecond', 'second', 'year'] as const

const coerceField = (key: string, raw: unknown): unknown => (key === 'day' || key === 'month' ? positiveValue(raw) : key === 'monthCode' ? monthCodeShape(raw) : numberValue(raw))

const temporalFields = (time: LocalCalendarTime): LocalCalendarTime => {
  const record = time as LocalCalendarTime & Record<string, unknown>
  validateCalendar(record['calendar'])
  const values: Record<string, unknown> = { hour: 0, minute: 0, second: 0, millisecond: 0, microsecond: 0, nanosecond: 0 }
  for (const key of FIELD_KEYS) {
    const raw = record[key]
    if (raw !== undefined) values[key] = coerceField(key, raw)
  }
  if (values['year'] === undefined) throw new TypeError('year is required')
  if (values['day'] === undefined) throw new TypeError('day is required')
  if (values['month'] === undefined && values['monthCode'] === undefined) throw new TypeError('Either month or monthCode are required')
  const year = values['year'] as number
  const month = ranged(values['monthCode'] === undefined ? (values['month'] as number) : monthCodeValue(values['monthCode'] as string, values['month'] as number | undefined), 1, 12)
  const day = ranged(values['day'] as number, 1, daysInMonth(year, month))
  return {
    year,
    month,
    day,
    hour: ranged(values['hour'] as number, 0, 23),
    minute: ranged(values['minute'] as number, 0, 59),
    second: ranged(values['second'] as number, 0, 59),
    millisecond: ranged(values['millisecond'] as number, 0, 999),
  }
}

const DAY_MS = 86_400_000

export const checkDayIndex = (epoch: number): void => {
  const day = Math.floor(epoch / DAY_MS)
  if (day < -100_000_000 || day > 100_000_000) throw new RangeError('date/time value is outside the supported range')
}

export const checkInstantRange = (epoch: number): void => {
  if (epoch < -MAX_INSTANT_MS || epoch > MAX_INSTANT_MS) throw new RangeError('date/time value is outside of supported range')
}

const STRING_TIME = String.raw`(\d{2})(?::(\d{2})(?::(\d{2})(?:[.,](\d{1,9}))?)?|(\d{2})(?:(\d{2})(?:[.,](\d{1,9}))?)?)?`
const STRING_OFFSET = String.raw`[+-](?:[01]\d|2[0-3])(?::?[0-5]\d(?::?[0-5]\d(?:[.,]\d{1,9})?)?)?`
const STRING_ZONE = String.raw`(?:[+-](?:[01]\d|2[0-3])(?::?[0-5]\d)?|[A-Za-z._][A-Za-z._0-9+-]*(?:\/[A-Za-z._][A-Za-z._0-9+-]*)*)`
const STRING_ANNOTATION = String.raw`\[(!)?([a-z_][a-z0-9_-]*)=([A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)\]`
const DATE_TIME_INPUT = new RegExp(
  `^([+-]\\d{6}|\\d{4})(?:-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])|(0[1-9]|1[0-2])(0[1-9]|[12]\\d|3[01]))` +
    `(?:(?:[tT]|\\s+)${STRING_TIME}(?:([zZ])|(?:${STRING_OFFSET}))?)?` +
    `(?:\\[!?(${STRING_ZONE})\\])?((?:${STRING_ANNOTATION})*)$`,
)
const ANNOTATION = /\[(!)?([a-z_][a-z0-9_-]*)=([A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)\]/g

const validateStringAnnotations = (annotations: string): void => {
  let calendar = false
  let criticalCalendar = false
  for (const match of annotations.matchAll(ANNOTATION)) {
    if (match[2] === 'u-ca') {
      if (calendar && (criticalCalendar || match[1] === '!')) throw new RangeError(`Invalid annotations in ${annotations}: more than one u-ca present with critical flag`)
      calendar = true
      if (match[1] === '!') criticalCalendar = true
    } else if (match[1] === '!') throw new RangeError(`Unrecognized annotation: !${match[2]}=${match[3]}`)
  }
}

const validateCalendarFromAnnotations = (annotations: string): void => {
  for (const match of annotations.matchAll(ANNOTATION)) {
    if (match[2] === 'u-ca') validateAnnotationCalendar(match[3])
  }
}

const stringDateTime = (match: RegExpExecArray, text: string): { readonly year: number; readonly month: number; readonly day: number } => {
  validateStringAnnotations(match[15] ?? '')
  if (match[1] === '-000000') throw new RangeError(`invalid RFC 9557 string: ${text}`)
  const rawSecond = Number(match[8] ?? match[11] ?? '0')
  if (rawSecond > 60) throw rangeMessage(0, 59, rawSecond)
  const year = Number(match[1])
  const month = ranged(Number(match[2] ?? match[4]), 1, 12)
  return { year, month, day: ranged(Number(match[3] ?? match[5]), 1, daysInMonth(year, month)) }
}

const stringCalendarTime = (text: string): LocalCalendarTime => {
  const match = DATE_TIME_INPUT.exec(text)
  if (match === null) throw new RangeError(`invalid RFC 9557 string: ${text}`)
  const { year, month, day } = stringDateTime(match, text)
  const rawSecond = Number(match[8] ?? match[11] ?? '0')
  const hour = ranged(Number(match[6] ?? '0'), 0, 23)
  const minute = ranged(Number(match[7] ?? match[10] ?? '0'), 0, 59)
  const second = rawSecond === 60 ? 59 : ranged(rawSecond, 0, 59)
  if (match[13] !== undefined) throw new RangeError('Z designator not supported for PlainDateTime')
  validateCalendarFromAnnotations(match[15] ?? '')
  const fraction = match[9] ?? match[12] ?? ''
  return { year, month, day, hour, minute, second, millisecond: Number(`${fraction}000`.slice(0, 3)) }
}

/** Parse Temporal-compatible local calendar fields from a record or RFC 9557 string. */
export const resolveLocalTimeFields = (time: unknown): LocalCalendarTime => {
  if (typeof time === 'string') return stringCalendarTime(time)
  if (time === null || (typeof time !== 'object' && typeof time !== 'function')) throw new TypeError(`expected a string, not ${String(time)}`)
  return temporalFields(time as LocalCalendarTime)
}
