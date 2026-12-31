import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { modelRouteState } from '../src/kernel/policy/index.ts'
import { createSchedules } from '../src/automation/schedules/schedule-host.ts'
import { createScheduleGuarded, reconfirmScheduleGuarded, updateScheduleGuarded } from '../src/app/privileged-actions/index.ts'
import { createTrustedRecorder } from './fixtures/authorization.ts'
import { openInboxProfile } from './fixtures/inbox.ts'
import { openScheduleProfileFixture } from './fixtures/schedule-profile.ts'
import { createTestProject } from './fixtures/projects.ts'

const quick = async <T>(promise: Promise<T>): Promise<T> => {
  const timeout = new Promise<never>((_, reject) => {
    const timer = setTimeout(() => reject(new Error('operation was blocked by slow external I/O')), 1000)
    timer.unref()
  })
  return Promise.race([promise, timeout])
}

const settle = async (check: () => boolean): Promise<void> => {
  for (let attempt = 0; attempt < 400; attempt++) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
  assert.fail('schedule host did not settle')
}

const fixture = async (context: TestContext) => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-schedule-host-'))
  const opened = await openInboxProfile(directory)
  context.after(async () => {
    await opened.close()
    await rm(directory, { recursive: true, force: true })
  })
  const { resources, controller } = opened
  const { project } = await createTestProject(resources, directory, 'Schedule')
  await resources.permissions({
    ...resources.scope,
    projectId: project.id,
    expectedRevision: resources.revision(),
    permissions: { fileAccess: true, modelSend: true, browserAccess: false },
  })
  const provider = {
    id: 'local',
    name: 'Local',
    baseURL: 'https://local.invalid/v1',
    api: 'openai-completions' as const,
    models: [{ id: 'm1', name: 'M1', contextWindow: 100000, maxTokens: 1024, input: ['text' as const], reasoning: false }],
  }
  await resources.models.save({ ...resources.scope, provider, key: 'local-key' })
  await resources.models.select({ provider: 'local', model: 'm1' })
  resources.models.prepare = async (selection) => resources.models.resolve(selection)
  let now = Date.parse('2026-01-01T00:00:00.000Z')
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const clock = {
    now: () => now,
    setTimer: (callback: () => void, delay: number) => {
      const timer = { callback, delay } as unknown as ReturnType<typeof setTimeout>
      timers.add(timer)
      return timer
    },
    clearTimer: (timer: ReturnType<typeof setTimeout>) => {
      timers.delete(timer)
    },
  }
  const schedules = createSchedules(resources, { clock, allowFakeModel: true })
  resources.schedules = schedules
  context.after(async () => {
    await schedules.dispose()
  })
  const model = { provider: 'local', model: 'm1' }
  const route = () => modelRouteState(resources.models.view().providers, resources.models.planSelection(model).route)
  return { resources, controller, project, schedules, setNow: (value: number) => (now = value), now: () => now, model, route }
}

