import assert from 'node:assert/strict'
import { test } from 'node:test'
import { scheduleJitterOffsetMs } from '@workspace/shared/schedules'
import { createTrustedRecorder } from './fixtures/authorization.ts'
import { openScheduleProfileFixture } from './fixtures/schedule-profile.ts'
import { openScheduleServiceFixture, scheduleBaseNow, scheduleNewSessionTarget, scheduleSessionTarget } from './fixtures/schedule-service.ts'

const settle = async (check: () => boolean): Promise<void> => {
  for (let attempt = 0; attempt < 300; attempt++) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
  assert.fail('schedule policy did not settle')
}

const commandTarget = { kind: 'command' as const, timeoutSeconds: 30, permissionPreset: 'read-only' as const }

test('service validates policy on create/update, replaces policy, clears with empty object and rejects command parallel overlap', async (context) => {
  const f = await openScheduleServiceFixture(context, { history: true })
  const future = new Date(scheduleBaseNow + 3_600_000).toISOString()
  await assert.rejects(
    f.schedules.create(
      { projectId: 'project', target: scheduleNewSessionTarget },
      { title: 'Past', prompt: 'Prompt', every_seconds: 60, policy: { expiresAt: new Date(scheduleBaseNow).toISOString() } },
    ),
    /expiresAt/,
  )
  await assert.rejects(
    f.schedules.create({ projectId: 'project', target: scheduleNewSessionTarget }, { title: 'Bad instant', prompt: 'Prompt', every_seconds: 60, policy: { expiresAt: '2026-01-01T00:00:00Z' } }),
    /expiresAt/,
  )
  await assert.rejects(
    f.schedules.create({ projectId: 'project', target: scheduleNewSessionTarget }, { title: 'Bad range', prompt: 'Prompt', every_seconds: 60, policy: { jitterSeconds: 3601 } as never }),
    /policy 无效/,
  )
  await assert.rejects(
    f.schedules.create({ projectId: 'project', target: scheduleNewSessionTarget }, { title: 'Bad range', prompt: 'Prompt', every_seconds: 60, policy: { maxRuns: 0 } as never }),
    /policy 无效/,
  )
  {
    const schedule = await f.schedules.create(
      { projectId: 'project', target: scheduleNewSessionTarget },
      {
        title: 'Policy',
        prompt: 'Prompt',
        every_seconds: 60,
        policy: { jitterSeconds: 15, expiresAt: future, maxRuns: 2, overlap: 'parallel', retry: { maxRetries: 1, backoffSeconds: 30 } },
      },
    )
    f.schedules.suspend()
    const created = f.task(schedule.id)
    assert.deepEqual(created.policy, { jitterSeconds: 15, expiresAt: future, maxRuns: 2, overlap: 'parallel', retry: { maxRetries: 1, backoffSeconds: 30 } })
    assert.equal(created.completedRuns, 0)
    const replaced = await f.schedules.update({ projectId: 'project' }, { id: schedule.id, expected: { record: created.record, target: created.target }, policy: { jitterSeconds: 5 } })
    assert.equal(replaced.id, schedule.id)
    assert.deepEqual(f.task(schedule.id).policy, { jitterSeconds: 5 })
    const current = f.task(schedule.id)
    await f.schedules.update({ projectId: 'project' }, { id: schedule.id, expected: { record: current.record, target: current.target }, title: 'Title only' })
    assert.deepEqual(f.task(schedule.id).policy, { jitterSeconds: 5 }, 'absent policy preserves current policy')
    const afterTitle = f.task(schedule.id)
    await f.schedules.update({ projectId: 'project' }, { id: schedule.id, expected: { record: afterTitle.record, target: afterTitle.target }, policy: {} })
    assert.equal(f.task(schedule.id).policy, undefined, 'empty policy clears stored policy')
    const cleared = f.task(schedule.id)
    await assert.rejects(
      f.schedules.update({ projectId: 'project' }, { id: schedule.id, expected: { record: cleared.record, target: cleared.target }, policy: { expiresAt: new Date(scheduleBaseNow).toISOString() } }),
      /expiresAt/,
    )
    const command = await f.schedules.create({ projectId: 'project', target: commandTarget }, { title: 'Command', prompt: 'echo hi', after_seconds: 60 })
    f.schedules.suspend()
    await assert.rejects(
      f.schedules.update({ projectId: 'project' }, { id: command.id, expected: { record: f.task(command.id).record, target: f.task(command.id).target }, policy: { overlap: 'parallel' } }),
      /overlap|并行/,
    )
    await assert.rejects(
      f.schedules.create({ projectId: 'project', target: commandTarget }, { title: 'Bad command policy', prompt: 'echo hi', after_seconds: 60, policy: { overlap: 'parallel' } }),
      /overlap|并行/,
    )
  }
})

