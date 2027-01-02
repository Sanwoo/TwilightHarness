import { Type, type Static } from 'typebox'
import { exact, LocalId, Revision } from '../common/identity.js'
import { ScopeInput } from '../common/ipc-contract.js'
import { parseDto } from '../common/validation.js'
import {
  MAX_TITLE_LENGTH,
  SCHEDULE_HISTORY_COMMAND_OUTPUT_MAX_LENGTH,
  SCHEDULE_HISTORY_DETAIL_MAX_LENGTH,
  SCHEDULE_HISTORY_LIMIT,
  SCHEDULE_HISTORY_PAGE_LIMIT,
  SCHEDULE_HISTORY_REASON_MAX_LENGTH,
} from './schedule-constants.js'
import { ScheduleInstantSchema, canonicalScheduleInstant } from './schedule-instant-schema.js'
import { ScheduleRunSourceSchema } from './schedule-run.js'

const path = Type.String({ minLength: 1, maxLength: 32768 })

/** Compact worktree snapshot persisted for cleanup/inspection without depending on live project state. */
export const ScheduleHistoryWorktreeSchema = Type.Object(
  {
    repositoryRoot: Type.Optional(path),
    path: Type.Optional(path),
    branch: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
    baseCommit: Type.Optional(Type.String({ pattern: '^(?:[a-f0-9]{40}|[a-f0-9]{64})$' })),
    originalDirectory: Type.Optional(path),
    gitCommonDir: Type.Optional(path),
    gitDirectory: Type.Optional(path),
    cleanupAfterDays: Type.Optional(Type.Integer({ minimum: 1, maximum: 90 })),
  },
  exact,
)
export type ScheduleHistoryWorktree = Static<typeof ScheduleHistoryWorktreeSchema>

export const ScheduleHistoryCommandSchema = Type.Object(
  {
    exitCode: Type.Union([Type.Integer(), Type.Null()]),
    output: Type.String({ maxLength: SCHEDULE_HISTORY_COMMAND_OUTPUT_MAX_LENGTH }),
    durationMs: Type.Integer({ minimum: 0 }),
    timedOut: Type.Boolean(),
    truncated: Type.Boolean(),
  },
  exact,
)
export type ScheduleHistoryCommand = Static<typeof ScheduleHistoryCommandSchema>

const scheduleHistoryRecordProperties = {
  runId: LocalId,
  projectId: LocalId,
  scheduleId: Type.Optional(LocalId),
  eventTriggerId: Type.Optional(LocalId),
  originKind: Type.Enum(['schedule', 'event-trigger']),
  title: Type.String({ minLength: 1, maxLength: MAX_TITLE_LENGTH }),
  source: ScheduleRunSourceSchema,
  occurrenceAt: Type.Optional(ScheduleInstantSchema),
  startedAt: ScheduleInstantSchema,
  finishedAt: Type.Optional(ScheduleInstantSchema),
  status: Type.Enum(['launched', 'failed', 'skipped']),
  reason: Type.Optional(Type.String({ minLength: 1, maxLength: SCHEDULE_HISTORY_REASON_MAX_LENGTH })),
  detail: Type.Optional(Type.String({ maxLength: SCHEDULE_HISTORY_DETAIL_MAX_LENGTH })),
  taskId: Type.Optional(LocalId),
  sessionId: Type.Optional(LocalId),
  messageId: Type.Optional(LocalId),
  worktree: Type.Optional(ScheduleHistoryWorktreeSchema),
  readAt: Type.Optional(ScheduleInstantSchema),
  archivedAt: Type.Optional(ScheduleInstantSchema),
  worktreeCleanupState: Type.Optional(Type.Enum(['removed', 'blocked'])),
  worktreeCleanupReason: Type.Optional(Type.String({ minLength: 1, maxLength: 500 })),
  worktreeCleanupCheckedAt: Type.Optional(ScheduleInstantSchema),
}
const ScheduleHistoryBaseRecordSchema = Type.Object(scheduleHistoryRecordProperties, exact)
/** Command output requires its matching executionKind; session records never carry either field. */
export const ScheduleHistoryRecordSchema = Type.Union([
  ScheduleHistoryBaseRecordSchema,
  Type.Object({ ...scheduleHistoryRecordProperties, command: ScheduleHistoryCommandSchema, executionKind: Type.Enum(['command', 'script']) }, exact),
])
export type ScheduleHistoryRecord = Static<typeof ScheduleHistoryBaseRecordSchema> & {
  command?: ScheduleHistoryCommand
  executionKind?: 'command' | 'script'
}

export const ScheduleHistoryStateSchema = Type.Object({ revision: Revision, records: Type.Array(ScheduleHistoryRecordSchema, { maxItems: SCHEDULE_HISTORY_LIMIT }) }, exact)
export type ScheduleHistoryState = Omit<Static<typeof ScheduleHistoryStateSchema>, 'records'> & { records: ScheduleHistoryRecord[] }

/**
 * History list filters: projectId is required; scheduleId/eventTriggerId/archived/unread/status are optional.
 * unreadCount ignores unread/cursor/limit pagination inputs but respects projectId, scheduleId, eventTriggerId, archived and status.
 */
