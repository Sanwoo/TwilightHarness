import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { TaskState } from '@workspace/shared/tasks'
import type { TrustedConfirmationRequest } from '../src/kernel/policy/index.ts'
import { modelRouteState } from '../src/kernel/policy/index.ts'
import { createSchedules } from '../src/automation/schedules/schedule-host.ts'
import { executeScheduleTool } from '../src/automation/schedules/schedule-tools.ts'
import type { ProfileResources } from '../src/app/profile-resources.ts'
import { openInboxProfile } from './fixtures/inbox.ts'
import { createTestProject } from './fixtures/projects.ts'

const fixture = async (context: TestContext, options: { allowFakeModel?: boolean } = {}) => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-schedule-tools-'))
  const opened = await openInboxProfile(directory, { allowFakeModel: options.allowFakeModel ?? true })
  context.after(async () => {
    await opened.close()
    await rm(directory, { recursive: true, force: true })
  })
  const { resources, controller } = opened
  const { project } = await createTestProject(resources, directory, 'ScheduleTools')
  await resources.permissions({
    ...resources.scope,
    projectId: project.id,
    expectedRevision: resources.revision(),
    permissions: { fileAccess: true },
  })
  const model = { provider: 'local', model: 'm1' }
  const provider = (baseURL = 'https://local.invalid/v1') => ({
    id: 'local',
    name: 'Local',
    baseURL,
    api: 'openai-completions' as const,
    models: [{ id: 'm1', name: 'M1', contextWindow: 100000, maxTokens: 1024, input: ['text' as const], reasoning: false }],
  })
  await resources.models.save({ ...resources.scope, provider: provider(), key: 'local-key' })
  await resources.models.select(model)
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
  const schedules = createSchedules(resources, { clock, maintenance: { disabled: true } })
  resources.schedules = schedules
  context.after(async () => {
    await schedules.dispose()
  })
  const route = () => modelRouteState(resources.models.view().providers, resources.models.planSelection(model).route)
  const setProvider = async (baseURL: string): Promise<void> => {
    await resources.models.save({ ...resources.scope, provider: provider(baseURL), key: 'local-key' })
  }
  const prepared = () => ({ selection: model, route: resources.models.resolve(model).model, binding: route(), chatDocument: null })
  const created = await controller.create(project.id, { mode: 'real', model, prompt: 'Current session prompt' }, undefined, undefined, undefined, prepared())
  const task = resources.findTask(created.taskId)!
  const conversationId = resources.conversations.find(created.taskId)!.id
  const requests: TrustedConfirmationRequest[] = []
  let confirmation: ProfileResources['confirmation'] = {
    available: () => true,
    confirm: async () => true,
  }
  resources.confirmation = {
    available: () => confirmation?.available() ?? false,
    confirm: (request, options) => {
      requests.push(request)
      return confirmation?.confirm(request, options) ?? Promise.resolve(false)
    },
  }
  const setConfirmation = (value: ProfileResources['confirmation']): void => {
    confirmation = value
  }
  const toolContext = {
    resources,
    task,
    rootState: () => task,
    gate: async () => {},
    signal: new AbortController().signal,
  }
  const otherProject = async () => {
    const other = await createTestProject(resources, directory, 'OtherTools')
    await resources.permissions({ ...resources.scope, projectId: other.project.id, expectedRevision: resources.revision(), permissions: { fileAccess: true } })
    return other.project
  }
  return { resources, project, model, route, setProvider, task, conversationId, schedules, requests, toolContext, setConfirmation, setNow: (value: number) => (now = value), otherProject }
}

