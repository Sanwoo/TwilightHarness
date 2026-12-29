/**
 * Module: schedules/rrule-expression
 * Responsibility: bounded RRULE subset parsing and occurrence search without external dependencies.
 * Boundary: rejects unsupported rule parts and frequencies below one minute; DST follows schedule-zone semantics.
 */
import { CRON_SEARCH_HORIZON_YEARS, MAX_FOUR_DIGIT_YEAR_MS, MIN_FOUR_DIGIT_YEAR_MS, ScheduleInputError, ScheduleLogError, inFourDigitYearRange } from './schedule-validation.js'
import type { RecurringOccurrence } from './schedule.js'
import { addCivilYears, civilDateAt, civilDateTimeAt, civilFromDays, daysFromCivil, localDayNumber, resolveZoneInstant, weekdayFromDayNumber, type CivilDate, type ClockTime } from './schedule-zone.js'

export type RruleFrequency = 'HOURLY' | 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY'

export interface RruleByDay {
  readonly weekday: number
  readonly ordinal?: number
}

export interface RruleUntil {
  readonly canonical: string
  readonly epoch: number
  readonly dateOnly: boolean
  readonly dayNumber: number
}

export interface ParsedRrule {
  readonly expression: string
  readonly freq: RruleFrequency
  readonly interval: number
  readonly byDay?: readonly RruleByDay[]
  readonly byMonthDay?: readonly number[]
  readonly byMonth?: readonly number[]
  readonly byHour?: readonly number[]
  readonly byMinute?: readonly number[]
  readonly wkst: number
  readonly count?: number
  readonly until?: RruleUntil
}

export const RRULE_SEARCH_HORIZON_YEARS = CRON_SEARCH_HORIZON_YEARS
export const RRULE_MAX_COUNT = 10000

const WEEKDAYS: readonly string[] = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU']
const WEEKDAY_NUMBERS: Readonly<Record<string, number>> = { MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6, SU: 7 }
const FREQUENCIES: ReadonlySet<string> = new Set(['HOURLY', 'DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'])
const SUPPORTED_PARTS: ReadonlySet<string> = new Set(['FREQ', 'INTERVAL', 'BYDAY', 'BYMONTHDAY', 'BYMONTH', 'BYHOUR', 'BYMINUTE', 'COUNT', 'UNTIL', 'WKST'])
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

type InvalidCode = ScheduleInputError['code']

const fail: (message: string, code?: InvalidCode) => never = (message, code = 'invalid_rule') => {
  throw new ScheduleInputError(code, `rrule.expression ${message}`)
}

const isLeapYear = (year: number): boolean => year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
const monthLength = (year: number, month: number): number => (month === 2 && isLeapYear(year) ? 29 : MONTH_DAYS[month - 1]!)
const validDate = (year: number, month: number, day: number): boolean => Number.isInteger(year) && year >= 1 && year <= 9999 && month >= 1 && month <= 12 && day >= 1 && day <= monthLength(year, month)

const parsePositiveInteger = (raw: string, name: string, maximum: number): number => {
  if (!/^[1-9]\d*$/.test(raw)) fail(`${name} must be a positive decimal integer.`)
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value > maximum) fail(`${name} must be at most ${maximum}.`)
  return value
}

const parseIntegerList = (raw: string, name: string, minimum: number, maximum: number, allowZero = false): number[] => {
  const tokens = raw.split(',')
  if (tokens.length === 0 || tokens.some((token) => token.length === 0)) fail(`${name} must not contain an empty list element.`)
  const values: number[] = []
  const seen = new Set<number>()
  for (const token of tokens) {
    if (!/^-?\d+$/.test(token)) fail(`${name} values must be decimal integers.`)
    const value = Number(token)
    if (!Number.isInteger(value) || (value === 0 && !allowZero) || value < minimum || value > maximum) {
      fail(`${name} values must be between ${minimum} and ${maximum}${allowZero ? '' : ', excluding 0'}.`)
    }
    if (seen.has(value)) fail(`${name} must not repeat value ${value}.`)
    seen.add(value)
    values.push(value)
  }
  return values.sort((left, right) => left - right)
}