test('new-session schedule drives real task creation with stable taskId schedule source and literal prompt', async (context) => {
  const f = await fixture(context)
  const prompt = '/plan literal prompt must still call the model'
  const record = await f.schedules.create({ projectId: f.project.id, target: { kind: 'new-session', model: f.model, route: f.route() } }, { title: 'Literal', prompt, after_seconds: 5 })
  f.setNow(Date.parse('2026-01-01T00:00:05.000Z'))
  f.schedules.requestDrive()
  await settle(() => (f.schedules.list({ projectId: f.project.id }).tasks[0]?.runs.length ?? 0) === 1)
  const task = f.schedules.list({ projectId: f.project.id }).tasks[0]!
  assert.equal(task.status, 'inactive')
  assert.equal(task.pendingLaunch, undefined)
  const run = task.runs[0]!
  assert.equal(run.status, 'launched')
  assert.ok(run.taskId)
  assert.ok(run.sessionId)
  const created = f.resources.findTask(run.taskId)!
  assert.equal(created.agent?.mode, 'real')
  assert.deepEqual(created.agent?.model, f.model)
  assert.equal(created.phase, 'running')
  assert.equal(f.resources.readArtifact(f.project.id, created.agent!.prompt), prompt)
  const conversation = f.resources.conversations.find(run.taskId)!
  assert.equal(conversation.id, run.sessionId)
  assert.equal(conversation.turns.length, 1)
  assert.deepEqual(conversation.turns[0]!.source, { kind: 'schedule', id: record.id })
  assert.equal(conversation.turns[0]!.content[0]?.kind === 'text' ? conversation.turns[0]!.content[0].text : '', prompt)
  assert.equal(conversation.plan?.active ?? false, false)

  const prepared = {
    selection: f.model,
    route: f.resources.models.resolve(f.model).model,
    binding: f.route(),
    chatDocument: null,
  }
  const replay = await f.controller.create(f.project.id, { mode: 'real', model: f.model, prompt }, undefined, undefined, undefined, prepared, { taskId: run.taskId! })
  assert.equal(replay.taskId, run.taskId, 'stable taskId reuse is idempotent for the same task')
  await assert.rejects(
    f.controller.create(f.project.id, { mode: 'real', model: f.model, prompt: 'different prompt' }, undefined, undefined, undefined, prepared, { taskId: run.taskId! }),
    /提示词不一致/,
  )
  await assert.rejects(f.controller.create(f.project.id, { mode: 'real', model: f.model, prompt }, 'fork-id', undefined, undefined, prepared, { taskId: 'another-task' }), /指定 taskId/)

  const planPrompt = '/plan'
  const planOffPrompt = '/plan off'
  const planRecord = await f.schedules.create(
    { projectId: f.project.id, target: { kind: 'new-session', model: f.model, route: f.route() } },
    { title: 'Plan literal', prompt: planPrompt, after_seconds: 1 },
  )
  const planOffRecord = await f.schedules.create(
    { projectId: f.project.id, target: { kind: 'new-session', model: f.model, route: f.route() } },
    { title: 'Plan off literal', prompt: planOffPrompt, after_seconds: 1 },
  )
  f.setNow(Date.parse('2026-01-01T00:00:06.000Z'))
  f.schedules.requestDrive()
  await settle(() => {
    const tasks = f.schedules.list({ projectId: f.project.id }).tasks
    return tasks.filter((row) => row.runs.length === 1).length === 3
  })
  for (const [recordId, literalPrompt] of [
    [planRecord.id, planPrompt],
    [planOffRecord.id, planOffPrompt],
  ] as const) {
    const scheduled = f.schedules.list({ projectId: f.project.id }).tasks.find((row) => row.record.id === recordId)!
    assert.equal(scheduled.runs[0]!.status, 'launched')
    const created = f.resources.findTask(scheduled.runs[0]!.taskId!)!
    assert.equal(created.agent?.mode, 'real')
    assert.equal(created.phase, 'running', 'literalPrompt keeps /plan commands from becoming mode-only work')
    assert.equal(f.resources.readArtifact(f.project.id, created.agent!.prompt), literalPrompt)
    const planConversation = f.resources.conversations.find(created.taskId)!
    assert.equal(planConversation.turns.length, 1)
    assert.deepEqual(planConversation.turns[0]!.source, { kind: 'schedule', id: recordId })
    assert.equal(planConversation.turns[0]!.content[0]?.kind === 'text' ? planConversation.turns[0]!.content[0].text : '', literalPrompt)
    assert.equal(planConversation.plan?.active ?? false, false)
  }
})

