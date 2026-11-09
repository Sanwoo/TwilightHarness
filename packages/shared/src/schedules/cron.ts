import type { CronInput } from './schedule.js'
import { ScheduleLogError, ScheduleInputError, isRecord, hasExactKeys, canonicalizeTimeZone } from './primitives.js'

export interface CronFieldSpec {
  readonly name: string
  readonly min: number
  readonly max: number
  readonly canonicalMax: number
}

export const CRON_FIELDS: readonly [CronFieldSpec, CronFieldSpec, CronFieldSpec, CronFieldSpec, CronFieldSpec] = [
  { name: 'minute', min: 0, max: 59, canonicalMax: 59 },
  { name: 'hour', min: 0, max: 23, canonicalMax: 23 },
  { name: 'day-of-month', min: 1, max: 31, canonicalMax: 31 },
  { name: 'month', min: 1, max: 12, canonicalMax: 12 },
  { name: 'day-of-week', min: 0, max: 7, canonicalMax: 6 },
]

export interface ParsedCronField {
  readonly values: readonly number[]
  readonly canonical: string
  readonly star: boolean
}

export const invalidCronField = (spec: CronFieldSpec, element: string): ScheduleInputError => {
  return new ScheduleInputError('invalid_rule', `cron.expression ${spec.name} field element ${JSON.stringify(element)} must be *, a value, a-b, */n, a-b/n, ` + 'or a comma-separated list of those.')
}

export const cronFieldValue = (text: string, spec: CronFieldSpec): number => {
  const value = Number(text)
  if (!Number.isSafeInteger(value) || value < spec.min || value > spec.max) {
    throw new ScheduleInputError('invalid_rule', `cron.expression ${spec.name} field value ${text} is outside ${spec.min}-${spec.max}.`)
  }
  return value
}

export const cronFieldStep = (text: string, spec: CronFieldSpec): number => {
  const step = Number(text)
  if (!Number.isSafeInteger(step) || step < 1) {
    throw new ScheduleInputError('invalid_rule', `cron.expression ${spec.name} field step must be a positive integer.`)
  }
  return step
}

export const cronFieldValues = (raw: string, spec: CronFieldSpec): number[] => {
  const matched = new Set<number>()
  for (const element of raw.split(',')) {
    if (element.length === 0) {
      throw new ScheduleInputError('invalid_rule', `cron.expression ${spec.name} field must not contain an empty list element.`)
    }
    if (element === '*') {
      for (let value = spec.min; value <= spec.max; value += 1) matched.add(value)
      continue
    }
    if (element.startsWith('*')) {
      const stepped = /^\*\/(?<step>\d+)$/.exec(element)
      const groups = stepped?.groups
      if (groups === undefined) throw invalidCronField(spec, element)
      const stepText = groups['step']
      if (stepText === undefined) throw invalidCronField(spec, element)
      const step = cronFieldStep(stepText, spec)
      for (let value = spec.min; value <= spec.max; value += step) matched.add(value)
      continue
    }
    const parsed = /^(?<start>\d+)(?:-(?<end>\d+))?(?:\/(?<step>\d+))?$/.exec(element)
    const groups = parsed?.groups
    if (groups === undefined) throw invalidCronField(spec, element)
    const startText = groups['start']
    if (startText === undefined) throw invalidCronField(spec, element)
    const start = cronFieldValue(startText, spec)
    const end = groups['end']
    const stepText = groups['step']
    if (end === undefined) {
      if (stepText !== undefined) throw invalidCronField(spec, element)
      matched.add(start)
      continue
    }
    const last = cronFieldValue(end, spec)
    if (start > last) {
      throw new ScheduleInputError('invalid_rule', `cron.expression ${spec.name} field range ${start}-${last} is inverted.`)
    }
    const step = stepText === undefined ? 1 : cronFieldStep(stepText, spec)
    for (let value = start; value <= last; value += step) matched.add(value)
  }
  const values = new Set<number>()
  for (const value of matched) {
    values.add(spec.canonicalMax !== spec.max && value === spec.max ? spec.min : value)
  }
  return [...values].sort((left, right) => left - right)
}

export const cronFieldValueAt = (values: readonly number[], index: number): number => {
  const value = values[index]
  if (value === undefined) throw new ScheduleLogError('cron field encoding requires a non-empty value set')
  return value
}