test('group create/update apply policy to every replica and reject divergent policies', async (context) => {
  const f = await openScheduleServiceFixture(context, { history: true })
  const created = await f.schedules.createGroup({
    projectIds: ['project-a', 'project-b'],
    target: scheduleNewSessionTarget,
    request: { title: 'Group policy', prompt: 'Prompt', every_seconds: 60, policy: { jitterSeconds: 5, maxRuns: 3 } },
  })
  const groupId = created.tasks[0]!.groupId!
  assert.ok(groupId)
  for (const task of created.tasks) assert.deepEqual(task.policy, { jitterSeconds: 5, maxRuns: 3 })
  f.schedules.suspend()
  const source = f.store.read().tasks.find((task) => task.groupId === groupId && task.projectId === 'project-a')!
  const updated = await f.schedules.updateGroup({
    sourceProjectId: 'project-a',
    groupId,
    request: { id: source.record.id, expected: { record: source.record, target: source.target }, policy: { retry: { maxRetries: 2, backoffSeconds: 45 } } },
  })
  for (const task of updated.tasks.filter((row) => row.groupId === groupId)) assert.deepEqual(task.policy, { retry: { maxRetries: 2, backoffSeconds: 45 } })
  const source2 = f.store.read().tasks.find((task) => task.groupId === groupId && task.projectId === 'project-a')!
  const cleared = await f.schedules.updateGroup({
    sourceProjectId: 'project-a',
    groupId,
    request: { id: source2.record.id, expected: { record: source2.record, target: source2.target }, policy: {} },
  })
  for (const task of cleared.tasks.filter((row) => row.groupId === groupId)) assert.equal(task.policy, undefined)
  const updatedAt = f.store.revision()
  const taskA = f.store.read().tasks.find((task) => task.groupId === groupId && task.projectId === 'project-a')!
  await f.store.commit(
    f.store.revision(),
    () => {},
    (state) => ({
      ...state,
      revision: state.revision + 1,
      tasks: state.tasks.map((task) => (task.record.id === taskA.record.id ? { ...task, policy: { jitterSeconds: 9 } } : task)),
    }),
  )
  assert.ok(f.store.revision() > updatedAt)
  await assert.rejects(
    f.schedules.updateGroup({
      sourceProjectId: 'project-a',
      groupId,
      request: { id: taskA.record.id, expected: { record: taskA.record, target: taskA.target }, policy: { jitterSeconds: 2 } },
    }),
    /策略已分叉/,
  )
})

test('guarded create/update confirm policy fields, bind policy drift and support clearing policy', async (context) => {
  const f = await openScheduleProfileFixture(context)
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) } as never
  const { createScheduleGuarded, updateScheduleGuarded } = await import('../src/app/privileged-actions/index.ts')
  const { requests, trusted } = createTrustedRecorder(() => true)
  const expiresAt = new Date(Date.now() + 3_600_000).toISOString()
  const created = await createScheduleGuarded(controller, trusted, {
    ...f.resources.scope,
    projectId: f.project.id,
    target: { kind: 'new-session', model: f.model },
    request: {
      title: 'Confirmed policy',
      prompt: 'Prompt',
      every_seconds: 60,
      policy: { jitterSeconds: 11, expiresAt, maxRuns: 4, overlap: 'skip', retry: { maxRetries: 2, backoffSeconds: 60 } },
    },
  })
  const createDetail = requests.at(-1)?.detail ?? ''
  assert.match(createDetail, /策略：\{"jitterSeconds":11/)
  assert.match(createDetail, new RegExp(expiresAt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  assert.match(createDetail, /"maxRuns":4/)
  assert.match(createDetail, /"overlap":"skip"/)
  assert.match(createDetail, /"retry":\{"maxRetries":2,"backoffSeconds":60\}/)
  const createdTask = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)!
  assert.equal(createdTask.policy?.maxRuns, 4)

  const updated = await updateScheduleGuarded(controller, trusted, {
    ...f.resources.scope,
    projectId: f.project.id,
    request: {
      id: created.id,
      expected: { record: created, target: createdTask.target },
      policy: { jitterSeconds: 3, overlap: 'parallel' },
    },
  })
  assert.equal(updated.id, created.id)
  const updateDetail = requests.at(-1)?.detail ?? ''
  assert.match(updateDetail, /策略：.*"jitterSeconds":11.* → .*"jitterSeconds":3/)
  assert.match(updateDetail, /"overlap":"parallel"/)
  assert.deepEqual(f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)!.policy, {
    jitterSeconds: 3,
    overlap: 'parallel',
  })
  const currentBeforeClear = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)!
  await updateScheduleGuarded(controller, trusted, {
    ...f.resources.scope,
    projectId: f.project.id,
    request: { id: created.id, expected: { record: currentBeforeClear.record, target: currentBeforeClear.target }, policy: {} },
  })
  assert.match(requests.at(-1)?.detail ?? '', /策略：.*"jitterSeconds":3.* → 无/)
  assert.equal(f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)!.policy, undefined)

  // Policy drift during the confirmation prompt must reject.
  const driftSchedule = await f.schedules.create(
    { projectId: f.project.id, target: { kind: 'new-session', model: f.model, route: f.route() } },
    { title: 'Policy drift', prompt: 'Prompt', every_seconds: 60, policy: { jitterSeconds: 5 } },
  )
  await assert.rejects(
    updateScheduleGuarded(
      controller,
      {
        confirm: async () => {
          const task = f.schedules.list({ projectId: f.project.id }).tasks.find((row) => row.record.id === driftSchedule.id)!
          await f.schedules.update({ projectId: f.project.id }, { id: driftSchedule.id, expected: { record: task.record, target: task.target }, policy: { jitterSeconds: 9 } })
          return true
        },
      },
      {
        ...f.resources.scope,
        projectId: f.project.id,
        request: {
          id: driftSchedule.id,
          expected: { record: driftSchedule, target: f.schedules.list({ projectId: f.project.id }).tasks.find((row) => row.record.id === driftSchedule.id)!.target },
          policy: { jitterSeconds: 2 },
        },
      },
    ),
    /已变化/,
  )
  assert.equal(f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === driftSchedule.id)!.policy?.jitterSeconds, 9)
})