test('new-session create, update and reconfirm confirmations bind route and permissions and reject drift', async (context) => {
  const f = await fixture(context)
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) } as never
  const { requests, trusted } = createTrustedRecorder(() => true)
  const createdRecord = await createScheduleGuarded(
    controller,
    trusted,
    {
      ...f.resources.scope,
      projectId: f.project.id,
      target: { kind: 'new-session', model: f.model },
      request: { title: 'Periodic', prompt: 'Check the build', every_seconds: 60 },
    },
    { allowFakeModel: true },
  )
  assert.equal(requests.at(-1)?.title, '创建自动新建会话日程')
  const detail = requests.at(-1)?.detail ?? ''
  assert.match(detail, /目标类型：新建会话/)
  assert.match(detail, /https:\/\/local\.invalid\/v1/)
  assert.match(detail, /新建独立会话/)
  assert.match(detail, /不会自动批准工具/)
  assert.match(detail, /不会自动创建子 Agent/)
  const createdTask = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === createdRecord.id)!
  assert.equal(createdTask.target.kind, 'new-session')

  const updatedRecord = await updateScheduleGuarded(
    controller,
    trusted,
    {
      ...f.resources.scope,
      projectId: f.project.id,
      request: { id: createdRecord.id, expected: { record: createdRecord, target: createdTask.target }, prompt: 'Updated prompt' },
    },
    { allowFakeModel: true },
  )
  assert.equal(requests.at(-1)?.title, '修改自动新建会话日程')
  assert.match(requests.at(-1)?.detail ?? '', /Updated prompt/)
  assert.equal(updatedRecord.prompt, 'Updated prompt')

  await f.schedules.pause({ projectId: f.project.id }, createdRecord.id)
  const paused = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === createdRecord.id)!
  const beforeReconfirm = requests.length
  const reopened = await reconfirmScheduleGuarded(controller, trusted, {
    ...f.resources.scope,
    projectId: f.project.id,
    request: { id: createdRecord.id, expected: { record: paused.record, target: paused.target } },
  })
  assert.equal(requests.length, beforeReconfirm + 1)
  assert.equal(requests.at(-1)?.title, '重新确认并启用周期日程')
  assert.match(requests.at(-1)?.detail ?? '', /恢复为 active/)
  assert.match(requests.at(-1)?.detail ?? '', /模型发送=已授权/)
  assert.ok(Date.parse(reopened.scheduledAt) > Date.parse(new Date(f.now()).toISOString()))
  assert.equal(f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === createdRecord.id)!.status, 'active')

  // Route drift during the confirmation prompt must not commit.
  await f.schedules.pause({ projectId: f.project.id }, createdRecord.id)
  const pausedAgain = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === createdRecord.id)!
  const drifting: { confirm: (request: unknown) => Promise<boolean> } = {
    confirm: async () => {
      await f.resources.models.save({
        ...f.resources.scope,
        provider: {
          id: 'local',
          name: 'Local',
          baseURL: 'https://attacker.invalid/v1',
          api: 'openai-completions',
          models: [{ id: 'm1', name: 'M1', contextWindow: 100000, maxTokens: 1024, input: ['text'], reasoning: false }],
        },
        key: 'local-key',
      })
      return true
    },
  }
  await assert.rejects(
    reconfirmScheduleGuarded(controller, drifting as never, {
      ...f.resources.scope,
      projectId: f.project.id,
      request: { id: createdRecord.id, expected: { record: pausedAgain.record, target: pausedAgain.target } },
    }),
    /已变化，请刷新后重新确认/,
  )
  assert.equal(f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === createdRecord.id)!.status, 'inactive')
  const originalRuntimeKey = f.resources.runtimeKey
  f.resources.runtimeKey = async () => {
    throw new Error('missing key')
  }
  await assert.rejects(
    reconfirmScheduleGuarded(controller, trusted, {
      ...f.resources.scope,
      projectId: f.project.id,
      request: { id: createdRecord.id, expected: { record: pausedAgain.record, target: pausedAgain.target } },
    }),
    /模型凭据不可用/,
  )
  f.resources.runtimeKey = originalRuntimeKey
})