test('agent schedule_list returns all current-project schedules while cross-project and subagent writes are rejected', async (context) => {
  const f = await fixture(context)
  const own = await f.schedules.createSession({ projectId: f.project.id, sessionId: f.conversationId }, { title: 'Own session', prompt: 'Prompt', after_seconds: 3600 })
  const projectWide = await f.schedules.create(
    { projectId: f.project.id, target: { kind: 'new-session', model: f.model, route: f.route() } },
    { title: 'New session', prompt: 'Prompt', every_seconds: 3600 },
  )
  const other = await f.otherProject()
  const otherSchedule = await f.schedules.create(
    { projectId: other.id, target: { kind: 'new-session', model: f.model, route: f.route() } },
    { title: 'Other project', prompt: 'Prompt', after_seconds: 3600 },
  )
  const listed = await executeScheduleTool('schedule_list', {}, f.toolContext)
  assert.deepEqual((listed as { id: string }[]).map((row) => row.id).sort(), [own.id, projectWide.id].sort())
  const rows = listed as { id: string; status: string; target: { kind: string }; prompt?: string }[]
  assert.ok(rows.every((row) => row.status === 'active' && row.prompt === undefined))
  assert.deepEqual(rows.map((row) => row.target.kind).sort(), ['new-session', 'session'])
  assert.ok(!JSON.stringify(listed).includes('Prompt'), 'schedule_list summaries must not leak prompt content')

  await assert.rejects(executeScheduleTool('schedule_update', { id: otherSchedule.id, title: 'Hijack' }, f.toolContext), /日程不存在/)
  await assert.rejects(executeScheduleTool('schedule_delete', { id: otherSchedule.id }, f.toolContext), /日程不存在/)
  assert.ok(f.schedules.list({ projectId: other.id }).tasks.some((task) => task.record.id === otherSchedule.id))

  const subagent = {
    ...f.toolContext,
    childId: 'child-agent',
    rootState: () => ({ ...f.task, children: [{ id: 'child-agent', work: { depth: 1 } }] }) as unknown as TaskState,
  }
  await assert.rejects(executeScheduleTool('schedule_create', { title: 'Sub', prompt: 'Prompt', after_seconds: 60 }, subagent), /子 Agent/)
  await assert.rejects(executeScheduleTool('schedule_delete', { id: own.id }, subagent), /子 Agent/)
})

test('agent schedule tools require native confirmation and leave state untouched on unavailable, cancel or reject', async (context) => {
  const f = await fixture(context)
  const before = f.schedules.list({ projectId: f.project.id }).tasks.length
  f.setConfirmation(undefined)
  await assert.rejects(executeScheduleTool('schedule_create', { title: 'No confirm', prompt: 'Prompt', after_seconds: 60 }, f.toolContext), /确认/)
  assert.equal(f.schedules.list({ projectId: f.project.id }).tasks.length, before)
  f.setConfirmation({ available: () => false, confirm: async () => true })
  await assert.rejects(executeScheduleTool('schedule_create', { title: 'Unavailable', prompt: 'Prompt', after_seconds: 60 }, f.toolContext), /确认/)
  f.setConfirmation({ available: () => true, confirm: async () => false })
  await assert.rejects(executeScheduleTool('schedule_create', { title: 'Cancelled', prompt: 'Prompt', after_seconds: 60 }, f.toolContext), /取消/)
  assert.equal(f.schedules.list({ projectId: f.project.id }).tasks.length, before)
  assert.equal(f.requests.length, 1, 'unavailable confirmation never prompts')
})

