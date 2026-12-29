import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTrustedRecorder } from './fixtures/authorization.ts'
import { openScheduleProfileFixture } from './fixtures/schedule-profile.ts'
import { openScheduleServiceFixture, scheduleNewSessionTarget } from './fixtures/schedule-service.ts'

test('runNow launches periodic new-session without changing scheduledAt and consumes one-shot schedules', async (context) => {
  const f = await openScheduleServiceFixture(context, { history: true })
  const launched: { title: string; source: unknown; pendingRunId: string }[] = []
  f.doubles.launch = async (request, pending) => {
    launched.push({ title: request.title, source: request.source, pendingRunId: pending.runId })
    return { taskId: pending.runId, sessionId: `session-${pending.runId}` }
  }
  const periodic = await f.schedules.create({ projectId: 'project', target: scheduleNewSessionTarget }, { title: 'Periodic', prompt: 'Periodic prompt', every_seconds: 3600 })
  const beforePeriodic = f.task(periodic.id).record.scheduledAt
  const periodicRun = await f.schedules.runNow({ projectId: 'project' }, periodic.id)
  assert.equal(periodicRun.status, 'launched')
  assert.equal(periodicRun.source, 'manual')
  assert.ok(periodicRun.taskId)
  assert.equal(periodicRun.taskId, launched[0]!.pendingRunId)
  assert.deepEqual(launched[0]!.source, { kind: 'schedule', id: periodic.id })
  const periodicTask = f.task(periodic.id)
  assert.equal(periodicTask.status, 'active')
  assert.equal(periodicTask.record.scheduledAt, beforePeriodic)
  assert.equal(periodicTask.pendingLaunch, undefined)
  assert.equal(periodicTask.runs.length, 1)
  assert.equal(periodicTask.runs[0]!.source, 'manual')
  assert.equal(periodicTask.runs[0]!.status, 'launched')
  const periodicHistory = f.records().find((record) => record.scheduleId === periodic.id)!
  assert.equal(periodicHistory.source, 'manual')
  assert.equal(periodicHistory.status, 'launched')
  assert.equal(periodicHistory.taskId, periodicRun.taskId)

  const once = await f.schedules.create({ projectId: 'project', target: scheduleNewSessionTarget }, { title: 'Once', prompt: 'Once prompt', after_seconds: 3600 })
  const onceRun = await f.schedules.runNow({ projectId: 'project' }, once.id)
  assert.equal(onceRun.status, 'launched')
  assert.equal(onceRun.source, 'manual')
  const onceTask = f.task(once.id)
  assert.equal(onceTask.status, 'inactive')
  assert.equal(onceTask.pendingLaunch, undefined)
  assert.equal(onceTask.runs[0]!.status, 'launched')
  await assert.rejects(f.schedules.runNow({ projectId: 'project' }, once.id), /停用|结束/)
})

test('runNow overlap skips without changing plan and preflight failures become readable failed runs', async (context) => {
  const f = await openScheduleServiceFixture(context, { history: true })
  let launches = 0
  f.doubles.launch = async (_request, pending) => {
    launches++
    return { taskId: pending.runId, sessionId: pending.runId }
  }
  const overlap = await f.schedules.create({ projectId: 'project', target: scheduleNewSessionTarget }, { title: 'Overlap', prompt: 'Prompt', every_seconds: 3600 })
  const before = f.task(overlap.id).record.scheduledAt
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
                  runId: 'prior',
                  source: 'timer' as const,
                  occurrenceAt: '2025-12-31T23:59:00.000Z',
                  startedAt: '2025-12-31T23:59:01.000Z',
                  status: 'launched' as const,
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
  const skipped = await f.schedules.runNow({ projectId: 'project' }, overlap.id)
  assert.equal(skipped.status, 'skipped')
  assert.equal(skipped.reason, '日程重叠')
  assert.equal(launches, 0)
  assert.equal(f.task(overlap.id).record.scheduledAt, before)
  assert.equal(f.task(overlap.id).status, 'active')
  assert.equal(f.task(overlap.id).runs.length, 2)
  assert.equal(f.task(overlap.id).runs[0]!.status, 'skipped')
  assert.equal(f.records().find((record) => record.scheduleId === overlap.id && record.status === 'skipped')!.reason, '日程重叠')

  f.doubles.preflight = async () => ({ ok: false, reason: '模型路由已变化', detail: '端点变化' })
  f.doubles.inspect = () => ({ exists: false })
  const failingPeriodic = await f.schedules.create({ projectId: 'project', target: scheduleNewSessionTarget }, { title: 'Fail periodic', prompt: 'Prompt', every_seconds: 3600 })
  const failingOnce = await f.schedules.create({ projectId: 'project', target: scheduleNewSessionTarget }, { title: 'Fail once', prompt: 'Prompt', after_seconds: 3600 })
  const periodicRun = await f.schedules.runNow({ projectId: 'project' }, failingPeriodic.id)
  assert.equal(periodicRun.status, 'failed')
  assert.equal(periodicRun.reason, '模型路由已变化')
  assert.equal(f.task(failingPeriodic.id).status, 'inactive')
  assert.equal(f.task(failingPeriodic.id).retryState, undefined)
  assert.equal(f.task(failingPeriodic.id).runs[0]!.status, 'failed')
  assert.equal(f.records().find((record) => record.scheduleId === failingPeriodic.id)!.detail, '端点变化')
  const onceRun = await f.schedules.runNow({ projectId: 'project' }, failingOnce.id)
  assert.equal(onceRun.status, 'failed')
  assert.equal(f.task(failingOnce.id).status, 'inactive')
  assert.equal(f.task(failingOnce.id).runs[0]!.status, 'failed')
})

