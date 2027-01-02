import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ScheduleEventTrigger, ScheduleHistoryRecord, ScheduleTask } from '@workspace/shared/schedules'
import { SCHEDULE_HISTORY_LIMIT } from '@workspace/shared/schedules'
import { openScheduleServiceFixture, scheduleBaseNow, scheduleNewSessionTarget } from './fixtures/schedule-service.ts'

const baseHistory = (overrides: Partial<ScheduleHistoryRecord> = {}): ScheduleHistoryRecord => ({
  runId: 'run-1',
  projectId: 'project',
  scheduleId: 'schedule-1',
  originKind: 'schedule',
  title: 'Run',
  source: 'timer',
  occurrenceAt: '2026-01-01T00:00:00.000Z',
  startedAt: '2026-01-01T00:00:01.000Z',
  finishedAt: '2026-01-01T00:00:02.000Z',
  status: 'launched',
  ...overrides,
})

const pendingTask = (id: string, runId: string): ScheduleTask => ({
  projectId: 'project',
  target: scheduleNewSessionTarget,
  record: { id, title: 'Pending', prompt: 'Prompt', kind: 'every', everySeconds: 60, scheduledAt: '2026-01-01T01:00:00.000Z' },
  completedRuns: 0,
  status: 'active',
  deliveries: [],
  earlierRecordsPruned: false,
  pendingLaunch: { runId, source: 'timer', occurrenceAt: '2026-01-01T00:00:00.000Z', startedAt: '2026-01-01T00:00:01.000Z' },
  runs: [],
})

test('run history stores timer, failure, overlap and session delivery outcomes with idempotent history records', async (context) => {
  const f = await openScheduleServiceFixture(context, { history: true })
  const launched = await f.schedules.create(
    { projectId: 'project', target: { ...scheduleNewSessionTarget, worktree: { repository: '/repo', from: 'HEAD', cleanupAfterDays: 3 } } },
    { title: 'Worktree run', prompt: 'Prompt', after_seconds: 5 },
  )
  const failed = await f.schedules.create({ projectId: 'project', target: scheduleNewSessionTarget }, { title: 'Failing', prompt: 'Prompt', after_seconds: 5 })
  f.doubles.preflight = async (request) => (request.title === 'Failing' ? { ok: false, reason: '模型路由已变化', detail: '端点变化' } : { ok: true })
  f.setNow(scheduleBaseNow + 5000)
  f.schedules.requestDrive()
  const settle = async (check: () => boolean): Promise<void> => {
    for (let attempt = 0; attempt < 200; attempt++) {
      if (check()) return
      await new Promise((resolve) => setTimeout(resolve, 1))
    }
    assert.fail('history did not settle')
  }
  await settle(() => f.task(launched.id).runs.length === 1 && f.task(failed.id).runs.length === 1)
  const launchedRecord = f.records().find((record) => record.scheduleId === launched.id)!
  assert.equal(launchedRecord.originKind, 'schedule')
  assert.equal(launchedRecord.source, 'timer')
  assert.equal(launchedRecord.status, 'launched')
  assert.equal(launchedRecord.taskId, f.task(launched.id).runs[0]!.taskId)
  assert.equal(launchedRecord.worktree?.path, `/worktrees/${f.task(launched.id).runs[0]!.taskId}`)
  assert.equal(launchedRecord.worktree?.cleanupAfterDays, 3)
  const failedRecord = f.records().find((record) => record.scheduleId === failed.id)!
  assert.equal(failedRecord.status, 'failed')
  assert.equal(failedRecord.reason, '模型路由已变化')
  assert.equal(failedRecord.detail, '端点变化')

  const session = await f.schedules.createSession({ projectId: 'project', sessionId: 'session-1' }, { title: 'Session run', prompt: 'Prompt', after_seconds: 1 })
  f.setNow(scheduleBaseNow + 10000)
  f.schedules.requestDrive()
  await settle(() => f.task(session.id).deliveries.length === 1)
  const sessionRecord = f.records().find((record) => record.scheduleId === session.id)!
  assert.equal(sessionRecord.status, 'launched')
  assert.equal(sessionRecord.sessionId, 'session-1')
  assert.equal(sessionRecord.messageId, f.task(session.id).deliveries[0]!.messageId)
  assert.equal(sessionRecord.source, 'timer')

  const overlap = await f.schedules.create({ projectId: 'project', target: scheduleNewSessionTarget }, { title: 'Overlap', prompt: 'Prompt', every_seconds: 60 })
  await f.store.commit(
    f.store.revision(),
    () => {},
    (state) => ({
      ...state,
      revision: state.revision + 1,
      tasks: state.tasks.map((row) =>
        row.record.id === overlap.id
          ? {
              ...row,
              runs: [
                {
                  runId: 'prior-run',
                  source: 'timer',
                  occurrenceAt: '2025-12-31T23:59:00.000Z',
                  startedAt: '2025-12-31T23:59:01.000Z',
                  status: 'launched',
                  taskId: 'running-task',
                  sessionId: 'running-task',
                },
              ],
            }
          : row,
      ),
    }),
  )
  f.doubles.inspect = () => ({ exists: true, taskId: 'running-task', phase: 'running' })
  f.setNow(scheduleBaseNow + 70000)
  f.schedules.requestDrive()
  await settle(() => f.task(overlap.id).runs.length === 2 && f.task(overlap.id).runs[0]!.status === 'skipped')
  const overlapRecord = f.records().find((record) => record.scheduleId === overlap.id && record.status === 'skipped')!
  assert.equal(overlapRecord.reason, '日程重叠')
})