test('agent schedule create/delete require confirmation, drift reject, and new-session uses default model and worktree', async (context) => {
  const f = await fixture(context)
  f.resources.worktrees = {
    prepare: async () => {
      throw new Error('tool confirmation tests do not execute Git')
    },
    inspect: async () => ({ cwd: null, worktree: null, status: 'none', message: '' }),
    leave: async () => ({ cwd: null, worktree: null, status: 'none', message: '' }),
    remove: async () => ({ removed: false, reason: 'test stub' }),
  }
  const created = await executeScheduleTool(
    'schedule_create',
    { title: 'Agent new session', prompt: 'Run later', every_seconds: 3600, target: { kind: 'new-session', worktree: { repository: f.project.folder!.path, from: 'HEAD' } } },
    f.toolContext,
  )
  const createdId = (created as { id: string }).id
  assert.equal(f.requests.at(-1)?.kind, 'schedule-automation')
  assert.match(f.requests.at(-1)?.title ?? '', /创建/)
  const detail = f.requests.at(-1)?.detail ?? ''
  assert.match(detail, /https:\/\/local\.invalid\/v1/)
  assert.match(detail, /Worktree/)
  assert.match(detail, /7 天后/)
  const stored = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === createdId)!
  assert.equal(stored.projectId, f.project.id)
  assert.equal(stored.target.kind, 'new-session')
  if (stored.target.kind === 'new-session') {
    assert.deepEqual(stored.target.model, f.model)
    assert.equal(stored.target.worktree?.repository, f.project.folder!.path)
    assert.equal(stored.target.worktree?.from, 'HEAD')
  }

  // Route drift during the confirmation dialog rejects creation.
  const beforeCount = f.schedules.list({ projectId: f.project.id }).tasks.length
  f.setConfirmation({
    available: () => true,
    confirm: async (request) => {
      f.requests.push(request)
      await f.resources.models.save({
        ...f.resources.scope,
        provider: {
          id: 'local',
          name: 'Local',
          baseURL: 'https://attacker.invalid/v1',
          api: 'openai-completions' as const,
          models: [{ id: 'm1', name: 'M1', contextWindow: 100000, maxTokens: 1024, input: ['text' as const], reasoning: false }],
        },
        key: 'local-key',
      })
      return true
    },
  })
  await assert.rejects(executeScheduleTool('schedule_create', { title: 'Drift', prompt: 'Prompt', every_seconds: 3600, target: { kind: 'new-session' } }, f.toolContext), /已变化/)
  assert.equal(f.schedules.list({ projectId: f.project.id }).tasks.length, beforeCount)
  f.setConfirmation({ available: () => true, confirm: async (request) => (f.requests.push(request), true) })
  await f.resources.models.save({
    ...f.resources.scope,
    provider: {
      id: 'local',
      name: 'Local',
      baseURL: 'https://local.invalid/v1',
      api: 'openai-completions',
      models: [{ id: 'm1', name: 'M1', contextWindow: 100000, maxTokens: 1024, input: ['text'], reasoning: false }],
    },
    key: 'local-key',
  })

  const deleted = await executeScheduleTool('schedule_delete', { id: createdId }, f.toolContext)
  assert.deepEqual(deleted, { id: createdId, deleted: true })
  assert.match(f.requests.at(-1)?.title ?? '', /删除日程/)
  assert.equal(
    f.schedules.list({ projectId: f.project.id }).tasks.some((task) => task.record.id === createdId),
    false,
  )
})

test('agent schedule update supports session and new-session tasks with confirmation, drift rejection and preserved execution policy', async (context) => {
  const f = await fixture(context)
  const session = await f.schedules.createSession({ projectId: f.project.id, sessionId: f.conversationId }, { title: 'Own', prompt: 'Prompt', after_seconds: 3600 })
  const updatedSession = await executeScheduleTool('schedule_update', { id: session.id, prompt: 'Updated session prompt' }, f.toolContext)
  assert.equal((updatedSession as { prompt: string }).prompt, 'Updated session prompt')
  assert.equal(f.requests.at(-1)?.kind, 'schedule-automation')
  assert.match(f.requests.at(-1)?.detail ?? '', /Updated session prompt/)

  const newSession = await f.schedules.create(
    {
      projectId: f.project.id,
      target: { kind: 'new-session', model: f.model, route: f.route(), executionPolicy: { permissionPreset: 'read-only', approvalPolicy: 'never' } },
    },
    { title: 'Project', prompt: 'Original', after_seconds: 3600 },
  )
  const renamed = await executeScheduleTool('schedule_update', { id: newSession.id, title: 'Renamed', target: { kind: 'new-session' } }, f.toolContext)
  assert.equal((renamed as { title: string }).title, 'Renamed')
  const stored = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === newSession.id)!
  assert.equal(stored.target.kind, 'new-session')
  if (stored.target.kind === 'new-session') assert.equal(stored.target.executionPolicy?.permissionPreset, 'read-only')

  // Schedule drift during update confirmation rejects the stale write.
  const stale = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === session.id)!
  f.setConfirmation({
    available: () => true,
    confirm: async (request) => {
      f.requests.push(request)
      await f.schedules.update({ projectId: f.project.id }, { id: session.id, expected: { record: stale.record, target: stale.target }, title: 'Changed during prompt' })
      return true
    },
  })
  await assert.rejects(executeScheduleTool('schedule_update', { id: session.id, prompt: 'Stale' }, f.toolContext), /已变化/)
  assert.equal(f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === session.id)!.record.prompt, 'Updated session prompt')
  f.setConfirmation({ available: () => true, confirm: async (request) => (f.requests.push(request), true) })
  await assert.rejects(executeScheduleTool('schedule_update', { id: session.id, target: { kind: 'new-session' } }, f.toolContext), /不能更改投递目标/)
})