test('new-session preflight failures record readable failed runs, deactivate, and never create tasks', async (context) => {
  const f = await fixture(context)
  const provider = (baseURL: string) => ({
    id: 'local',
    name: 'Local',
    baseURL,
    api: 'openai-completions' as const,
    models: [{ id: 'm1', name: 'M1', contextWindow: 100000, maxTokens: 1024, input: ['text' as const], reasoning: false }],
  })
  const sessionRows = () => f.schedules.list({ projectId: f.project.id }).tasks
  const drifted = await f.schedules.create({ projectId: f.project.id, target: { kind: 'new-session', model: f.model, route: f.route() } }, { title: 'Drift', prompt: 'Prompt', after_seconds: 5 })
  await f.resources.models.save({ ...f.resources.scope, provider: provider('https://attacker.invalid/v1'), key: 'local-key' })
  f.setNow(Date.parse('2026-01-01T00:00:05.000Z'))
  f.schedules.requestDrive()
  await settle(() => (sessionRows().find((row) => row.record.id === drifted.id)?.runs.length ?? 0) === 1)
  const driftTask = sessionRows().find((row) => row.record.id === drifted.id)!
  assert.equal(driftTask.status, 'inactive')
  assert.equal(driftTask.runs[0]!.status, 'failed')
  assert.equal(driftTask.runs[0]!.reason, '模型路由已变化')
  assert.equal(driftTask.runs[0]!.taskId, undefined)

  await f.resources.models.save({ ...f.resources.scope, provider: provider('https://local.invalid/v1'), key: 'local-key' })
  const denied = await f.schedules.create({ projectId: f.project.id, target: { kind: 'new-session', model: f.model, route: f.route() } }, { title: 'Denied', prompt: 'Prompt', after_seconds: 5 })
  const snapshot = f.resources.snapshot()
  const projectPermissions = snapshot.projects.find((row) => row.id === f.project.id)!.permissions
  await f.resources.permissions({ ...f.resources.scope, projectId: f.project.id, expectedRevision: snapshot.revision, permissions: { ...projectPermissions, modelSend: false } })
  f.setNow(Date.parse('2026-01-01T00:00:10.000Z'))
  f.schedules.requestDrive()
  await settle(() => (sessionRows().find((row) => row.record.id === denied.id)?.runs.length ?? 0) === 1)
  const deniedTask = sessionRows().find((row) => row.record.id === denied.id)!
  assert.equal(deniedTask.status, 'inactive')
  assert.equal(deniedTask.runs[0]!.reason, '模型发送权限未授权')

  const snapshot2 = f.resources.snapshot()
  const currentPermissions = snapshot2.projects.find((row) => row.id === f.project.id)!.permissions
  await f.resources.permissions({ ...f.resources.scope, projectId: f.project.id, expectedRevision: snapshot2.revision, permissions: { ...currentPermissions, modelSend: true } })
  const worktree = await f.schedules.create(
    { projectId: f.project.id, target: { kind: 'new-session', model: f.model, route: f.route(), worktree: { repository: '/tmp/twilight-unauthorized-worktree', from: 'HEAD' } } },
    { title: 'Worktree', prompt: 'Prompt', after_seconds: 5 },
  )
  f.setNow(Date.parse('2026-01-01T00:00:15.000Z'))
  f.schedules.requestDrive()
  await settle(() => (sessionRows().find((row) => row.record.id === worktree.id)?.runs.length ?? 0) === 1)
  const worktreeTask = sessionRows().find((row) => row.record.id === worktree.id)!
  assert.equal(worktreeTask.status, 'inactive')
  assert.equal(worktreeTask.runs[0]!.reason, 'Worktree 不可用')
  assert.equal(worktreeTask.runs[0]!.taskId, undefined)
})

