import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { ScheduleEventTrigger, ScheduleState, ScheduleTask } from '@workspace/shared/schedules'
import { validateScheduleState } from '@workspace/shared/schedules'
import { createScheduleService } from '../src/automation/schedules/schedule-service.ts'
import type { ScheduleNewSessionRequest, SchedulePreflightResult, ScheduleRunInspection } from '../src/automation/schedules/schedule-runtime.ts'
import { openDurableStore } from '../src/storage/durable-store.ts'

const baseNow = Date.parse('2026-01-01T00:00:00.000Z')
const model = { provider: 'p', model: 'm' }
const route = {
  provider: 'p',
  model: 'm',
  baseURL: 'https://example.invalid/v1',
  api: 'openai-completions' as const,
  summary: { provider: 'p', model: 'm', baseURL: 'https://example.invalid/v1', api: 'openai-completions' as const },
}
const newSessionTarget = { kind: 'new-session' as const, model, route, networkAllowlist: [] as string[] }
const sessionTarget = { kind: 'session' as const, sessionId: 'session-1' }

interface RuntimeDoubles {
  preflight: (request: ScheduleNewSessionRequest) => Promise<SchedulePreflightResult>
  launch: (request: ScheduleNewSessionRequest, pending: { runId: string; occurrenceAt: string; startedAt: string }) => Promise<{ taskId: string; sessionId: string }>
  inspect: (taskId: string) => ScheduleRunInspection
}

const settle = async (check: () => boolean): Promise<void> => {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
  assert.fail('schedule runtime did not settle')
}

const fixture = async (context: TestContext, initial?: { revision: number; tasks: ScheduleTask[] }) => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-schedule-runs-'))
  const store = await openDurableStore({
    directory,
    name: 'schedules',
    limit: 2 * 1024 * 1024,
    initial: initial ?? { revision: 0, tasks: [] },
    validate: validateScheduleState,
  })
  let now = baseNow
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const delivered: { sessionId: string; text: string }[] = []
  const doubles: RuntimeDoubles = {
    preflight: async () => ({ ok: true }),
    launch: async (_request, pending) => ({ taskId: pending.runId, sessionId: `session-${pending.runId}` }),
    inspect: () => ({ exists: false }),
  }
  const schedules = createScheduleService(store, {
    guard: () => {},
    assertProject: () => {},
    assertTarget: () => {},
    clock: {
      now: () => now,
      setTimer: (callback, delay) => {
        const timer = { callback, delay } as unknown as ReturnType<typeof setTimeout>
        timers.add(timer)
        return timer
      },
      clearTimer: (timer) => {
        timers.delete(timer)
      },
    },
    resolve: async (task) => {
      const target = task.target
      if (target.kind !== 'session') throw new Error('Unexpected non-session delivery')
      return {
        followup: async (_messageId, text) => {
          delivered.push({ sessionId: target.sessionId, text })
          return { requestId: 'request', messageId: `message-${delivered.length}`, acceptedAt: now, revision: 1 }
        },
        flush: async () => {},
      }
    },
    newSession: {
      preflight: (request) => doubles.preflight(request),
      launch: (request, pending) => doubles.launch(request, pending),
      inspect: (taskId) => doubles.inspect(taskId),
    },
    report: () => {},
  })
  context.after(async () => {
    await schedules.dispose()
    await store.close()
    await rm(directory, { recursive: true, force: true })
  })
  return {
    store,
    schedules,
    doubles,
    delivered,
    setNow: (value: number): void => {
      now = value
    },
    task: (id?: string): ScheduleTask => {
      const row: ScheduleTask | undefined = store.read().tasks.find((entry) => (id ? entry.record.id === id : true)) ?? store.read().tasks[0]
      assert.ok(row)
      return row
    },
  }
}