test('agent title-only new-session update keeps the persisted route while confirmation matches, fake/pending and group target changes are rejected', async (context) => {
  const f = await fixture(context, { allowFakeModel: false })
  const created = await f.schedules.create(
    { projectId: f.project.id, target: { kind: 'new-session', model: f.model, route: f.route() } },
    { title: 'Route bound', prompt: 'Original prompt', every_seconds: 3600 },
  )
  await f.setProvider('https://second.invalid/v1')
  const beforeRequests = f.requests.length
  const renamed = await executeScheduleTool('schedule_update', { id: created.id, title: 'Title only' }, f.toolContext)
  assert.equal((renamed as { title: string }).title, 'Title only')
  assert.equal(f.requests.length, beforeRequests + 1)
  assert.match(f.requests.at(-1)?.detail ?? '', /https:\/\/local\.invalid\/v1/)
  assert.doesNotMatch(f.requests.at(-1)?.detail ?? '', /second\.invalid/)
  const storedRenamed = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)!
  assert.equal(storedRenamed.target.kind === 'new-session' ? storedRenamed.target.route.baseURL : undefined, 'https://local.invalid/v1')

  const prompted = await executeScheduleTool('schedule_update', { id: created.id, prompt: 'Updated prompt' }, f.toolContext)
  assert.equal((prompted as { prompt: string }).prompt, 'Updated prompt')
  assert.match(f.requests.at(-1)?.detail ?? '', /https:\/\/second\.invalid\/v1/)
  const storedPrompted = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)!
  assert.equal(storedPrompted.target.kind === 'new-session' ? storedPrompted.target.route.baseURL : undefined, 'https://second.invalid/v1')

  const fakeTask = { ...f.task, agent: { ...f.task.agent!, mode: 'fake' as const } }
  const fakeContext = { ...f.toolContext, task: fakeTask, rootState: () => fakeTask }
  const beforeFake = f.requests.length
  await assert.rejects(executeScheduleTool('schedule_update', { id: created.id, title: 'Fake' }, fakeContext), /演示会话/)
  await assert.rejects(executeScheduleTool('schedule_delete', { id: created.id }, fakeContext), /演示会话/)
  assert.equal(f.requests.length, beforeFake)

  const pending = await f.schedules.create({ projectId: f.project.id, target: { kind: 'new-session', model: f.model, route: f.route() } }, { title: 'Pending', prompt: 'Prompt', every_seconds: 3600 })
  f.schedules.suspend()
  await f.resources.scheduleStore.commit(
    f.resources.scheduleStore.revision(),
    () => {},
    (state) => ({
      ...state,
      revision: state.revision + 1,
      tasks: state.tasks.map((task) =>
        task.record.id === pending.id
          ? { ...task, pendingLaunch: { runId: 'pending-run', source: 'timer' as const, occurrenceAt: '2026-01-01T00:00:00.000Z', startedAt: '2026-01-01T00:00:01.000Z' } }
          : task,
      ),
    }),
  )
  await assert.rejects(executeScheduleTool('schedule_update', { id: pending.id, title: 'Blocked' }, f.toolContext), /启动中/)
  await assert.rejects(executeScheduleTool('schedule_delete', { id: pending.id }, f.toolContext), /启动中/)
  assert.equal(
    f.schedules.list({ projectId: f.project.id }).tasks.some((task) => task.record.id === pending.id),
    true,
  )
  await f.resources.scheduleStore.commit(
    f.resources.scheduleStore.revision(),
    () => {},
    (state) => ({
      ...state,
      revision: state.revision + 1,
      tasks: state.tasks.map((task) => {
        if (task.record.id !== pending.id) return task
        const { pendingLaunch: _pending, ...rest } = task
        return rest
      }),
    }),
  )

  const groupTask = await f.schedules.create(
    { projectId: f.project.id, target: { kind: 'new-session', model: f.model, route: f.route() } },
    { title: 'Group copy', prompt: 'Prompt', every_seconds: 3600 },
  )
  await f.resources.scheduleStore.commit(
    f.resources.scheduleStore.revision(),
    () => {},
    (state) => ({
      ...state,
      revision: state.revision + 1,
      tasks: state.tasks.map((task) => (task.record.id === groupTask.id ? { ...task, groupId: 'group-1' } : task)),
    }),
  )
  await assert.rejects(executeScheduleTool('schedule_update', { id: groupTask.id, target: { kind: 'new-session', model: { provider: 'local', model: 'm2' } } }, f.toolContext), /多项目日程/)
  await assert.rejects(executeScheduleTool('schedule_update', { id: groupTask.id, title: 'Group title edit' }, f.toolContext), /多项目日程/)
  await assert.rejects(executeScheduleTool('schedule_delete', { id: groupTask.id }, f.toolContext), /多项目日程/)
  assert.equal(f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === groupTask.id)!.target.kind === 'new-session', true)
})

