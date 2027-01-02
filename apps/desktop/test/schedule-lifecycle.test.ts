import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTrustedRecorder } from './fixtures/authorization.ts'
import { openScheduleProfileFixture } from './fixtures/schedule-profile.ts'
import { openScheduleServiceFixture, scheduleNewSessionTarget } from './fixtures/schedule-service.ts'

const settle = async (check: () => boolean): Promise<void> => {
  for (let attempt = 0; attempt < 400; attempt++) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
  assert.fail('schedule lifecycle did not settle')
}

test('session schedule pause and reconfirm use guarded confirmation, reject fake and one-shot, and reject drift', async (context) => {
  const f = await openScheduleProfileFixture(context)
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) } as never
  const { reconfirmScheduleGuarded } = await import('../src/app/privileged-actions/index.ts')
  const { createSession, manageSession } = await import('../src/sessions/session-manager.ts')
  const session = await createSession(f.resources, { ...f.resources.scope, projectId: f.project.id })
  const { requests, trusted } = createTrustedRecorder(() => true)
  const created = await f.schedules.createSession({ projectId: f.project.id, sessionId: session.id }, { title: 'Session periodic', prompt: 'Check session', every_seconds: 60 })
  await f.schedules.pause({ projectId: f.project.id }, created.id)
  assert.equal(f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)!.status, 'inactive')
  const paused = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)!
  f.setNow(Date.parse('2026-01-01T00:00:30.000Z'))
  const renewed = await reconfirmScheduleGuarded(
    controller,
    trusted,
    { ...f.resources.scope, projectId: f.project.id, request: { id: created.id, expected: { record: paused.record, target: paused.target } } },
    { allowFakeModel: true },
  )
  assert.equal(requests.at(-1)?.title, '重新确认并启用会话日程')
  const detail = requests.at(-1)?.detail ?? ''
  assert.match(detail, /Check session/)
  assert.match(detail, /恢复为 active/)
  assert.match(detail, / · 下次 /)
  assert.equal(renewed.scheduledAt, '2026-01-01T00:01:30.000Z')
  assert.equal(f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)!.status, 'active')

  // Route drift during the session reconfirmation dialog must not commit.
  await f.schedules.pause({ projectId: f.project.id }, created.id)
  const pausedAgain = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)!
  await assert.rejects(
    reconfirmScheduleGuarded(
      controller,
      {
        confirm: async () => {
          await f.setProvider('https://attacker.invalid/v1')
          return true
        },
      },
      { ...f.resources.scope, projectId: f.project.id, request: { id: created.id, expected: { record: pausedAgain.record, target: pausedAgain.target } } },
      { allowFakeModel: true },
    ),
    /已变化/,
  )
  await f.setProvider('https://local.invalid/v1')
  assert.equal(f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)!.status, 'inactive')

  // One-shot schedules cannot be paused or reconfirmed.
  const once = await f.schedules.createSession({ projectId: f.project.id, sessionId: session.id }, { title: 'Once', prompt: 'Once', after_seconds: 3600 })
  await assert.rejects(f.schedules.pause({ projectId: f.project.id }, once.id), /周期性/)
  await assert.rejects(
    reconfirmScheduleGuarded(
      controller,
      trusted,
      { ...f.resources.scope, projectId: f.project.id, request: { id: once.id, expected: { record: once, target: { kind: 'session', sessionId: session.id } } } },
      { allowFakeModel: true },
    ),
    /周期性/,
  )

  // A session whose root task is fake is rejected unless the test harness explicitly allows it.
  const created2 = await f.schedules.createSession({ projectId: f.project.id, sessionId: session.id }, { title: 'Fake session', prompt: 'Check', every_seconds: 60 })
  await f.schedules.pause({ projectId: f.project.id }, created2.id)
  const pausedFake = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created2.id)!
  const originalFindTask = f.resources.findTask
  const sessionIdentity = f.resources.conversations.identities().find((row) => row.id === session.id)!
  f.resources.findTask = (id) =>
    id === sessionIdentity.rootTaskId || id === sessionIdentity.latestTaskId ? ({ ...(originalFindTask(id) ?? {}), agent: { mode: 'fake' } } as never) : originalFindTask(id)
  await assert.rejects(
    reconfirmScheduleGuarded(
      controller,
      trusted,
      { ...f.resources.scope, projectId: f.project.id, request: { id: created2.id, expected: { record: pausedFake.record, target: pausedFake.target } } },
      { allowFakeModel: false },
    ),
    /演示会话/,
  )
  f.resources.findTask = originalFindTask
  void manageSession
})