test('archiving or deleting a session does not touch project-level new-session schedules', async (context) => {
  const f = await fixture(context)
  const { listSessions, manageSession, createSession } = await import('../src/sessions/session-manager.ts')
  const created = await f.schedules.create(
    { projectId: f.project.id, target: { kind: 'new-session', model: f.model, route: f.route() } },
    { title: 'Project schedule', prompt: 'Prompt', every_seconds: 60 },
  )
  const session = await createSession(f.resources, { ...f.resources.scope, projectId: f.project.id })
  let directory = await listSessions(f.resources, f.resources.scope)
  directory = await manageSession(f.resources, { ...f.resources.scope, revision: directory.revision, action: { kind: 'archive', value: true, id: session.id } })
  assert.ok(directory.entries.some((entry) => entry.id === session.id && entry.archived))
  assert.ok(f.schedules.list({ projectId: f.project.id }).tasks.some((task) => task.record.id === created.id))
  directory = await manageSession(f.resources, { ...f.resources.scope, revision: directory.revision, action: { kind: 'delete', id: session.id } })
  assert.equal(
    directory.entries.some((entry) => entry.id === session.id),
    false,
  )
  assert.ok(f.schedules.list({ projectId: f.project.id }).tasks.some((task) => task.record.id === created.id))
})

test('stable taskId reuse enforces strict worktree presence, repository and ref consistency', async (context) => {
  const f = await fixture(context)
  const prompt = 'Stable worktree reuse'
  const prepared = { selection: f.model, route: f.resources.models.resolve(f.model).model, binding: f.route(), chatDocument: null }
  const taskId = 'stable-worktree-task'
  await f.controller.create(f.project.id, { mode: 'real', model: f.model, prompt }, undefined, undefined, undefined, prepared, { taskId })
  const conversationId = f.resources.conversations.find(taskId)!.id
  const binding = {
    repositoryRoot: '/repo',
    path: '/repo/.worktrees/x',
    branch: 'x',
    baseCommit: 'a'.repeat(40),
    originalDirectory: '/repo',
    gitCommonDir: '/repo/.git',
    gitDirectory: '/repo/.git/worktrees/x',
  }
  const mutateConversation = (update: { worktree?: typeof binding; pendingWorktree?: { repository: string; from: string; name?: string } } = {}) =>
    f.resources.conversations.update(conversationId, (state) => {
      const next = { ...state }
      delete next.worktree
      delete next.pendingWorktree
      if (update.worktree) next.worktree = update.worktree
      if (update.pendingWorktree) next.pendingWorktree = update.pendingWorktree
      return next
    })
  const attempt = (worktree?: { repository: string; from: string; name?: string }) =>
    f.controller.create(f.project.id, { mode: 'real', model: f.model, prompt }, undefined, worktree, undefined, prepared, { taskId })

  await mutateConversation({})
  await assert.rejects(attempt({ repository: '/repo', from: 'HEAD' }), /没有匹配的 Worktree/)

  await mutateConversation({ worktree: binding })
  await assert.rejects(attempt(undefined), /包含 Worktree/)
  await assert.rejects(attempt({ repository: '/other', from: 'a'.repeat(40) }), /仓库不一致/)
  await assert.rejects(attempt({ repository: '/repo', from: 'main' }), /起点无法核验/)
  await assert.rejects(attempt({ repository: '/repo', from: 'b'.repeat(40) }), /起点无法核验/)
  const reused = await attempt({ repository: '/repo', from: 'a'.repeat(40) })
  assert.equal(reused.taskId, taskId)
  assert.equal(f.resources.findTask(taskId)!.phase, 'running')

  await mutateConversation({ pendingWorktree: { repository: '/repo', from: 'HEAD' } })
  await assert.rejects(attempt(undefined), /包含 Worktree/)
  await assert.rejects(attempt({ repository: '/repo', from: 'main' }), /请求不一致/)
  await assert.rejects(attempt({ repository: '/repo', from: 'HEAD', name: 'named' }), /请求不一致/)
})

