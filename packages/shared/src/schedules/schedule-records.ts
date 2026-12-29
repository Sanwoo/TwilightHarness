import { canonicalJson } from '../common/json.js'
import { parseCronDetails, parseCronInput } from './cron-expression.js'
import { nextCronTarget, nextDailyTarget, nextWeeklyTarget } from './schedule-occurrences.js'
import { nextRruleTarget, parseRruleExpression } from './rrule-expression.js'
import {
  canonicalizeTimeZone,
  dailyTime,
  futureInstant,
  hasExactKeys,
  inFourDigitYearRange,
  isRecord,
  MIN_EVERY_INTERVAL_SECONDS,
  normalizeWeekdays,
  parseAtOffsetInstant,
  parseLocalAt,
  resolveLocalAt,
  ScheduleInputError,
  scheduleTitle,
  weeklyTime,
} from './schedule-validation.js'
import type {
  AfterScheduleRecord,
  AtInput,
  AtScheduleRecord,
  CronInput,
  CronScheduleRecord,
  DailyInput,
  DailyScheduleRecord,
  EveryScheduleRecord,
  LocalAtInput,
  RecurringScheduleRecord,
  RruleInput,
  RruleScheduleRecord,
  ScheduleCreate,
  ScheduleCreateRequest,
  ScheduleRecord,
  ScheduleTiming,
  ScheduleTimingChange,
  WeeklyInput,
  WeeklyScheduleRecord,
} from './schedule.js'

type TimingFields<T extends ScheduleRecord = ScheduleRecord> = T extends ScheduleRecord ? Omit<T, 'id' | 'title' | 'prompt'> : never
export type ScheduleTimingIntent = { timing: ScheduleTiming } | { current: ScheduleRecord; change?: ScheduleTimingChange }

/** An unchanged edit keeps the committed occurrence, even when it is already due. */
export const resolveScheduleTiming = (intent: ScheduleTimingIntent, now: number): { timing: TimingFields; retained: boolean } => {
  if ('timing' in intent) return { timing: calculateTiming(intent.timing, now), retained: false }
  if (intent.change && !sameScheduleTiming(intent.current, intent.change)) return { timing: calculateTiming(intent.change, now), retained: false }
  const { id: _id, title: _title, prompt: _prompt, ...timing } = intent.current
  return { timing, retained: true }
}

const calculateTiming = (timing: ScheduleTiming, now: number): TimingFields => {
  switch (timing.kind) {
    case 'after':
      return afterTiming(timing.after_seconds, now)
    case 'at':
      return atTiming(timing.at, now)
    case 'every':
      return everyTiming(timing.every_seconds, now)
    case 'daily':
      return dailyTiming(timing.daily, now)
    case 'weekly':
      return weeklyTiming(timing.weekly, now)
    case 'cron':
      return cronTiming(timing.cron, now)
    case 'rrule':
      return rruleTiming(timing.rrule, now)
  }
}

/** Equivalent rules retain their already scheduled occurrence; invalid calendar inputs still throw. */
export const sameScheduleTiming = (record: ScheduleRecord, change: ScheduleTimingChange): boolean => {
  switch (change.kind) {
    case 'at':
      return (record.kind === 'after' || record.kind === 'at') && parseAtInput(change.at) === Date.parse(record.scheduledAt)
    case 'every':
      return record.kind === 'every' && record.everySeconds === change.every_seconds
    case 'daily':
      return record.kind === 'daily' && canonicalJson(parseDailyInput(change.daily)) === canonicalJson({ time: record.time, timeZone: canonicalizeTimeZone(record.timeZone) })
    case 'weekly':
      return (
        record.kind === 'weekly' && canonicalJson(parseWeeklyInput(change.weekly)) === canonicalJson({ time: record.time, timeZone: canonicalizeTimeZone(record.timeZone), weekdays: record.weekdays })
      )
    case 'cron':
      return record.kind === 'cron' && canonicalJson(parseCronInput(change.cron)) === canonicalJson({ expression: record.expression, timeZone: canonicalizeTimeZone(record.timeZone) })
    case 'rrule': {
      if (record.kind !== 'rrule') return false
      const input = parseRruleInput(change.rrule)
      return input.expression === record.expression && input.timeZone === canonicalizeTimeZone(record.timeZone) && input.dtstart === Date.parse(record.dtstart)
    }
  }
}

export const normalizeSchedulePrompt = (prompt: string): string => {
  const normalizedPrompt = prompt.trim()
  if (normalizedPrompt.length === 0) {
    throw new ScheduleInputError('invalid_prompt', 'prompt must be non-empty after trimming.')
  }
  return normalizedPrompt
}

