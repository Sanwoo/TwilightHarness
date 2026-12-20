/**
 * Module: schedules/schedule-instant
 * Responsibility: RFC 9557 instant parsing and time-zone argument resolution matching Temporal semantics.
 * Boundary: pure string parsing, range validation and Intl lookup; schedule formatting stays in schedule-calendar.
 */
import { daysFromCivil, daysInMonth, type TimeZoneSpec } from './schedule-zone.js'

const YEAR = String.raw`[+-]\d{6}|\d{4}`
const MONTH = String.raw`0[1-9]|1[0-2]`
const DAY = String.raw`0[1-9]|[12]\d|3[01]`
const FRACTION = String.raw`\d{1,9}`
const NAME = String.raw`[A-Za-z._][A-Za-z._0-9+-]*`
const ZONE = String.raw`(?:(?:[+-](?:[01]\d|2[0-3])(?::?[0-5]\d)?)|(?:${NAME}(?:\/${NAME})*))`
const OFFSET = String.raw`[+-](?:[01]\d|2[0-3])(?::?(?:[0-5]\d)(?::?(?:[0-5]\d)(?:[.,]\d{1,9})?)?)?`
const ANNOTATION = String.raw`\[(!)?([a-z_][a-z0-9_-]*)=([A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)\]`

const DATE_TIME_PATTERN = new RegExp(
  `^(?<year>${YEAR})(?:-(?<monthDash>${MONTH})-(?<dayDash>${DAY})|(?<monthCompact>${MONTH})(?<dayCompact>${DAY}))` +
    `(?:(?:[tT]|\\s+)(?<hour>\\d{2})(?::(?<minute>\\d{2})(?::(?<second>\\d{2})(?:[.,](?<fraction>${FRACTION}))?)?|(?<minuteCompact>\\d{2})(?:(?<secondCompact>\\d{2})(?:[.,](?<fractionCompact>${FRACTION}))?)?)?` +
    `(?:(?<zulu>[zZ])|(?<offset>${OFFSET}))?)?` +
    `(?:\\[(?<zoneCritical>!)?(?<zone>${ZONE})\\])?(?<annotations>(?:${ANNOTATION})*)$`,
)

const ANNOTATION_PATTERN = new RegExp(ANNOTATION, 'g')
const ZONE_PATTERN = new RegExp(`^(?:${ZONE})$`, 'i')
const OFFSET_PATTERN = new RegExp(`^${OFFSET}$`)
const OFFSET_MINUTES_PATTERN = /^([+-])([01]\d|2[0-3])(?::?([0-5]\d))?$/
const OFFSET_FIELDS = /^([+-])([01]\d|2[0-3])(?::?([0-5]\d)(?::?([0-5]\d)(?:[.,](\d{1,9}))?)?)?$/
const LEGACY_ICU_ZONES = new Set([
  'ACT',
  'AET',
  'AGT',
  'ART',
  'AST',
  'BET',
  'BST',
  'CAT',
  'CNT',
  'CST',
  'CTT',
  'EAT',
  'ECT',
  'IET',
  'IST',
  'JST',
  'MIT',
  'NET',
  'NST',
  'PLT',
  'PNT',
  'PRT',
  'PST',
  'SST',
  'VST',
])
const MAX_INSTANT_MS = 8_640_000_000_000_000
const MAX_INSTANT_NS = BigInt(MAX_INSTANT_MS) * 1_000_000n
const DAY_NS = 86_400_000_000_000n

const validateAnnotations = (annotations: string): void => {
  let calendar = false
  let criticalCalendar = false
  for (const match of annotations.matchAll(ANNOTATION_PATTERN)) {
    if (match[2] === 'u-ca') {
      if (calendar && (criticalCalendar || match[1] === '!')) throw new RangeError(`Invalid annotations in ${annotations}: more than one u-ca present with critical flag`)
      calendar = true
      if (match[1] === '!') criticalCalendar = true
    } else if (match[1] === '!') throw new RangeError(`Unrecognized annotation: !${match[2]}=${match[3]}`)
  }
}

const rangeErrorMessage = (low: number, high: number, value: number): RangeError => new RangeError(`value out of range: ${low} <= ${value} <= ${high}`)

const checkedRange = (low: number, high: number, value: number): number => {
  if (value < low || value > high) throw rangeErrorMessage(low, high, value)
  return value
}

interface DateTimeFields {
  readonly year: number
  readonly month: number
  readonly day: number
  readonly hour: number
  readonly minute: number
  readonly second: number
  readonly millisecond: number
  readonly microsecond: number
  readonly nanosecond: number
  readonly zulu: boolean
  readonly offset: string | undefined
  readonly zone: string | undefined
}

const parseDateTimeFields = (match: RegExpExecArray, text: string): DateTimeFields => {
  const groups = match.groups ?? {}
  validateAnnotations(groups['annotations'] ?? '')
  if (groups['year'] === '-000000') throw new RangeError(`invalid RFC 9557 string: ${text}`)
  const year = Number(groups['year'])
  const month = checkedRange(1, 12, Number(groups['monthDash'] ?? groups['monthCompact']))
  const day = checkedRange(1, daysInMonth(year, month), Number(groups['dayDash'] ?? groups['dayCompact']))
  const hour = checkedRange(0, 23, Number(groups['hour'] ?? '0'))
  const minute = checkedRange(0, 59, Number(groups['minute'] ?? groups['minuteCompact'] ?? '0'))
  const rawSecond = Number(groups['second'] ?? groups['secondCompact'] ?? '0')
  if (rawSecond > 60) throw rangeErrorMessage(0, 59, rawSecond)
  const second = rawSecond === 60 ? 59 : checkedRange(0, 59, rawSecond)
  const digits = `${groups['fraction'] ?? groups['fractionCompact'] ?? ''}000000000`
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    millisecond: Number(digits.slice(0, 3)),
    microsecond: Number(digits.slice(3, 6)),
    nanosecond: Number(digits.slice(6, 9)),
    zulu: groups['zulu'] !== undefined,
    offset: groups['offset'],
    zone: groups['zone'],
  }
}