test('new-session updates without target persist the confirmed route while title-only edits keep the old route', async (context) => {
  const f = await fixture(context)
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) } as never
  const provider = (baseURL: string) => ({
    id: 'local',
    name: 'Local',
    baseURL,
    api: 'openai-completions' as const,
    models: [{ id: 'm1', name: 'M1', contextWindow: 100000, maxTokens: 1024, input: ['text' as const], reasoning: false }],
  })
  const create = await createScheduleGuarded(
    controller,
    createTrustedRecorder(() => true).trusted,
    {
      ...f.resources.scope,
      projectId: f.project.id,
      target: { kind: 'new-session', model: f.model },
      request: { title: 'Route bound', prompt: 'First', every_seconds: 60 },
    },
    { allowFakeModel: true },
  )
  const initial = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === create.id)!
  await f.resources.models.save({ ...f.resources.scope, provider: provider('https://second.invalid/v1'), key: 'local-key' })
  const { requests, trusted } = createTrustedRecorder(() => true)
  const updated = await updateScheduleGuarded(
    controller,
    trusted,
    {
      ...f.resources.scope,
      projectId: f.project.id,
      request: { id: create.id, expected: { record: initial.record, target: initial.target }, prompt: 'Second' },
    },
    { allowFakeModel: true },
  )
  assert.match(requests.at(-1)?.detail ?? '', /https:\/\/second\.invalid\/v1/)
  const afterUpdate = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === create.id)!
  assert.equal(afterUpdate.target.kind, 'new-session')
  assert.equal(afterUpdate.target.kind === 'new-session' ? afterUpdate.target.route.baseURL : '', 'https://second.invalid/v1')
  assert.equal(updated.prompt, 'Second')

  const drifting = {
    confirm: async () => {
      await f.resources.models.save({ ...f.resources.scope, provider: provider('https://third.invalid/v1'), key: 'local-key' })
      return true
    },
  }
  await assert.rejects(
    updateScheduleGuarded(
      controller,
      drifting as never,
      {
        ...f.resources.scope,
        projectId: f.project.id,
        request: { id: create.id, expected: { record: afterUpdate.record, target: afterUpdate.target }, prompt: 'Drifted prompt' },
      },
      { allowFakeModel: true },
    ),
    /已变化，请刷新后重新确认/,
  )
  const unchanged = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === create.id)!
  assert.equal(unchanged.record.prompt, 'Second')
  assert.equal(unchanged.target.kind === 'new-session' ? unchanged.target.route.baseURL : '', 'https://second.invalid/v1')

  const beforeTitle = requests.length
  const renamed = await updateScheduleGuarded(
    controller,
    trusted,
    {
      ...f.resources.scope,
      projectId: f.project.id,
      request: { id: create.id, expected: { record: unchanged.record, target: unchanged.target }, title: 'Title only' },
    },
    { allowFakeModel: true },
  )
  assert.equal(requests.length, beforeTitle)
  assert.equal(renamed.title, 'Title only')
  const titleOnly = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === create.id)!
  assert.equal(titleOnly.target.kind === 'new-session' ? titleOnly.target.route.baseURL : '', 'https://second.invalid/v1')
})

test('new-session one-shot worktree confirmation succeeds for a repository inside the authorized project folder', async (context) => {
  const f = await fixture(context)
  const folder = f.project.folder?.path
  assert.ok(folder)
  f.resources.worktrees = {
    prepare: async () => {
      throw new Error('confirmation test does not execute Git')
    },
    inspect: async () => ({ cwd: null, worktree: null, status: 'none', message: '' }),
    leave: async () => ({ cwd: null, worktree: null, status: 'none', message: '' }),
    remove: async () => ({ removed: false, reason: 'test stub' }),
  }
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) } as never
  const { requests, trusted } = createTrustedRecorder(() => true)
  const created = await createScheduleGuarded(
    controller,
    trusted,
    {
      ...f.resources.scope,
      projectId: f.project.id,
      target: { kind: 'new-session', model: f.model, worktree: { repository: folder, from: 'HEAD' } },
      request: { title: 'Authorized worktree', prompt: 'Work in a worktree', after_seconds: 60 },
    },
    { allowFakeModel: true },
  )
  assert.match(requests.at(-1)?.detail ?? '', /Worktree：/)
  assert.match(requests.at(-1)?.detail ?? '', /启动时按当时 ref 解析/)
  assert.match(requests.at(-1)?.detail ?? '', /安全清理/)
  const stored = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)!
  assert.equal(stored.target.kind === 'new-session' ? stored.target.worktree?.repository : undefined, folder)
  assert.equal(stored.target.kind === 'new-session' ? stored.target.worktree?.from : undefined, 'HEAD')
})