const parseWeekday = (token: string, name: string): number => {
  const weekday = WEEKDAY_NUMBERS[token]
  if (weekday === undefined) fail(`${name} weekday ${JSON.stringify(token)} must be MO, TU, WE, TH, FR, SA, or SU.`)
  return weekday!
}

const formatByDay = (entry: RruleByDay): string => `${entry.ordinal ?? ''}${WEEKDAYS[entry.weekday - 1]!}`

const parseByDay = (raw: string, freq: RruleFrequency): RruleByDay[] => {
  const tokens = raw.split(',')
  if (tokens.length === 0 || tokens.some((token) => token.length === 0)) fail('BYDAY must not contain an empty list element.')
  const entries: RruleByDay[] = []
  const seen = new Set<string>()
  for (const token of tokens) {
    const match = /^([+-]?\d{1,2})?(MO|TU|WE|TH|FR|SA|SU)$/.exec(token)
    if (match === null) fail(`BYDAY entry ${JSON.stringify(token)} must be a weekday token such as MO or 1MO.`)
    const ordinalText = match[1]
    const weekday = parseWeekday(match[2]!, 'BYDAY')
    let ordinal: number | undefined
    if (ordinalText !== undefined) {
      if (freq !== 'MONTHLY' && freq !== 'YEARLY') fail('numeric BYDAY ordinals are only supported with FREQ=MONTHLY or FREQ=YEARLY.')
      ordinal = Number(ordinalText)
      if (!Number.isInteger(ordinal) || ordinal === 0 || Math.abs(ordinal) > 53) fail('BYDAY ordinal must be between -53 and 53, excluding 0.')
    }
    const canonicalToken = ordinal === undefined ? WEEKDAYS[weekday - 1]! : `${ordinal}${WEEKDAYS[weekday - 1]!}`
    if (seen.has(canonicalToken)) fail(`BYDAY must not repeat entry ${canonicalToken}.`)
    seen.add(canonicalToken)
    entries.push(ordinal === undefined ? { weekday } : { weekday, ordinal })
  }
  return entries.sort((left, right) => left.weekday - right.weekday || (left.ordinal ?? 0) - (right.ordinal ?? 0))
}

const parseUntil = (raw: string): RruleUntil => {
  const dateOnly = /^(\d{4})(\d{2})(\d{2})$/.exec(raw)
  if (dateOnly !== null) {
    const year = Number(dateOnly[1])
    const month = Number(dateOnly[2])
    const day = Number(dateOnly[3])
    if (!validDate(year, month, day)) fail('UNTIL must be a real calendar date.')
    return { canonical: raw, epoch: daysFromCivil(year, month, day) * 86_400_000 + 86_399_999, dateOnly: true, dayNumber: daysFromCivil(year, month, day) }
  }
  const dateTime = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(raw)
  if (dateTime === null) fail('UNTIL must use YYYYMMDD or YYYYMMDDTHHMMSSZ (UTC).')
  const year = Number(dateTime[1])
  const month = Number(dateTime[2])
  const day = Number(dateTime[3])
  const hour = Number(dateTime[4])
  const minute = Number(dateTime[5])
  const second = Number(dateTime[6])
  if (!validDate(year, month, day) || hour > 23 || minute > 59 || second > 59) fail('UNTIL must be a real UTC calendar date-time.')
  const epoch = daysFromCivil(year, month, day) * 86_400_000 + hour * 3_600_000 + minute * 60_000 + second * 1000
  if (!inFourDigitYearRange(epoch)) fail('UNTIL must stay within the four-digit-year range.')
  const canonical = `${dateTime[1]}${dateTime[2]}${dateTime[3]}T${dateTime[4]}${dateTime[5]}${dateTime[6]}Z`
  return { canonical, epoch, dateOnly: false, dayNumber: daysFromCivil(year, month, day) }
}