test('unattended executionPolicy is confirmed, persisted and applied to launched new sessions; absent policy preserves defaults', async (context) => {
  const f = await openScheduleProfileFixture(context)
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) } as never
  const { createScheduleGuarded } = await import('../src/app/privileged-actions/index.ts')
  const { requests, trusted } = createTrustedRecorder(() => true)
  const { operationApprovals } = await import('../src/execution/approvals/operation-approvals.ts')
  const workspace = await createScheduleGuarded(
    controller,
    trusted,
    {
      ...f.resources.scope,
      projectId: f.project.id,
      target: { kind: 'new-session', model: f.model, executionPolicy: { permissionPreset: 'workspace-write', approvalPolicy: 'never' } },
      request: { title: 'Unattended workspace', prompt: 'Check files', after_seconds: 5 },
    },
    { allowFakeModel: true },
  )
  const detail = requests.at(-1)?.detail ?? ''
  assert.match(detail, /执行策略：workspace-write（工作区可写）· never（不等待审批/)
  assert.match(detail, /不自动批准工具或创建子 Agent/)
  const stored = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === workspace.id)!
  assert.equal(stored.target.kind === 'new-session' ? stored.target.executionPolicy?.permissionPreset : undefined, 'workspace-write')

  const readOnly = await createScheduleGuarded(
    controller,
    trusted,
    {
      ...f.resources.scope,
      projectId: f.project.id,
      target: { kind: 'new-session', model: f.model, executionPolicy: { permissionPreset: 'read-only', approvalPolicy: 'never' } },
      request: { title: 'Unattended read-only', prompt: 'Inspect only', after_seconds: 5 },
    },
    { allowFakeModel: true },
  )
  const defaultSchedule = await createScheduleGuarded(
    controller,
    trusted,
    {
      ...f.resources.scope,
      projectId: f.project.id,
      target: { kind: 'new-session', model: f.model },
      request: { title: 'Default policy', prompt: 'Default', after_seconds: 5 },
    },
    { allowFakeModel: true },
  )
  f.setNow(Date.parse('2026-01-01T00:00:05.000Z'))
  f.schedules.requestDrive()
  await settle(() => {
    const rows = f.schedules.list({ projectId: f.project.id }).tasks
    return [workspace.id, readOnly.id, defaultSchedule.id].every((id) => (rows.find((task) => task.record.id === id)?.runs.length ?? 0) === 1)
  })
  const readTask = (id: string) => {
    const task = f.schedules.list({ projectId: f.project.id }).tasks.find((row) => row.record.id === id)!.runs[0]!
    assert.equal(task.status, 'launched')
    return f.resources.findTask(task.taskId!)!
  }
  const workspaceTask = readTask(workspace.id)
  const workspaceConversation = f.resources.conversations.find(workspaceTask.taskId)!
  const workspacePolicy = workspaceConversation.approvalPolicies?.findLast((row) => row.sessionId === workspaceConversation.id)
  assert.ok(workspacePolicy)
  assert.equal(workspacePolicy.preset, 'workspace-write')
  assert.equal(workspacePolicy.policy, 'never')
  const readOnlyTask = readTask(readOnly.id)
  const readOnlyConversation = f.resources.conversations.find(readOnlyTask.taskId)!
  const readOnlyPolicy = readOnlyConversation.approvalPolicies?.findLast((row) => row.sessionId === readOnlyConversation.id)
  assert.ok(readOnlyPolicy)
  assert.equal(readOnlyPolicy.preset, 'read-only')
  assert.equal(readOnlyPolicy.policy, 'never')
  const defaultTask = readTask(defaultSchedule.id)
  const defaultConversation = f.resources.conversations.find(defaultTask.taskId)!
  const defaultPolicy = defaultConversation.approvalPolicies?.findLast((row) => row.sessionId === defaultConversation.id)
  assert.ok(defaultPolicy, 'schedule snapshots an explicit empty network allowlist even without executionPolicy')
  assert.equal(defaultPolicy.preset, 'workspace-write')
  assert.equal(defaultPolicy.policy, 'ask')
  assert.deepEqual(defaultPolicy.networkAllowlist, [])
  operationApprovals(f.resources)

  // Confirming an execution policy change with a provider drift rejects.
  const paused = await f.schedules.create(
    { projectId: f.project.id, target: { kind: 'new-session', model: f.model, route: f.route(), executionPolicy: { permissionPreset: 'read-only', approvalPolicy: 'never' } } },
    { title: 'Drift policy', prompt: 'Prompt', every_seconds: 3600 },
  )
  const { updateScheduleGuarded } = await import('../src/app/privileged-actions/index.ts')
  await assert.rejects(
    updateScheduleGuarded(
      controller,
      {
        confirm: async () => {
          await f.setProvider('https://attacker.invalid/v1')
          return true
        },
      },
      {
        ...f.resources.scope,
        projectId: f.project.id,
        request: {
          id: paused.id,
          expected: { record: paused, target: f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === paused.id)!.target },
          target: { kind: 'new-session', model: f.model, executionPolicy: { permissionPreset: 'workspace-write', approvalPolicy: 'never' } },
        },
      },
      { allowFakeModel: true },
    ),
    /已变化/,
  )
  await f.setProvider('https://local.invalid/v1')
  const unchanged = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === paused.id)!
  assert.equal(unchanged.target.kind === 'new-session' ? unchanged.target.executionPolicy?.permissionPreset : undefined, 'read-only')
  void requests
})