test('agent schedule tools hide and reject command-target schedules and raw command target wishes', async (context) => {
  const f = await fixture(context)
  const commandSchedule = await f.schedules.create(
    { projectId: f.project.id, target: { kind: 'command', timeoutSeconds: 30, permissionPreset: 'read-only' } },
    { title: 'Fixed command', prompt: 'echo secret-command', after_seconds: 3600 },
  )
  const scriptSchedule = await f.schedules.create(
    { projectId: f.project.id, target: { kind: 'script', timeoutSeconds: 30, permissionPreset: 'read-only' } },
    { title: 'Fixed script', prompt: 'console.log("secret-script")', after_seconds: 3600 },
  )
  f.schedules.suspend()
  const listed = (await executeScheduleTool('schedule_list', {}, f.toolContext)) as { id: string; prompt?: string }[]
  assert.equal(
    listed.some((row) => row.id === commandSchedule.id),
    false,
    'command schedules and their command text must remain hidden from Agent tools',
  )
  assert.equal(
    listed.some((row) => row.id === scriptSchedule.id),
    false,
    'script schedules and their script text must remain hidden from Agent tools',
  )
  assert.ok(listed.every((row) => row.prompt === undefined))
  assert.ok(!JSON.stringify(listed).includes('secret-command'))
  assert.ok(!JSON.stringify(listed).includes('secret-script'))
  await assert.rejects(executeScheduleTool('schedule_pause', { id: commandSchedule.id }, f.toolContext), /固定命令/)
  await assert.rejects(executeScheduleTool('schedule_resume', { id: scriptSchedule.id }, f.toolContext), /固定脚本/)
  await assert.rejects(executeScheduleTool('schedule_run', { id: commandSchedule.id }, f.toolContext), /固定命令/)
  await assert.rejects(executeScheduleTool('schedule_run', { id: scriptSchedule.id }, f.toolContext), /固定脚本/)
  const before = f.requests.length
  await assert.rejects(
    executeScheduleTool(
      'schedule_create',
      { title: 'Command via tool', prompt: 'echo no', after_seconds: 60, target: { kind: 'command', timeoutSeconds: 30, permissionPreset: 'read-only' } },
      f.toolContext,
    ),
    /固定命令/,
  )
  await assert.rejects(executeScheduleTool('schedule_update', { id: commandSchedule.id, title: 'Hijack command' }, f.toolContext), /固定命令/)
  await assert.rejects(executeScheduleTool('schedule_update', { id: commandSchedule.id, target: { kind: 'command', timeoutSeconds: 10, permissionPreset: 'read-only' } }, f.toolContext), /固定命令/)
  await assert.rejects(executeScheduleTool('schedule_delete', { id: commandSchedule.id }, f.toolContext), /固定命令/)
  await assert.rejects(executeScheduleTool('schedule_update', { id: commandSchedule.id, policy: { jitterSeconds: 5 } }, f.toolContext), /固定命令|Validation|Unexpected|invalid/i)
  await assert.rejects(
    executeScheduleTool(
      'schedule_create',
      { title: 'Script via tool', prompt: 'console.log(1)', after_seconds: 60, target: { kind: 'script', timeoutSeconds: 30, permissionPreset: 'read-only' } },
      f.toolContext,
    ),
    /固定脚本/,
  )
  await assert.rejects(executeScheduleTool('schedule_update', { id: scriptSchedule.id, title: 'Hijack script' }, f.toolContext), /固定脚本/)
  await assert.rejects(executeScheduleTool('schedule_update', { id: scriptSchedule.id, target: { kind: 'script', timeoutSeconds: 10, permissionPreset: 'read-only' } }, f.toolContext), /固定脚本/)
  await assert.rejects(executeScheduleTool('schedule_delete', { id: scriptSchedule.id }, f.toolContext), /固定脚本/)
  await assert.rejects(executeScheduleTool('schedule_update', { id: scriptSchedule.id, policy: { jitterSeconds: 5 } }, f.toolContext), /固定脚本|Validation|Unexpected|invalid/i)
  assert.equal(f.requests.length, before, 'rejected command/script tools never show confirmation')
  assert.ok(f.schedules.list({ projectId: f.project.id }).tasks.some((task) => task.record.id === commandSchedule.id))
  assert.ok(f.schedules.list({ projectId: f.project.id }).tasks.some((task) => task.record.id === scriptSchedule.id))
})

