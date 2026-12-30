/**
 * Module: schedules/cron-expression
 * Responsibility: croner-backed five-field parsing, field extraction and DSH canonicalization.
 * Boundary: preserves Twilight field bounds, OR semantics, canonical format and typed errors.
 */
import { CronPattern } from 'croner'
import { ScheduleInputError, ScheduleLogError, canonicalizeTimeZone, hasExactKeys, isRecord } from './schedule-validation.js'
import type { CronInput } from './schedule.js'

interface CronFieldSpec {
  readonly name: string
  readonly min: number
  readonly max: number
  readonly canonicalMax: number
  readonly patternMax: number
  readonly placeholder: string
}

const CRON_FIELDS: readonly [CronFieldSpec, CronFieldSpec, CronFieldSpec, CronFieldSpec, CronFieldSpec] = [
  { name: 'minute', min: 0, max: 59, canonicalMax: 59, patternMax: 60, placeholder: '0' },
  { name: 'hour', min: 0, max: 23, canonicalMax: 23, patternMax: 24, placeholder: '0' },
  { name: 'day-of-month', min: 1, max: 31, canonicalMax: 31, patternMax: 31, placeholder: '1' },
  { name: 'month', min: 1, max: 12, canonicalMax: 12, patternMax: 12, placeholder: '1' },
  { name: 'day-of-week', min: 0, max: 7, canonicalMax: 6, patternMax: 7, placeholder: '0' },
]

const invalidCronField = (spec: CronFieldSpec, element: string): ScheduleInputError => {
  return new ScheduleInputError('invalid_rule', `cron.expression ${spec.name} field element ${JSON.stringify(element)} must be *, a value, a-b, */n, a-b/n, or a comma-separated list of those.`)
}

const allowedElement = /^(?:\*(?:\/\d+)?|\d+(?:-\d+(?:\/\d+)?)?)$/

const clampStep = (raw: string, max: number): string => raw.replace(/\/(\d+)/g, (_match, digits: string) => `/${Math.min(Number(digits), max)}`)

const fieldPattern = (raw: string, index: number): string => {
  const fields = CRON_FIELDS.map((spec, current) => (current === index ? raw : spec.placeholder))
  return fields.join(' ')
}

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error))

const translateCronError = (error: unknown, spec: CronFieldSpec, raw: string): ScheduleInputError => {
  const message = errorMessage(error)
  const value = /Invalid value for (?:minute|hour|day|month|dayOfWeek): (-?\d+)/.exec(message)?.[1]
  if (value !== undefined) return new ScheduleInputError('invalid_rule', `cron.expression ${spec.name} field value ${value} is outside ${spec.min}-${spec.max}.`)
  const range = /From value is larger than to value: '([^']+)'/.exec(message)?.[1]
  if (range !== undefined) return new ScheduleInputError('invalid_rule', `cron.expression ${spec.name} field range ${range} is inverted.`)
  if (/illegal stepping: 0(?:\D|$)/.test(message)) return new ScheduleInputError('invalid_rule', `cron.expression ${spec.name} field step must be a positive integer.`)
  if (/empty/.test(message)) return new ScheduleInputError('invalid_rule', `cron.expression ${spec.name} field must not contain an empty list element.`)
  return invalidCronField(spec, raw)
}

const fieldValues = (pattern: CronPattern, index: number): number[] => {
  if (index === 0) return pattern.minute.flatMap((present, value) => (present ? [value] : []))
  if (index === 1) return pattern.hour.flatMap((present, value) => (present ? [value] : []))
  if (index === 2) return pattern.day.flatMap((present, value) => (present ? [value + 1] : []))
  if (index === 3) return pattern.month.flatMap((present, value) => (present ? [value + 1] : []))
  return pattern.dayOfWeek.flatMap((present, value) => (present ? [value] : []))
}

const parseField = (raw: string, index: number): { values: number[]; star: boolean } => {
  const spec = CRON_FIELDS[index]!
  const elements = raw.split(',')
  for (const element of elements) {
    if (element.length === 0) throw new ScheduleInputError('invalid_rule', `cron.expression ${spec.name} field must not contain an empty list element.`)
    if (!allowedElement.test(element)) throw invalidCronField(spec, element)
  }
  try {
    const parsed = new CronPattern(fieldPattern(clampStep(raw, spec.patternMax), index))
    return { values: fieldValues(parsed, index), star: raw.startsWith('*') }
  } catch (error: unknown) {
    throw translateCronError(error, spec, raw)
  }
}

const valueAt = (values: readonly number[], index: number): number => {
  const value = values[index]
  if (value === undefined) throw new ScheduleLogError('cron field encoding requires a non-empty value set')
  return value
}