test('session schedules still batch same-session recurring deliveries and preserve receipts', async (context) => {
  const f = await fixture(context)
  const first = await f.schedules.createSession({ projectId: 'project', sessionId: 'session-1' }, { title: 'First', prompt: 'One', every_seconds: 60 })
  const second = await f.schedules.createSession({ projectId: 'project', sessionId: 'session-1' }, { title: 'Second', prompt: 'Two', every_seconds: 60 })
  f.setNow(baseNow + 60000)
  f.schedules.requestDrive()
  await settle(() => f.task(first.id).deliveries.length === 1 && f.task(second.id).deliveries.length === 1)
  assert.equal(f.delivered.length, 1)
  assert.match(f.delivered[0]!.text, /SCHEDULE REMINDER BATCH/)
  assert.equal(f.task(first.id).status, 'active')
  assert.equal(f.task(first.id).record.scheduledAt, '2026-01-01T00:02:00.000Z')
  assert.equal(f.task(second.id).record.scheduledAt, '2026-01-01T00:02:00.000Z')
})

test('new-session periodic launch persists pending intent and advances before external creation, then records launched', async (context) => {
  const f = await fixture(context)
  let taskAtLaunch: ScheduleTask | undefined
  let launches = 0
  f.doubles.launch = async (_request, pending) => {
    launches++
    taskAtLaunch = f.store.read().tasks[0]
    return { taskId: pending.runId, sessionId: `session-${pending.runId}` }
  }
  const record = await f.schedules.create({ projectId: 'project', target: newSessionTarget }, { title: 'New', prompt: 'Prompt', every_seconds: 60 })
  f.setNow(baseNow + 60000)
  f.schedules.requestDrive()
  await settle(() => f.task(record.id).runs.length === 1 && !f.task(record.id).pendingLaunch)
  const pending = taskAtLaunch?.pendingLaunch
  assert.ok(pending, 'pendingLaunch must be committed before launch runs')
  assert.equal(launches, 1)
  assert.equal(taskAtLaunch?.runs.length, 0)
  assert.equal(taskAtLaunch?.record.scheduledAt, '2026-01-01T00:02:00.000Z')
  const launched = f.task(record.id)
  assert.equal(launched.status, 'active')
  assert.equal(launched.record.scheduledAt, '2026-01-01T00:02:00.000Z')
  assert.deepEqual(launched.deliveries, [])
  assert.equal(launched.runs[0]!.status, 'launched')
  assert.equal(launched.runs[0]!.taskId, pending.runId)
  assert.equal(launched.runs[0]!.sessionId, `session-${pending.runId}`)
})

test('one-shot new-session becomes inactive with pending intent and keeps failed/finished rows visible', async (context) => {
  const f = await fixture(context)
  const launched = await f.schedules.create({ projectId: 'project', target: newSessionTarget }, { title: 'Once', prompt: 'Prompt', after_seconds: 5 })
  const failed = await f.schedules.create({ projectId: 'project', target: newSessionTarget }, { title: 'Fail', prompt: 'Prompt', after_seconds: 5 })
  f.doubles.preflight = async (request) => (request.title === 'Fail' ? { ok: false, reason: '模型路由已变化', detail: '端点变化' } : { ok: true })
  f.setNow(baseNow + 5000)
  f.schedules.requestDrive()
  await settle(() => f.task(launched.id).runs.length === 1 && f.task(failed.id).runs.length === 1)
  assert.equal(f.task(launched.id).status, 'inactive')
  assert.equal(f.task(launched.id).runs[0]!.status, 'launched')
  assert.equal(f.task(failed.id).status, 'inactive')
  assert.equal(f.task(failed.id).runs[0]!.status, 'failed')
  assert.equal(f.task(failed.id).runs[0]!.reason, '模型路由已变化')
  assert.equal(f.task(failed.id).runs[0]!.detail, '端点变化')
})

