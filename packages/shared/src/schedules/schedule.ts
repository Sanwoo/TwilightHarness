import { Type, type Static } from 'typebox'
import { ModelSelectionSchema } from '../capabilities/models.js'
import { exact, LocalId, PositiveRevision, Revision } from '../common/identity.js'
import { ScopeInput, type IpcMethod, type IpcMethodsBridge } from '../common/ipc-contract.js'

import { LOCAL_CLOCK_PATTERN, MAX_TITLE_LENGTH, MIN_EVERY_INTERVAL_SECONDS } from './schedule-constants.js'
import {
  ScheduleEventTriggerCreateInput,
  ScheduleEventTriggerDeleteInput,
  ScheduleEventTriggerDirectorySchema,
  ScheduleEventTriggerListInput,
  ScheduleEventTriggerSchema,
  ScheduleEventTriggerUpdateInput,
} from './schedule-events.js'
import {
  ScheduleHistoryListInput,
  ScheduleHistoryListOutputSchema,
  ScheduleHistoryMarkAllReadInput,
  ScheduleHistoryMarkAllReadOutputSchema,
  ScheduleHistoryRecordSchema,
  ScheduleHistoryUpdateInput,
} from './schedule-history.js'
import { NetworkAllowlistSchema } from '../tasks/network-policy.js'
import { ScheduleInstantSchema } from './schedule-instant-schema.js'
import { SchedulePolicySchema } from './schedule-policy.js'
import { SCHEDULE_RUN_LIMIT, SchedulePendingLaunchSchema, ScheduleRunSchema } from './schedule-run.js'
import { ScheduleExecutionPolicySchema, ScheduleGroupTargetWishSchema, ScheduleTargetSchema, ScheduleTargetWishSchema, ScheduleWorktreeSchema } from './schedule-target.js'

export { ScheduleInstantSchema } from './schedule-instant-schema.js'
export { SCHEDULE_RUN_LIMIT, SchedulePendingLaunchSchema, ScheduleRunSchema, ScheduleRunSourceSchema, type SchedulePendingLaunch, type ScheduleRun, type ScheduleRunSource } from './schedule-run.js'
export {
  ScheduleCommandTargetSchema,
  ScheduleExecutionPolicySchema,
  ScheduleGroupTargetWishSchema,
  ScheduleNewSessionTargetSchema,
  ScheduleNewSessionTargetWishSchema,
  ScheduleScriptTargetSchema,
  ScheduleSessionTargetSchema,
  ScheduleSessionTargetWishSchema,
  ScheduleTargetSchema,
  ScheduleTargetWishSchema,
  ScheduleWorktreeSchema,
  normalizeScheduleNetworkAllowlist,
  normalizeScheduleTarget,
  scheduleGroupTargetSignature,
  scheduleTargetNetworkAllowlist,
  snapshotScheduleTargetNetworkAllowlist,
  type ScheduleCommandTarget,
  type ScheduleExecutionPolicy,
  type ScheduleGroupTargetWish,
  type ScheduleNewSessionTarget,
  type ScheduleNewSessionTargetWish,
  type ScheduleScriptTarget,
  type ScheduleSessionTarget,
  type ScheduleTarget,
  type ScheduleTargetWish,
  type ScheduleWorktree,
} from './schedule-target.js'

const prompt = Type.String({ minLength: 1, maxLength: 6000 })
const title = Type.String({ minLength: 1, maxLength: MAX_TITLE_LENGTH })
const localTime = Type.String({ pattern: LOCAL_CLOCK_PATTERN })
const zone = Type.String({ minLength: 1, maxLength: 128 })