test('agent schedule confirmations include policy and reject policy drift for update and delete', async (context) => {
  const f = await fixture(context)
  const created = await f.schedules.create(
    { projectId: f.project.id, target: { kind: 'new-session', model: f.model, route: f.route() } },
    { title: 'Policy tool', prompt: 'Prompt', every_seconds: 3600, policy: { jitterSeconds: 5 } },
  )
  await executeScheduleTool('schedule_update', { id: created.id, prompt: 'Updated policy tool' }, f.toolContext)
  const updateDetail = f.requests.at(-1)?.detail ?? ''
  assert.match(updateDetail, /策略：\{"jitterSeconds":5\}/)
  assert.match(updateDetail, /"jitterSeconds":5/)

  f.setConfirmation({
    available: () => true,
    confirm: async () => {
      const current = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)!
      await f.schedules.update({ projectId: f.project.id }, { id: created.id, expected: { record: current.record, target: current.target }, policy: { jitterSeconds: 9 } })
      return true
    },
  })
  await assert.rejects(executeScheduleTool('schedule_update', { id: created.id, prompt: 'Policy drift prompt' }, f.toolContext), /已变化/)
  assert.equal(f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)!.record.prompt, 'Updated policy tool')
  assert.equal(f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)!.policy?.jitterSeconds, 9)

  f.setConfirmation({
    available: () => true,
    confirm: async () => {
      const current = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)!
      await f.schedules.update({ projectId: f.project.id }, { id: created.id, expected: { record: current.record, target: current.target }, policy: { jitterSeconds: 11 } })
      return true
    },
  })
  await assert.rejects(executeScheduleTool('schedule_delete', { id: created.id }, f.toolContext), /已变化/)
  assert.match(f.requests.at(-1)?.detail ?? '', /策略：\{"jitterSeconds":9\}/)
  assert.equal(f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)!.policy?.jitterSeconds, 11)
  assert.ok(f.schedules.list({ projectId: f.project.id }).tasks.some((task) => task.record.id === created.id))
})