const recordDetails = (id: string, prompt: string, title: string): Pick<ScheduleRecord, 'id' | 'prompt' | 'title'> => ({
  id,
  prompt: normalizeSchedulePrompt(prompt),
  title: scheduleTitle(title),
})

export const createScheduleRecord = (id: string, request: ScheduleCreate, now: number): ScheduleRecord => {
  const { prompt, title, timing } = normalizeScheduleCreate(request)
  return Object.freeze({ ...recordDetails(id, prompt, title), ...resolveScheduleTiming({ timing }, now).timing })
}

export const createAfterScheduleRecord = (id: string, prompt: string, afterSeconds: number, now: number, title: string): AfterScheduleRecord =>
  Object.freeze({ ...recordDetails(id, prompt, title), ...afterTiming(afterSeconds, now) })

export const createAtScheduleRecord = (id: string, prompt: string, at: AtInput, now: number, title: string): AtScheduleRecord =>
  Object.freeze({ ...recordDetails(id, prompt, title), ...atTiming(at, now) })

export const createEveryScheduleRecord = (id: string, prompt: string, everySeconds: number, now: number, title: string): EveryScheduleRecord =>
  Object.freeze({ ...recordDetails(id, prompt, title), ...everyTiming(everySeconds, now) })

export const createDailyScheduleRecord = (id: string, prompt: string, daily: DailyInput, now: number, title: string): DailyScheduleRecord =>
  Object.freeze({ ...recordDetails(id, prompt, title), ...dailyTiming(daily, now) })

export const createWeeklyScheduleRecord = (id: string, prompt: string, weekly: WeeklyInput, now: number, title: string): WeeklyScheduleRecord =>
  Object.freeze({ ...recordDetails(id, prompt, title), ...weeklyTiming(weekly, now) })

export const createCronScheduleRecord = (id: string, prompt: string, cron: CronInput, now: number, title: string): CronScheduleRecord =>
  Object.freeze({ ...recordDetails(id, prompt, title), ...cronTiming(cron, now) })

export const createRruleScheduleRecord = (id: string, prompt: string, rrule: RruleInput, now: number, title: string): RruleScheduleRecord =>
  Object.freeze({ ...recordDetails(id, prompt, title), ...rruleTiming(rrule, now) })

const afterTiming = (afterSeconds: number, now: number): TimingFields<AfterScheduleRecord> => {
  if (!Number.isSafeInteger(afterSeconds) || afterSeconds <= 0) {
    throw new ScheduleInputError('invalid_rule', 'after_seconds must be a positive safe integer.')
  }
  const delay = afterSeconds * 1000
  const target = now + delay
  return {
    kind: 'after',
    afterSeconds,
    scheduledAt: futureInstant(target, now),
  }
}

const atTiming = (at: AtInput, now: number): TimingFields<AtScheduleRecord> => ({ kind: 'at', scheduledAt: futureInstant(parseAtInput(at), now) })

export const parseAtInput = (at: AtInput): number => {
  if (typeof at === 'string') return parseAtOffsetInstant(at)
  if (!isRecord(at)) throw new ScheduleInputError('invalid_rule', 'at must be an explicit-offset string or local calendar object.')

  if (!hasExactKeys(at, ['date', 'time', 'time_zone'])) {
    throw new ScheduleInputError('invalid_rule', 'Local at must contain exactly date, time, and time_zone.')
  }
  if (typeof at['date'] !== 'string' || typeof at['time'] !== 'string') {
    throw new ScheduleInputError('invalid_rule', 'Local at date and time must be strings.')
  }
  const rawTimeZone = at['time_zone']
  if (typeof rawTimeZone !== 'string') {
    throw new ScheduleInputError('invalid_time_zone', 'time_zone must be a string.')
  }
  const local: LocalAtInput = {
    date: at['date'],
    time: at['time'],
    time_zone: rawTimeZone,
  }
  return resolveLocalAt(parseLocalAt(local), canonicalizeTimeZone(rawTimeZone))
}

const everyTiming = (everySeconds: number, now: number): TimingFields<EveryScheduleRecord> => {
  if (!Number.isSafeInteger(everySeconds)) {
    throw new ScheduleInputError('invalid_rule', 'every_seconds must be a safe integer.')
  }
  if (everySeconds < MIN_EVERY_INTERVAL_SECONDS) {
    throw new ScheduleInputError('frequency_too_high', `every_seconds must be at least ${MIN_EVERY_INTERVAL_SECONDS}.`)
  }
  const interval = everySeconds * 1000
  const target = now + interval
  return {
    kind: 'every',
    everySeconds,
    scheduledAt: futureInstant(target, now),
  }
}