test('deterministic jitter delays timer firing while keeping occurrence baseline and actual start time', async (context) => {
  const id = 'jitter-schedule'
  const scheduledAt = '2026-01-01T00:05:00.000Z'
  let jitterSeconds = 1
  let offset = scheduleJitterOffsetMs(id, scheduledAt, jitterSeconds)
  for (let candidate = 1; candidate <= 120 && !(offset > 500 && offset < 30_000); candidate++) {
    const next = scheduleJitterOffsetMs(id, scheduledAt, candidate)
    if (next > 500 && next < 30_000) {
      jitterSeconds = candidate
      offset = next
    }
  }
  assert.ok(offset > 0 && offset < 60_000)
  const fireAt = Date.parse(scheduledAt) + offset
  const task = {
    projectId: 'project',
    target: scheduleSessionTarget,
    record: { id, title: 'Jitter', prompt: 'Check jitter', kind: 'every' as const, everySeconds: 60, scheduledAt },
    policy: { jitterSeconds },
    completedRuns: 0,
    status: 'active' as const,
    deliveries: [],
    earlierRecordsPruned: false,
    runs: [],
  }
  const f = await openScheduleServiceFixture(context, { history: true, initial: { revision: 1, tasks: [task], eventTriggers: [] } })
  f.setNow(Date.parse(scheduledAt))
  f.schedules.requestDrive()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(f.delivered.length, 0, 'scheduledAt alone must not fire when jitter delays it')
  f.setNow(fireAt - 1)
  f.schedules.requestDrive()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(f.delivered.length, 0)
  assert.equal(f.task(id).runs.length, 0)
  f.setNow(fireAt)
  f.schedules.requestDrive()
  await settle(() => f.task(id).deliveries.length === 1)
  const stored = f.task(id)
  assert.equal(stored.deliveries[0]!.scheduledAt, scheduledAt)
  assert.equal(stored.deliveries[0]!.deliveredAt, new Date(fireAt).toISOString())
  assert.equal(stored.runs[0]!.occurrenceAt, scheduledAt)
  assert.equal(stored.runs[0]!.startedAt, new Date(fireAt).toISOString())
  assert.equal(stored.record.scheduledAt, '2026-01-01T00:06:00.000Z')
  assert.equal(stored.completedRuns, 1)
})

test('maxRuns caps periodic executions, stop at the exact boundary, and fan out no further launches', async (context) => {
  const f = await openScheduleServiceFixture(context, { history: true })
  const launched: string[] = []
  f.doubles.launch = async (_request, pending) => {
    launched.push(pending.runId)
    return { taskId: pending.runId, sessionId: `session-${pending.runId}` }
  }
  const record = await f.schedules.create({ projectId: 'project', target: scheduleNewSessionTarget }, { title: 'Max runs', prompt: 'Prompt', every_seconds: 60, policy: { maxRuns: 2 } })
  f.schedules.suspend()
  f.setNow(scheduleBaseNow + 60_000)
  f.schedules.requestDrive()
  await settle(() => f.task(record.id).runs.length === 1)
  assert.equal(f.task(record.id).status, 'active')
  assert.equal(f.task(record.id).completedRuns, 1)
  f.setNow(scheduleBaseNow + 120_000)
  f.schedules.requestDrive()
  await settle(() => f.task(record.id).runs.length === 2)
  assert.equal(f.task(record.id).status, 'inactive')
  assert.equal(f.task(record.id).completedRuns, 2)
  assert.equal(launched.length, 2)
  f.setNow(scheduleBaseNow + 180_000)
  f.schedules.requestDrive()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(launched.length, 2)
  assert.equal(f.task(record.id).runs.length, 2)
  assert.equal(f.records().filter((entry) => entry.scheduleId === record.id && entry.status === 'launched').length, 2)
})