export const encodeCronField = (values: readonly number[]): string => {
  const first = cronFieldValueAt(values, 0)
  if (values.length === 1) return String(first)
  const last = cronFieldValueAt(values, values.length - 1)
  const step = cronFieldValueAt(values, 1) - first
  let uniform = true
  for (let index = 2; index < values.length; index += 1) {
    if (cronFieldValueAt(values, index) - cronFieldValueAt(values, index - 1) !== step) {
      uniform = false
      break
    }
  }
  if (uniform) {
    if (step === 1) return `${first}-${last}`
    return `${first}-${last}/${step}`
  }
  const parts: string[] = []
  let runStart = first
  for (let index = 1; index < values.length; index += 1) {
    const current = cronFieldValueAt(values, index)
    const previous = cronFieldValueAt(values, index - 1)
    if (current === previous + 1) continue
    parts.push(runStart === previous ? String(runStart) : `${runStart}-${previous}`)
    runStart = current
  }
  const final = cronFieldValueAt(values, values.length - 1)
  parts.push(runStart === final ? String(runStart) : `${runStart}-${final}`)
  return parts.join(',')
}

export const starWalk = (spec: CronFieldSpec, step: number): number[] => {
  const walked = new Set<number>()
  for (let value = spec.min; value <= spec.max; value += step) {
    walked.add(spec.canonicalMax !== spec.max && value === spec.max ? spec.min : value)
  }
  return [...walked].sort((left, right) => left - right)
}

export const encodeStarCronField = (values: readonly number[], spec: CronFieldSpec): string => {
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
  const walkText = `*/${bestStep}`
  return remaining.length === 0 ? walkText : `${walkText},${encodeCronField(remaining)}`
}

export const parseCronField = (raw: string, spec: CronFieldSpec): ParsedCronField => {
  const values = cronFieldValues(raw, spec)
  const star = raw.startsWith('*')
  return Object.freeze({
    values: Object.freeze(values),
    canonical: star ? encodeStarCronField(values, spec) : encodeCronField(values),
    star,
  })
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

export const parseCronExpression = (expression: string): ParsedCronExpression => {
  if (typeof expression !== 'string' || expression.length === 0 || expression.trim() !== expression) {
    throw new ScheduleInputError('invalid_rule', 'cron.expression must be a non-empty trimmed string.')
  }
  const fields = expression.split(/\s+/)
  if (fields.length !== 5) {
    throw new ScheduleInputError('invalid_rule', 'cron.expression must contain exactly five whitespace-separated fields: ' + 'minute hour day-of-month month day-of-week.')
  }
  const [minute, hour, dayOfMonth, month, dayOfWeek] = fields.map((field, index) => {
    const fieldSpec = CRON_FIELDS[index]
    if (fieldSpec === undefined) throw new ScheduleLogError('cron field specification is missing')
    return parseCronField(field, fieldSpec)
  }) as [ParsedCronField, ParsedCronField, ParsedCronField, ParsedCronField, ParsedCronField]
  return Object.freeze({
    expression: [minute, hour, dayOfMonth, month, dayOfWeek].map((field) => field.canonical).join(' '),
    minutes: minute.values,
    hours: hour.values,
    daysOfMonth: dayOfMonth.values,
    months: month.values,
    daysOfWeek: dayOfWeek.values,
    dayOfMonthStar: dayOfMonth.star,
    dayOfWeekStar: dayOfWeek.star,
  })
}

export const canonicalizeCronExpression = (expression: string): string => {
  return parseCronExpression(expression).expression
}

export const parseCronDetails = (
  cron: CronInput,
): {
  readonly parsed: ParsedCronExpression
  readonly timeZone: string
} => {
  if (!isRecord(cron) || !hasExactKeys(cron, ['expression', 'time_zone']) || typeof cron['expression'] !== 'string') {
    throw new ScheduleInputError('invalid_rule', 'cron must contain exactly expression and time_zone, with a five-field cron expression.')
  }
  if (typeof cron['time_zone'] !== 'string') {
    throw new ScheduleInputError('invalid_time_zone', 'time_zone must be a string.')
  }
  return {
    parsed: parseCronExpression(cron['expression']),
    timeZone: canonicalizeTimeZone(cron['time_zone']),
  }
}

export const parseCronInput = (cron: CronInput): { readonly expression: string; readonly timeZone: string } => {
  const { parsed, timeZone } = parseCronDetails(cron)
  return { expression: parsed.expression, timeZone }
}