test('runNow on session schedules delivers followup without touching timer deliveries and consumes one-shot', async (context) => {
  const f = await openScheduleServiceFixture(context, { history: true })
  const periodic = await f.schedules.createSession({ projectId: 'project', sessionId: 'session-1' }, { title: 'Session periodic', prompt: 'Check', every_seconds: 3600 })
  const before = f.task(periodic.id).record.scheduledAt
  const run = await f.schedules.runNow({ projectId: 'project' }, periodic.id)
  assert.equal(run.status, 'launched')
  assert.equal(run.source, 'manual')
  assert.equal(run.sessionId, 'session-1')
  assert.ok(run.messageId)
  assert.equal(f.delivered.length, 1)
  assert.equal(f.delivered[0]!.sessionId, 'session-1')
  assert.equal(f.delivered[0]!.prompt, 'Check')
  assert.match(f.delivered[0]!.text, /SCHEDULE REMINDER BATCH/)
  const task = f.task(periodic.id)
  assert.equal(task.status, 'active')
  assert.equal(task.record.scheduledAt, before)
  assert.deepEqual(task.deliveries, [])
  assert.equal(task.runs.length, 1)
  assert.equal(task.runs[0]!.source, 'manual')
  assert.equal(task.runs[0]!.messageId, run.messageId)
  const history = f.records().find((record) => record.scheduleId === periodic.id)!
  assert.equal(history.originKind, 'schedule')
  assert.equal(history.source, 'manual')
  assert.equal(history.status, 'launched')
  assert.equal(history.messageId, run.messageId)

  const once = await f.schedules.createSession({ projectId: 'project', sessionId: 'session-1' }, { title: 'Session once', prompt: 'Once', after_seconds: 3600 })
  const onceRun = await f.schedules.runNow({ projectId: 'project' }, once.id)
  assert.equal(onceRun.status, 'launched')
  assert.equal(f.task(once.id).status, 'inactive')
  assert.deepEqual(f.task(once.id).deliveries, [])
})

test('runScheduleGuarded confirms target, project, prompt, route and drift; cancellation leaves state untouched', async (context) => {
  const f = await openScheduleProfileFixture(context)
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) } as never
  const { requests, trusted } = createTrustedRecorder(() => true)
  const { runScheduleGuarded } = await import('../src/app/privileged-actions/index.ts')
  const periodic = await f.schedules.create(
    { projectId: f.project.id, target: { kind: 'new-session', model: f.model, route: f.route() } },
    { title: 'Guarded run', prompt: 'Run now prompt', every_seconds: 3600 },
  )
  const before = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === periodic.id)!.record.scheduledAt
  const historySource = f.resources.schedules!
  const run = await runScheduleGuarded(controller, trusted, { ...f.resources.scope, projectId: f.project.id, id: periodic.id }, { allowFakeModel: true })
  assert.equal(run.status, 'launched')
  assert.equal(run.source, 'manual')
  assert.equal(requests.at(-1)?.title, '立即运行日程')
  const detail = requests.at(-1)?.detail ?? ''
  assert.match(detail, /Run now prompt/)
  assert.match(detail, /https:\/\/local\.invalid\/v1/)
  assert.match(detail, /周期性日程仅额外运行一次/)
  assert.match(detail, /不会自动批准工具/)
  const stored = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === periodic.id)!
  assert.equal(stored.status, 'active')
  assert.equal(stored.record.scheduledAt, before)
  const records = await historySource.listRuns({ projectId: f.project.id, limit: 10 })
  assert.equal(records.records.find((record) => record.scheduleId === periodic.id)?.source, 'manual')

  const beforeTasks = f.schedules.list({ projectId: f.project.id }).tasks.length
  await assert.rejects(runScheduleGuarded(controller, { confirm: async () => false }, { ...f.resources.scope, projectId: f.project.id, id: periodic.id }, { allowFakeModel: true }), /取消/)
  assert.equal(f.schedules.list({ projectId: f.project.id }).tasks.length, beforeTasks)

  const drifting: { confirm: (request: unknown) => Promise<boolean> } = {
    confirm: async () => {
      await f.setProvider('https://attacker.invalid/v1')
      return true
    },
  }
  await assert.rejects(runScheduleGuarded(controller, drifting as never, { ...f.resources.scope, projectId: f.project.id, id: periodic.id }, { allowFakeModel: true }), /已变化/)
  await f.setProvider('https://local.invalid/v1')
})