test('agent schedule_pause/resume/run require confirmation, keep target bindings and reject invalid lifecycle states', async (context) => {
  const f = await fixture(context)
  const recurring = await f.schedules.createSession(
    { projectId: f.project.id, sessionId: f.conversationId },
    { title: 'Recurring tool target', prompt: 'Prompt', every_seconds: 3600, policy: { maxRuns: 5 } },
  )
  const activeBefore = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === recurring.id)!
  const beforeRequests = f.requests.length
  const paused = await executeScheduleTool('schedule_pause', { id: recurring.id }, f.toolContext)
  assert.equal((paused as { id: string }).id, recurring.id)
  assert.equal(f.requests.length, beforeRequests + 1)
  assert.equal(f.requests.at(-1)?.title, '暂停周期日程')
  assert.match(f.requests.at(-1)?.detail ?? '', /Prompt/)
  assert.equal(f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === recurring.id)!.status, 'inactive')
  await assert.rejects(executeScheduleTool('schedule_pause', { id: recurring.id }, f.toolContext), /已暂停或已结束/)

  const resumed = await executeScheduleTool('schedule_resume', { id: recurring.id }, f.toolContext)
  assert.equal((resumed as { id: string }).id, recurring.id)
  assert.equal(f.requests.at(-1)?.title, '重新确认并启用会话日程')
  const activeAfter = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === recurring.id)!
  assert.equal(activeAfter.status, 'active')
  assert.ok(Date.parse(activeAfter.record.scheduledAt) >= Date.parse(activeBefore.record.scheduledAt))
  await assert.rejects(executeScheduleTool('schedule_resume', { id: recurring.id }, f.toolContext), /已处于启用状态/)

  const run = await executeScheduleTool('schedule_run', { id: recurring.id }, f.toolContext)
  assert.equal((run as { source: string }).source, 'manual')
  assert.equal(f.requests.at(-1)?.title, '立即运行日程')
  assert.match(f.requests.at(-1)?.detail ?? '', /周期日程仅额外运行一次/)

  const once = await f.schedules.createSession({ projectId: f.project.id, sessionId: f.conversationId }, { title: 'One shot', prompt: 'Prompt', after_seconds: 3600 })
  const requestCount = f.requests.length
  await assert.rejects(executeScheduleTool('schedule_pause', { id: once.id }, f.toolContext), /仅周期性日程可以暂停/)
  await assert.rejects(executeScheduleTool('schedule_resume', { id: once.id }, f.toolContext), /仅周期性日程可以恢复/)
  assert.equal(f.requests.length, requestCount, 'invalid lifecycle operations do not show confirmations')

  const newSession = await f.schedules.create(
    { projectId: f.project.id, target: { kind: 'new-session', model: f.model, route: f.route() } },
    { title: 'New session pause', prompt: 'Prompt', every_seconds: 3600 },
  )
  await executeScheduleTool('schedule_pause', { id: newSession.id }, f.toolContext)
  assert.match(f.requests.at(-1)?.detail ?? '', /新建会话|新建独立会话/)
  await executeScheduleTool('schedule_resume', { id: newSession.id }, f.toolContext)
  assert.equal(f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === newSession.id)!.status, 'active')
})

test('agent schedule tools reject missing or non-real current session mode and resume requires usable model credentials', async (context) => {
  const f = await fixture(context)
  const active = await f.schedules.createSession({ projectId: f.project.id, sessionId: f.conversationId }, { title: 'Mode checked active', prompt: 'Prompt', every_seconds: 3600 })
  const pausedNew = await f.schedules.create(
    { projectId: f.project.id, target: { kind: 'new-session', model: f.model, route: f.route() } },
    { title: 'Mode checked paused', prompt: 'Prompt', every_seconds: 3600 },
  )
  await f.schedules.pause({ projectId: f.project.id }, pausedNew.id)
  const missingModeTask = { ...f.task, agent: { ...f.task.agent!, mode: undefined as unknown as 'real' } }
  const missingContext = { ...f.toolContext, task: missingModeTask, rootState: () => missingModeTask }
  const beforeRequests = f.requests.length
  const beforeCount = f.schedules.list({ projectId: f.project.id }).tasks.length
  await assert.rejects(executeScheduleTool('schedule_create', { title: 'Missing mode', prompt: 'Prompt', after_seconds: 60 }, missingContext), /真实模型会话/)
  await assert.rejects(executeScheduleTool('schedule_update', { id: active.id, title: 'Missing mode update' }, missingContext), /真实模型会话/)
  await assert.rejects(executeScheduleTool('schedule_resume', { id: pausedNew.id }, missingContext), /真实模型会话/)
  assert.equal(f.requests.length, beforeRequests)
  assert.equal(f.schedules.list({ projectId: f.project.id }).tasks.length, beforeCount)
  assert.equal(f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === pausedNew.id)!.status, 'inactive')

  const originalRuntimeKey = f.resources.runtimeKey
  f.resources.runtimeKey = async (): Promise<string> => {
    throw new Error('model key unavailable')
  }
  try {
    await assert.rejects(executeScheduleTool('schedule_resume', { id: pausedNew.id }, f.toolContext), /模型凭据不可用/)
    assert.equal(f.requests.length, beforeRequests, 'credential failure happens before showing confirmation')
    assert.equal(f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === pausedNew.id)!.status, 'inactive')
  } finally {
    f.resources.runtimeKey = originalRuntimeKey
  }
})