test('startup pendingLaunch recovery marks existing tasks launched and missing tasks interrupted without retrying', async (context) => {
  const pendingTask = (id: string, runId: string): ScheduleTask => ({
    projectId: 'project',
    target: newSessionTarget,
    record: { id, title: 'Pending', prompt: 'Prompt', kind: 'every', everySeconds: 60, scheduledAt: '2026-01-01T01:00:00.000Z' },
    status: 'active',
    deliveries: [],
    earlierRecordsPruned: false,
    pendingLaunch: { runId, occurrenceAt: '2026-01-01T00:00:00.000Z', startedAt: '2026-01-01T00:00:01.000Z' },
    runs: [],
  })
  const f = await fixture(context, { revision: 0, tasks: [pendingTask('found', 'run-found'), pendingTask('missing', 'run-missing')] })
  let launches = 0
  f.doubles.launch = async () => {
    launches++
    throw new Error('recovery must not relaunch')
  }
  f.doubles.inspect = (taskId) => (taskId === 'run-found' ? { exists: true, taskId, sessionId: 'session-found', phase: 'running' } : { exists: false })
  f.schedules.requestDrive()
  await settle(() => f.task('found').runs.length === 1 && f.task('missing').runs.length === 1)
  assert.equal(launches, 0)
  assert.equal(f.task('found').pendingLaunch, undefined)
  assert.equal(f.task('found').runs[0]!.status, 'launched')
  assert.equal(f.task('found').runs[0]!.taskId, 'run-found')
  assert.equal(f.task('found').runs[0]!.sessionId, 'session-found')
  assert.equal(f.task('missing').pendingLaunch, undefined)
  assert.equal(f.task('missing').runs[0]!.status, 'failed')
  assert.equal(f.task('missing').runs[0]!.reason, '启动中断')
})

test('overlap with the last launched unfinished task skips the occurrence and still advances', async (context) => {
  const f = await fixture(context)
  let launches = 0
  f.doubles.launch = async (_request, pending) => {
    launches++
    return { taskId: pending.runId, sessionId: pending.runId }
  }
  f.doubles.inspect = () => ({ exists: true, taskId: 'running-task', phase: 'running' })
  const record = await f.schedules.create({ projectId: 'project', target: newSessionTarget }, { title: 'Overlap', prompt: 'Prompt', every_seconds: 60 })
  const firstRun = {
    runId: 'prior-run',
    source: 'timer' as const,
    occurrenceAt: '2025-12-31T23:59:00.000Z',
    startedAt: '2025-12-31T23:59:01.000Z',
    status: 'launched' as const,
    taskId: 'running-task',
    sessionId: 'running-task',
  }
  await f.store.commit(
    f.store.revision(),
    () => {},
    (state) => ({
      ...state,
      revision: state.revision + 1,
      tasks: state.tasks.map((row) => (row.record.id === record.id ? { ...row, runs: [firstRun] } : row)),
    }),
  )
  f.setNow(baseNow + 60000)
  f.schedules.requestDrive()
  await settle(() => f.task(record.id).runs.length === 2)
  assert.equal(launches, 0)
  const task = f.task(record.id)
  assert.equal(task.status, 'active')
  assert.equal(task.record.scheduledAt, '2026-01-01T00:02:00.000Z')
  assert.equal(task.runs[0]!.status, 'skipped')
  assert.equal(task.runs[0]!.reason, '日程重叠')
  assert.equal(task.pendingLaunch, undefined)
})

test('launch failure reconciles an existing taskId for opening while missing tasks record plain failure', async (context) => {
  const f = await fixture(context)
  f.doubles.launch = async () => {
    throw new Error('create failed')
  }
  const existing = await f.schedules.create({ projectId: 'project', target: newSessionTarget }, { title: 'Existing', prompt: 'Prompt', after_seconds: 1 })
  const missing = await f.schedules.create({ projectId: 'project', target: newSessionTarget }, { title: 'Missing', prompt: 'Prompt', after_seconds: 1 })
  let inspectId: string | undefined
  f.doubles.inspect = (taskId) => {
    inspectId = taskId
    return taskId === f.store.read().tasks.find((row) => row.record.id === existing.id)?.pendingLaunch?.runId ? { exists: true, taskId, sessionId: 'session-existing' } : { exists: false }
  }
  f.setNow(baseNow + 1000)
  f.schedules.requestDrive()
  await settle(() => f.task(existing.id).runs.length === 1 && f.task(missing.id).runs.length === 1)
  assert.ok(inspectId)
  const found = f.task(existing.id)
  assert.equal(found.runs[0]!.status, 'failed')
  assert.equal(found.runs[0]!.reason, '启动失败')
  assert.equal(found.runs[0]!.taskId, f.task(existing.id).runs[0]!.runId)
  assert.equal(found.runs[0]!.sessionId, 'session-existing')
  const absent = f.task(missing.id)
  assert.equal(absent.runs[0]!.status, 'failed')
  assert.equal(absent.runs[0]!.taskId, undefined)
  assert.equal(absent.runs[0]!.sessionId, undefined)
})