const localAt = Type.Object({ date: Type.String({ pattern: '^(?!0000)\\d{4}-\\d{2}-\\d{2}$' }), time: localTime, time_zone: zone }, exact)
export const ScheduleAtSchema = Type.Union([Type.String({ minLength: 1, maxLength: 64 }), localAt])
const daily = Type.Object({ time: localTime, time_zone: zone }, exact)
const weekly = Type.Object({ ...daily.properties, weekdays: Type.Array(Type.Integer({ minimum: 1, maximum: 7 }), { minItems: 1, maxItems: 7, uniqueItems: true }) }, exact)
const cron = Type.Object({ expression: Type.String({ minLength: 1, maxLength: 256 }), time_zone: zone }, exact)
const rrule = Type.Object({ expression: Type.String({ minLength: 1, maxLength: 512 }), time_zone: zone, start_at: ScheduleAtSchema }, exact)
const baseSelectors = {
  after_seconds: Type.Optional(PositiveRevision),
  at: Type.Optional(ScheduleAtSchema),
  every_seconds: Type.Optional(Type.Integer({ minimum: MIN_EVERY_INTERVAL_SECONDS, maximum: Number.MAX_SAFE_INTEGER })),
  daily: Type.Optional(daily),
  weekly: Type.Optional(weekly),
  cron: Type.Optional(cron),
}
const selectors = { ...baseSelectors, rrule: Type.Optional(rrule) }
export const ScheduleCreateSchema = Type.Object({ title, prompt, ...selectors, policy: Type.Optional(SchedulePolicySchema) }, exact)
export type ScheduleCreate = Static<typeof ScheduleCreateSchema>
export const ScheduleTimingSchema = Type.Union([
  Type.Object({ kind: Type.Literal('at'), at: ScheduleAtSchema }, exact),
  Type.Object({ kind: Type.Literal('every'), every_seconds: Type.Integer({ minimum: MIN_EVERY_INTERVAL_SECONDS, maximum: Number.MAX_SAFE_INTEGER }) }, exact),
  Type.Object({ kind: Type.Literal('daily'), daily }, exact),
  Type.Object({ kind: Type.Literal('weekly'), weekly }, exact),
  Type.Object({ kind: Type.Literal('cron'), cron }, exact),
  Type.Object({ kind: Type.Literal('rrule'), rrule }, exact),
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
    case 'rrule':
      return { rrule: timing.rrule }
  }
}
const base = { id: LocalId, title, prompt, scheduledAt: ScheduleInstantSchema }
export const ScheduleRecordSchema = Type.Union([
  Type.Object({ ...base, kind: Type.Literal('after'), afterSeconds: PositiveRevision }, exact),
  Type.Object({ ...base, kind: Type.Literal('at') }, exact),
  Type.Object({ ...base, kind: Type.Literal('every'), everySeconds: Type.Integer({ minimum: MIN_EVERY_INTERVAL_SECONDS, maximum: Number.MAX_SAFE_INTEGER }) }, exact),
  Type.Object({ ...base, kind: Type.Literal('daily'), time: localTime, timeZone: zone }, exact),
  Type.Object({ ...base, kind: Type.Literal('weekly'), time: localTime, timeZone: zone, weekdays: weekly.properties.weekdays }, exact),
  Type.Object({ ...base, kind: Type.Literal('cron'), expression: cron.properties.expression, timeZone: zone }, exact),
  Type.Object({ ...base, kind: Type.Literal('rrule'), expression: rrule.properties.expression, timeZone: zone, dtstart: ScheduleInstantSchema }, exact),
])
export type ScheduleRecord = Static<typeof ScheduleRecordSchema>
export type AfterScheduleRecord = Extract<ScheduleRecord, { kind: 'after' }>
export type AtScheduleRecord = Extract<ScheduleRecord, { kind: 'at' }>
export type EveryScheduleRecord = Extract<ScheduleRecord, { kind: 'every' }>
export type DailyScheduleRecord = Extract<ScheduleRecord, { kind: 'daily' }>
export type WeeklyScheduleRecord = Extract<ScheduleRecord, { kind: 'weekly' }>
export type CronScheduleRecord = Extract<ScheduleRecord, { kind: 'cron' }>
export type RruleScheduleRecord = Extract<ScheduleRecord, { kind: 'rrule' }>
export type OneShotScheduleRecord = AfterScheduleRecord | AtScheduleRecord
export type RecurringScheduleRecord = Exclude<ScheduleRecord, OneShotScheduleRecord>
export type AtInput = Static<typeof ScheduleAtSchema>
export type LocalAtInput = Static<typeof localAt>
export type DailyInput = Static<typeof daily>
export type WeeklyInput = Static<typeof weekly>
export type CronInput = Static<typeof cron>
export type RruleInput = Static<typeof rrule>
export interface RecurringOccurrence {
  occurrenceAt: string
  nextScheduledAt?: string
}
export const ScheduleDeliverySchema = Type.Object({ scheduledAt: ScheduleInstantSchema, deliveredAt: ScheduleInstantSchema, messageId: LocalId, prompt }, exact)
export type ScheduleDelivery = Static<typeof ScheduleDeliverySchema>
export const ScheduleRetryStateSchema = Type.Object(
  {
    occurrenceAt: ScheduleInstantSchema,
    attempts: Type.Integer({ minimum: 1, maximum: 5 }),
    dueAt: ScheduleInstantSchema,
  },
  exact,
)
export type ScheduleRetryState = Static<typeof ScheduleRetryStateSchema>
export const ScheduleTaskSchema = Type.Object(
  {
    projectId: LocalId,
    groupId: Type.Optional(LocalId),
    target: ScheduleTargetSchema,
    record: ScheduleRecordSchema,
    policy: Type.Optional(SchedulePolicySchema),
    completedRuns: Type.Optional(Type.Integer({ minimum: 0 })),
    retryState: Type.Optional(ScheduleRetryStateSchema),
    status: Type.Enum(['active', 'inactive']),
    deliveries: Type.Array(ScheduleDeliverySchema, { maxItems: 200 }),
    earlierRecordsPruned: Type.Boolean(),
    pendingLaunch: Type.Optional(SchedulePendingLaunchSchema),
    runs: Type.Array(ScheduleRunSchema, { maxItems: SCHEDULE_RUN_LIMIT }),
  },
  exact,
)
export type ScheduleTask = Static<typeof ScheduleTaskSchema>
export const LegacyScheduleTaskSchema = Type.Object(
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
export type LegacyScheduleTask = Static<typeof LegacyScheduleTaskSchema>
export const ScheduleDiskTaskSchema = Type.Union([LegacyScheduleTaskSchema, ScheduleTaskSchema])
export type ScheduleDiskTask = Static<typeof ScheduleDiskTaskSchema>
export const ScheduleStateSchema = Type.Object(
  {
    revision: Revision,
    tasks: Type.Array(ScheduleTaskSchema),
    eventTriggers: Type.Optional(Type.Array(ScheduleEventTriggerSchema)),
  },
  exact,
)
export type ScheduleState = Static<typeof ScheduleStateSchema>
export const ScheduleDiskStateSchema = Type.Object(
  {
    revision: Revision,
    tasks: Type.Array(ScheduleDiskTaskSchema),
    eventTriggers: Type.Optional(Type.Array(ScheduleEventTriggerSchema)),
  },
  exact,
)
export type ScheduleDiskState = Static<typeof ScheduleDiskStateSchema>
export const ScheduleTaskExpectationSchema = Type.Object({ record: ScheduleRecordSchema, target: ScheduleTargetSchema }, exact)
export type ScheduleTaskExpectation = Static<typeof ScheduleTaskExpectationSchema>
export const ScheduleListInput = Type.Object({ ...ScopeInput.properties, projectId: Type.Optional(LocalId), sessionId: Type.Optional(LocalId) }, exact)
const projectBinding = { ...ScopeInput.properties, projectId: LocalId }
const sessionBinding = { ...ScopeInput.properties, projectId: LocalId, sessionId: LocalId }
export const ScheduleCreateInput = Type.Object({ ...projectBinding, target: ScheduleTargetWishSchema, request: ScheduleCreateSchema }, exact)
export const ScheduleUpdateSchema = Type.Object(
  {
    id: LocalId,
    expected: ScheduleTaskExpectationSchema,
    title: Type.Optional(title),
    prompt: Type.Optional(prompt),
    change: Type.Optional(ScheduleTimingSchema),
    target: Type.Optional(ScheduleTargetWishSchema),
    policy: Type.Optional(SchedulePolicySchema),
  },
  exact,
)
export type ScheduleUpdate = Static<typeof ScheduleUpdateSchema>
export const ScheduleUpdateInput = Type.Object({ ...projectBinding, request: ScheduleUpdateSchema }, exact)
export const ScheduleDeleteInput = Type.Object({ ...projectBinding, id: LocalId }, exact)
export const SchedulePauseInput = Type.Object({ ...projectBinding, id: LocalId }, exact)
export const ScheduleReconfirmInput = Type.Object(
  {
    ...projectBinding,
    request: Type.Object({ id: LocalId, expected: ScheduleTaskExpectationSchema }, exact),
  },
  exact,
)
export const ScheduleStopInput = Type.Object(sessionBinding, exact)
export const ScheduleGroupCreateInput = Type.Object(
  {
    ...ScopeInput.properties,
    projectIds: Type.Array(LocalId, { minItems: 2, maxItems: 20, uniqueItems: true }),
    target: ScheduleGroupTargetWishSchema,
    request: ScheduleCreateSchema,
  },
  exact,
)
export type ScheduleGroupCreateRequest = Static<typeof ScheduleGroupCreateInput>
export const ScheduleGroupUpdateRequestSchema = Type.Object(
  {
    id: ScheduleUpdateSchema.properties.id,
    expected: ScheduleUpdateSchema.properties.expected,
    title: ScheduleUpdateSchema.properties.title,
    prompt: ScheduleUpdateSchema.properties.prompt,
    change: ScheduleUpdateSchema.properties.change,
    target: Type.Optional(ScheduleGroupTargetWishSchema),
    policy: ScheduleUpdateSchema.properties.policy,
  },
  exact,
)
export type ScheduleGroupUpdateRequestPayload = Static<typeof ScheduleGroupUpdateRequestSchema>
export const ScheduleGroupUpdateInput = Type.Object({ ...ScopeInput.properties, sourceProjectId: LocalId, groupId: LocalId, request: ScheduleGroupUpdateRequestSchema }, exact)
export type ScheduleGroupUpdateRequest = Static<typeof ScheduleGroupUpdateInput>
export const ScheduleGroupGetInput = Type.Object({ ...ScopeInput.properties, projectId: LocalId, groupId: LocalId }, exact)
export type ScheduleGroupGetRequest = Static<typeof ScheduleGroupGetInput>
export const ScheduleGroupDeleteInput = Type.Object({ ...ScopeInput.properties, projectId: LocalId, groupId: LocalId }, exact)
export type ScheduleGroupDeleteRequest = Static<typeof ScheduleGroupDeleteInput>
export const ScheduleRunInput = Type.Object({ ...projectBinding, id: LocalId }, exact)
export const ScheduleCleanupWorktreeInput = Type.Object({ ...ScopeInput.properties, projectId: LocalId, runId: Type.Optional(LocalId), taskId: Type.Optional(LocalId) }, exact)
export const ScheduleDirectorySchema = Type.Object(
  {
    revision: Revision,
    tasks: Type.Array(ScheduleTaskSchema),
    eventTriggers: Type.Optional(Type.Array(ScheduleEventTriggerSchema)),
    unreadCount: Type.Optional(Type.Integer({ minimum: 0 })),
  },
  exact,
)
export type ScheduleDirectory = Static<typeof ScheduleDirectorySchema>

/** Minimal tool target wish: the executing layer binds current project/session and resolves route/default model. */
export const ScheduleToolTargetWishSchema = Type.Union([
  Type.Object({ kind: Type.Literal('session') }, exact),
  Type.Object(
    {
      kind: Type.Literal('new-session'),
      model: Type.Optional(ModelSelectionSchema),
      worktree: Type.Optional(ScheduleWorktreeSchema),
      executionPolicy: Type.Optional(ScheduleExecutionPolicySchema),
      networkAllowlist: Type.Optional(NetworkAllowlistSchema),
    },
    exact,
  ),
])
export type ScheduleToolTargetWish = Static<typeof ScheduleToolTargetWishSchema>

export const scheduleToolSchemas = {
  schedule_create: Type.Object({ title, prompt, ...selectors, policy: Type.Optional(SchedulePolicySchema), target: Type.Optional(ScheduleToolTargetWishSchema) }, exact),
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
      rrule: selectors.rrule,
      policy: Type.Optional(SchedulePolicySchema),
      target: Type.Optional(ScheduleToolTargetWishSchema),
    },
    exact,
  ),
  schedule_delete: Type.Object({ id: LocalId }, exact),
  schedule_pause: Type.Object({ id: LocalId }, exact),
  schedule_resume: Type.Object({ id: LocalId }, exact),
  schedule_run: Type.Object({ id: LocalId }, exact),
}