const offsetNanoseconds = (offset: string): bigint => {
  const match = OFFSET_FIELDS.exec(offset)
  if (match === null) throw new RangeError(`invalid time zone offset: ${offset}; must match ±HH:MM[:SS.SSSSSSSSS]`)
  const sign = match[1] === '-' ? -1n : 1n
  const seconds = BigInt(match[2]!) * 3600n + BigInt(match[3] ?? '0') * 60n + BigInt(match[4] ?? '0')
  const fraction = match[5] === undefined ? 0n : BigInt(match[5].slice(0, 9).padEnd(9, '0'))
  return sign * seconds * 1_000_000_000n + sign * fraction
}

const floorDivide = (value: bigint, divisor: bigint): bigint => (value >= 0n ? value / divisor : -((-value + divisor - 1n) / divisor))

const instantNanoseconds = (fields: DateTimeFields): bigint =>
  BigInt(daysFromCivil(fields.year, fields.month, fields.day)) * DAY_NS +
  BigInt(fields.hour) * 3_600_000_000_000n +
  BigInt(fields.minute) * 60_000_000_000n +
  BigInt(fields.second) * 1_000_000_000n +
  BigInt(fields.millisecond) * 1_000_000n +
  BigInt(fields.microsecond) * 1_000n +
  BigInt(fields.nanosecond) -
  (fields.zulu ? 0n : offsetNanoseconds(fields.offset!))

const instantText = (value: unknown): string => {
  if (typeof value === 'string') return value
  if (value !== null && typeof value === 'object') {
    const converted: unknown = (value as { toString(): unknown }).toString()
    if (typeof converted === 'string') return converted
    if (typeof converted === 'number') throw new TypeError(`expected a string, not ${String(converted)}`)
    throw new TypeError('Cannot convert object to primitive value')
  }
  throw new TypeError(`expected a string, not ${String(value)}`)
}

/** Parse one RFC 9557 instant string into floor-aligned epoch milliseconds, mirroring Temporal.Instant.from. */
export const parseInstantEpochMilliseconds = (instant: string): number => {
  const text = instantText(instant)
  const match = DATE_TIME_PATTERN.exec(text)
  if (match === null) throw new RangeError(`invalid RFC 9557 string: ${text}`)
  const fields = parseDateTimeFields(match, text)
  if (!fields.zulu && fields.offset === undefined) throw new RangeError('Temporal.Instant requires a time zone offset')
  const nanoseconds = instantNanoseconds(fields)
  const day = floorDivide(nanoseconds, DAY_NS)
  if (day < -100_000_000n || day > 100_000_000n) throw new RangeError('date/time value is outside the supported range')
  if (nanoseconds < -MAX_INSTANT_NS || nanoseconds > MAX_INSTANT_NS) throw new RangeError('date/time value is outside of supported range')
  return nanoseconds < 0n && nanoseconds % 1_000_000n !== 0n ? Number(nanoseconds / 1_000_000n - 1n) : Number(nanoseconds / 1_000_000n)
}

const invalidZoneError = (text: string): RangeError => (OFFSET_PATTERN.test(text) ? new RangeError(`Seconds not allowed in offset time zone: ${text}`) : new RangeError(`Invalid time zone: ${text}`))

const namedZone = (name: string): TimeZoneSpec => {
  let resolved: string
  try {
    resolved = new Intl.DateTimeFormat('en-us', { timeZone: name }).resolvedOptions().timeZone
  } catch {
    throw new RangeError(`Unrecognized time zone ${name}`)
  }
  if (LEGACY_ICU_ZONES.has(name)) throw new RangeError(`${name} is a legacy time zone identifier from ICU. Use ${resolved} instead`)
  return { kind: 'named', name: resolved === 'UTC' || (name.length === 3 && name.toLowerCase() === 'utc') ? 'UTC' : resolved }
}

const resolveZoneText = (text: string): TimeZoneSpec => {
  if (!ZONE_PATTERN.test(text)) throw invalidZoneError(text)
  if (!OFFSET_MINUTES_PATTERN.test(text)) return namedZone(text)
  const match = OFFSET_MINUTES_PATTERN.exec(text)!
  return { kind: 'offset', milliseconds: (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3] ?? '0')) * 60_000 }
}

const argumentDateTime = (text: string): DateTimeFields | undefined => {
  const match = DATE_TIME_PATTERN.exec(text)
  if (match === null) return undefined
  try {
    const fields = parseDateTimeFields(match, text)
    return fields.zone !== undefined || fields.zulu || fields.offset !== undefined ? fields : undefined
  } catch {
    return undefined
  }
}

/** Resolve a formatter or resolver timeZone argument using Temporal's zone-annotation, offset and IANA rules. */
export const resolveTimeZoneArgument = (timeZone: string): TimeZoneSpec => {
  if (typeof timeZone !== 'string') throw new TypeError(`expected a string, not ${String(timeZone)}`)
  if (timeZone === 'UTC') return { kind: 'named', name: 'UTC' }
  if (ZONE_PATTERN.test(timeZone)) return resolveZoneText(timeZone)
  const fields = argumentDateTime(timeZone)
  if (fields?.zone !== undefined) return resolveZoneText(fields.zone)
  if (fields?.zulu) return namedZone('UTC')
  if (fields?.offset !== undefined) return resolveZoneText(fields.offset)
  throw invalidZoneError(timeZone)
}