test('schedule changes during preflight record skipped without launching the stale spec', async (context) => {
  const f = await fixture(context)
  let launches = 0
  f.doubles.launch = async (_request, pending) => {
    launches++
    return { taskId: pending.runId, sessionId: pending.runId }
  }
  const record = await f.schedules.create({ projectId: 'project', target: newSessionTarget }, { title: 'Paused', prompt: 'Prompt', every_seconds: 60 })
  f.doubles.preflight = async () => {
    await f.schedules.pause({ projectId: 'project' }, record.id)
    return { ok: true }
  }
  f.setNow(baseNow + 60000)
  f.schedules.requestDrive()
  await settle(() => f.task(record.id).runs.length === 1)
  assert.equal(launches, 0)
  assert.equal(f.task(record.id).status, 'inactive')
  assert.equal(f.task(record.id).runs[0]!.status, 'skipped')
  assert.equal(f.task(record.id).runs[0]!.reason, '日程已停用')
  assert.equal(f.task(record.id).pendingLaunch, undefined)
})

test('scheduledAt changes during preflight record a skipped summary and do not launch', async (context) => {
  const f = await fixture(context)
  let launches = 0
  f.doubles.launch = async (_request, pending) => {
    launches++
    return { taskId: pending.runId, sessionId: pending.runId }
  }
  const record = await f.schedules.create({ projectId: 'project', target: newSessionTarget }, { title: 'Timing', prompt: 'Prompt', every_seconds: 60 })
  f.doubles.preflight = async () => {
    const current = f.task(record.id)
    await f.schedules.update({ projectId: 'project' }, { id: record.id, expected: { record: current.record, target: current.target }, change: { kind: 'every', every_seconds: 600 } })
    return { ok: true }
  }
  f.setNow(baseNow + 60000)
  f.schedules.requestDrive()
  await settle(() => f.task(record.id).runs.length === 1)
  await new Promise((resolve) => setTimeout(resolve, 10))
  const task = f.task(record.id)
  assert.equal(launches, 0)
  assert.equal(task.status, 'active')
  assert.equal(task.record.scheduledAt, '2026-01-01T00:11:00.000Z')
  assert.equal(task.runs.length, 1)
  assert.equal(task.runs[0]!.status, 'skipped')
  assert.equal(task.runs[0]!.reason, '日程已变更')
  assert.match(task.runs[0]!.detail ?? '', /计划时间已变更/)
  assert.equal(task.pendingLaunch, undefined)
})

test('pause and reconfirm apply to periodic session and new-session schedules and reschedule after now', async (context) => {
  const f = await fixture(context)
  const periodic = await f.schedules.create({ projectId: 'project', target: newSessionTarget }, { title: 'Periodic', prompt: 'Prompt', every_seconds: 60 })
  const once = await f.schedules.create({ projectId: 'project', target: newSessionTarget }, { title: 'Once', prompt: 'Prompt', after_seconds: 60 })
  const session = await f.schedules.createSession({ projectId: 'project', sessionId: 'session-1' }, { title: 'Session', prompt: 'Prompt', every_seconds: 60 })
  await assert.rejects(f.schedules.pause({ projectId: 'project' }, once.id), /周期性/)
  await f.schedules.pause({ projectId: 'project' }, session.id)
  assert.equal(f.task(session.id).status, 'inactive')
  await f.schedules.pause({ projectId: 'project' }, periodic.id)
  assert.equal(f.task(periodic.id).status, 'inactive')
  f.setNow(baseNow + 30000)
  const pausedSession = f.task(session.id)
  const renewedSession = await f.schedules.reconfirm({ projectId: 'project' }, { id: session.id, expected: { record: pausedSession.record, target: pausedSession.target } })
  assert.equal(renewedSession.scheduledAt, '2026-01-01T00:01:30.000Z')
  assert.equal(f.task(session.id).status, 'active')
  assert.deepEqual(f.task(session.id).target, sessionTarget)
  const paused = f.task(periodic.id)
  const renewed = await f.schedules.reconfirm({ projectId: 'project' }, { id: periodic.id, expected: { record: paused.record, target: paused.target }, target: { ...newSessionTarget, route } })
  assert.equal(renewed.scheduledAt, '2026-01-01T00:01:30.000Z')
  const restored = f.task(periodic.id)
  assert.equal(restored.status, 'active')
  assert.equal(restored.record.scheduledAt, '2026-01-01T00:01:30.000Z')
  await assert.rejects(f.schedules.reconfirm({ projectId: 'project' }, { id: once.id, expected: { record: once, target: newSessionTarget }, target: newSessionTarget }), /周期性|停用/)
})