const parseRruleUncached = (expression: string): ParsedRrule => {
  if (typeof expression !== 'string' || expression.length === 0 || expression.trim() !== expression) {
    fail('must be a non-empty trimmed string.')
  }
  if (/\s/.test(expression)) fail('must not contain whitespace.')
  const parts = expression.split(';')
  if (parts.some((part) => part.length === 0)) fail('must not contain empty rule parts.')
  const parameters = new Map<string, string>()
  for (const part of parts) {
    const separator = part.indexOf('=')
    if (separator <= 0 || separator === part.length - 1) fail(`rule part ${JSON.stringify(part)} must use NAME=VALUE.`)
    const name = part.slice(0, separator).toUpperCase()
    if (!/^[A-Z][A-Z0-9]*$/.test(name)) fail(`rule part name ${JSON.stringify(part.slice(0, separator))} is invalid.`)
    if (parameters.has(name)) fail(`must not repeat rule part ${name}.`)
    parameters.set(name, part.slice(separator + 1).toUpperCase())
  }
  for (const name of parameters.keys()) {
    if (!SUPPORTED_PARTS.has(name)) fail(`rule part ${name} is not supported.`)
  }
  const freqRaw = parameters.get('FREQ')
  if (freqRaw === undefined) fail('must include FREQ.')
  if (freqRaw === 'SECONDLY' || freqRaw === 'MINUTELY') {
    fail('FREQ must be at least HOURLY (60 seconds); SECONDLY and MINUTELY are not supported.', 'frequency_too_high')
  }
  if (!FREQUENCIES.has(freqRaw)) fail('FREQ must be one of HOURLY, DAILY, WEEKLY, MONTHLY, or YEARLY.')
  const freq = freqRaw as RruleFrequency
  const interval = parameters.has('INTERVAL') ? parsePositiveInteger(parameters.get('INTERVAL')!, 'INTERVAL', Number.MAX_SAFE_INTEGER) : 1
  const count = parameters.has('COUNT') ? parsePositiveInteger(parameters.get('COUNT')!, 'COUNT', RRULE_MAX_COUNT) : undefined
  const until = parameters.has('UNTIL') ? parseUntil(parameters.get('UNTIL')!) : undefined
  if (count !== undefined && until !== undefined) fail('COUNT and UNTIL must not both be specified.')

  const byMonth = parameters.has('BYMONTH') ? parseIntegerList(parameters.get('BYMONTH')!, 'BYMONTH', 1, 12) : undefined
  const byMonthDay = parameters.has('BYMONTHDAY') ? parseIntegerList(parameters.get('BYMONTHDAY')!, 'BYMONTHDAY', -31, 31) : undefined
  const byHour = parameters.has('BYHOUR') ? parseIntegerList(parameters.get('BYHOUR')!, 'BYHOUR', 0, 23, true) : undefined
  const byMinute = parameters.has('BYMINUTE') ? parseIntegerList(parameters.get('BYMINUTE')!, 'BYMINUTE', 0, 59, true) : undefined
  const byDay = parameters.has('BYDAY') ? parseByDay(parameters.get('BYDAY')!, freq) : undefined
  if (freq === 'WEEKLY' && byMonthDay !== undefined) fail('BYMONTHDAY is not supported with FREQ=WEEKLY.')
  const wkstRaw = parameters.get('WKST')
  const wkst = wkstRaw === undefined ? 1 : parseWeekday(wkstRaw, 'WKST')
  if (wkstRaw !== undefined && /^[+-]?\d/.test(wkstRaw)) fail('WKST must be a weekday token without an ordinal.')

  const canonicalParts = [`FREQ=${freq}`]
  if (interval !== 1) canonicalParts.push(`INTERVAL=${interval}`)
  if (byMonth !== undefined) canonicalParts.push(`BYMONTH=${byMonth.join(',')}`)
  if (byMonthDay !== undefined) canonicalParts.push(`BYMONTHDAY=${byMonthDay.join(',')}`)
  if (byDay !== undefined) canonicalParts.push(`BYDAY=${byDay.map(formatByDay).join(',')}`)
  if (byHour !== undefined) canonicalParts.push(`BYHOUR=${byHour.join(',')}`)
  if (byMinute !== undefined) canonicalParts.push(`BYMINUTE=${byMinute.join(',')}`)
  if (wkst !== 1) canonicalParts.push(`WKST=${WEEKDAYS[wkst - 1]}`)
  if (count !== undefined) canonicalParts.push(`COUNT=${count}`)
  if (until !== undefined) canonicalParts.push(`UNTIL=${until.canonical}`)

  return Object.freeze({
    expression: canonicalParts.join(';'),
    freq,
    interval,
    ...(byDay !== undefined ? { byDay } : {}),
    ...(byMonthDay !== undefined ? { byMonthDay } : {}),
    ...(byMonth !== undefined ? { byMonth } : {}),
    ...(byHour !== undefined ? { byHour } : {}),
    ...(byMinute !== undefined ? { byMinute } : {}),
    wkst,
    ...(count !== undefined ? { count } : {}),
    ...(until !== undefined ? { until } : {}),
  })
}