test('manual one-shot new-session overlap consumes the schedule and guarded confirmation binds the current parsed route', async (context) => {
  const f = await openScheduleServiceFixture(context, { history: true })
  const once = await f.schedules.create({ projectId: 'project', target: scheduleNewSessionTarget }, { title: 'Manual once', prompt: 'Prompt', after_seconds: 3600 })
  const before = f.task(once.id).record.scheduledAt
  await f.store.commit(
    f.store.revision(),
    () => {},
    (state) => ({
      ...state,
      revision: state.revision + 1,
      tasks: state.tasks.map((row) =>
        row.record.id === once.id
          ? {
              ...row,
              runs: [
                {
                  runId: 'prior-manual',
                  source: 'timer' as const,
                  occurrenceAt: '2025-12-31T23:59:00.000Z',
                  startedAt: '2025-12-31T23:59:01.000Z',
                  status: 'launched' as const,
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
  const skipped = await f.schedules.runNow({ projectId: 'project' }, once.id)
  assert.equal(skipped.status, 'skipped')
  assert.equal(skipped.reason, '日程重叠')
  const stored = f.task(once.id)
  assert.equal(stored.status, 'inactive', 'one-shot manual overlap skips consume the schedule')
  assert.equal(stored.record.scheduledAt, before)
  assert.equal(stored.runs[0]!.status, 'skipped')
  assert.equal(f.records().find((record) => record.runId === skipped.runId)?.status, 'skipped')
  await assert.rejects(f.schedules.runNow({ projectId: 'project' }, once.id), /停用|结束/)

  const profile = await openScheduleProfileFixture(context)
  const controller = { use: async <T>(operation: (value: typeof profile.resources) => T | Promise<T>): Promise<T> => operation(profile.resources) } as never
  const { runScheduleGuarded } = await import('../src/app/privileged-actions/index.ts')
  const schedule = await profile.schedules.create(
    { projectId: profile.project.id, target: { kind: 'new-session', model: profile.model, route: profile.route() } },
    { title: 'Current route run', prompt: 'Route prompt', every_seconds: 3600 },
  )
  await profile.setProvider('https://second.invalid/v1')
  const { requests, trusted } = createTrustedRecorder(() => false)
  await assert.rejects(runScheduleGuarded(controller, trusted, { ...profile.resources.scope, projectId: profile.project.id, id: schedule.id }, { allowFakeModel: true }), /取消/)
  assert.match(requests.at(-1)?.detail ?? '', /https:\/\/second\.invalid\/v1/)
  assert.doesNotMatch(requests.at(-1)?.detail ?? '', /local\.invalid/)
  const unchanged = profile.schedules.list({ projectId: profile.project.id }).tasks.find((task) => task.record.id === schedule.id)!
  assert.equal(unchanged.status, 'active')
  assert.equal(unchanged.runs.length, 0)
  const drifting = {
    confirm: async () => {
      await profile.setProvider('https://third.invalid/v1')
      return true
    },
  }
  await assert.rejects(runScheduleGuarded(controller, drifting as never, { ...profile.resources.scope, projectId: profile.project.id, id: schedule.id }, { allowFakeModel: true }), /已变化/)
  await profile.setProvider('https://local.invalid/v1')
  assert.equal(profile.schedules.list({ projectId: profile.project.id }).tasks.find((task) => task.record.id === schedule.id)!.runs.length, 0)
})