export const ScheduleHistoryListInput = Type.Object(
  {
    ...ScopeInput.properties,
    projectId: LocalId,
    scheduleId: Type.Optional(LocalId),
    eventTriggerId: Type.Optional(LocalId),
    archived: Type.Optional(Type.Boolean()),
    unread: Type.Optional(Type.Boolean()),
    status: Type.Optional(Type.Enum(['launched', 'failed', 'skipped'])),
    cursor: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: SCHEDULE_HISTORY_PAGE_LIMIT })),
  },
  exact,
)
export type ScheduleHistoryListRequest = Static<typeof ScheduleHistoryListInput>

/**
 * unreadCount counts unread records matching projectId and optional scheduleId/eventTriggerId/archived/status filters,
 * ignoring unread/cursor/limit pagination inputs.
 */
export const ScheduleHistoryListOutputSchema = Type.Object(
  {
    revision: Revision,
    records: Type.Array(ScheduleHistoryRecordSchema, { maxItems: SCHEDULE_HISTORY_PAGE_LIMIT }),
    nextCursor: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
    unreadCount: Type.Integer({ minimum: 0 }),
  },
  exact,
)
export type ScheduleHistoryListOutput = Omit<Static<typeof ScheduleHistoryListOutputSchema>, 'records'> & { records: ScheduleHistoryRecord[] }

export const ScheduleHistoryUpdateInput = Type.Object(
  {
    ...ScopeInput.properties,
    projectId: LocalId,
    runId: LocalId,
    action: Type.Enum(['read', 'unread', 'archive', 'unarchive']),
  },
  exact,
)
export type ScheduleHistoryUpdateRequest = Static<typeof ScheduleHistoryUpdateInput>

export const ScheduleHistoryMarkAllReadInput = Type.Object(
  {
    ...ScopeInput.properties,
    projectId: LocalId,
    scheduleId: Type.Optional(LocalId),
    eventTriggerId: Type.Optional(LocalId),
  },
  exact,
)
export type ScheduleHistoryMarkAllReadRequest = Static<typeof ScheduleHistoryMarkAllReadInput>

export const ScheduleHistoryMarkAllReadOutputSchema = Type.Object({ updated: Type.Integer({ minimum: 0 }) }, exact)
export type ScheduleHistoryMarkAllReadOutput = Static<typeof ScheduleHistoryMarkAllReadOutputSchema>

const validateHistoryInstant = (text: string, label: string): void => {
  if (!canonicalScheduleInstant(text)) throw new Error(`Invalid Schedule history ${label} instant`)
}

const validateHistoryRecord = (record: ScheduleHistoryRecord): void => {
  validateHistoryInstant(record.startedAt, 'start')
  if (record.occurrenceAt !== undefined) validateHistoryInstant(record.occurrenceAt, 'occurrence')
  if (record.finishedAt !== undefined) validateHistoryInstant(record.finishedAt, 'finish')
  if (record.readAt !== undefined) validateHistoryInstant(record.readAt, 'read')
  if (record.archivedAt !== undefined) validateHistoryInstant(record.archivedAt, 'archive')
  if (record.worktreeCleanupCheckedAt !== undefined) validateHistoryInstant(record.worktreeCleanupCheckedAt, 'worktree cleanup')
  if (!record.title.trim()) throw new Error('Invalid Schedule history title')
  if (record.reason !== undefined && !record.reason.trim()) throw new Error('Invalid Schedule history reason')
  if (record.originKind === 'schedule' && record.scheduleId === undefined) throw new Error('Invalid Schedule history schedule origin identity')
  if (record.originKind === 'event-trigger' && record.eventTriggerId === undefined) throw new Error('Invalid Schedule history event trigger origin identity')
  if (record.worktreeCleanupReason !== undefined && !record.worktreeCleanupReason.trim()) throw new Error('Invalid Schedule history worktree cleanup reason')
  if ((record.worktreeCleanupState !== undefined || record.worktreeCleanupReason !== undefined || record.worktreeCleanupCheckedAt !== undefined) && record.worktree === undefined) {
    throw new Error('Invalid Schedule history worktree cleanup without worktree')
  }
  if (record.worktreeCleanupReason !== undefined && record.worktreeCleanupState !== 'blocked') throw new Error('Invalid Schedule history worktree cleanup reason state')
  if (record.worktreeCleanupCheckedAt !== undefined && record.worktreeCleanupState === undefined) throw new Error('Invalid Schedule history worktree cleanup checked state')
  if (record.command !== undefined && record.command.output.length > SCHEDULE_HISTORY_COMMAND_OUTPUT_MAX_LENGTH) {
    throw new Error('Invalid Schedule history command output length')
  }
  if (record.executionKind !== undefined && record.command === undefined) {
    throw new Error('Invalid Schedule history executionKind without command')
  }
  if (record.command !== undefined && record.executionKind === undefined) {
    throw new Error('Invalid Schedule history command without executionKind')
  }
}

const validateParsedHistoryState = (state: ScheduleHistoryState): ScheduleHistoryState => {
  if (new Set(state.records.map((record) => record.runId)).size !== state.records.length) throw new Error('Duplicate Schedule history run identity')
  state.records.forEach(validateHistoryRecord)
  return state
}

/** Parse history state against the current precise schema without rewriting storage. */
export const parseScheduleHistoryState = (value: unknown): ScheduleHistoryState => parseDto(ScheduleHistoryStateSchema, value)

/** Validate history identity uniqueness and canonical instants. */
export const validateScheduleHistoryState = (value: unknown): ScheduleHistoryState => validateParsedHistoryState(parseScheduleHistoryState(value))