const parseCache = new Map<string, ParsedRrule>()

export const parseRruleExpression = (expression: string): ParsedRrule => {
  const cached = parseCache.get(expression)
  if (cached !== undefined) return cached
  const parsed = parseRruleUncached(expression)
  if (parseCache.size >= 512) parseCache.clear()
  parseCache.set(expression, parsed)
  return parsed
}

export const canonicalizeRruleExpression = (expression: string): string => parseRruleExpression(expression).expression

interface StartInfo {
  readonly epoch: number
  readonly clock: ClockTime
  readonly date: CivilDate
  readonly dayNumber: number
  readonly weekday: number
}

const MAX_SEARCH_DAY = daysFromCivil(10000, 1, 1)

const dayOfDate = (date: CivilDate): number => daysFromCivil(date.year, date.month, date.day)
const weekStartDay = (dayNumber: number, wkst: number): number => dayNumber - ((((weekdayFromDayNumber(dayNumber) - wkst) % 7) + 7) % 7)

const buildStart = (dtstart: number, timeZone: string): StartInfo => {
  const local = civilDateTimeAt(timeZone, dtstart)
  const date = { year: local.year, month: local.month, day: local.day }
  const dayNumber = dayOfDate(date)
  const epoch = dtstart
  return {
    epoch,
    clock: { hour: local.hour, minute: local.minute, second: local.second, millisecond: local.millisecond },
    date,
    dayNumber,
    weekday: weekdayFromDayNumber(dayNumber),
  }
}

const monthDayMatches = (date: CivilDate, byMonthDay: readonly number[]): boolean => {
  const last = monthLength(date.year, date.month)
  return byMonthDay.some((value) => (value > 0 ? date.day === value : date.day === last + 1 + value))
}

const byDayMatchesInMonth = (dayNumber: number, date: CivilDate, byDay: readonly RruleByDay[]): boolean => {
  const weekday = weekdayFromDayNumber(dayNumber)
  const last = monthLength(date.year, date.month)
  return byDay.some((entry) => {
    if (entry.weekday !== weekday) return false
    if (entry.ordinal === undefined) return true
    const nth = entry.ordinal > 0 ? Math.floor((date.day - 1) / 7) + 1 : -(Math.floor((last - date.day) / 7) + 1)
    return nth === entry.ordinal
  })
}

