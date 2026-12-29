import { Type, type Static } from 'typebox'
import { exact, LocalId } from '../common/identity.js'
import { ScheduleInstantSchema } from './schedule-instant-schema.js'

export const SCHEDULE_RUN_LIMIT = 20

export const ScheduleRunSourceSchema = Type.Enum(['timer', 'manual', 'mcp-event', 'api'])
export type ScheduleRunSource = Static<typeof ScheduleRunSourceSchema>

export const ScheduleRunSchema = Type.Object(
  {
    runId: LocalId,
    source: ScheduleRunSourceSchema,
    occurrenceAt: ScheduleInstantSchema,
    startedAt: ScheduleInstantSchema,
    status: Type.Enum(['launched', 'failed', 'skipped']),
    reason: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
    detail: Type.Optional(Type.String({ maxLength: 2000 })),
    taskId: Type.Optional(LocalId),
    sessionId: Type.Optional(LocalId),
    messageId: Type.Optional(LocalId),
  },
  exact,
)
export type ScheduleRun = Static<typeof ScheduleRunSchema>

export const SchedulePendingLaunchSchema = Type.Object(
  {
    runId: LocalId,
    source: Type.Optional(ScheduleRunSourceSchema),
    occurrenceAt: ScheduleInstantSchema,
    startedAt: ScheduleInstantSchema,
  },
  exact,
)
export type SchedulePendingLaunch = Static<typeof SchedulePendingLaunchSchema>
