import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ValidationError, parseDto } from '@workspace/shared/common'
import {
  SCHEDULE_HISTORY_LIMIT,
  SCHEDULE_HISTORY_PAGE_LIMIT,
  ScheduleHistoryCommandSchema,
  ScheduleHistoryListInput,
  ScheduleHistoryListOutputSchema,
  ScheduleHistoryMarkAllReadInput,
  ScheduleHistoryMarkAllReadOutputSchema,
  ScheduleHistoryRecordSchema,
  ScheduleHistoryStateSchema,
  ScheduleHistoryUpdateInput,
  parseScheduleHistoryState,
  scheduleMethods,
  validateScheduleHistoryState,
  type ScheduleHistoryRecord,
} from '@workspace/shared/schedules'

const record = (overrides: Partial<ScheduleHistoryRecord> = {}): ScheduleHistoryRecord => ({
  runId: 'run-1',
  projectId: 'project',
  scheduleId: 'schedule-1',
  originKind: 'schedule',
  title: 'Title',
  source: 'timer',
  occurrenceAt: '2026-01-01T00:00:00.000Z',
  startedAt: '2026-01-01T00:00:01.000Z',
  finishedAt: '2026-01-01T00:00:02.000Z',
  status: 'launched',
  ...overrides,
})

test('history state validates unique run ids, canonical instants, origins and worktree snapshots', () => {
  const worktree = {
    repositoryRoot: '/repo',
    path: '/worktree',
    branch: 'tw/run-1',
    baseCommit: 'a'.repeat(40),
    originalDirectory: '/repo',
    gitCommonDir: '/repo/.git',
    gitDirectory: '/repo/.git/worktrees/run-1',
    cleanupAfterDays: 30,
  }
  const command = { exitCode: 0, output: 'ok', durationMs: 25, timedOut: false, truncated: false }
  const full = record({
    reason: 'ok',
    detail: 'detail',
    taskId: 'task-1',
    sessionId: 'session-1',
    messageId: 'message-1',
    worktree,
    command,
    executionKind: 'command',
    worktreeCleanupState: 'blocked',
    worktreeCleanupReason: 'still dirty',
    worktreeCleanupCheckedAt: '2026-01-01T00:00:05.000Z',
    readAt: '2026-01-01T00:00:03.000Z',
    archivedAt: '2026-01-01T00:00:04.000Z',
  })
  const { scheduleId: _scheduleId, ...eventBase } = record()
  const eventRecord: ScheduleHistoryRecord = { ...eventBase, runId: 'run-trigger', originKind: 'event-trigger', eventTriggerId: 'trigger-1' }
  const state = { revision: 2, records: [full, eventRecord] }
  assert.deepEqual(validateScheduleHistoryState(state), state)
  assert.deepEqual(validateScheduleHistoryState(parseScheduleHistoryState(state)), state)
  assert.doesNotThrow(() => parseDto(ScheduleHistoryCommandSchema, { exitCode: null, output: '', durationMs: 0, timedOut: true, truncated: true }))
  assert.doesNotThrow(() => parseDto(ScheduleHistoryCommandSchema, command))
  assert.doesNotThrow(() =>
    validateScheduleHistoryState({
      revision: 1,
      records: [record({ command, executionKind: 'command' }), record({ runId: 'run-script', command: { ...command, output: 'done' }, executionKind: 'script' })],
    }),
  )
  assert.throws(() => validateScheduleHistoryState({ revision: 1, records: [record({ command })] }), /Invalid request|command without executionKind/)
  assert.doesNotThrow(() => validateScheduleHistoryState({ revision: 1, records: [record({ runId: 'run-api', source: 'api' })] }))
  assert.throws(() => validateScheduleHistoryState({ revision: 1, records: [record({ executionKind: 'script' })] }), /Invalid request|executionKind without command/)
  assert.throws(
    () => validateScheduleHistoryState({ revision: 1, records: [record({ executionKind: 'other' as never, command })] }),
    (error: unknown) => error instanceof ValidationError,
  )
  assert.throws(
    () => parseDto(ScheduleHistoryCommandSchema, { ...command, output: 'x'.repeat(8001) }),
    (error: unknown) => error instanceof ValidationError,
  )
  assert.throws(
    () => parseDto(ScheduleHistoryCommandSchema, { ...command, durationMs: -1 }),
    (error: unknown) => error instanceof ValidationError,
  )
  assert.throws(
    () => parseDto(ScheduleHistoryCommandSchema, { ...command, exitCode: '0' }),
    (error: unknown) => error instanceof ValidationError,
  )
  assert.throws(
    () => parseDto(ScheduleHistoryCommandSchema, { ...command, extra: true }),
    (error: unknown) => error instanceof ValidationError,
  )
  assert.throws(
    () => validateScheduleHistoryState({ revision: 1, records: [record({ command: { ...command, output: 'x'.repeat(8001) } })] }),
    (error: unknown) => error instanceof ValidationError,
  )
  assert.throws(() => validateScheduleHistoryState({ revision: 1, records: [record(), record()] }), /run identity/)
  const { scheduleId: _missingScheduleId, ...withoutScheduleId } = record()
  assert.throws(() => validateScheduleHistoryState({ revision: 1, records: [withoutScheduleId] }), /schedule origin identity/)
  const missingEventTrigger = { ...withoutScheduleId, originKind: 'event-trigger' as const }
  assert.throws(() => validateScheduleHistoryState({ revision: 1, records: [missingEventTrigger] }), /event trigger origin identity/)
  const { worktree: _withoutWorktree, ...cleanupWithoutWorktree } = full
  assert.throws(() => validateScheduleHistoryState({ revision: 1, records: [cleanupWithoutWorktree] }), /cleanup without worktree/)
  assert.throws(() => validateScheduleHistoryState({ revision: 1, records: [record({ worktree, worktreeCleanupState: 'removed', worktreeCleanupReason: 'x' })] }), /cleanup reason state/)
  assert.throws(() => validateScheduleHistoryState({ revision: 1, records: [record({ worktree, worktreeCleanupCheckedAt: '2026-01-01T00:00:05.000Z' })] }), /cleanup checked state/)
  for (const field of ['occurrenceAt', 'startedAt', 'finishedAt', 'readAt', 'archivedAt', 'worktreeCleanupCheckedAt'] as const) {
    const instant = field === 'startedAt' ? '2026-02-30T00:00:00.000Z' : '2026-02-30T00:00:00.000Z'
    assert.throws(() => validateScheduleHistoryState({ revision: 1, records: [record({ [field]: instant })] }), /Invalid request|instant|canonical/)
  }
  assert.throws(
    () => validateScheduleHistoryState({ revision: 1, records: [record({ startedAt: '2026-01-01T00:00:01.00Z' })] }),
    (error: unknown) => error instanceof ValidationError,
  )
  assert.throws(
    () => validateScheduleHistoryState({ revision: 1, records: [record({ title: '' })] }),
    (error: unknown) => error instanceof ValidationError,
  )
  assert.throws(() => validateScheduleHistoryState({ revision: 1, records: [record({ title: ' '.repeat(2) })] }), /history title/)
  assert.throws(
    () => validateScheduleHistoryState({ revision: 1, records: [record({ detail: 'x'.repeat(2001) })] }),
    (error: unknown) => error instanceof ValidationError,
  )
  assert.throws(
    () => validateScheduleHistoryState({ revision: 1, records: [record({ reason: 'x'.repeat(121) })] }),
    (error: unknown) => error instanceof ValidationError,
  )
  assert.throws(
    () => validateScheduleHistoryState({ revision: 1, records: [record({ source: 'other' as never })] }),
    (error: unknown) => error instanceof ValidationError,
  )
  assert.throws(() => validateScheduleHistoryState({ revision: 1, records: [record({ worktreeCleanupState: 'removed', worktreeCleanupReason: '  ' })] }), /cleanup reason/)
  assert.throws(
    () => validateScheduleHistoryState({ revision: 1, records: [record({ worktree: { branch: 'x', baseCommit: 'short' } })] }),
    (error: unknown) => error instanceof ValidationError,
  )
  assert.equal(parseDto(ScheduleHistoryRecordSchema, record()).runId, 'run-1')
  assert.throws(
    () => parseDto(ScheduleHistoryRecordSchema, record({ command })),
    (error: unknown) => error instanceof ValidationError,
  )
  assert.throws(
    () => parseDto(ScheduleHistoryRecordSchema, record({ executionKind: 'command' })),
    (error: unknown) => error instanceof ValidationError,
  )
})