const byDayMatchesInYear = (dayNumber: number, date: CivilDate, byDay: readonly RruleByDay[]): boolean => {
  const weekday = weekdayFromDayNumber(dayNumber)
  const yearStart = daysFromCivil(date.year, 1, 1)
  const yearLast = daysFromCivil(date.year, 12, 31)
  return byDay.some((entry) => {
    if (entry.weekday !== weekday) return false
    if (entry.ordinal === undefined) return true
    if (entry.ordinal > 0) {
      const first = yearStart + ((entry.weekday - weekdayFromDayNumber(yearStart) + 7) % 7)
      return dayNumber >= first && Math.floor((dayNumber - first) / 7) + 1 === entry.ordinal
    }
    const last = yearLast - ((weekdayFromDayNumber(yearLast) - entry.weekday + 7) % 7)
    return dayNumber <= last && -(Math.floor((last - dayNumber) / 7) + 1) === entry.ordinal
  })
}

const matchesDate = (parsed: ParsedRrule, start: StartInfo, dayNumber: number, date: CivilDate): boolean => {
  if (parsed.byMonth !== undefined && !parsed.byMonth.includes(date.month)) return false
  const weekday = weekdayFromDayNumber(dayNumber)
  switch (parsed.freq) {
    case 'HOURLY':
    case 'DAILY': {
      if (parsed.byMonthDay !== undefined && !monthDayMatches(date, parsed.byMonthDay)) return false
      if (parsed.byDay !== undefined && !parsed.byDay.some((entry) => entry.weekday === weekday)) return false
      if (parsed.freq === 'DAILY' && (dayNumber - start.dayNumber) % parsed.interval !== 0) return false
      return true
    }
    case 'WEEKLY': {
      const selected = parsed.byDay !== undefined ? parsed.byDay.map((entry) => entry.weekday) : [start.weekday]
      if (!selected.includes(weekday)) return false
      return ((weekStartDay(dayNumber, parsed.wkst) - weekStartDay(start.dayNumber, parsed.wkst)) / 7) % parsed.interval === 0
    }
    case 'MONTHLY': {
      const monthDiff = (date.year - start.date.year) * 12 + (date.month - start.date.month)
      if (monthDiff < 0 || monthDiff % parsed.interval !== 0) return false
      if (parsed.byMonthDay !== undefined && !monthDayMatches(date, parsed.byMonthDay)) return false
      if (parsed.byDay !== undefined && !byDayMatchesInMonth(dayNumber, date, parsed.byDay)) return false
      if (parsed.byMonthDay === undefined && parsed.byDay === undefined) return date.day === start.date.day
      return true
    }
    case 'YEARLY': {
      const yearDiff = date.year - start.date.year
      if (yearDiff < 0 || yearDiff % parsed.interval !== 0) return false
      if (parsed.byMonthDay !== undefined) {
        const months = parsed.byMonth ?? [start.date.month]
        if (!months.includes(date.month) || !monthDayMatches(date, parsed.byMonthDay)) return false
        return parsed.byDay === undefined || byDayMatchesInMonth(dayNumber, date, parsed.byDay)
      }
      if (parsed.byDay !== undefined) {
        return parsed.byMonth !== undefined ? byDayMatchesInMonth(dayNumber, date, parsed.byDay) : byDayMatchesInYear(dayNumber, date, parsed.byDay)
      }
      const months = parsed.byMonth ?? [start.date.month]
      return months.includes(date.month) && date.day === start.date.day
    }
  }
}

const withinUntil = (parsed: ParsedRrule, dayNumber: number, epoch: number): boolean => {
  if (parsed.until === undefined) return true
  return parsed.until.dateOnly ? dayNumber <= parsed.until.dayNumber : epoch <= parsed.until.epoch
}