test('target updates reject rebinding and kind switching, allow recurring worktree, and require current target expectation', async (context) => {
  const f = await fixture(context)
  const session = await f.schedules.createSession({ projectId: 'project', sessionId: 'session-1' }, { title: 'Session', prompt: 'Prompt', every_seconds: 60 })
  await assert.rejects(
    f.schedules.update({ projectId: 'project' }, { id: session.id, expected: { record: session, target: sessionTarget }, target: { kind: 'new-session', model } }),
    /不能更改投递目标/,
  )
  const recurring = await f.schedules.create({ projectId: 'project', target: newSessionTarget }, { title: 'Recurring', prompt: 'Prompt', every_seconds: 60 })
  const recurringTask = f.task(recurring.id)
  const recurringWorktree = await f.schedules.update(
    { projectId: 'project' },
    {
      id: recurring.id,
      expected: { record: recurring, target: recurringTask.target },
      target: { kind: 'new-session', model, worktree: { repository: '/repo', from: 'HEAD' } },
    },
    { route },
  )
  assert.equal(recurringWorktree.id, recurring.id)
  assert.deepEqual(f.task(recurring.id).target, { ...newSessionTarget, worktree: { repository: '/repo', from: 'HEAD' } })
  const once = await f.schedules.create({ projectId: 'project', target: newSessionTarget }, { title: 'Once', prompt: 'Prompt', after_seconds: 60 })
  const onceTask = f.task(once.id)
  await assert.rejects(f.schedules.update({ projectId: 'project' }, { id: once.id, expected: { record: once, target: sessionTarget }, title: 'Stale target' }, { route }), /日程已更新/)
  const nextModel = { provider: 'q', model: 'n' }
  const nextRoute = {
    provider: 'q',
    model: 'n',
    baseURL: 'https://q.invalid/v1',
    api: 'openai-completions' as const,
    summary: { provider: 'q', model: 'n', baseURL: 'https://q.invalid/v1', api: 'openai-completions' as const },
  }
  await assert.rejects(
    f.schedules.update({ projectId: 'project' }, { id: once.id, expected: { record: once, target: onceTask.target }, target: { kind: 'new-session', model: nextModel } }),
    /路由未确认/,
  )
  const updated = await f.schedules.update(
    { projectId: 'project' },
    { id: once.id, expected: { record: once, target: onceTask.target }, target: { kind: 'new-session', model: nextModel, worktree: { repository: '/repo', from: 'HEAD' } } },
    { route: nextRoute },
  )
  assert.equal(updated.title, 'Once')
  const saved = f.task(once.id)
  assert.deepEqual(saved.target, { ...newSessionTarget, model: nextModel, route: nextRoute, worktree: { repository: '/repo', from: 'HEAD' } })
})