export const scheduleMethods = {
  getSchedules: { channel: 'harness:schedule:list', input: ScheduleListInput, output: ScheduleDirectorySchema },
  createSchedule: { channel: 'harness:schedule:create', input: ScheduleCreateInput, output: ScheduleRecordSchema },
  updateSchedule: { channel: 'harness:schedule:update', input: ScheduleUpdateInput, output: ScheduleRecordSchema },
  deleteSchedule: { channel: 'harness:schedule:delete', input: ScheduleDeleteInput, output: Type.Boolean() },
  stopSessionSchedules: { channel: 'harness:schedule:stop', input: ScheduleStopInput, output: Type.Integer({ minimum: 0 }) },
  createScheduleGroup: { channel: 'harness:schedule:group:create', input: ScheduleGroupCreateInput, output: ScheduleDirectorySchema },
  getScheduleGroup: { channel: 'harness:schedule:group:get', input: ScheduleGroupGetInput, output: ScheduleDirectorySchema },
  updateScheduleGroup: { channel: 'harness:schedule:group:update', input: ScheduleGroupUpdateInput, output: ScheduleDirectorySchema },
  deleteScheduleGroup: { channel: 'harness:schedule:group:delete', input: ScheduleGroupDeleteInput, output: Type.Boolean() },
  pauseSchedule: { channel: 'harness:schedule:pause', input: SchedulePauseInput, output: ScheduleRecordSchema },
  reconfirmSchedule: { channel: 'harness:schedule:reconfirm', input: ScheduleReconfirmInput, output: ScheduleRecordSchema },
  runSchedule: { channel: 'harness:schedule:run', input: ScheduleRunInput, output: ScheduleRunSchema },
  listScheduleRuns: {
    channel: 'harness:schedule:runs:list',
    input: ScheduleHistoryListInput,
    output: ScheduleHistoryListOutputSchema,
  },
  updateScheduleRun: {
    channel: 'harness:schedule:runs:update',
    input: ScheduleHistoryUpdateInput,
    output: ScheduleHistoryRecordSchema,
  },
  markAllScheduleRunsRead: {
    channel: 'harness:schedule:runs:mark-all-read',
    input: ScheduleHistoryMarkAllReadInput,
    output: ScheduleHistoryMarkAllReadOutputSchema,
  },
  cleanupScheduleWorktree: {
    channel: 'harness:schedule:worktree:cleanup',
    input: ScheduleCleanupWorktreeInput,
    output: Type.Boolean(),
  },
  getScheduleEventTriggers: {
    channel: 'harness:schedule:event-trigger:list',
    input: ScheduleEventTriggerListInput,
    output: ScheduleEventTriggerDirectorySchema,
  },
  createScheduleEventTrigger: {
    channel: 'harness:schedule:event-trigger:create',
    input: ScheduleEventTriggerCreateInput,
    output: ScheduleEventTriggerSchema,
  },
  updateScheduleEventTrigger: {
    channel: 'harness:schedule:event-trigger:update',
    input: ScheduleEventTriggerUpdateInput,
    output: ScheduleEventTriggerSchema,
  },
  deleteScheduleEventTrigger: {
    channel: 'harness:schedule:event-trigger:delete',
    input: ScheduleEventTriggerDeleteInput,
    output: Type.Boolean(),
  },
} as const satisfies Record<string, IpcMethod>
export type ScheduleBridge = IpcMethodsBridge<typeof scheduleMethods>