const dailyTiming = (daily: DailyInput, now: number): TimingFields<DailyScheduleRecord> => {
  const { time, timeZone } = parseDailyInput(daily)
  if (!inFourDigitYearRange(now)) {
    throw new ScheduleInputError('time_out_of_range', 'Daily creation time must be a representable four-digit-year UTC instant.')
  }
  const scheduledAt = nextDailyTarget(dailyTime(time), timeZone, now)
  if (scheduledAt === undefined) {
    throw new ScheduleInputError('time_out_of_range', 'No future daily occurrence is representable as a four-digit-year UTC instant.')
  }
  return {
    kind: 'daily',
    time,
    timeZone,
    scheduledAt,
  }
}

export const parseDailyInput = (
  daily: DailyInput,
): {
  readonly time: string
  readonly timeZone: string
} => {
  if (!isRecord(daily) || !hasExactKeys(daily, ['time', 'time_zone']) || typeof daily['time'] !== 'string') {
    throw new ScheduleInputError('invalid_rule', 'daily must contain exactly time and time_zone, with time HH:mm:ss and optional 1-3 fractional digits.')
  }
  if (typeof daily['time_zone'] !== 'string') {
    throw new ScheduleInputError('invalid_time_zone', 'time_zone must be a string.')
  }
  return {
    time: dailyTime(daily['time']).toString({ fractionalSecondDigits: 3 }),
    timeZone: canonicalizeTimeZone(daily['time_zone']),
  }
}

const weeklyTiming = (weekly: WeeklyInput, now: number): TimingFields<WeeklyScheduleRecord> => {
  const { time, timeZone, weekdays } = parseWeeklyInput(weekly)
  if (!inFourDigitYearRange(now)) {
    throw new ScheduleInputError('time_out_of_range', 'Weekly creation time must be a representable four-digit-year UTC instant.')
  }
  const scheduledAt = nextWeeklyTarget(weeklyTime(time), timeZone, weekdays, now)
  if (scheduledAt === undefined) {
    throw new ScheduleInputError('time_out_of_range', 'No future weekly occurrence is representable as a four-digit-year UTC instant.')
  }
  return {
    kind: 'weekly',
    time,
    timeZone,
    weekdays,
    scheduledAt,
  }
}

const cronTiming = (cron: CronInput, now: number): TimingFields<CronScheduleRecord> => {
  const { parsed, timeZone } = parseCronDetails(cron)
  const expression = parsed.expression
  if (!inFourDigitYearRange(now)) {
    throw new ScheduleInputError('time_out_of_range', 'Cron creation time must be a representable four-digit-year UTC instant.')
  }
  const scheduledAt = nextCronTarget(parsed, timeZone, now)
  if (scheduledAt === undefined) {
    throw new ScheduleInputError('time_out_of_range', 'No future cron occurrence is representable as a four-digit-year UTC instant.')
  }
  return {
    kind: 'cron',
    expression,
    timeZone,
    scheduledAt,
  }
}

const rruleTiming = (rrule: RruleInput, now: number): TimingFields<RruleScheduleRecord> => {
  const { expression, timeZone, dtstart } = parseRruleInput(rrule)
  if (!inFourDigitYearRange(now)) {
    throw new ScheduleInputError('time_out_of_range', 'RRULE creation time must be a representable four-digit-year UTC instant.')
  }
  const scheduledAt = nextRruleTarget(parseRruleExpression(expression), dtstart, timeZone, now)
  if (scheduledAt === undefined) {
    throw new ScheduleInputError('invalid_rule', 'rrule.expression has no future occurrence within the supported range.')
  }
  return {
    kind: 'rrule',
    expression,
    timeZone,
    dtstart: new Date(dtstart).toISOString(),
    scheduledAt,
  }
}

export const parseRruleInput = (
  rrule: RruleInput,
): {
  readonly expression: string
  readonly timeZone: string
  readonly dtstart: number
} => {
  if (!isRecord(rrule) || !hasExactKeys(rrule, ['expression', 'time_zone', 'start_at']) || typeof rrule['expression'] !== 'string') {
    throw new ScheduleInputError('invalid_rule', 'rrule must contain exactly expression, time_zone, and start_at.')
  }
  if (typeof rrule['time_zone'] !== 'string') throw new ScheduleInputError('invalid_time_zone', 'time_zone must be a string.')
  const parsed = parseRruleExpression(rrule['expression'])
  const dtstart = parseAtInput(rrule['start_at'] as AtInput)
  if (!inFourDigitYearRange(dtstart)) {
    throw new ScheduleInputError('time_out_of_range', 'RRULE start_at must be representable as a four-digit-year RFC 3339 UTC instant.')
  }
  return { expression: parsed.expression, timeZone: canonicalizeTimeZone(rrule['time_zone']), dtstart }
}