test('expiresAt skips at the exact boundary, and expiry wins over a pending retry backoff', async (context) => {
  const f = await openScheduleServiceFixture(context, { history: true })
  const record = await f.schedules.create(
    { projectId: 'project', target: scheduleNewSessionTarget },
    { title: 'Expires', prompt: 'Prompt', after_seconds: 60, policy: { expiresAt: new Date(scheduleBaseNow + 60_000).toISOString() } },
  )
  f.schedules.suspend()
  f.setNow(scheduleBaseNow + 60_000 - 1)
  f.schedules.requestDrive()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(f.task(record.id).status, 'active')
  assert.equal(f.task(record.id).runs.length, 0)
  f.setNow(scheduleBaseNow + 60_000)
  f.schedules.requestDrive()
  await settle(() => f.task(record.id).runs.length === 1)
  const stored = f.task(record.id)
  assert.equal(stored.status, 'inactive')
  assert.equal(stored.completedRuns, 0)
  assert.equal(stored.runs[0]!.status, 'skipped')
  assert.equal(stored.runs[0]!.reason, 'expired')
  assert.equal(f.records().find((entry) => entry.scheduleId === record.id)?.status, 'skipped')

  const f2 = await openScheduleServiceFixture(context, { history: true })
  let preflights = 0
  f2.doubles.preflight = async () => {
    preflights++
    return { ok: false, reason: '模型路由已变化', detail: '端点变化' }
  }
  const retryRecord = await f2.schedules.create(
    { projectId: 'project', target: scheduleNewSessionTarget },
    {
      title: 'Expiry retry',
      prompt: 'Prompt',
      every_seconds: 60,
      policy: { expiresAt: new Date(scheduleBaseNow + 100_000).toISOString(), retry: { maxRetries: 1, backoffSeconds: 120 } },
    },
  )
  f2.schedules.suspend()
  f2.setNow(scheduleBaseNow + 60_000)
  f2.schedules.requestDrive()
  await settle(() => f2.task(retryRecord.id).runs.length === 1)
  const afterFailure = f2.task(retryRecord.id)
  assert.equal(afterFailure.status, 'active')
  assert.equal(afterFailure.runs[0]!.status, 'failed')
  assert.equal(afterFailure.retryState?.attempts, 1)
  assert.equal(afterFailure.retryState?.dueAt, new Date(scheduleBaseNow + 180_000).toISOString())
  assert.equal(preflights, 1)
  f2.setNow(scheduleBaseNow + 100_000)
  f2.schedules.requestDrive()
  await settle(() => f2.task(retryRecord.id).runs.length === 2)
  const expired = f2.task(retryRecord.id)
  assert.equal(expired.status, 'inactive')
  assert.equal(expired.retryState, undefined)
  assert.equal(expired.completedRuns, 0)
  assert.equal(expired.runs[0]!.status, 'skipped')
  assert.equal(expired.runs[0]!.reason, 'expired')
  assert.equal(preflights, 1, 'expired retry must not preflight again')
})

test('overlap parallel allows a second timed and manual new-session launch while default skip remains', async (context) => {
  const f = await openScheduleServiceFixture(context, { history: true })
  const launched: string[] = []
  f.doubles.launch = async (_request, pending) => {
    launched.push(pending.runId)
    return { taskId: pending.runId, sessionId: `session-${pending.runId}` }
  }
  const record = await f.schedules.create({ projectId: 'project', target: scheduleNewSessionTarget }, { title: 'Parallel', prompt: 'Prompt', every_seconds: 60, policy: { overlap: 'parallel' } })
  f.schedules.suspend()
  f.doubles.inspect = (taskId) => (taskId === launched[0] ? { exists: true, taskId, phase: 'running' } : { exists: false })
  f.setNow(scheduleBaseNow + 60_000)
  f.schedules.requestDrive()
  await settle(() => f.task(record.id).runs.length === 1)
  assert.equal(f.task(record.id).runs[0]!.status, 'launched')
  f.setNow(scheduleBaseNow + 120_000)
  f.schedules.requestDrive()
  await settle(() => f.task(record.id).runs.length === 2)
  assert.equal(f.task(record.id).runs[0]!.status, 'launched', 'parallel overlap must not skip while previous task is running')
  assert.equal(launched.length, 2)
  assert.equal(f.task(record.id).record.scheduledAt, '2026-01-01T00:03:00.000Z')

  const manual = await f.schedules.runNow({ projectId: 'project' }, record.id)
  assert.equal(manual.status, 'launched')
  assert.equal(launched.length, 3)
  assert.equal(f.task(record.id).status, 'active')
  assert.equal(f.task(record.id).record.scheduledAt, '2026-01-01T00:03:00.000Z', 'manual run leaves scheduledAt unchanged')
})

test('new-session preflight failure retries with exponential backoff, survives suspend/resume, and clears state on success', async (context) => {
  const f = await openScheduleServiceFixture(context, { history: true })
  let preflights = 0
  let launches = 0
  f.doubles.preflight = async () => {
    preflights++
    return preflights === 1 ? { ok: false, reason: '模型路由已变化', detail: '端点变化' } : { ok: true }
  }
  f.doubles.launch = async (_request, pending) => {
    launches++
    return { taskId: pending.runId, sessionId: `session-${pending.runId}` }
  }
  const record = await f.schedules.create(
    { projectId: 'project', target: scheduleNewSessionTarget },
    { title: 'Retry preflight', prompt: 'Prompt', every_seconds: 60, policy: { retry: { maxRetries: 1, backoffSeconds: 30 } } },
  )
  f.schedules.suspend()
  f.setNow(scheduleBaseNow + 60_000)
  f.schedules.requestDrive()
  await settle(() => f.task(record.id).runs.length === 1)
  const failed = f.task(record.id)
  assert.equal(failed.status, 'active')
  assert.equal(failed.record.scheduledAt, '2026-01-01T00:01:00.000Z')
  assert.equal(failed.completedRuns, 0)
  assert.equal(failed.runs[0]!.status, 'failed')
  assert.equal(failed.runs[0]!.reason, '模型路由已变化')
  assert.match(failed.runs[0]!.detail ?? '', /将在 30 秒后重试（第 1\/1 次）/)
  assert.deepEqual(failed.retryState, {
    occurrenceAt: '2026-01-01T00:01:00.000Z',
    attempts: 1,
    dueAt: '2026-01-01T00:01:30.000Z',
  })
  assert.equal(f.records().find((entry) => entry.scheduleId === record.id)?.status, 'failed')
  f.setNow(scheduleBaseNow + 90_000 - 1)
  f.schedules.requestDrive()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(preflights, 1)
  assert.equal(f.task(record.id).runs.length, 1)
  f.schedules.suspend()
  f.setNow(scheduleBaseNow + 90_000)
  f.schedules.requestDrive()
  await settle(() => f.task(record.id).runs.length === 2 && f.task(record.id).pendingLaunch === undefined)
  const succeeded = f.task(record.id)
  assert.equal(launches, 1)
  assert.equal(succeeded.status, 'active')
  assert.equal(succeeded.retryState, undefined)
  assert.equal(succeeded.completedRuns, 1)
  assert.equal(succeeded.record.scheduledAt, '2026-01-01T00:02:00.000Z')
  assert.equal(succeeded.runs[0]!.status, 'launched')
  assert.equal(f.records().filter((entry) => entry.scheduleId === record.id).length, 2)
})