test('agent schedule tools allow fake sessions only when the profile execution policy opts in', async (context) => {
  const harness = await fixture(context)
  const created = await harness.schedules.create(
    { projectId: harness.project.id, target: { kind: 'new-session', model: harness.model, route: harness.route() } },
    { title: 'Harness fake', prompt: 'Prompt', every_seconds: 3600 },
  )
  const fakeTask = { ...harness.task, agent: { ...harness.task.agent!, mode: 'fake' as const } }
  const fakeContext = { ...harness.toolContext, task: fakeTask, rootState: () => fakeTask }
  const updated = await executeScheduleTool('schedule_update', { id: created.id, title: 'Harness fake updated' }, fakeContext)
  assert.equal((updated as { title: string }).title, 'Harness fake updated')
  await executeScheduleTool('schedule_delete', { id: created.id }, fakeContext)
  assert.equal(
    harness.schedules.list({ projectId: harness.project.id }).tasks.some((task) => task.record.id === created.id),
    false,
  )

  const strict = await fixture(context, { allowFakeModel: false })
  const strictCreated = await strict.schedules.create(
    { projectId: strict.project.id, target: { kind: 'new-session', model: strict.model, route: strict.route() } },
    { title: 'Strict fake', prompt: 'Prompt', every_seconds: 3600 },
  )
  const strictFakeTask = { ...strict.task, agent: { ...strict.task.agent!, mode: 'fake' as const } }
  const strictFakeContext = { ...strict.toolContext, task: strictFakeTask, rootState: () => strictFakeTask }
  const beforeRequests = strict.requests.length
  await assert.rejects(executeScheduleTool('schedule_update', { id: strictCreated.id, title: 'Blocked' }, strictFakeContext), /演示会话/)
  await assert.rejects(executeScheduleTool('schedule_delete', { id: strictCreated.id }, strictFakeContext), /演示会话/)
  assert.equal(strict.requests.length, beforeRequests)
  assert.equal(
    strict.schedules.list({ projectId: strict.project.id }).tasks.some((task) => task.record.id === strictCreated.id),
    true,
  )
})

test('agent schedule_update accepts rrule, policy and new-session executionPolicy through confirmation', async (context) => {
  const f = await fixture(context)
  const created = await f.schedules.create(
    { projectId: f.project.id, target: { kind: 'new-session', model: f.model, route: f.route() } },
    { title: 'Tool advanced settings', prompt: 'Prompt', every_seconds: 3600 },
  )
  const updated = await executeScheduleTool(
    'schedule_update',
    {
      id: created.id,
      rrule: { expression: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0', time_zone: 'UTC', start_at: '2026-01-01T00:00:00Z' },
      policy: { maxRuns: 3 },
      target: { kind: 'new-session', executionPolicy: { permissionPreset: 'workspace-write', approvalPolicy: 'never' } },
    },
    f.toolContext,
  )
  assert.equal((updated as { kind: string }).kind, 'rrule')
  assert.match(f.requests.at(-1)?.detail ?? '', /RRULE FREQ=DAILY;BYHOUR=9;BYMINUTE=0（UTC）/)
  assert.match(f.requests.at(-1)?.detail ?? '', /"maxRuns":3/)
  assert.match(f.requests.at(-1)?.detail ?? '', /workspace-write/)
  const stored = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)!
  assert.equal(stored.record.kind, 'rrule')
  assert.equal(stored.policy?.maxRuns, 3)
  assert.equal(stored.target.kind === 'new-session' ? stored.target.executionPolicy?.permissionPreset : undefined, 'workspace-write')
})