const encodeValues = (values: readonly number[]): string => {
  const first = valueAt(values, 0)
  if (values.length === 1) return String(first)
  const last = valueAt(values, values.length - 1)
  const step = valueAt(values, 1) - first
  if (values.every((value, index) => index < 2 || value - valueAt(values, index - 1) === step)) {
    return step === 1 ? `${first}-${last}` : `${first}-${last}/${step}`
  }
  const parts: string[] = []
  let runStart = first
  for (let index = 1; index < values.length; index += 1) {
    const current = valueAt(values, index)
    const previous = valueAt(values, index - 1)
    if (current === previous + 1) continue
    parts.push(runStart === previous ? String(runStart) : `${runStart}-${previous}`)
    runStart = current
  }
  const final = valueAt(values, values.length - 1)
  parts.push(runStart === final ? String(runStart) : `${runStart}-${final}`)
  return parts.join(',')
}

const starWalk = (spec: CronFieldSpec, step: number): number[] => {
  const walked = new Set<number>()
  for (let value = spec.min; value <= spec.max; value += step) walked.add(spec.canonicalMax !== spec.max && value === spec.max ? spec.min : value)
  return [...walked].sort((left, right) => left - right)
}

const encodeStar = (values: readonly number[], spec: CronFieldSpec): string => {
  if (values.length === spec.canonicalMax - spec.min + 1) return '*'
  const present = new Set(values)
  let bestStep: number | undefined
  let bestWalk: number[] = []
  for (let step = 1; step <= spec.max - spec.min + 1; step += 1) {
    const walk = starWalk(spec, step)
    if (walk.length > bestWalk.length && walk.every((value) => present.has(value))) {
      bestStep = step
      bestWalk = walk
    }
  }
  if (bestStep === undefined) throw new ScheduleInputError('invalid_rule', `${spec.name} cannot keep a leading \`*\`.`)
  const walked = new Set(bestWalk)
  const remaining = values.filter((value) => !walked.has(value))
  return remaining.length === 0 ? `*/${bestStep}` : `*/${bestStep},${encodeValues(remaining)}`
}

export interface ParsedCronExpression {
  readonly expression: string
  readonly minutes: readonly number[]
  readonly hours: readonly number[]
  readonly daysOfMonth: readonly number[]
  readonly months: readonly number[]
  readonly daysOfWeek: readonly number[]
  readonly dayOfMonthStar: boolean
  readonly dayOfWeekStar: boolean
}

const parseCache = new Map<string, ParsedCronExpression>()

const parseCronUncached = (expression: string): ParsedCronExpression => {
  if (typeof expression !== 'string' || expression.length === 0 || expression.trim() !== expression) {
    throw new ScheduleInputError('invalid_rule', 'cron.expression must be a non-empty trimmed string.')
  }
  const fields = expression.split(/\s+/)
  if (fields.length !== 5) {
    throw new ScheduleInputError('invalid_rule', 'cron.expression must contain exactly five whitespace-separated fields: minute hour day-of-month month day-of-week.')
  }
  const parsed = fields.map((field, index) => parseField(field, index))
  const canonical = parsed.map((field, index) => (field.star ? encodeStar(field.values, CRON_FIELDS[index]!) : encodeValues(field.values)))
  return Object.freeze({
    expression: canonical.join(' '),
    minutes: Object.freeze(parsed[0]!.values),
    hours: Object.freeze(parsed[1]!.values),
    daysOfMonth: Object.freeze(parsed[2]!.values),
    months: Object.freeze(parsed[3]!.values),
    daysOfWeek: Object.freeze(parsed[4]!.values),
    dayOfMonthStar: parsed[2]!.star,
    dayOfWeekStar: parsed[4]!.star,
  })
}

export const parseCronExpression = (expression: string): ParsedCronExpression => {
  const cached = parseCache.get(expression)
  if (cached !== undefined) return cached
  const parsed = parseCronUncached(expression)
  if (parseCache.size >= 512) parseCache.clear()
  parseCache.set(expression, parsed)
  return parsed
}

export const canonicalizeCronExpression = (expression: string): string => parseCronExpression(expression).expression

export const parseCronDetails = (cron: CronInput): { readonly parsed: ParsedCronExpression; readonly timeZone: string } => {
  if (!isRecord(cron) || !hasExactKeys(cron, ['expression', 'time_zone']) || typeof cron['expression'] !== 'string') {
    throw new ScheduleInputError('invalid_rule', 'cron must contain exactly expression and time_zone, with a five-field cron expression.')
  }
  if (typeof cron['time_zone'] !== 'string') throw new ScheduleInputError('invalid_time_zone', 'time_zone must be a string.')
  return { parsed: parseCronExpression(cron['expression']), timeZone: canonicalizeTimeZone(cron['time_zone']) }
}

export const parseCronInput = (cron: CronInput): { readonly expression: string; readonly timeZone: string } => {
  const { parsed, timeZone } = parseCronDetails(cron)
  return { expression: parsed.expression, timeZone }
}