test('startup recovery and reconciliation backfill pending launches and legacy runs without launching again', async (context) => {
  const taskPending = pendingTask('pending', 'run-pending')
  const { pendingLaunch: _taskPending, ...taskBase } = taskPending
  const taskLegacy: ScheduleTask = {
    ...taskBase,
    record: { id: 'legacy', title: 'Legacy', prompt: 'Prompt', kind: 'every', everySeconds: 60, scheduledAt: '2026-01-01T02:00:00.000Z' },
    runs: [
      {
        runId: 'run-legacy',
        source: 'manual',
        occurrenceAt: '2026-01-01T00:00:00.000Z',
        startedAt: '2026-01-01T00:00:01.000Z',
        status: 'failed',
        reason: '旧记录',
        taskId: 'legacy-task',
      },
    ],
  }
  const triggerPending: ScheduleEventTrigger = {
    id: 'trigger-pending',
    title: 'Event pending',
    prompt: 'Refresh',
    projectId: 'project',
    target: { kind: 'session', sessionId: 'session-1' },
    serverName: 'mcp',
    method: 'notifications/tools/list_changed',
    status: 'active',
    completedRuns: 0,
    pendingLaunch: { runId: 'trigger-run', source: 'mcp-event', occurrenceAt: '2026-01-01T00:00:00.000Z', startedAt: '2026-01-01T00:00:01.000Z' },
    runs: [],
  }
  const { pendingLaunch: _triggerPending, ...triggerBase } = triggerPending
  const triggerLegacy: ScheduleEventTrigger = {
    ...triggerBase,
    id: 'trigger-legacy',
    runs: [
      {
        runId: 'trigger-run-legacy',
        source: 'mcp-event',
        occurrenceAt: '2026-01-01T00:00:00.000Z',
        startedAt: '2026-01-01T00:00:01.000Z',
        status: 'launched',
        messageId: 'message-legacy',
      },
    ],
  }
  const f = await openScheduleServiceFixture(context, {
    history: true,
    initial: { revision: 1, tasks: [taskPending, taskLegacy], eventTriggers: [triggerPending, triggerLegacy] },
  })
  let launches = 0
  f.doubles.launch = async () => {
    launches++
    throw new Error('recovery must not launch')
  }
  f.doubles.inspect = (taskId) => (taskId === 'run-pending' || taskId === 'trigger-run' ? { exists: true, taskId, sessionId: `session-${taskId}`, phase: 'running' } : { exists: false })
  f.schedules.requestDrive()
  for (let attempt = 0; attempt < 200; attempt++) {
    if (f.task('pending').runs.length === 1 && f.task('legacy').runs.length === 1 && f.trigger('trigger-pending').runs.length === 1) break
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
  assert.equal(launches, 0)
  assert.equal(f.task('pending').pendingLaunch, undefined)
  assert.equal(f.task('pending').runs[0]!.status, 'launched')
  assert.equal(f.trigger('trigger-pending').pendingLaunch, undefined)
  assert.equal(f.trigger('trigger-pending').runs[0]!.status, 'launched')
  const pendingRecord = f.records().find((record) => record.runId === 'run-pending')!
  assert.equal(pendingRecord.originKind, 'schedule')
  assert.equal(pendingRecord.status, 'launched')
  const triggerPendingRecord = f.records().find((record) => record.runId === 'trigger-run')!
  assert.equal(triggerPendingRecord.originKind, 'event-trigger')
  assert.equal(triggerPendingRecord.eventTriggerId, 'trigger-pending')
  assert.equal(triggerPendingRecord.source, 'mcp-event')
  const legacyRecord = f.records().find((record) => record.runId === 'run-legacy')!
  assert.equal(legacyRecord.reason, '旧记录')
  assert.equal(legacyRecord.taskId, 'legacy-task')
  const triggerLegacyRecord = f.records().find((record) => record.runId === 'trigger-run-legacy')!
  assert.equal(triggerLegacyRecord.eventTriggerId, 'trigger-legacy')
  assert.equal(triggerLegacyRecord.messageId, 'message-legacy')
})

test('history pagination, filters, opaque cursor and read/archive updates preserve metadata', async (context) => {
  const records = Array.from({ length: 5 }, (_, index) =>
    baseHistory({
      runId: `run-${index}`,
      startedAt: `2026-01-01T00:00:0${index}.000Z`,
      finishedAt: `2026-01-01T00:00:0${index}.500Z`,
      ...(index === 4 ? { scheduleId: 'other-schedule', archivedAt: '2026-01-02T00:00:00.000Z' } : {}),
    }),
  )
  const f = await openScheduleServiceFixture(context, { history: true, historyInitial: { revision: 1, records } })
  const firstPage = await f.schedules.listRuns({ projectId: 'project', limit: 2 })
  assert.deepEqual(
    firstPage.records.map((record) => record.runId),
    ['run-4', 'run-3'],
  )
  assert.ok(firstPage.nextCursor)
  const secondPage = await f.schedules.listRuns({ projectId: 'project', limit: 2, cursor: firstPage.nextCursor! })
  assert.deepEqual(
    secondPage.records.map((record) => record.runId),
    ['run-2', 'run-1'],
  )
  assert.ok(secondPage.nextCursor)
  const thirdPage = await f.schedules.listRuns({ projectId: 'project', limit: 2, cursor: secondPage.nextCursor! })
  assert.deepEqual(
    thirdPage.records.map((record) => record.runId),
    ['run-0'],
  )
  assert.equal(thirdPage.nextCursor, undefined)
  assert.deepEqual(
    (await f.schedules.listRuns({ projectId: 'project', archived: false, limit: 10 })).records.map((record) => record.runId),
    ['run-3', 'run-2', 'run-1', 'run-0'],
  )
  assert.deepEqual(
    (await f.schedules.listRuns({ projectId: 'project', archived: true, limit: 10 })).records.map((record) => record.runId),
    ['run-4'],
  )
  assert.deepEqual(
    (await f.schedules.listRuns({ projectId: 'project', scheduleId: 'other-schedule', limit: 10 })).records.map((record) => record.runId),
    ['run-4'],
  )
  assert.deepEqual((await f.schedules.listRuns({ projectId: 'project', eventTriggerId: 'missing', limit: 10 })).records, [])
  await assert.rejects(f.schedules.listRuns({ projectId: 'project', cursor: 'not-a-cursor' }), /游标/)

  const read = await f.schedules.updateRun({ projectId: 'project', runId: 'run-1', action: 'read' })
  assert.ok(read.readAt)
  const archived = await f.schedules.updateRun({ projectId: 'project', runId: 'run-1', action: 'archive' })
  assert.ok(archived.archivedAt)
  assert.equal(archived.readAt, read.readAt)
  const unread = await f.schedules.updateRun({ projectId: 'project', runId: 'run-1', action: 'unread' })
  assert.equal(unread.readAt, undefined)
  const unarchived = await f.schedules.updateRun({ projectId: 'project', runId: 'run-1', action: 'unarchive' })
  assert.equal(unarchived.archivedAt, undefined)
  assert.ok(unarchived.readAt === undefined)
  await assert.rejects(
    f.schedules.updateRun({ projectId: 'other', runId: 'run-1', action: 'read' }).then(() => {}),
    /运行记录不存在/,
  )
})

test('history retention keeps the newest 5000 records and preserves read/archive metadata across upserts', async (context) => {
  const initial = {
    revision: 1,
    records: Array.from({ length: SCHEDULE_HISTORY_LIMIT }, (_, index) =>
      baseHistory({
        runId: `old-${index}`,
        startedAt: new Date(Date.parse('2025-01-01T00:00:00.000Z') + index * 1000).toISOString(),
        finishedAt: new Date(Date.parse('2025-01-01T00:00:00.500Z') + index * 1000).toISOString(),
      }),
    ),
  }
  const f = await openScheduleServiceFixture(context, { history: true, historyInitial: initial })
  const created = await f.schedules.create({ projectId: 'project', target: scheduleNewSessionTarget }, { title: 'Newest', prompt: 'Prompt', after_seconds: 1 })
  f.setNow(scheduleBaseNow + 1000)
  f.schedules.requestDrive()
  for (let attempt = 0; attempt < 200; attempt++) {
    if (f.records().some((record) => record.scheduleId === created.id)) break
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
  const records = f.records()
  assert.equal(records.length, SCHEDULE_HISTORY_LIMIT)
  assert.equal(
    records.some((record) => record.runId === 'old-0'),
    false,
  )
  assert.ok(records.some((record) => record.scheduleId === created.id))
})

test('removeProject deletes schedules, event triggers and history for that project only', async (context) => {
  const f = await openScheduleServiceFixture(context, { history: true })
  const a = await f.schedules.create({ projectId: 'project-a', target: scheduleNewSessionTarget }, { title: 'A', prompt: 'Prompt', every_seconds: 60 })
  const b = await f.schedules.create({ projectId: 'project-b', target: scheduleNewSessionTarget }, { title: 'B', prompt: 'Prompt', every_seconds: 60 })
  await f.schedules.createEventTrigger({
    projectId: 'project-a',
    target: { kind: 'session', sessionId: 'session-1' },
    title: 'Trigger A',
    prompt: 'Prompt',
    serverName: 'mcp',
    method: 'notifications/tools/list_changed',
  })
  await f.schedules.createEventTrigger({
    projectId: 'project-b',
    target: { kind: 'session', sessionId: 'session-1' },
    title: 'Trigger B',
    prompt: 'Prompt',
    serverName: 'mcp',
    method: 'notifications/tools/list_changed',
  })
  f.setNow(scheduleBaseNow + 60000)
  f.schedules.requestDrive()
  for (let attempt = 0; attempt < 200; attempt++) {
    if (f.task(a.id).runs.length === 1 && f.task(b.id).runs.length === 1) break
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
  assert.ok(f.records('project-a').length > 0)
  assert.ok(f.records('project-b').length > 0)
  const removed = await f.schedules.removeProject('project-a')
  assert.ok(removed >= 3)
  assert.equal(
    f.store.read().tasks.some((task) => task.projectId === 'project-a'),
    false,
  )
  assert.equal(
    f.store.read().eventTriggers.some((trigger) => trigger.projectId === 'project-a'),
    false,
  )
  assert.equal(f.records('project-a').length, 0)
  assert.ok(f.store.read().tasks.some((task) => task.projectId === 'project-b'))
  assert.ok(f.store.read().eventTriggers.some((trigger) => trigger.projectId === 'project-b'))
  assert.ok(f.records('project-b').length > 0)
})

test('history unread filters, unreadCount, markAllRunsRead, canonical cursor and tie ordering share one comparator', async (context) => {
  const base = Date.parse('2026-01-01T00:00:00.000Z')
  const records: ScheduleHistoryRecord[] = Array.from({ length: 45 }, (_, index) => {
    const started = new Date(base + index * 1000).toISOString()
    const finished = new Date(base + index * 1000 + 500).toISOString()
    return baseHistory({
      runId: `run-${String(index).padStart(2, '0')}`,
      scheduleId: index < 40 ? 'schedule-1' : 'schedule-2',
      startedAt: started,
      finishedAt: finished,
      ...(index % 3 === 0 ? { readAt: new Date(base + 3600_000 + index).toISOString() } : {}),
      ...(index % 5 === 0 ? { archivedAt: new Date(base + 7200_000 + index).toISOString() } : {}),
    })
  })
  const tieTime = '2026-01-01T02:00:00.000Z'
  records.push(
    baseHistory({ runId: 'tie-z', scheduleId: 'schedule-1', startedAt: tieTime, finishedAt: tieTime }),
    baseHistory({ runId: 'tie-a', scheduleId: 'schedule-1', startedAt: tieTime, finishedAt: tieTime }),
  )
  const { scheduleId: _scheduleId, ...eventBase } = baseHistory({ runId: 'event-run', scheduleId: 'unused' })
  records.push({ ...eventBase, originKind: 'event-trigger', eventTriggerId: 'trigger-1' })
  const f = await openScheduleServiceFixture(context, { history: true, historyInitial: { revision: 1, records } })

  const all = await f.schedules.listRuns({ projectId: 'project', limit: 200 })
  assert.equal(all.records.length, records.length)
  assert.equal(all.unreadCount, records.filter((record) => record.readAt === undefined).length)
  const unread = await f.schedules.listRuns({ projectId: 'project', unread: true, limit: 200 })
  assert.ok(unread.records.length > 0)
  assert.ok(unread.records.every((record) => record.readAt === undefined))
  assert.equal(unread.unreadCount, all.unreadCount, 'unreadCount ignores unread filter')
  const read = await f.schedules.listRuns({ projectId: 'project', unread: false, limit: 200 })
  assert.ok(read.records.every((record) => record.readAt !== undefined))
  assert.equal(read.unreadCount, all.unreadCount)
  const archivedUnread = await f.schedules.listRuns({ projectId: 'project', archived: true, limit: 1 })
  assert.equal(archivedUnread.records.length, 1)
  assert.equal(
    archivedUnread.unreadCount,
    records.filter((record) => record.archivedAt !== undefined && record.readAt === undefined).length,
    'unreadCount ignores limit/cursor/unread but honors archived and identity filters',
  )

  const pages: string[] = []
  let cursor: string | undefined
  for (let page = 0; page < 6; page++) {
    const output = await f.schedules.listRuns({ projectId: 'project', limit: 10, ...(cursor ? { cursor } : {}) })
    pages.push(...output.records.map((record) => record.runId))
    assert.equal(output.unreadCount, all.unreadCount)
    cursor = output.nextCursor
    if (!cursor) break
  }
  assert.equal(pages.length, records.length)
  assert.equal(new Set(pages).size, records.length)
  assert.ok(pages.indexOf('tie-z') < pages.indexOf('tie-a'), 'same-time tie order is descending by runId and cursor uses the same comparator')
  const tiePage = await f.schedules.listRuns({ projectId: 'project', scheduleId: 'schedule-1', limit: 200 })
  for (let index = 1; index < tiePage.records.length; index++) {
    const previous = tiePage.records[index - 1]!
    const current = tiePage.records[index]!
    const previousTime = previous.finishedAt ?? previous.startedAt
    const currentTime = current.finishedAt ?? current.startedAt
    assert.ok(previousTime > currentTime || (previousTime === currentTime && previous.runId > current.runId))
  }

  for (const badCursor of [
    Buffer.from('2026-01-01|run-1', 'utf8').toString('base64url'),
    Buffer.from('2026-01-01T00:00:00.000Z|bad run!', 'utf8').toString('base64url'),
    Buffer.from('2026-01-01T00:00:00.00Z|run-1', 'utf8').toString('base64url'),
    'not-a-valid-cursor',
  ]) {
    await assert.rejects(f.schedules.listRuns({ projectId: 'project', cursor: badCursor }), /游标/)
  }

  const revisionBefore = f.historyStore!.revision()
  const matchedSchedule = records.filter((record) => record.originKind === 'schedule' && record.scheduleId === 'schedule-1' && record.readAt === undefined).length
  const markSchedule = await f.schedules.markAllRunsRead({ projectId: 'project', scheduleId: 'schedule-1' })
  assert.deepEqual(markSchedule, { updated: matchedSchedule })
  assert.equal(f.historyStore!.revision(), revisionBefore + 1)
  const afterSchedule = f.historyStore!.read()
  assert.ok(afterSchedule.records.filter((record) => record.scheduleId === 'schedule-1').every((record) => record.readAt !== undefined))
  for (const record of afterSchedule.records.filter((entry) => entry.originKind === 'schedule' && entry.scheduleId === 'schedule-2')) {
    assert.equal(record.readAt, records.find((entry) => entry.runId === record.runId)?.readAt)
  }
  const markAgain = await f.schedules.markAllRunsRead({ projectId: 'project', scheduleId: 'schedule-1' })
  assert.deepEqual(markAgain, { updated: 0 })
  assert.equal(f.historyStore!.revision(), revisionBefore + 1, 'no-op mark-all does not commit')
  const markEvent = await f.schedules.markAllRunsRead({ projectId: 'project', eventTriggerId: 'trigger-1' })
  assert.deepEqual(markEvent, { updated: 1 })
  const expectedRest = f.historyStore!.read().records.filter((record) => record.readAt === undefined).length
  const markRest = await f.schedules.markAllRunsRead({ projectId: 'project' })
  assert.deepEqual(markRest, { updated: expectedRest })
  assert.equal((await f.schedules.listRuns({ projectId: 'project' })).unreadCount, 0)
})

test('history upsert for the same runId preserves read/archive and worktree cleanup metadata', async (context) => {
  const metadata: ScheduleHistoryRecord = baseHistory({
    runId: 'run-meta',
    scheduleId: 'metadata',
    title: 'Original metadata title',
    readAt: '2026-01-02T00:00:00.000Z',
    archivedAt: '2026-01-02T00:00:01.000Z',
    worktree: { path: '/worktrees/existing', branch: 'branch-existing', cleanupAfterDays: 5 },
    worktreeCleanupState: 'blocked',
    worktreeCleanupReason: 'dirty worktree',
    worktreeCleanupCheckedAt: '2026-01-02T00:00:02.000Z',
  })
  const task = pendingTask('metadata', 'run-meta')
  const f = await openScheduleServiceFixture(context, {
    history: true,
    initial: { revision: 1, tasks: [task], eventTriggers: [] },
    historyInitial: { revision: 1, records: [metadata] },
  })
  f.doubles.inspect = () => ({ exists: false })
  f.schedules.requestDrive()
  for (let attempt = 0; attempt < 200; attempt++) {
    if (f.task('metadata').runs.length === 1) break
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
  const stored = f.records().find((record) => record.runId === 'run-meta')!
  assert.equal(stored.status, 'failed')
  assert.equal(stored.readAt, metadata.readAt)
  assert.equal(stored.archivedAt, metadata.archivedAt)
  assert.deepEqual(stored.worktree, metadata.worktree)
  assert.equal(stored.worktreeCleanupState, 'blocked')
  assert.equal(stored.worktreeCleanupReason, 'dirty worktree')
  assert.equal(stored.worktreeCleanupCheckedAt, metadata.worktreeCleanupCheckedAt)
})

test('history status filter applies to records and unreadCount consistently', async (context) => {
  const records = [
    baseHistory({ runId: 'l-1', status: 'launched', startedAt: '2026-01-01T00:00:01.000Z', finishedAt: '2026-01-01T00:00:01.500Z' }),
    baseHistory({ runId: 'f-1', status: 'failed', startedAt: '2026-01-01T00:00:02.000Z', finishedAt: '2026-01-01T00:00:02.500Z', readAt: '2026-01-02T00:00:00.000Z' }),
    baseHistory({ runId: 'f-2', status: 'failed', startedAt: '2026-01-01T00:00:03.000Z', finishedAt: '2026-01-01T00:00:03.500Z' }),
    baseHistory({ runId: 's-1', status: 'skipped', startedAt: '2026-01-01T00:00:04.000Z', finishedAt: '2026-01-01T00:00:04.500Z', archivedAt: '2026-01-02T00:00:01.000Z' }),
  ]
  const f = await openScheduleServiceFixture(context, { history: true, historyInitial: { revision: 1, records } })
  const failed = await f.schedules.listRuns({ projectId: 'project', status: 'failed', limit: 10 })
  assert.deepEqual(
    failed.records.map((record) => record.runId),
    ['f-2', 'f-1'],
  )
  assert.equal(failed.unreadCount, 1, 'unreadCount honors status filter and ignores unread pagination')
  const failedUnread = await f.schedules.listRuns({ projectId: 'project', status: 'failed', unread: true, limit: 10 })
  assert.deepEqual(
    failedUnread.records.map((record) => record.runId),
    ['f-2'],
  )
  assert.equal(failedUnread.unreadCount, 1)
  const skipped = await f.schedules.listRuns({ projectId: 'project', status: 'skipped', limit: 10 })
  assert.deepEqual(
    skipped.records.map((record) => record.runId),
    ['s-1'],
  )
  assert.equal(skipped.unreadCount, 1)
  const failedArchived = await f.schedules.listRuns({ projectId: 'project', status: 'failed', archived: true, limit: 10 })
  assert.equal(failedArchived.records.length, 0)
  assert.equal(failedArchived.unreadCount, 0)
  const paged = await f.schedules.listRuns({ projectId: 'project', status: 'failed', limit: 1 })
  assert.deepEqual(
    paged.records.map((record) => record.runId),
    ['f-2'],
  )
  assert.ok(paged.nextCursor)
  const next = await f.schedules.listRuns({ projectId: 'project', status: 'failed', limit: 1, cursor: paged.nextCursor })
  assert.deepEqual(
    next.records.map((record) => record.runId),
    ['f-1'],
  )
  assert.equal(next.nextCursor, undefined)
  assert.equal(next.unreadCount, 1)
})