test('new-session preflight retries exhaust into inactive and launch failure after pending does not retry', async (context) => {
  const f = await openScheduleServiceFixture(context, { history: true })
  let preflights = 0
  f.doubles.preflight = async () => {
    preflights++
    throw new Error('preflight exploded')
  }
  const record = await f.schedules.create(
    { projectId: 'project', target: scheduleNewSessionTarget },
    { title: 'Exhaust preflight', prompt: 'Prompt', every_seconds: 60, policy: { retry: { maxRetries: 1, backoffSeconds: 30 } } },
  )
  f.schedules.suspend()
  f.setNow(scheduleBaseNow + 60_000)
  f.schedules.requestDrive()
  await settle(() => f.task(record.id).runs.length === 1)
  f.setNow(scheduleBaseNow + 90_000)
  f.schedules.requestDrive()
  await settle(() => f.task(record.id).runs.length === 2)
  const exhausted = f.task(record.id)
  assert.equal(preflights, 2)
  assert.equal(exhausted.status, 'inactive')
  assert.equal(exhausted.retryState, undefined)
  assert.equal(exhausted.completedRuns, 0)
  assert.equal(exhausted.runs[0]!.status, 'failed')
  assert.equal(exhausted.runs[0]!.reason, '预检失败')
  assert.match(exhausted.runs[0]!.detail ?? '', /重试已耗尽/)

  let launches = 0
  f.doubles.launch = async () => {
    launches++
    throw new Error('create failed')
  }
  f.doubles.preflight = async () => ({ ok: true })
  const launchFail = await f.schedules.create(
    { projectId: 'project', target: scheduleNewSessionTarget },
    { title: 'Launch failure no retry', prompt: 'Prompt', every_seconds: 60, policy: { retry: { maxRetries: 2, backoffSeconds: 30 } } },
  )
  f.schedules.suspend()
  f.setNow(scheduleBaseNow + 180_000)
  f.schedules.requestDrive()
  await settle(() => f.task(launchFail.id).runs.length === 1 && f.task(launchFail.id).pendingLaunch === undefined)
  const launchFailed = f.task(launchFail.id)
  assert.equal(launches, 1)
  assert.equal(launchFailed.runs[0]!.status, 'failed')
  assert.equal(launchFailed.runs[0]!.reason, '启动失败')
  assert.equal(launchFailed.retryState, undefined, 'failure after pendingLaunch must not auto retry')
  assert.equal(launchFailed.completedRuns, 1)
  assert.equal(launchFailed.status, 'active')
  assert.equal(launchFailed.record.scheduledAt, '2026-01-01T00:03:30.000Z')
  f.setNow(scheduleBaseNow + 209_000)
  f.schedules.requestDrive()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(launches, 1, 'launch failure after pendingLaunch must not be retried before the next periodic occurrence')
})

