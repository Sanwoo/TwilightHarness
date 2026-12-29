/**
 * Module: automation/api/automation-api-schedules
 * Responsibility: transport DTOs and manager contracts for capability-gated HTTP schedule management.
 * Boundary: pure shared schemas/types only; runtime resource wiring lives in app/.
 */
import { Type, type Static } from 'typebox'
import { ModelSelectionSchema, type ModelSelection } from '@workspace/shared/capabilities'
import { exact } from '@workspace/shared/common'
import {
  type ScheduleExecutionPolicy,
  type SchedulePolicy,
  type ScheduleRecord,
  type ScheduleTask,
  type ScheduleWorktree,
  ScheduleExecutionPolicySchema,
  SchedulePolicySchema,
  ScheduleTaskExpectationSchema,
  ScheduleTimingSchema,
  ScheduleWorktreeSchema,
  scheduleToolSchemas,
} from '@workspace/shared/schedules'

const apiTargetSchema = Type.Union([
  Type.Object({ kind: Type.Literal('session'), sessionId: Type.String({ minLength: 1, maxLength: 128 }) }, exact),
  Type.Object(
    {
      kind: Type.Literal('new-session'),
      model: Type.Optional(ModelSelectionSchema),
      worktree: Type.Optional(ScheduleWorktreeSchema),
      executionPolicy: Type.Optional(ScheduleExecutionPolicySchema),
    },
    exact,
  ),
])

const createFields = scheduleToolSchemas.schedule_create.properties
const updateFields = scheduleToolSchemas.schedule_update.properties

export const AutomationApiScheduleCreateBodySchema = Type.Object(
  {
    title: createFields.title,
    prompt: createFields.prompt,
    after_seconds: createFields.after_seconds,
    at: createFields.at,
    every_seconds: createFields.every_seconds,
    daily: createFields.daily,
    weekly: createFields.weekly,
    cron: createFields.cron,
    rrule: createFields.rrule,
    policy: createFields.policy,
    target: Type.Optional(apiTargetSchema),
    sessionId: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
  },
  exact,
)
export type AutomationApiScheduleCreateBody = Static<typeof AutomationApiScheduleCreateBodySchema>

export const AutomationApiScheduleUpdateBodySchema = Type.Object(
  {
    title: updateFields.title,
    prompt: updateFields.prompt,
    at: updateFields.at,
    every_seconds: updateFields.every_seconds,
    daily: updateFields.daily,
    weekly: updateFields.weekly,
    cron: updateFields.cron,
    rrule: updateFields.rrule,
    policy: Type.Optional(SchedulePolicySchema),
    target: Type.Optional(apiTargetSchema),
    change: Type.Optional(ScheduleTimingSchema),
    expected: Type.Optional(ScheduleTaskExpectationSchema),
  },
  exact,
)
export type AutomationApiScheduleUpdateBody = Static<typeof AutomationApiScheduleUpdateBodySchema>

export interface AutomationApiScheduleSummary {
  id: string
  projectId: string
  title: string
  status: ScheduleTask['status']
  target: { kind: 'session'; sessionId: string } | { kind: 'new-session'; model: ModelSelection; worktree?: ScheduleWorktree; executionPolicy?: ScheduleExecutionPolicy }
  scheduledAt: string
  record: Omit<ScheduleRecord, 'prompt'>
  policy?: SchedulePolicy
  completedRuns?: number
  pendingLaunch: boolean
}

export type AutomationApiScheduleGuard = () => void

export interface AutomationApiScheduleManager {
  list: (projectId: string, guard?: AutomationApiScheduleGuard) => { revision: number; schedules: AutomationApiScheduleSummary[]; unreadCount: number }
  create: (projectId: string, input: AutomationApiScheduleCreateBody, guard?: AutomationApiScheduleGuard) => Promise<AutomationApiScheduleSummary>
  update: (projectId: string, scheduleId: string, input: AutomationApiScheduleUpdateBody, guard?: AutomationApiScheduleGuard) => Promise<AutomationApiScheduleSummary>
  pause: (projectId: string, scheduleId: string, guard?: AutomationApiScheduleGuard) => Promise<AutomationApiScheduleSummary>
  resume: (projectId: string, scheduleId: string, guard?: AutomationApiScheduleGuard) => Promise<AutomationApiScheduleSummary>
  delete: (projectId: string, scheduleId: string, guard?: AutomationApiScheduleGuard) => Promise<boolean>
}

export class AutomationApiScheduleError extends Error {
  readonly status: number
  readonly code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}