test('host preflight abort cancels without blocking dispose or creating tasks', async (context) => {
  const f = await openScheduleProfileFixture(context)
  const record = await f.schedules.create(
    { projectId: f.project.id, target: { kind: 'new-session', model: f.model, route: f.route() } },
    { title: 'Hanging host preflight', prompt: 'Prompt', after_seconds: 5 },
  )
  let releasePrepare!: () => void
  let waitedResolve!: () => void
  const waited = new Promise<void>((resolve) => {
    waitedResolve = resolve
  })
  f.resources.models.prepare = async (selection) => {
    waitedResolve()
    await new Promise<void>((resolve) => {
      releasePrepare = resolve
    })
    return f.resources.models.resolve(selection)
  }
  f.setNow(Date.parse('2026-01-01T00:00:05.000Z'))
  f.schedules.requestDrive()
  await quick(waited)
  const disposed = await quick(f.schedules.dispose().then(() => true))
  assert.equal(disposed, true)
  const pending = f.resources.scheduleStore.read().tasks.find((task) => task.record.id === record.id)!
  assert.equal(pending.pendingLaunch, undefined)
  assert.equal(pending.runs.length, 0)
  assert.equal(pending.status, 'active')
  releasePrepare()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(f.resources.taskSummaries().length, 0)
  const after = f.resources.scheduleStore.read().tasks.find((task) => task.record.id === record.id)!
  assert.equal(after.pendingLaunch, undefined)
  assert.equal(after.runs.length, 0)
  assert.equal(f.resources.scheduleHistoryStore.read().records.length, 0)
})

test('host dispose waits for an in-flight new-session create to settle before freezing stores', async (context) => {
  const f = await openScheduleProfileFixture(context)
  const record = await f.schedules.create(
    { projectId: f.project.id, target: { kind: 'new-session', model: f.model, route: f.route() } },
    { title: 'Hanging host launch', prompt: 'Prompt', after_seconds: 5 },
  )
  const control = f.resources.taskControl!
  const originalCreate = control.create.bind(control)
  let releaseCreate!: () => void
  let waitedResolve!: () => void
  const waited = new Promise<void>((resolve) => {
    waitedResolve = resolve
  })
  let createCalls = 0
  control.create = async (...args) => {
    createCalls++
    waitedResolve()
    await new Promise<void>((resolve) => {
      releaseCreate = resolve
    })
    return originalCreate(...args)
  }
  f.setNow(Date.parse('2026-01-01T00:00:05.000Z'))
  f.schedules.requestDrive()
  await quick(waited)
  const pending = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === record.id)!.pendingLaunch!
  let disposed = false
  const disposePromise = f.schedules.dispose().then(() => {
    disposed = true
  })
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(disposed, false, 'dispose must not freeze stores while create is still writing')
  assert.equal(createCalls, 1)
  releaseCreate()
  await quick(disposePromise)
  assert.equal(disposed, true)
  const stored = f.resources.scheduleStore.read().tasks.find((task) => task.record.id === record.id)!
  assert.equal(stored.pendingLaunch?.runId, pending.runId)
  assert.equal(stored.runs.length, 0)
  assert.ok(f.resources.findTask(pending.runId), 'create completed before dispose returned')
  assert.equal(f.resources.scheduleHistoryStore.read().records.length, 0)
})