test('session failure retries and exhausted retries advance periodic schedules without getting stuck', async (context) => {
  const f = await openScheduleServiceFixture(context, { history: true })
  f.deliveryControl.fail = 'followup'
  const record = await f.schedules.createSession(
    { projectId: 'project', sessionId: 'session-1' },
    { title: 'Session retry', prompt: 'Prompt', every_seconds: 60, policy: { retry: { maxRetries: 1, backoffSeconds: 30 } } },
  )
  f.schedules.suspend()
  f.setNow(scheduleBaseNow + 60_000)
  f.schedules.requestDrive()
  await settle(() => f.task(record.id).runs.length === 1)
  const failed = f.task(record.id)
  assert.equal(failed.status, 'active')
  assert.equal(failed.record.scheduledAt, '2026-01-01T00:01:00.000Z')
  assert.equal(failed.completedRuns, 0)
  assert.equal(failed.runs[0]!.status, 'failed')
  assert.equal(failed.runs[0]!.reason, '投递失败')
  assert.match(failed.runs[0]!.detail ?? '', /将在 30 秒后重试（第 1\/1 次）/)
  assert.deepEqual(failed.retryState, {
    occurrenceAt: '2026-01-01T00:01:00.000Z',
    attempts: 1,
    dueAt: '2026-01-01T00:01:30.000Z',
  })
  f.setNow(scheduleBaseNow + 90_000 - 1)
  f.schedules.requestDrive()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(f.task(record.id).runs.length, 1)
  f.deliveryControl.fail = undefined
  f.setNow(scheduleBaseNow + 90_000)
  f.schedules.requestDrive()
  await settle(() => f.task(record.id).deliveries.length === 1)
  const succeeded = f.task(record.id)
  assert.equal(succeeded.status, 'active')
  assert.equal(succeeded.retryState, undefined)
  assert.equal(succeeded.completedRuns, 1)
  assert.equal(succeeded.record.scheduledAt, '2026-01-01T00:02:00.000Z')
  assert.equal(succeeded.deliveries[0]!.scheduledAt, '2026-01-01T00:01:00.000Z')
  assert.equal(succeeded.runs[0]!.status, 'launched')

  const f2 = await openScheduleServiceFixture(context, { history: true })
  f2.deliveryControl.fail = 'followup'
  const exhaustedRecord = await f2.schedules.createSession(
    { projectId: 'project', sessionId: 'session-1' },
    { title: 'Session exhausted', prompt: 'Prompt', every_seconds: 60, policy: { retry: { maxRetries: 1, backoffSeconds: 30 } } },
  )
  f2.schedules.suspend()
  f2.setNow(scheduleBaseNow + 60_000)
  f2.schedules.requestDrive()
  await settle(() => f2.task(exhaustedRecord.id).runs.length === 1)
  f2.setNow(scheduleBaseNow + 90_000)
  f2.schedules.requestDrive()
  await settle(() => f2.task(exhaustedRecord.id).runs.length === 2)
  const exhausted = f2.task(exhaustedRecord.id)
  assert.equal(exhausted.retryState, undefined)
  assert.equal(exhausted.status, 'active')
  assert.equal(exhausted.record.scheduledAt, '2026-01-01T00:02:00.000Z')
  assert.equal(exhausted.completedRuns, 0)
  assert.equal(exhausted.runs[0]!.status, 'failed')
  assert.equal(exhausted.runs[0]!.reason, '投递失败')
  assert.match(exhausted.runs[0]!.detail ?? '', /重试已耗尽/)
  f2.deliveryControl.fail = undefined
  f2.setNow(scheduleBaseNow + 150_000)
  f2.schedules.requestDrive()
  await settle(() => f2.task(exhaustedRecord.id).runs.length === 3)
  assert.equal(f2.task(exhaustedRecord.id).runs[0]!.status, 'launched', 'next periodic occurrence continues after exhausted retry')
})

test('storage validation rejects legacy tasks without completedRuns while keeping policy optional', async (context) => {
  const { validateSchedules } = await import('../src/automation/schedules/schedule-storage.ts')
  assert.throws(
    () =>
      validateSchedules({
        revision: 1,
        tasks: [
          {
            projectId: 'project',
            target: scheduleSessionTarget,
            record: { id: 'legacy', title: 'Legacy', prompt: 'Prompt', kind: 'at', scheduledAt: '2026-01-01T00:00:00.000Z' },
            status: 'active',
            deliveries: [],
            earlierRecordsPruned: false,
            runs: [],
          },
        ],
        eventTriggers: [],
      }),
    /Invalid request/,
  )
  const normalized = validateSchedules({
    revision: 1,
    tasks: [
      {
        projectId: 'project',
        target: scheduleSessionTarget,
        record: { id: 'current', title: 'Current', prompt: 'Prompt', kind: 'at', scheduledAt: '2026-01-01T00:00:00.000Z' },
        completedRuns: 0,
        status: 'active',
        deliveries: [],
        earlierRecordsPruned: false,
        runs: [],
      },
    ],
    eventTriggers: [],
  })
  const task = normalized.tasks[0]!
  assert.equal(task.completedRuns, 0)
  assert.equal(task.policy, undefined)
  assert.equal(task.retryState, undefined)
  const f = await openScheduleServiceFixture(context, { initial: normalized })
  assert.equal(f.task('current').completedRuns, 0)
  assert.deepEqual(f.schedules.list({ projectId: 'project' }).tasks[0]!.target, scheduleSessionTarget)
})

test('reconfirm rejects expired and maxRuns-reached inactive schedules', async (context) => {
  const f = await openScheduleServiceFixture(context, { history: true })
  const expiring = await f.schedules.create(
    { projectId: 'project', target: scheduleNewSessionTarget },
    { title: 'Expiring', prompt: 'Prompt', every_seconds: 60, policy: { expiresAt: new Date(scheduleBaseNow + 60_000).toISOString() } },
  )
  f.schedules.suspend()
  const paused = await f.schedules.pause({ projectId: 'project' }, expiring.id)
  const pausedTask = f.task(expiring.id)
  f.setNow(scheduleBaseNow + 60_000)
  await assert.rejects(f.schedules.reconfirm({ projectId: 'project' }, { id: expiring.id, expected: { record: pausedTask.record, target: pausedTask.target } }), /过期.*编辑或新建/)
  assert.equal(paused.id, expiring.id)
  f.setNow(scheduleBaseNow + 120_000)
  assert.equal(f.task(expiring.id).status, 'inactive')

  const f2 = await openScheduleServiceFixture(context, { history: true })
  const capped = await f2.schedules.create({ projectId: 'project', target: scheduleNewSessionTarget }, { title: 'Capped', prompt: 'Prompt', every_seconds: 60, policy: { maxRuns: 1 } })
  f2.schedules.suspend()
  f2.setNow(scheduleBaseNow + 60_000)
  f2.schedules.requestDrive()
  await settle(() => f2.task(capped.id).runs.length === 1 && f2.task(capped.id).pendingLaunch === undefined)
  assert.equal(f2.task(capped.id).status, 'inactive')
  assert.equal(f2.task(capped.id).completedRuns, 1)
  const cappedTask = f2.task(capped.id)
  await assert.rejects(f2.schedules.reconfirm({ projectId: 'project' }, { id: capped.id, expected: { record: cappedTask.record, target: cappedTask.target } }), /最大运行次数.*编辑或新建/)
  assert.equal(f2.task(capped.id).status, 'inactive')
})