test('rrule schedules validate, preview, advance and reconfirm through desktop service and guarded confirmation', async (context) => {
  const f = await openScheduleProfileFixture(context)
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) } as never
  const { createScheduleGuarded, reconfirmScheduleGuarded, updateScheduleGuarded } = await import('../src/app/privileged-actions/index.ts')
  const { requests, trusted } = createTrustedRecorder(() => true)
  const rrule = { expression: 'FREQ=DAILY', time_zone: 'UTC', start_at: '2026-01-01T00:00:00Z' }
  const created = await createScheduleGuarded(
    controller,
    trusted,
    {
      ...f.resources.scope,
      projectId: f.project.id,
      target: { kind: 'new-session', model: f.model },
      request: { title: 'Daily rrule', prompt: 'RRULE prompt', rrule },
    },
    { allowFakeModel: true },
  )
  const detail = requests.at(-1)?.detail ?? ''
  assert.match(detail, /RRULE FREQ=DAILY（UTC）/)
  assert.match(detail, / · 下次 /)
  assert.equal(created.kind, 'rrule')
  if (created.kind === 'rrule') {
    assert.equal(created.expression, 'FREQ=DAILY')
    assert.equal(created.timeZone, 'UTC')
    assert.equal(created.dtstart, '2026-01-01T00:00:00.000Z')
    assert.equal(created.scheduledAt, '2026-01-02T00:00:00.000Z')
  }
  f.setNow(Date.parse('2026-01-02T00:00:00.000Z'))
  f.schedules.requestDrive()
  await settle(() => (f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)?.runs.length ?? 0) === 1)
  const afterRun = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)!
  assert.equal(afterRun.runs[0]!.status, 'launched')
  assert.equal(afterRun.record.scheduledAt, '2026-01-03T00:00:00.000Z')
  assert.equal(afterRun.record.kind, 'rrule')

  const updated = await updateScheduleGuarded(
    controller,
    trusted,
    {
      ...f.resources.scope,
      projectId: f.project.id,
      request: {
        id: created.id,
        expected: { record: afterRun.record, target: afterRun.target },
        change: { kind: 'rrule', rrule: { expression: 'FREQ=WEEKLY;BYDAY=MO', time_zone: 'UTC', start_at: '2026-01-01T00:00:00Z' } },
      },
    },
    { allowFakeModel: true },
  )
  assert.equal(updated.kind, 'rrule')
  if (updated.kind === 'rrule') assert.equal(updated.expression, 'FREQ=WEEKLY;BYDAY=MO')
  assert.match(requests.at(-1)?.detail ?? '', /RRULE FREQ=WEEKLY;BYDAY=MO（UTC）/)
  assert.ok(Date.parse(updated.scheduledAt) > f.now())

  await f.schedules.pause({ projectId: f.project.id }, created.id)
  const paused = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)!
  const reconfirmed = await reconfirmScheduleGuarded(
    controller,
    trusted,
    { ...f.resources.scope, projectId: f.project.id, request: { id: created.id, expected: { record: paused.record, target: paused.target } } },
    { allowFakeModel: true },
  )
  assert.equal(reconfirmed.kind, 'rrule')
  assert.equal(f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)!.status, 'active')

  // Session-target rrule schedules also pause and reconfirm.
  const { createSession } = await import('../src/sessions/session-manager.ts')
  const session = await createSession(f.resources, { ...f.resources.scope, projectId: f.project.id })
  const sessionRrule = await createScheduleGuarded(
    controller,
    trusted,
    {
      ...f.resources.scope,
      projectId: f.project.id,
      target: { kind: 'session', sessionId: session.id },
      request: { title: 'Session rrule', prompt: 'Remind', rrule },
    },
    { allowFakeModel: true },
  )
  assert.equal(sessionRrule.kind, 'rrule')
  await f.schedules.pause({ projectId: f.project.id }, sessionRrule.id)
  const pausedSession = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === sessionRrule.id)!
  const reconfirmedSession = await reconfirmScheduleGuarded(
    controller,
    trusted,
    { ...f.resources.scope, projectId: f.project.id, request: { id: sessionRrule.id, expected: { record: pausedSession.record, target: pausedSession.target } } },
    { allowFakeModel: true },
  )
  assert.equal(reconfirmedSession.kind, 'rrule')
  assert.equal(f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === sessionRrule.id)!.target.kind, 'session')
})