const candidateTimes = (parsed: ParsedRrule, start: StartInfo, dayNumber: number): ClockTime[] => {
  const minuteValues = parsed.byMinute ?? [start.clock.minute]
  if (parsed.freq === 'HOURLY') {
    const hours = parsed.byHour ?? Array.from({ length: 24 }, (_, hour) => hour)
    const active = hours.filter((hour) => {
      const difference = (dayNumber - start.dayNumber) * 24 + hour - start.clock.hour
      return difference >= 0 && difference % parsed.interval === 0
    })
    return active.flatMap((hour) => minuteValues.map((minute) => ({ hour, minute, second: start.clock.second, millisecond: start.clock.millisecond })))
  }
  const hours = parsed.byHour ?? [start.clock.hour]
  return hours.flatMap((hour) => minuteValues.map((minute) => ({ hour, minute, second: start.clock.second, millisecond: start.clock.millisecond })))
}

const candidatesAtDay = (parsed: ParsedRrule, start: StartInfo, timeZone: string, dayNumber: number): number[] => {
  if (parsed.until?.dateOnly === true && dayNumber > parsed.until.dayNumber) return []
  const date = civilFromDays(dayNumber)
  if (!matchesDate(parsed, start, dayNumber, date)) return []
  const epochs: number[] = []
  for (const time of candidateTimes(parsed, start, dayNumber)) {
    const epoch = resolveZoneInstant(timeZone, date, time)
    if (epoch === undefined || !inFourDigitYearRange(epoch) || epoch < start.epoch) continue
    if (!withinUntil(parsed, dayNumber, epoch)) continue
    epochs.push(epoch)
  }
  return epochs
}

interface CountScanResult {
  readonly latestDue?: number
  readonly next?: number
}

const scanCountRule = (parsed: ParsedRrule, start: StartInfo, timeZone: string, decision: number): CountScanResult => {
  const limit = parsed.count!
  const horizonDate = addCivilYears(start.date, RRULE_SEARCH_HORIZON_YEARS)
  let lastDay = Math.min(dayOfDate(horizonDate), MAX_SEARCH_DAY)
  if (parsed.until?.dateOnly === true) lastDay = Math.min(lastDay, parsed.until.dayNumber)
  let matched = 0
  let latestDue: number | undefined
  let next: number | undefined
  let done = false
  for (let day = start.dayNumber; day <= lastDay && !done; day += 1) {
    if (parsed.until?.dateOnly === true && day > parsed.until.dayNumber) break
    for (const epoch of candidatesAtDay(parsed, start, timeZone, day)) {
      if (parsed.until?.dateOnly === false && epoch > parsed.until.epoch) {
        done = true
        break
      }
      matched += 1
      if (matched > limit) {
        done = true
        break
      }
      if (epoch <= decision) {
        latestDue = epoch
        if (matched === limit) {
          done = true
          break
        }
      } else {
        next = epoch
        done = true
        break
      }
    }
  }
  return { ...(latestDue !== undefined ? { latestDue } : {}), ...(next !== undefined ? { next } : {}) }
}

const findNextNoCount = (parsed: ParsedRrule, start: StartInfo, timeZone: string, floor: number): number | undefined => {
  if (floor > MAX_FOUR_DIGIT_YEAR_MS) return undefined
  const firstDay = floor < MIN_FOUR_DIGIT_YEAR_MS ? start.dayNumber : Math.max(start.dayNumber, dayOfDate(civilDateAt(timeZone, floor)))
  const horizonDate = addCivilYears(civilFromDays(Math.min(firstDay, MAX_SEARCH_DAY)), RRULE_SEARCH_HORIZON_YEARS)
  let lastDay = Math.min(dayOfDate(horizonDate), MAX_SEARCH_DAY)
  if (parsed.until?.dateOnly === true) lastDay = Math.min(lastDay, parsed.until.dayNumber)
  for (let day = firstDay; day <= lastDay; day += 1) {
    if (parsed.until?.dateOnly === true && day > parsed.until.dayNumber) break
    for (const epoch of candidatesAtDay(parsed, start, timeZone, day)) {
      if (epoch > floor) return epoch
    }
  }
  return undefined
}

