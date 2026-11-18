import { Type, type Static } from 'typebox'
import { LocalId, Revision } from '../common/identity.js'
import { ScopeInput, type IpcMethod, type IpcMethodsBridge } from '../common/ipc-contract.js'

import { LOCAL_CLOCK_PATTERN, MAX_TITLE_LENGTH, MIN_EVERY_INTERVAL_SECONDS } from './schedule-constants.js'

const exact = { additionalProperties: false }
const prompt = Type.String({ minLength: 1, maxLength: 6000 })
const title = Type.String({ minLength: 1, maxLength: MAX_TITLE_LENGTH })
const seconds = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER })
const localTime = Type.String({ pattern: LOCAL_CLOCK_PATTERN })
const zone = Type.String({ minLength: 1, maxLength: 128 })
export const ScheduleInstantSchema = Type.String({ pattern: '^(?!0000)\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$' })
const localAt = Type.Object({ date: Type.String({ pattern: '^(?!0000)\\d{4}-\\d{2}-\\d{2}$' }), time: localTime, time_zone: zone }, exact)
export const ScheduleAtSchema = Type.Union([Type.String({ minLength: 1, maxLength: 64 }), localAt])
const daily = Type.Object({ time: localTime, time_zone: zone }, exact)
const weekly = Type.Object({ ...daily.properties, weekdays: Type.Array(Type.Integer({ minimum: 1, maximum: 7 }), { minItems: 1, maxItems: 7, uniqueItems: true }) }, exact)
const cron = Type.Object({ expression: Type.String({ minLength: 1, maxLength: 256 }), time_zone: zone }, exact)
const selectors = {
  after_seconds: Type.Optional(seconds),
  at: Type.Optional(ScheduleAtSchema),
  every_seconds: Type.Optional(Type.Integer({ minimum: MIN_EVERY_INTERVAL_SECONDS, maximum: Number.MAX_SAFE_INTEGER })),
  daily: Type.Optional(daily),
  weekly: Type.Optional(weekly),
  cron: Type.Optional(cron),
}
export const ScheduleCreateSchema = Type.Object({ title, prompt, ...selectors }, exact)
export type ScheduleCreate = Static<typeof ScheduleCreateSchema>
export const ScheduleTimingSchema = Type.Union([
  Type.Object({ kind: Type.Literal('at'), at: ScheduleAtSchema }, exact),
  Type.Object({ kind: Type.Literal('every'), every_seconds: Type.Integer({ minimum: MIN_EVERY_INTERVAL_SECONDS, maximum: Number.MAX_SAFE_INTEGER }) }, exact),
  Type.Object({ kind: Type.Literal('daily'), daily }, exact),
  Type.Object({ kind: Type.Literal('weekly'), weekly }, exact),
  Type.Object({ kind: Type.Literal('cron'), cron }, exact),
])
export type ScheduleTimingChange = Static<typeof ScheduleTimingSchema>
export type ScheduleTiming = ScheduleTimingChange | { kind: 'after'; after_seconds: number }
export type ScheduleCreateRequest = Pick<ScheduleCreate, 'title' | 'prompt'> & { timing: ScheduleTiming }