/** Compute the next future occurrence for a recurring rule after a pause/reconfirm without catching up missed runs. */
export const renewRecurringScheduleRecord = (record: RecurringScheduleRecord, now: number): ScheduleRecord => {
  switch (record.kind) {
    case 'every':
      return Object.freeze({ id: record.id, title: record.title, prompt: record.prompt, ...everyTiming(record.everySeconds, now) })
    case 'daily':
      return Object.freeze({ id: record.id, title: record.title, prompt: record.prompt, ...dailyTiming({ time: record.time, time_zone: record.timeZone }, now) })
    case 'weekly':
      return Object.freeze({
        id: record.id,
        title: record.title,
        prompt: record.prompt,
        ...weeklyTiming({ time: record.time, time_zone: record.timeZone, weekdays: record.weekdays }, now),
      })
    case 'cron':
      return Object.freeze({
        id: record.id,
        title: record.title,
        prompt: record.prompt,
        ...cronTiming({ expression: record.expression, time_zone: record.timeZone }, now),
      })
    case 'rrule': {
      if (!inFourDigitYearRange(now)) {
        throw new ScheduleInputError('time_out_of_range', 'RRULE renewal time must be a representable four-digit-year UTC instant.')
      }
      const scheduledAt = nextRruleTarget(parseRruleExpression(record.expression), Date.parse(record.dtstart), record.timeZone, now)
      if (scheduledAt === undefined) {
        throw new ScheduleInputError('invalid_rule', 'rrule.expression has no future occurrence within the supported range.')
      }
      return Object.freeze({
        id: record.id,
        title: record.title,
        prompt: record.prompt,
        kind: 'rrule',
        expression: record.expression,
        timeZone: record.timeZone,
        dtstart: record.dtstart,
        scheduledAt,
      })
    }
  }
}

export const parseWeeklyInput = (
  weekly: WeeklyInput,
): {
  readonly time: string
  readonly timeZone: string
  readonly weekdays: number[]
} => {
  if (!isRecord(weekly) || !hasExactKeys(weekly, ['time', 'time_zone', 'weekdays']) || typeof weekly['time'] !== 'string') {
    throw new ScheduleInputError('invalid_rule', 'weekly must contain exactly time, time_zone, and weekdays, with time HH:mm:ss and optional 1-3 fractional digits.')
  }
  if (typeof weekly['time_zone'] !== 'string') {
    throw new ScheduleInputError('invalid_time_zone', 'time_zone must be a string.')
  }
  return {
    time: weeklyTime(weekly['time']).toString({ fractionalSecondDigits: 3 }),
    timeZone: canonicalizeTimeZone(weekly['time_zone']),
    weekdays: normalizeWeekdays(weekly['weekdays']),
  }
}

/** Normalize exactly one external selector at the schedule service admission boundary. */
export const normalizeScheduleCreate = (request: ScheduleCreate): ScheduleCreateRequest => {
  if ([request.after_seconds, request.at, request.every_seconds, request.daily, request.weekly, request.cron, request.rrule].filter((value) => value !== undefined).length !== 1)
    throw new ScheduleInputError('invalid_selector', '请选择且仅选择一种定时规则。')
  const base = { title: request.title, prompt: request.prompt }
  if (request.after_seconds !== undefined) return { ...base, timing: { kind: 'after', after_seconds: request.after_seconds } }
  if (request.at !== undefined) return { ...base, timing: { kind: 'at', at: request.at } }
  if (request.every_seconds !== undefined) return { ...base, timing: { kind: 'every', every_seconds: request.every_seconds } }
  if (request.daily !== undefined) return { ...base, timing: { kind: 'daily', daily: request.daily } }
  if (request.weekly !== undefined) return { ...base, timing: { kind: 'weekly', weekly: request.weekly } }
  if (request.cron !== undefined) return { ...base, timing: { kind: 'cron', cron: request.cron } }
  if (request.rrule !== undefined) return { ...base, timing: { kind: 'rrule', rrule: request.rrule } }
  throw new ScheduleInputError('invalid_selector', '请选择且仅选择一种定时规则。')
}