test('manual session failure never writes retryState or moves scheduledAt, and manual new-session preflight failure deactivates without retry', async (context) => {
  const f = await openScheduleServiceFixture(context, { history: true })
  f.deliveryControl.fail = 'followup'
  const record = await f.schedules.createSession(
    { projectId: 'project', sessionId: 'session-1' },
    { title: 'Manual failure', prompt: 'Prompt', every_seconds: 60, policy: { retry: { maxRetries: 2, backoffSeconds: 30 } } },
  )
  f.schedules.suspend()
  const beforeDrive = f.task(record.id).record.scheduledAt
  f.schedules.requestDrive()
  await new Promise((resolve) => setTimeout(resolve, 10))
  const run = await f.schedules.runNow({ projectId: 'project' }, record.id)
  assert.equal(run.status, 'failed')
  const failed = f.task(record.id)
  assert.equal(failed.status, 'active')
  assert.equal(failed.record.scheduledAt, beforeDrive)
  assert.equal(failed.retryState, undefined, 'manual failure must not schedule an automatic retry')
  assert.equal(failed.completedRuns, 0)
  assert.equal(failed.runs[0]!.status, 'failed')
  assert.equal(failed.runs[0]!.reason, '投递失败')
  f.setNow(scheduleBaseNow + 30_000)
  f.schedules.requestDrive()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(f.task(record.id).runs.length, 1, 'manual failure backoff does not create a background retry timer')
  assert.equal(f.task(record.id).retryState, undefined)
  assert.ok(f.timers.size === 1, 'manual failure re-arms the ordinary timer for the unchanged scheduledAt')
  const armed = [...f.timers][0] as unknown as { delay: number }
  assert.equal(armed.delay, 30_000)

  const f2 = await openScheduleServiceFixture(context, { history: true })
  let preflights = 0
  f2.doubles.preflight = async () => {
    preflights++
    return { ok: false, reason: '模型路由已变化', detail: '端点变化' }
  }
  const periodic = await f2.schedules.create(
    { projectId: 'project', target: scheduleNewSessionTarget },
    { title: 'Manual preflight', prompt: 'Prompt', every_seconds: 60, policy: { retry: { maxRetries: 2, backoffSeconds: 30 } } },
  )
  const scheduled = f2.task(periodic.id).record.scheduledAt
  const preflightRun = await f2.schedules.runNow({ projectId: 'project' }, periodic.id)
  assert.equal(preflightRun.status, 'failed')
  const afterManualPreflight = f2.task(periodic.id)
  assert.equal(preflights, 1)
  assert.equal(afterManualPreflight.status, 'inactive')
  assert.equal(afterManualPreflight.record.scheduledAt, scheduled)
  assert.equal(afterManualPreflight.retryState, undefined)
  assert.equal(afterManualPreflight.runs[0]!.status, 'failed')
  f2.setNow(scheduleBaseNow + 60_000)
  f2.schedules.requestDrive()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(preflights, 1, 'manual new-session preflight failure must not auto retry')
})

test('timer resolve failure retries the same occurrence when policy retry is configured', async (context) => {
  const f = await openScheduleServiceFixture(context, { history: true })
  f.deliveryControl.fail = 'resolve'
  const record = await f.schedules.createSession(
    { projectId: 'project', sessionId: 'session-1' },
    { title: 'Resolve retry', prompt: 'Prompt', every_seconds: 60, policy: { retry: { maxRetries: 1, backoffSeconds: 30 } } },
  )
  f.schedules.suspend()
  f.setNow(scheduleBaseNow + 60_000)
  f.schedules.requestDrive()
  await settle(() => f.task(record.id).runs.length === 1)
  const failed = f.task(record.id)
  assert.equal(failed.retryState?.attempts, 1)
  assert.equal(failed.retryState?.occurrenceAt, '2026-01-01T00:01:00.000Z')
  assert.equal(failed.runs[0]!.status, 'failed')
  assert.match(failed.runs[0]!.detail ?? '', /将在 30 秒后重试/)
  f.deliveryControl.fail = undefined
  f.setNow(scheduleBaseNow + 90_000)
  f.schedules.requestDrive()
  await settle(() => f.task(record.id).deliveries.length === 1)
  const succeeded = f.task(record.id)
  assert.equal(succeeded.retryState, undefined)
  assert.equal(succeeded.completedRuns, 1)
  assert.equal(succeeded.runs[0]!.status, 'launched')
})