/** Preserve the external selector shape while UI and services share a discriminated rule. */
export const scheduleSelector = (timing: ScheduleTiming): Omit<ScheduleCreate, 'title' | 'prompt'> => {
  switch (timing.kind) {
    case 'after':
      return { after_seconds: timing.after_seconds }
    case 'at':
      return { at: timing.at }
    case 'every':
      return { every_seconds: timing.every_seconds }
    case 'daily':
      return { daily: timing.daily }
    case 'weekly':
      return { weekly: timing.weekly }
    case 'cron':
      return { cron: timing.cron }
  }
}
const base = { id: LocalId, title, prompt, scheduledAt: ScheduleInstantSchema }
export const ScheduleRecordSchema = Type.Union([
  Type.Object({ ...base, kind: Type.Literal('after'), afterSeconds: seconds }, exact),
  Type.Object({ ...base, kind: Type.Literal('at') }, exact),
  Type.Object({ ...base, kind: Type.Literal('every'), everySeconds: Type.Integer({ minimum: MIN_EVERY_INTERVAL_SECONDS, maximum: Number.MAX_SAFE_INTEGER }) }, exact),
  Type.Object({ ...base, kind: Type.Literal('daily'), time: localTime, timeZone: zone }, exact),
  Type.Object({ ...base, kind: Type.Literal('weekly'), time: localTime, timeZone: zone, weekdays: weekly.properties.weekdays }, exact),
  Type.Object({ ...base, kind: Type.Literal('cron'), expression: cron.properties.expression, timeZone: zone }, exact),
])
export type ScheduleRecord = Static<typeof ScheduleRecordSchema>
export type AfterScheduleRecord = Extract<ScheduleRecord, { kind: 'after' }>
export type AtScheduleRecord = Extract<ScheduleRecord, { kind: 'at' }>
export type EveryScheduleRecord = Extract<ScheduleRecord, { kind: 'every' }>
export type DailyScheduleRecord = Extract<ScheduleRecord, { kind: 'daily' }>
export type WeeklyScheduleRecord = Extract<ScheduleRecord, { kind: 'weekly' }>
export type CronScheduleRecord = Extract<ScheduleRecord, { kind: 'cron' }>
export type OneShotScheduleRecord = AfterScheduleRecord | AtScheduleRecord
export type RecurringScheduleRecord = Exclude<ScheduleRecord, OneShotScheduleRecord>
export type AtInput = Static<typeof ScheduleAtSchema>
export type LocalAtInput = Static<typeof localAt>
export type DailyInput = Static<typeof daily>
export type WeeklyInput = Static<typeof weekly>
export type CronInput = Static<typeof cron>
export interface RecurringOccurrence {
  occurrenceAt: string
  nextScheduledAt?: string
}
export const ScheduleDeliverySchema = Type.Object({ scheduledAt: ScheduleInstantSchema, deliveredAt: ScheduleInstantSchema, messageId: LocalId, prompt }, exact)
export type ScheduleDelivery = Static<typeof ScheduleDeliverySchema>
export const ScheduleTaskSchema = Type.Object(
  {
    projectId: LocalId,
    sessionId: LocalId,
    record: ScheduleRecordSchema,
    status: Type.Enum(['active', 'inactive']),
    deliveries: Type.Array(ScheduleDeliverySchema, { maxItems: 200 }),
    earlierRecordsPruned: Type.Boolean(),
  },
  exact,
)
export type ScheduleTask = Static<typeof ScheduleTaskSchema>
export const ScheduleStateSchema = Type.Object({ revision: Revision, tasks: Type.Array(ScheduleTaskSchema) }, exact)
export type ScheduleState = Static<typeof ScheduleStateSchema>
export const ScheduleListInput = Type.Object({ ...ScopeInput.properties, projectId: Type.Optional(LocalId), sessionId: Type.Optional(LocalId) }, exact)
const binding = { ...ScopeInput.properties, projectId: LocalId, sessionId: LocalId }
export const ScheduleCreateInput = Type.Object({ ...binding, request: ScheduleCreateSchema }, exact)
export const ScheduleUpdateSchema = Type.Object(
  { id: LocalId, expected: ScheduleRecordSchema, title: Type.Optional(title), prompt: Type.Optional(prompt), change: Type.Optional(ScheduleTimingSchema) },
  exact,
)
export type ScheduleUpdate = Static<typeof ScheduleUpdateSchema>
export const ScheduleUpdateInput = Type.Object({ ...binding, request: ScheduleUpdateSchema }, exact)
export const ScheduleDeleteInput = Type.Object({ ...binding, id: LocalId }, exact)
export const ScheduleStopInput = Type.Object(binding, exact)
export const ScheduleDirectorySchema = Type.Object({ revision: Revision, tasks: Type.Array(ScheduleTaskSchema) }, exact)
export type ScheduleDirectory = Static<typeof ScheduleDirectorySchema>
export const scheduleToolSchemas = {
  schedule_create: ScheduleCreateSchema,
  schedule_list: Type.Object({}, exact),
  schedule_update: Type.Object(
    {
      id: LocalId,
      title: Type.Optional(title),
      prompt: Type.Optional(prompt),
      at: selectors.at,
      every_seconds: selectors.every_seconds,
      daily: selectors.daily,
      weekly: selectors.weekly,
      cron: selectors.cron,
    },
    exact,
  ),
  schedule_delete: Type.Object({ id: LocalId }, exact),
}

export const scheduleMethods = {
  getSchedules: { channel: 'harness:schedule:list', input: ScheduleListInput, output: ScheduleDirectorySchema },
  createSchedule: { channel: 'harness:schedule:create', input: ScheduleCreateInput, output: ScheduleRecordSchema },
  updateSchedule: { channel: 'harness:schedule:update', input: ScheduleUpdateInput, output: ScheduleRecordSchema },
  deleteSchedule: { channel: 'harness:schedule:delete', input: ScheduleDeleteInput, output: Type.Boolean() },
  stopSessionSchedules: { channel: 'harness:schedule:stop', input: ScheduleStopInput, output: Type.Integer({ minimum: 0 }) },
} as const satisfies Record<string, IpcMethod>
export type ScheduleBridge = IpcMethodsBridge<typeof scheduleMethods>
