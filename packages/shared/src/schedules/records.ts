import type {
  ScheduleCreate,
  ScheduleCreateRequest,
  AfterScheduleRecord,
  AtInput,
  AtScheduleRecord,
  EveryScheduleRecord,
  CronInput,
  CronScheduleRecord,
  DailyInput,
  DailyScheduleRecord,
  WeeklyInput,
  WeeklyScheduleRecord,
  LocalAtInput,
} from './schedule.js'
import {
  inFourDigitYearRange,
  MIN_EVERY_INTERVAL_SECONDS,
  ScheduleInputError,
  isRecord,
  hasExactKeys,
  scheduleTitle,
  canonicalizeTimeZone,
  parseLocalAt,
  resolveLocalAt,
  futureInstant,
  parseAtOffsetInstant,
  dailyTime,
  weeklyTime,
  normalizeWeekdays,
} from './primitives.js'
import { nextDailyTarget, nextWeeklyTarget, nextCronTarget } from './occurrences.js'
import { parseCronDetails } from './cron.js'

export const normalizeSchedulePrompt = (prompt: string): string => {
  const normalizedPrompt = prompt.trim()
  if (normalizedPrompt.length === 0) {
    throw new ScheduleInputError('invalid_prompt', 'prompt must be non-empty after trimming.')
  }
  return normalizedPrompt
}

export const createAfterScheduleRecord = (id: string, prompt: string, afterSeconds: number, now: number, title: string): AfterScheduleRecord => {
  const normalizedPrompt = normalizeSchedulePrompt(prompt)
  if (!Number.isSafeInteger(afterSeconds) || afterSeconds <= 0) {
    throw new ScheduleInputError('invalid_rule', 'after_seconds must be a positive safe integer.')
  }
  const delay = afterSeconds * 1000
  const target = now + delay
  return Object.freeze({
    id,
    kind: 'after',
    title: scheduleTitle(title),
    prompt: normalizedPrompt,
    afterSeconds,
    scheduledAt: futureInstant(target, now),
  })
}

export const createAtScheduleRecord = (id: string, prompt: string, at: AtInput, now: number, title: string): AtScheduleRecord => {
  const normalizedPrompt = normalizeSchedulePrompt(prompt)
  return Object.freeze({
    id,
    kind: 'at',
    title: scheduleTitle(title),
    prompt: normalizedPrompt,
    scheduledAt: futureInstant(parseAtInput(at), now),
  })
}

export const parseAtInput = (at: AtInput): number => {
  let target: number
  if (typeof at === 'string') {
    target = parseAtOffsetInstant(at)
  } else if (isRecord(at)) {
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
    target = resolveLocalAt(parseLocalAt(local), canonicalizeTimeZone(rawTimeZone))
  } else {
    throw new ScheduleInputError('invalid_rule', 'at must be an explicit-offset string or local calendar object.')
  }
  return target
}

export const createEveryScheduleRecord = (id: string, prompt: string, everySeconds: number, now: number, title: string): EveryScheduleRecord => {
  const normalizedPrompt = normalizeSchedulePrompt(prompt)
  if (!Number.isSafeInteger(everySeconds)) {
    throw new ScheduleInputError('invalid_rule', 'every_seconds must be a safe integer.')
  }
  if (everySeconds < MIN_EVERY_INTERVAL_SECONDS) {
    throw new ScheduleInputError('frequency_too_high', `every_seconds must be at least ${MIN_EVERY_INTERVAL_SECONDS}.`)
  }
  const interval = everySeconds * 1000
  const target = now + interval
  return Object.freeze({
    id,
    kind: 'every',
    title: scheduleTitle(title),
    prompt: normalizedPrompt,
    everySeconds,
    scheduledAt: futureInstant(target, now),
  })
}

export const createDailyScheduleRecord = (id: string, prompt: string, daily: DailyInput, now: number, title: string): DailyScheduleRecord => {
  const normalizedPrompt = normalizeSchedulePrompt(prompt)
  const { time, timeZone } = parseDailyInput(daily)
  if (!inFourDigitYearRange(now)) {
    throw new ScheduleInputError('time_out_of_range', 'Daily creation time must be a representable four-digit-year UTC instant.')
  }
  const scheduledAt = nextDailyTarget(dailyTime(time), timeZone, now)
  if (scheduledAt === undefined) {
    throw new ScheduleInputError('time_out_of_range', 'No future daily occurrence is representable as a four-digit-year UTC instant.')
  }
  return Object.freeze({
    id,
    kind: 'daily',
    title: scheduleTitle(title),
    prompt: normalizedPrompt,
    time,
    timeZone,
    scheduledAt,
  })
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

export const createWeeklyScheduleRecord = (id: string, prompt: string, weekly: WeeklyInput, now: number, title: string): WeeklyScheduleRecord => {
  const normalizedPrompt = normalizeSchedulePrompt(prompt)
  const { time, timeZone, weekdays } = parseWeeklyInput(weekly)
  if (!inFourDigitYearRange(now)) {
    throw new ScheduleInputError('time_out_of_range', 'Weekly creation time must be a representable four-digit-year UTC instant.')
  }
  const scheduledAt = nextWeeklyTarget(weeklyTime(time), timeZone, weekdays, now)
  if (scheduledAt === undefined) {
    throw new ScheduleInputError('time_out_of_range', 'No future weekly occurrence is representable as a four-digit-year UTC instant.')
  }
  return Object.freeze({
    id,
    kind: 'weekly',
    title: scheduleTitle(title),
    prompt: normalizedPrompt,
    time,
    timeZone,
    weekdays,
    scheduledAt,
  })
}

export const createCronScheduleRecord = (id: string, prompt: string, cron: CronInput, now: number, title: string): CronScheduleRecord => {
  const normalizedPrompt = normalizeSchedulePrompt(prompt)
  const { parsed, timeZone } = parseCronDetails(cron)
  const expression = parsed.expression
  if (!inFourDigitYearRange(now)) {
    throw new ScheduleInputError('time_out_of_range', 'Cron creation time must be a representable four-digit-year UTC instant.')
  }
  const scheduledAt = nextCronTarget(parsed, timeZone, now)
  if (scheduledAt === undefined) {
    throw new ScheduleInputError('time_out_of_range', 'No future cron occurrence is representable as a four-digit-year UTC instant.')
  }
  return Object.freeze({
    id,
    kind: 'cron',
    title: scheduleTitle(title),
    prompt: normalizedPrompt,
    expression,
    timeZone,
    scheduledAt,
  })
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
  if ([request.after_seconds, request.at, request.every_seconds, request.daily, request.weekly, request.cron].filter((value) => value !== undefined).length !== 1)
    throw new ScheduleInputError('invalid_selector', '请选择且仅选择一种定时规则。')
  const timing: ScheduleCreateRequest['timing'] =
    request.after_seconds !== undefined
      ? { kind: 'after', after_seconds: request.after_seconds }
      : request.at !== undefined
        ? { kind: 'at', at: request.at }
        : request.every_seconds !== undefined
          ? { kind: 'every', every_seconds: request.every_seconds }
          : request.daily !== undefined
            ? { kind: 'daily', daily: request.daily }
            : request.weekly !== undefined
              ? { kind: 'weekly', weekly: request.weekly }
              : { kind: 'cron', cron: request.cron! }
  return { title: request.title, prompt: request.prompt, timing }
}