test('new-session final claim rechecks maxRuns after async preflight and skips without launching', async (context) => {
  const f = await openScheduleServiceFixture(context, { history: true })
  let release!: () => void
  let startedResolve!: () => void
  const started = new Promise<void>((resolve) => {
    startedResolve = resolve
  })
  let launches = 0
  f.doubles.preflight = async () => {
    startedResolve()
    await new Promise<void>((resolve) => {
      release = resolve
    })
    return { ok: true }
  }
  f.doubles.launch = async (_request, pending) => {
    launches++
    return { taskId: pending.runId, sessionId: `session-${pending.runId}` }
  }
  const record = await f.schedules.create(
    { projectId: 'project', target: scheduleNewSessionTarget },
    { title: 'MaxRuns during preflight', prompt: 'Prompt', every_seconds: 60, policy: { maxRuns: 1 } },
  )
  f.schedules.suspend()
  f.setNow(scheduleBaseNow + 60_000)
  f.schedules.requestDrive()
  await started
  await f.store.commit(
    f.store.revision(),
    () => {},
    (state) => ({
      ...state,
      revision: state.revision + 1,
      tasks: state.tasks.map((task) => (task.record.id === record.id ? { ...task, completedRuns: 1 } : task)),
    }),
  )
  release()
  await settle(() => f.task(record.id).runs.length === 1)
  const task = f.task(record.id)
  assert.equal(launches, 0)
  assert.equal(task.status, 'inactive')
  assert.equal(task.pendingLaunch, undefined)
  assert.equal(task.runs[0]!.status, 'skipped')
  assert.equal(task.runs[0]!.reason, 'maxRuns')
  assert.equal(f.records().find((entry) => entry.scheduleId === record.id)?.status, 'skipped')
})

test('service update/reconfirm rejects model route mismatch for new-session targets', async (context) => {
  const f = await openScheduleServiceFixture(context, { history: true })
  const badModel = { provider: 'p', model: 'other' }
  const badRoute = { ...scheduleNewSessionTarget.route, model: 'other', summary: { ...scheduleNewSessionTarget.route.summary, model: 'other' } }
  const regularRoute = scheduleNewSessionTarget.route
  const record = await f.schedules.create({ projectId: 'project', target: scheduleNewSessionTarget }, { title: 'Route check', prompt: 'Prompt', every_seconds: 60 })
  f.schedules.suspend()
  const current = f.task(record.id)
  await assert.rejects(
    f.schedules.update(
      { projectId: 'project' },
      {
        id: record.id,
        expected: { record: current.record, target: current.target },
        target: { kind: 'new-session', model: badModel },
      },
      { route: regularRoute },
    ),
    /模型路由与目标模型不一致/,
  )
  await assert.rejects(
    f.schedules.update({ projectId: 'project' }, { id: record.id, expected: { record: current.record, target: current.target }, prompt: 'Prompt update' }, { route: badRoute }),
    /模型路由与目标模型不一致/,
  )
  await f.schedules.pause({ projectId: 'project' }, record.id)
  const paused = f.task(record.id)
  await assert.rejects(
    f.schedules.reconfirm(
      { projectId: 'project' },
      {
        id: record.id,
        expected: { record: paused.record, target: paused.target },
        target: { kind: 'new-session', model: paused.target.kind === 'new-session' ? paused.target.model : badModel, route: badRoute },
      },
    ),
    /模型路由与目标模型不一致/,
  )
})

test('jitter crossing the next occurrence fires the latest due occurrence once and advances to the next future plan', async (context) => {
  const id = 'jitter-cross'
  const scheduledAt = '2026-01-01T00:05:00.000Z'
  const base = Date.parse(scheduledAt)
  let jitterSeconds = 0
  let offset = 0
  for (let candidate = 120; candidate <= 3600; candidate++) {
    const value = scheduleJitterOffsetMs(id, scheduledAt, candidate)
    if (value > 65_000 && value < 100_000) {
      jitterSeconds = candidate
      offset = value
      break
    }
  }
  assert.ok(offset > 60_000, 'test needs a deterministic jitter crossing the next 60s occurrence')
  const task = {
    projectId: 'project',
    target: scheduleSessionTarget,
    record: { id, title: 'Jitter cross', prompt: 'Cross', kind: 'every' as const, everySeconds: 60, scheduledAt },
    policy: { jitterSeconds },
    completedRuns: 0,
    status: 'active' as const,
    deliveries: [],
    earlierRecordsPruned: false,
    runs: [],
  }
  const f = await openScheduleServiceFixture(context, { history: true, initial: { revision: 1, tasks: [task], eventTriggers: [] } })
  f.setNow(base + 60_000)
  f.schedules.requestDrive()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(f.delivered.length, 0, 'next occurrence time alone must not bypass its pending jitter fire time')
  f.setNow(base + offset)
  f.schedules.requestDrive()
  await settle(() => f.task(id).deliveries.length === 1)
  const stored = f.task(id)
  assert.equal(f.delivered.length, 1, 'only the latest due occurrence is delivered once')
  assert.equal(stored.runs.length, 1)
  assert.equal(stored.runs[0]!.occurrenceAt, new Date(base + Math.floor(offset / 60_000) * 60_000).toISOString())
  assert.equal(stored.runs[0]!.startedAt, new Date(base + offset).toISOString())
  assert.equal(stored.record.scheduledAt, new Date(base + 120_000).toISOString())
  assert.equal(stored.completedRuns, 1)
  f.schedules.requestDrive()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(f.delivered.length, 1)
})
