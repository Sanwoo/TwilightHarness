/**
 * Module: schedules/schedule-instant
 * Responsibility: RFC 9557 instant parsing and time-zone argument resolution through Temporal.
 * Boundary: Temporal parsing and zone validation; schedule formatting stays in schedule-calendar.
 */
import { Temporal } from '@js-temporal/polyfill'
import type { TimeZoneSpec } from './schedule-zone.js'

const NAME = String.raw`[A-Za-z._][A-Za-z._0-9+-]*`
const ZONE = String.raw`(?:(?:[+-](?:[01]\d|2[0-3])(?::?[0-5]\d)?)|(?:${NAME}(?:\/${NAME})*))`
const OFFSET = String.raw`[+-](?:[01]\d|2[0-3])(?::?(?:[0-5]\d)(?::?(?:[0-5]\d)(?:[.,]\d{1,9})?)?)?`
const ZONE_PATTERN = new RegExp(`^(?:${ZONE})$`, 'i')
const OFFSET_PATTERN = new RegExp(`^${OFFSET}$`)
const OFFSET_MINUTES_PATTERN = /^([+-])([01]\d|2[0-3])(?::?([0-5]\d))?$/
const BRACKET_ZONE = /^(?<dateTime>.+?)\[(?<zone>[+-](?:[01]\d|2[0-3])(?::?[0-5]\d)?|[A-Za-z._][A-Za-z._0-9+-]*(?:\/[A-Za-z._][A-Za-z._0-9+-]*)*)\](?<annotations>(?:\[[^\]]*\])*)$/
const OFFSET_ARGUMENT = /^(?<date>\d{4}-\d{2}-\d{2})(?:[tT\s]+(?<time>\d{2}:?\d{2}(?::?\d{2}(?:[.,]\d{1,9})?)?))?(?<tail>[zZ]|[+-](?:[01]\d|2[0-3])(?::?[0-5]\d)?(?::?[0-5]\d)?(?:[.,]\d{1,9})?)$/

const invalidZoneError = (text: string): RangeError => (OFFSET_PATTERN.test(text) ? new RangeError(`Seconds not allowed in offset time zone: ${text}`) : new RangeError(`Invalid time zone: ${text}`))

const namedZone = (name: string): TimeZoneSpec => {
  Temporal.ZonedDateTime.from({ timeZone: name, year: 2026, month: 1, day: 1 })
  let resolved: string
  try {
    resolved = new Intl.DateTimeFormat('en-us', { timeZone: name }).resolvedOptions().timeZone
  } catch {
    throw new RangeError(`Unrecognized time zone ${name}`)
  }
  return { kind: 'named', name: resolved === 'UTC' || (name.length === 3 && name.toLowerCase() === 'utc') ? 'UTC' : resolved }
}

const resolveOffsetText = (text: string): TimeZoneSpec => {
  const match = OFFSET_MINUTES_PATTERN.exec(text)
  if (match === null) throw invalidZoneError(text)
  return { kind: 'offset', milliseconds: (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3] ?? '0')) * 60_000 }
}

const resolveZoneText = (text: string): TimeZoneSpec => {
  if (!ZONE_PATTERN.test(text)) throw invalidZoneError(text)
  return OFFSET_MINUTES_PATTERN.test(text) ? resolveOffsetText(text) : namedZone(text)
}

const bracketTimeZone = (text: string): TimeZoneSpec | undefined => {
  const match = BRACKET_ZONE.exec(text)
  if (match?.groups === undefined) return undefined
  try {
    const zoned = Temporal.ZonedDateTime.from(text)
    const id = zoned.timeZoneId
    return OFFSET_MINUTES_PATTERN.test(id) ? resolveOffsetText(id) : namedZone(id)
  } catch (error: unknown) {
    if (error instanceof RangeError && /Unrecognized time zone|legacy time zone|Seconds not allowed/.test(error.message)) throw error
    throw invalidZoneError(text)
  }
}

const offsetArgumentZone = (text: string): TimeZoneSpec | undefined => {
  const groups = OFFSET_ARGUMENT.exec(text)?.groups
  if (groups === undefined) return undefined
  const time = groups['time'] ?? '00:00:00'
  const normalizedTime = /^\d{2}\d{2}$/.test(time) ? `${time.slice(0, 2)}:${time.slice(2)}` : /^\d{4}$/.test(time) ? `${time.slice(0, 2)}:${time.slice(2, 4)}` : time
  try {
    Temporal.PlainDateTime.from(`${groups['date']}T${normalizedTime}`, { overflow: 'reject' })
  } catch {
    throw invalidZoneError(text)
  }
  const tail = groups['tail']!
  return /^[zZ]$/.test(tail) ? { kind: 'named', name: 'UTC' } : resolveZoneText(tail)
}

/** Resolve a formatter or resolver timeZone argument using Temporal's zone-annotation, offset and IANA rules. */
export const resolveTimeZoneArgument = (timeZone: string): TimeZoneSpec => {
  if (typeof timeZone !== 'string') throw new TypeError(`expected a string, not ${String(timeZone)}`)
  if (timeZone === 'UTC') return { kind: 'named', name: 'UTC' }
  if (ZONE_PATTERN.test(timeZone)) return resolveZoneText(timeZone)
  const bracket = bracketTimeZone(timeZone)
  if (bracket !== undefined) return bracket
  const offset = offsetArgumentZone(timeZone)
  if (offset !== undefined) return offset
  throw invalidZoneError(timeZone)
}