test('persisted rrule schedules validate on reload and advance from the saved occurrence after restart', async (context) => {
  const initial = {
    revision: 1,
    tasks: [
      {
        projectId: 'project',
        target: scheduleNewSessionTarget,
        record: {
          id: 'rrule',
          title: 'Reloaded rrule',
          prompt: 'Prompt',
          kind: 'rrule' as const,
          expression: 'FREQ=DAILY',
          timeZone: 'UTC',
          dtstart: '2026-01-01T00:00:00.000Z',
          scheduledAt: '2026-01-01T00:00:00.000Z',
        },
        status: 'active' as const,
        deliveries: [],
        earlierRecordsPruned: false,
        runs: [],
      },
    ],
  }
  const f = await openScheduleServiceFixture(context, { history: true, initial })
  f.schedules.requestDrive()
  for (let attempt = 0; attempt < 200; attempt++) {
    if (f.task('rrule').runs.length === 1) break
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
  const task = f.task('rrule')
  assert.equal(task.runs[0]!.status, 'launched')
  assert.equal(task.record.kind, 'rrule')
  assert.equal(task.record.scheduledAt, '2026-01-02T00:00:00.000Z')
  assert.equal(ofRecordExpression(task), 'FREQ=DAILY')
})

const ofRecordExpression = (task: { record: { kind: string; expression?: string } }): string | undefined => (task.record.kind === 'rrule' ? task.record.expression : undefined)

test('formal session schedule entry fails closed for missing/non-real session modes before confirmation', async (context) => {
  const f = await openScheduleProfileFixture(context)
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) } as never
  const { createScheduleGuarded } = await import('../src/app/privileged-actions/index.ts')
  const { createSession } = await import('../src/sessions/session-manager.ts')
  const session = await createSession(f.resources, { ...f.resources.scope, projectId: f.project.id })
  const { requests, trusted } = createTrustedRecorder(() => true)
  await assert.rejects(
    createScheduleGuarded(
      controller,
      trusted,
      { ...f.resources.scope, projectId: f.project.id, target: { kind: 'session', sessionId: session.id }, request: { title: 'Missing mode', prompt: 'Prompt', every_seconds: 3600 } },
      { allowFakeModel: false },
    ),
    /真实模型/,
  )
  assert.equal(requests.length, 0)
  assert.equal(f.schedules.list({ projectId: f.project.id }).tasks.length, 0)

  const fakeSession = await createSession(f.resources, { ...f.resources.scope, projectId: f.project.id })
  const identity = f.resources.conversations.identities().find((row) => row.id === fakeSession.id)!
  const originalFindTask = f.resources.findTask
  f.resources.findTask = (id) => (id === identity.rootTaskId || id === identity.latestTaskId ? ({ ...(originalFindTask(id) ?? {}), agent: { mode: 'fake' } } as never) : originalFindTask(id))
  await assert.rejects(
    createScheduleGuarded(
      controller,
      trusted,
      { ...f.resources.scope, projectId: f.project.id, target: { kind: 'session', sessionId: fakeSession.id }, request: { title: 'Fake', prompt: 'Prompt', every_seconds: 3600 } },
      { allowFakeModel: false },
    ),
    /演示会话/,
  )
  assert.equal(requests.length, 0)
  f.resources.findTask = originalFindTask
})