const findLatestNoCount = (parsed: ParsedRrule, start: StartInfo, timeZone: string, decision: number, savedTarget: number): number => {
  if (decision < MIN_FOUR_DIGIT_YEAR_MS) return savedTarget
  const decisionDay = Math.min(dayOfDate(civilDateAt(timeZone, decision)), MAX_SEARCH_DAY)
  const upperBaseDay = Math.min(decisionDay + 1, MAX_SEARCH_DAY)
  const untilDay = parsed.until === undefined ? undefined : parsed.until.dateOnly ? parsed.until.dayNumber : Math.min(localDayNumber(timeZone, parsed.until.epoch), MAX_SEARCH_DAY)
  const upperDay = untilDay === undefined ? upperBaseDay : Math.min(upperBaseDay, untilDay)
  if (upperDay < start.dayNumber) return savedTarget
  const lowerHorizon = addCivilYears(civilFromDays(upperDay), -RRULE_SEARCH_HORIZON_YEARS)
  const lowerDay = Math.max(start.dayNumber, dayOfDate(lowerHorizon))
  for (let day = upperDay; day >= lowerDay; day -= 1) {
    const candidates = candidatesAtDay(parsed, start, timeZone, day)
    for (let index = candidates.length - 1; index >= 0; index -= 1) {
      const epoch = candidates[index]!
      if (epoch <= decision) return Math.max(epoch, savedTarget)
    }
  }
  return savedTarget
}

const startInfo = (dtstart: number, timeZone: string): StartInfo => {
  if (!inFourDigitYearRange(dtstart)) {
    throw new ScheduleLogError('rrule dtstart must be a representable four-digit-year instant')
  }
  return buildStart(dtstart, timeZone)
}

/** Find the first future occurrence strictly after floor, respecting COUNT and UNTIL. */
export const nextRruleTarget = (parsed: ParsedRrule, dtstart: number | string, timeZone: string, floor: number): string | undefined => {
  const epoch = typeof dtstart === 'string' ? Date.parse(dtstart) : dtstart
  if (!Number.isFinite(epoch)) throw new ScheduleLogError('rrule dtstart must be a valid instant')
  const start = startInfo(epoch, timeZone)
  const next = parsed.count !== undefined ? scanCountRule(parsed, start, timeZone, floor).next : findNextNoCount(parsed, start, timeZone, floor)
  return next === undefined ? undefined : new Date(next).toISOString()
}

/** Resolve the latest due occurrence at or before acceptedAt and the next future occurrence. */
export const resolveRruleOccurrenceFrom = (parsed: ParsedRrule, dtstart: number | string, timeZone: string, acceptedAt: number, savedTarget: number): RecurringOccurrence => {
  if (!inFourDigitYearRange(acceptedAt)) throw new ScheduleLogError('rrule acceptedAt must be a representable four-digit-year instant')
  if (!inFourDigitYearRange(savedTarget)) throw new ScheduleLogError('rrule scheduledAt must be a representable four-digit-year instant')
  if (acceptedAt < savedTarget) throw new ScheduleLogError('rrule dispatch cannot precede the active scheduledAt')
  const epoch = typeof dtstart === 'string' ? Date.parse(dtstart) : dtstart
  if (!Number.isFinite(epoch)) throw new ScheduleLogError('rrule dtstart must be a valid instant')
  const start = startInfo(epoch, timeZone)
  let latest: number | undefined
  let next: number | undefined
  if (parsed.count !== undefined) {
    const scan = scanCountRule(parsed, start, timeZone, acceptedAt)
    latest = scan.latestDue
    next = scan.next
  } else {
    latest = findLatestNoCount(parsed, start, timeZone, acceptedAt, savedTarget)
    next = findNextNoCount(parsed, start, timeZone, acceptedAt)
  }
  const occurrence = latest ?? savedTarget
  const occurrenceAt = new Date(occurrence).toISOString()
  return Object.freeze(next === undefined ? { occurrenceAt } : { occurrenceAt, nextScheduledAt: new Date(next).toISOString() })
}