test('history retention and page bounds stay constant-backed', () => {
  assert.equal(SCHEDULE_HISTORY_LIMIT, 5000)
  assert.equal(SCHEDULE_HISTORY_PAGE_LIMIT, 200)
  const records = Array.from({ length: SCHEDULE_HISTORY_LIMIT + 1 }, (_, index) => record({ runId: `run-${index}` }))
  assert.throws(
    () => validateScheduleHistoryState({ revision: 1, records }),
    (error: unknown) => error instanceof ValidationError,
  )
  assert.equal(parseDto(ScheduleHistoryStateSchema, { revision: 1, records: records.slice(0, SCHEDULE_HISTORY_LIMIT) }).records.length, SCHEDULE_HISTORY_LIMIT)
})

test('history list/update IPC schemas validate scope, filters, cursor, limit and actions', () => {
  const scope = { scopeId: 'scope', generation: 'gen' }
  assert.doesNotThrow(() => parseDto(ScheduleHistoryListInput, { ...scope, projectId: 'project', scheduleId: 'schedule-1', archived: true, cursor: 'opaque', limit: 50 }))
  assert.doesNotThrow(() => parseDto(ScheduleHistoryListInput, { ...scope, projectId: 'project' }))
  assert.doesNotThrow(() => parseDto(ScheduleHistoryListInput, { ...scope, projectId: 'project', eventTriggerId: 'trigger-1', archived: false }))
  assert.throws(
    () => parseDto(ScheduleHistoryListInput, { ...scope, projectId: 'project', limit: 0 }),
    (error: unknown) => error instanceof ValidationError,
  )
  assert.throws(
    () => parseDto(ScheduleHistoryListInput, { ...scope, projectId: 'project', limit: SCHEDULE_HISTORY_PAGE_LIMIT + 1 }),
    (error: unknown) => error instanceof ValidationError,
  )
  assert.throws(
    () => parseDto(ScheduleHistoryListInput, { ...scope, projectId: 'project', extra: true }),
    (error: unknown) => error instanceof ValidationError,
  )
  assert.doesNotThrow(() => parseDto(ScheduleHistoryListInput, { ...scope, projectId: 'project', unread: true }))
  assert.doesNotThrow(() => parseDto(ScheduleHistoryListInput, { ...scope, projectId: 'project', unread: false }))
  assert.throws(
    () => parseDto(ScheduleHistoryListInput, { ...scope, projectId: 'project', unread: 'yes' }),
    (error: unknown) => error instanceof ValidationError,
  )
  for (const status of ['launched', 'failed', 'skipped'] as const) {
    assert.equal(parseDto(ScheduleHistoryListInput, { ...scope, projectId: 'project', status }).status, status)
  }
  assert.throws(
    () => parseDto(ScheduleHistoryListInput, { ...scope, projectId: 'project', status: 'running' }),
    (error: unknown) => error instanceof ValidationError,
  )
  assert.throws(
    () => parseDto(ScheduleHistoryListOutputSchema, { revision: 1, records: [record()], nextCursor: 'next' }),
    (error: unknown) => error instanceof ValidationError,
  )
  assert.throws(
    () => parseDto(ScheduleHistoryListOutputSchema, { revision: 1, records: [], unreadCount: -1 }),
    (error: unknown) => error instanceof ValidationError,
  )
  assert.equal(parseDto(ScheduleHistoryListOutputSchema, { revision: 1, records: [record()], nextCursor: 'next', unreadCount: 1 }).unreadCount, 1)
  assert.equal(parseDto(ScheduleHistoryListOutputSchema, { revision: 1, records: [], unreadCount: 0 }).unreadCount, 0)
  assert.doesNotThrow(() => parseDto(ScheduleHistoryMarkAllReadInput, { ...scope, projectId: 'project' }))
  assert.doesNotThrow(() => parseDto(ScheduleHistoryMarkAllReadInput, { ...scope, projectId: 'project', scheduleId: 'schedule-1' }))
  assert.doesNotThrow(() => parseDto(ScheduleHistoryMarkAllReadInput, { ...scope, projectId: 'project', eventTriggerId: 'trigger-1' }))
  assert.throws(
    () => parseDto(ScheduleHistoryMarkAllReadInput, { ...scope, scheduleId: 'schedule-1' }),
    (error: unknown) => error instanceof ValidationError,
  )
  assert.throws(
    () => parseDto(ScheduleHistoryMarkAllReadInput, { ...scope, projectId: 'project', extra: true }),
    (error: unknown) => error instanceof ValidationError,
  )
  assert.equal(parseDto(ScheduleHistoryMarkAllReadOutputSchema, { updated: 3 }).updated, 3)
  assert.throws(
    () => parseDto(ScheduleHistoryMarkAllReadOutputSchema, { updated: -1 }),
    (error: unknown) => error instanceof ValidationError,
  )
  assert.equal(scheduleMethods.markAllScheduleRunsRead.channel, 'harness:schedule:runs:mark-all-read')
  for (const action of ['read', 'unread', 'archive', 'unarchive'] as const) {
    assert.equal(parseDto(ScheduleHistoryUpdateInput, { ...scope, projectId: 'project', runId: 'run-1', action }).action, action)
  }
  assert.throws(
    () => parseDto(ScheduleHistoryUpdateInput, { ...scope, projectId: 'project', runId: 'run-1', action: 'delete' }),
    (error: unknown) => error instanceof ValidationError,
  )
  assert.equal(parseDto(ScheduleHistoryRecordSchema, record()).runId, 'run-1')
})