test('project address lists session filters only session targets and stop/remove/delete keep new-session schedules', async (context) => {
  const f = await fixture(context)
  const session = await f.schedules.createSession({ projectId: 'project', sessionId: 'session-1' }, { title: 'Session', prompt: 'Prompt', after_seconds: 60 })
  const fresh = await f.schedules.create({ projectId: 'project', target: newSessionTarget }, { title: 'Fresh', prompt: 'Prompt', after_seconds: 60 })
  assert.equal(f.schedules.list({ projectId: 'project' }).tasks.length, 2)
  assert.deepEqual(
    f.schedules.list({ projectId: 'project', sessionId: 'session-1' }).tasks.map((row) => row.record.id),
    [session.id],
  )
  assert.equal(await f.schedules.stopSession('session-1'), 1)
  assert.equal(f.task(fresh.id).record.id, fresh.id)
  const anotherSession = await f.schedules.createSession({ projectId: 'project', sessionId: 'session-1' }, { title: 'Inactive', prompt: 'Prompt', after_seconds: 60 })
  assert.equal(await f.schedules.removeSession('session-1'), 1)
  assert.equal(
    f.store.read().tasks.some((row) => row.record.id === anotherSession.id),
    false,
  )
  assert.equal(
    f.store.read().tasks.some((row) => row.record.id === fresh.id),
    true,
  )
  assert.equal(await f.schedules.delete({ projectId: 'project' }, fresh.id), true)
  assert.equal(f.store.read().tasks.length, 0)
})

test('pendingLaunch rejects schedule update/delete/pause and event trigger update/delete without changing state', async (context) => {
  const f = await fixture(context)
  const periodic = await f.schedules.create({ projectId: 'project', target: newSessionTarget }, { title: 'Pending periodic', prompt: 'Prompt', every_seconds: 60 })
  const session = await f.schedules.createSession({ projectId: 'project', sessionId: 'session-1' }, { title: 'Pending session', prompt: 'Prompt', every_seconds: 60 })
  const trigger = await f.schedules.createEventTrigger({
    projectId: 'project',
    target: { kind: 'session', sessionId: 'session-1' },
    title: 'Pending trigger',
    prompt: 'Prompt',
    serverName: 'mcp',
    method: 'notifications/tools/list_changed',
  })
  f.schedules.suspend()
  const pending = (runId: string) => ({ runId, source: 'timer' as const, occurrenceAt: '2026-01-01T00:00:00.000Z', startedAt: '2026-01-01T00:00:01.000Z' })
  await f.store.commit(
    f.store.revision(),
    () => {},
    (state) =>
      ({
        ...state,
        revision: state.revision + 1,
        tasks: state.tasks.map((task) => (task.record.id === periodic.id || task.record.id === session.id ? { ...task, pendingLaunch: pending(`run-${task.record.id}`) } : task)),
        eventTriggers: ((state as unknown as ScheduleState).eventTriggers ?? []).map((row) =>
          row.id === trigger.id ? { ...row, pendingLaunch: { ...pending('run-trigger'), source: 'mcp-event' as const } } : row,
        ),
      }) as never,
  )
  await assert.rejects(f.schedules.update({ projectId: 'project' }, { id: periodic.id, expected: { record: periodic, target: newSessionTarget }, title: 'Blocked' }), /启动中/)
  await assert.rejects(f.schedules.delete({ projectId: 'project' }, periodic.id), /启动中/)
  await assert.rejects(
    f.schedules.updateSession({ projectId: 'project', sessionId: 'session-1' }, { id: session.id, expected: { record: session, target: sessionTarget }, title: 'Blocked' }),
    /启动中/,
  )
  await assert.rejects(f.schedules.delete({ projectId: 'project' }, session.id), /启动中/)
  await assert.rejects(f.schedules.pause({ projectId: 'project' }, session.id), /启动中/)
  await assert.rejects(f.schedules.updateEventTrigger({ projectId: 'project', id: trigger.id, title: 'Blocked trigger' }), /启动中/)
  await assert.rejects(f.schedules.deleteEventTrigger({ projectId: 'project' }, trigger.id), /启动中/)
  await assert.rejects(f.schedules.removeProject('project'), /启动中/)
  assert.equal(f.task(periodic.id).status, 'active')
  assert.ok(f.task(periodic.id).pendingLaunch)
  assert.equal(f.task(session.id).status, 'active')
  assert.ok(f.task(session.id).pendingLaunch)
  assert.equal(f.task(periodic.id).record.title, 'Pending periodic')
  assert.equal(f.task(session.id).record.title, 'Pending session')
  const storedTrigger = ((f.store.read() as unknown as ScheduleState).eventTriggers ?? []).find((row: ScheduleEventTrigger) => row.id === trigger.id)!
  assert.equal(storedTrigger.pendingLaunch?.runId, 'run-trigger')
  assert.equal(storedTrigger.title, 'Pending trigger')
})
