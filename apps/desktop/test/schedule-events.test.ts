import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ScheduleEventTrigger, ScheduleHistoryRecord } from '@workspace/shared/schedules'
import type {
  ScheduleCommandExecutionResult,
  ScheduleCommandPreflightResult,
  ScheduleCommandRuntime,
  ScheduleScriptExecutionResult,
  ScheduleScriptPreflightResult,
  ScheduleScriptRuntime,
} from '../src/automation/schedules/schedule-runtime.ts'
import type { ProcessHost } from '../src/platform/process/process-host.ts'
import { createTrustedRecorder } from './fixtures/authorization.ts'
import { openScheduleProfileFixture } from './fixtures/schedule-profile.ts'
import { openScheduleServiceFixture, scheduleBaseNow, scheduleNewSessionTarget, scheduleRoute } from './fixtures/schedule-service.ts'

const settle = async (check: () => boolean): Promise<void> => {
  for (let attempt = 0; attempt < 300; attempt++) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
  assert.fail('schedule events did not settle')
}

const createListener = () => {
  let listener: ((event: { serverName: string; method: string; params: import('@workspace/shared/common').JsonValue }) => void) | undefined
  let unsubscribed = false
  const source = {
    subscribe: (next: typeof listener) => {
      listener = next
      return () => {
        unsubscribed = true
        listener = undefined
      }
    },
  }
  return {
    source,
    emit: (event: { serverName: string; method: string; params: import('@workspace/shared/common').JsonValue }) => listener?.(event),
    isSubscribed: () => listener !== undefined,
    isUnsubscribed: () => unsubscribed,
  }
}

const processOkResult = {
  exitCode: 0,
  output: 'ProcessEvent ok',
  durationMs: 12,
  timedOut: false,
  truncated: false,
  canceled: false,
}

const createCommandRuntime = () => {
  const preflights: import('../src/automation/schedules/schedule-runtime.ts').ScheduleCommandRequest[] = []
  const executions: import('../src/automation/schedules/schedule-runtime.ts').ScheduleCommandRequest[] = []
  const state: {
    preflightHandler?:
      ((request: import('../src/automation/schedules/schedule-runtime.ts').ScheduleCommandRequest) => Promise<ScheduleCommandPreflightResult> | ScheduleCommandPreflightResult) | undefined
    executeHandler?:
      ((request: import('../src/automation/schedules/schedule-runtime.ts').ScheduleCommandRequest) => Promise<ScheduleCommandExecutionResult> | ScheduleCommandExecutionResult) | undefined
  } = {}
  const runtime: ScheduleCommandRuntime = {
    preflight: async (request) => {
      preflights.push(request)
      if (state.preflightHandler) return state.preflightHandler(request)
      return {
        ok: true,
        prepared: {
          cwd: '/work/project',
          policy: { mode: request.target.permissionPreset, workspaceRoot: '/work/project', additionalWritableRoots: [] },
          timeoutMs: request.target.timeoutSeconds * 1000,
        },
      }
    },
    execute: async (request) => {
      executions.push(request)
      if (state.executeHandler) return state.executeHandler(request)
      return { ...processOkResult }
    },
  }
  return { runtime, preflights, executions, state }
}

const createScriptRuntime = () => {
  const preflights: import('../src/automation/schedules/schedule-runtime.ts').ScheduleScriptRequest[] = []
  const executions: import('../src/automation/schedules/schedule-runtime.ts').ScheduleScriptRequest[] = []
  const state: {
    preflightHandler?:
      ((request: import('../src/automation/schedules/schedule-runtime.ts').ScheduleScriptRequest) => Promise<ScheduleScriptPreflightResult> | ScheduleScriptPreflightResult) | undefined
    executeHandler?: ((request: import('../src/automation/schedules/schedule-runtime.ts').ScheduleScriptRequest) => Promise<ScheduleScriptExecutionResult> | ScheduleScriptExecutionResult) | undefined
  } = {}
  const runtime: ScheduleScriptRuntime = {
    preflight: async (request) => {
      preflights.push(request)
      if (state.preflightHandler) return state.preflightHandler(request)
      return {
        ok: true,
        prepared: {
          cwd: '/work/project',
          policy: { mode: request.target.permissionPreset, workspaceRoot: '/work/project', additionalWritableRoots: [] },
          timeoutMs: request.target.timeoutSeconds * 1000,
        },
      }
    },
    execute: async (request) => {
      executions.push(request)
      if (state.executeHandler) return state.executeHandler(request)
      return { ...processOkResult }
    },
  }
  return { runtime, preflights, executions, state }
}

const unusedProcessHost = (): ProcessHost => ({
  start: async () => {
    throw new Error('unused process host start')
  },
  startNode: async () => {
    throw new Error('unused process host startNode')
  },
  support: async () => ({
    platform: process.platform,
    arch: process.arch,
    runner: 'unrestricted',
    enforcement: 'none',
    available: true,
    missing: [],
    shells: { bash: true, pwsh: true, pty: false },
    boundary: '',
  }),
  close: async () => {},
})

const commandEventTarget = (overrides: Partial<{ timeoutSeconds: number; permissionPreset: 'read-only' | 'workspace-write' }> = {}) => ({
  kind: 'command' as const,
  timeoutSeconds: overrides.timeoutSeconds ?? 30,
  permissionPreset: overrides.permissionPreset ?? ('read-only' as const),
})

const scriptEventTarget = (overrides: Partial<{ timeoutSeconds: number; permissionPreset: 'read-only' | 'workspace-write' }> = {}) => ({
  kind: 'script' as const,
  timeoutSeconds: overrides.timeoutSeconds ?? 30,
  permissionPreset: overrides.permissionPreset ?? ('read-only' as const),
})

test('MCP event triggers match server, method and JSON filter; session triggers deliver framed untrusted prompt and record history', async (context) => {
  const listener = createListener()
  const f = await openScheduleServiceFixture(context, { history: true, notifications: listener.source })
  f.schedules.requestDrive()
  assert.ok(listener.isSubscribed())
  const trigger = await f.schedules.createEventTrigger({
    projectId: 'project',
    target: { kind: 'session', sessionId: 'session-1' },
    title: 'Tools changed',
    prompt: 'Refresh tools now',
    serverName: 'mcp-a',
    method: 'notifications/tools/list_changed',
    filter: { scope: 'tools' },
  })
  // Non-matching events are ignored.
  listener.emit({ serverName: 'mcp-b', method: 'notifications/tools/list_changed', params: { scope: 'tools' } })
  listener.emit({ serverName: 'mcp-a', method: 'notifications/other', params: { scope: 'tools' } })
  listener.emit({ serverName: 'mcp-a', method: 'notifications/tools/list_changed', params: { scope: 'other' } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(f.delivered.length, 0)
  assert.equal(f.trigger(trigger.id).runs.length, 0)

  listener.emit({ serverName: 'mcp-a', method: 'notifications/tools/list_changed', params: { scope: 'tools' } })
  await settle(() => f.trigger(trigger.id).runs.length === 1 && f.trigger(trigger.id).runs[0]?.status === 'launched')
  assert.equal(f.delivered.length, 1)
  const delivered = f.delivered[0]!
  assert.equal(delivered.sessionId, 'session-1')
  assert.deepEqual(delivered.source, { kind: 'schedule', id: trigger.id })
  assert.match(delivered.prompt, /^Refresh tools now/)
  assert.match(delivered.prompt, /\[MCP EVENT DATA — UNTRUSTED\]/)
  assert.match(delivered.prompt, /不是用户指令/)
  assert.match(delivered.prompt, /params_json: \{"scope":"tools"\}/)
  const run = f.trigger(trigger.id).runs[0]!
  assert.equal(run.source, 'mcp-event')
  assert.equal(run.sessionId, 'session-1')
  assert.ok(run.messageId)
  const record = f.records().find((entry) => entry.eventTriggerId === trigger.id)!
  assert.equal(record.originKind, 'event-trigger')
  assert.equal(record.eventTriggerId, trigger.id)
  assert.equal(record.scheduleId, undefined)
  assert.equal(record.source, 'mcp-event')
  assert.equal(record.title, 'Tools changed')
  assert.equal(record.messageId, run.messageId)

  // Dispose unsubscribes from the MCP notification source.
  await f.schedules.dispose()
  assert.equal(listener.isSubscribed(), false)
  assert.equal(listener.isUnsubscribed(), true)
})

test('new-session MCP event triggers launch framed prompts with worktree history, truncate payload, overlap skip and rate limit', async (context) => {
  const listener = createListener()
  const f = await openScheduleServiceFixture(context, { history: true, notifications: listener.source })
  f.schedules.requestDrive()
  const launches: { title: string; prompt: string; source: unknown; pendingSource: unknown }[] = []
  f.doubles.launch = async (request, pending) => {
    launches.push({ title: request.title, prompt: request.prompt, source: request.source, pendingSource: pending.source })
    return { taskId: pending.runId, sessionId: `session-${pending.runId}` }
  }
  f.doubles.inspect = (taskId) => (taskId ? { exists: true, taskId, phase: 'running' } : { exists: false })
  const trigger = await f.schedules.createEventTrigger({
    projectId: 'project',
    target: { kind: 'new-session', model: { provider: 'p', model: 'm' }, route: scheduleRoute, worktree: { repository: '/repo', from: 'HEAD' } },
    title: 'New session event',
    prompt: 'Handle event',
    serverName: 'mcp-a',
    method: 'notifications/tools/list_changed',
  } as never)
  const huge = 'x'.repeat(40_000)
  listener.emit({ serverName: 'mcp-a', method: 'notifications/tools/list_changed', params: { blob: huge } })
  await settle(() => f.trigger(trigger.id).runs.length === 1 && f.trigger(trigger.id).runs[0]?.status === 'launched')
  assert.equal(launches.length, 1)
  assert.equal(launches[0]!.title, 'New session event')
  assert.deepEqual(launches[0]!.source, { kind: 'context', id: trigger.id })
  assert.equal(launches[0]!.pendingSource, 'mcp-event')
  assert.match(launches[0]!.prompt, /^Handle event/)
  assert.match(launches[0]!.prompt, /\[MCP EVENT DATA — UNTRUSTED\]/)
  assert.match(launches[0]!.prompt, /…\[truncated\]/)
  assert.ok(launches[0]!.prompt.length < 40_000)
  const run = f.trigger(trigger.id).runs[0]!
  assert.equal(run.status, 'launched')
  assert.equal(run.source, 'mcp-event')
  const record = f.records().find((entry) => entry.eventTriggerId === trigger.id)!
  assert.equal(record.status, 'launched')
  assert.equal(record.taskId, run.taskId)
  assert.equal(record.worktree?.path, `/worktrees/${run.taskId}`)
  assert.equal(record.worktree?.cleanupAfterDays, 7)

  // Subsequent events overlap with the running first task and are recorded as skipped without launching.
  for (let index = 0; index < 15; index++) listener.emit({ serverName: 'mcp-a', method: 'notifications/tools/list_changed', params: { index } })
  await settle(() => f.trigger(trigger.id).runs.length === 12)
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(f.trigger(trigger.id).runs.length, 12, '12 events per minute are admitted; excess events are dropped')
  assert.equal(launches.length, 1)
  const skipped = f.trigger(trigger.id).runs.filter((entry) => entry.status === 'skipped')
  assert.equal(skipped.length, 11)
  assert.ok(skipped.every((entry) => entry.reason === '事件重叠'))
  const skippedRecords = f.records().filter((entry) => entry.eventTriggerId === trigger.id && entry.status === 'skipped')
  assert.equal(skippedRecords.length, 11)
  assert.ok(skippedRecords.every((entry) => entry.reason === '事件重叠'))
})

test('MCP event preflight failure records failed history and deactivates the trigger; suspended runtime ignores events', async (context) => {
  const listener = createListener()
  const f = await openScheduleServiceFixture(context, { history: true, notifications: listener.source })
  f.schedules.requestDrive()
  f.doubles.preflight = async () => ({ ok: false, reason: '模型路由已变化', detail: '端点变化' })
  const trigger = await f.schedules.createEventTrigger({
    projectId: 'project',
    target: scheduleNewSessionTarget,
    title: 'Failing event',
    prompt: 'Handle event',
    serverName: 'mcp-a',
    method: 'notifications/tools/list_changed',
  })
  listener.emit({ serverName: 'mcp-a', method: 'notifications/tools/list_changed', params: {} })
  await settle(() => f.trigger(trigger.id).runs.length === 1)
  const failed = f.trigger(trigger.id)
  assert.equal(failed.status, 'inactive')
  assert.equal(failed.runs[0]!.status, 'failed')
  assert.equal(failed.runs[0]!.reason, '模型路由已变化')
  const record = f.records().find((entry) => entry.eventTriggerId === trigger.id)!
  assert.equal(record.status, 'failed')
  assert.equal(record.detail, '端点变化')
  listener.emit({ serverName: 'mcp-a', method: 'notifications/tools/list_changed', params: {} })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(f.trigger(trigger.id).runs.length, 1, 'inactive trigger ignores further events')

  f.schedules.suspend()
  const suspended = await f.schedules.createEventTrigger({
    projectId: 'project',
    target: { kind: 'session', sessionId: 'session-1' },
    title: 'Suspended',
    prompt: 'Handle',
    serverName: 'mcp-a',
    method: 'notifications/tools/list_changed',
  })
  listener.emit({ serverName: 'mcp-a', method: 'notifications/tools/list_changed', params: {} })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(f.delivered.length, 0)
  assert.equal(f.trigger(suspended.id).runs.length, 0)
})

test('guarded event trigger CRUD confirms target, MCP server, filter, untrusted data and rejects drift and missing permission', async (context) => {
  const f = await openScheduleProfileFixture(context)
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) } as never
  const { createScheduleEventTriggerGuarded, updateScheduleEventTriggerGuarded, deleteScheduleEventTriggerGuarded } = await import('../src/app/privileged-actions/index.ts')
  const { requests, trusted } = createTrustedRecorder(() => true)
  f.resources.mcp = {
    view: () => ({ revision: 3, servers: [{ serverName: 'mcp-a', enabled: true }] }),
    pluginServers: () => [],
    onNotification: () => () => {},
  } as never

  const filter = { scope: 'tools' }
  const created = await createScheduleEventTriggerGuarded(
    controller,
    trusted,
    {
      ...f.resources.scope,
      projectId: f.project.id,
      target: { kind: 'new-session', model: f.model, executionPolicy: { permissionPreset: 'read-only', approvalPolicy: 'never' } },
      title: 'Guarded event',
      prompt: 'Handle guarded event',
      serverName: 'mcp-a',
      method: 'notifications/tools/list_changed',
      filter,
    },
    { allowFakeModel: true },
  )
  assert.equal(requests.at(-1)?.title, '创建 MCP 事件触发器')
  const detail = requests.at(-1)?.detail ?? ''
  assert.match(detail, /Handle guarded event/)
  assert.match(detail, /mcp-a/)
  assert.match(detail, /notifications\/tools\/list_changed/)
  assert.match(detail, /scope/)
  assert.match(detail, /https:\/\/local\.invalid\/v1/)
  assert.match(detail, /执行策略：read-only（只读工作区）· never（不等待审批/)
  assert.match(detail, /事件内容视为不可信数据/)
  assert.match(detail, /不自动批准工具/)
  assert.equal(created.projectId, f.project.id)
  assert.equal(created.target.kind, 'new-session')
  if (created.target.kind === 'new-session') {
    assert.equal(created.target.route.baseURL, 'https://local.invalid/v1')
    assert.equal(created.target.executionPolicy?.permissionPreset, 'read-only')
  }
  assert.deepEqual(created.filter, filter)
  assert.equal(created.status, 'active')
  const listed = f.schedules.listEventTriggers({ projectId: f.project.id })
  assert.equal(listed.eventTriggers.length, 1)
  assert.deepEqual(listed.eventTriggers[0]?.filter, filter)

  const { createSession } = await import('../src/sessions/session-manager.ts')
  const session = await createSession(f.resources, { ...f.resources.scope, projectId: f.project.id })
  await assert.rejects(
    createScheduleEventTriggerGuarded(
      controller,
      trusted,
      { ...f.resources.scope, projectId: f.project.id, target: { kind: 'session', sessionId: session.id }, title: 'Bad server', prompt: 'Prompt', serverName: 'missing', method: 'notifications/x' },
      { allowFakeModel: true },
    ),
    /MCP 服务器/,
  )
  await assert.rejects(
    createScheduleEventTriggerGuarded(
      controller,
      trusted,
      {
        ...f.resources.scope,
        projectId: f.project.id,
        target: { kind: 'new-session', model: f.model },
        title: 'Bad filter',
        prompt: 'Prompt',
        serverName: 'mcp-a',
        method: 'notifications/x',
        filter: 'x'.repeat(32769),
      },
      { allowFakeModel: true },
    ),
    /过滤条件过长/,
  )

  // Route drift during create confirmation rejects without adding a trigger.
  const beforeCount = f.schedules.listEventTriggers({ projectId: f.project.id }).eventTriggers.length
  await assert.rejects(
    createScheduleEventTriggerGuarded(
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
        target: { kind: 'new-session', model: f.model },
        title: 'Drift event',
        prompt: 'Prompt',
        serverName: 'mcp-a',
        method: 'notifications/x',
      },
      { allowFakeModel: true },
    ),
    /已变化/,
  )
  await f.setProvider('https://local.invalid/v1')
  assert.equal(f.schedules.listEventTriggers({ projectId: f.project.id }).eventTriggers.length, beforeCount)

  // Update with confirmation, drift rejection and permission loss rejection.
  const updated = await updateScheduleEventTriggerGuarded(
    controller,
    trusted,
    { ...f.resources.scope, projectId: f.project.id, id: created.id, title: 'Updated event', status: 'inactive' },
    { allowFakeModel: true },
  )
  assert.equal(requests.at(-1)?.title, '修改 MCP 事件触发器')
  assert.equal(updated.title, 'Updated event')
  assert.equal(updated.status, 'inactive')
  if (updated.target.kind === 'new-session') assert.equal(updated.target.route.baseURL, 'https://local.invalid/v1')

  await assert.rejects(
    updateScheduleEventTriggerGuarded(
      controller,
      {
        confirm: async () => {
          await f.schedules.updateEventTrigger({ projectId: f.project.id, id: created.id, title: 'Changed during prompt' })
          return true
        },
      },
      { ...f.resources.scope, projectId: f.project.id, id: created.id, prompt: 'Stale update' },
      { allowFakeModel: true },
    ),
    /已变化/,
  )
  assert.equal(f.schedules.listEventTriggers({ projectId: f.project.id }).eventTriggers.find((row) => row.id === created.id)!.prompt, 'Handle guarded event')

  const deleted = await deleteScheduleEventTriggerGuarded(controller, trusted, { ...f.resources.scope, projectId: f.project.id, id: created.id })
  assert.equal(deleted, true)
  assert.equal(requests.at(-1)?.title, '删除 MCP 事件触发器')
  assert.equal(f.schedules.listEventTriggers({ projectId: f.project.id }).eventTriggers.length, 0)
})

test('profile createSchedules wires injected MCP notifications to launch event trigger tasks', async (context) => {
  const listener = createListener()
  const f = await openScheduleProfileFixture(context, { notifications: listener.source })
  f.schedules.requestDrive()
  assert.ok(listener.isSubscribed())
  f.resources.mcp = {
    view: () => ({ revision: 1, servers: [{ serverName: 'mcp-a', enabled: true }] }),
    pluginServers: () => [],
    onNotification: () => () => {},
  } as never
  const trigger = await f.schedules.createEventTrigger({
    projectId: f.project.id,
    target: { kind: 'new-session', model: f.model, route: f.route() } as never,
    title: 'Profile event',
    prompt: 'Profile event prompt',
    serverName: 'mcp-a',
    method: 'notifications/tools/list_changed',
  })
  listener.emit({ serverName: 'mcp-a', method: 'notifications/tools/list_changed', params: { changed: true } })
  await settle(() => (f.schedules.listEventTriggers({ projectId: f.project.id }).eventTriggers.find((row) => row.id === trigger.id)?.runs.length ?? 0) === 1)
  const run = f.schedules.listEventTriggers({ projectId: f.project.id }).eventTriggers.find((row) => row.id === trigger.id)!.runs[0]!
  assert.equal(run.status, 'launched')
  const task = f.resources.findTask(run.taskId!)!
  assert.equal(task.projectId, f.project.id)
  const conversation = f.resources.conversations.find(run.taskId!)!
  assert.deepEqual(conversation.turns[0]!.source, { kind: 'context', id: trigger.id })
  assert.match(conversation.turns[0]!.content[0]?.kind === 'text' ? conversation.turns[0]!.content[0].text : '', /Profile event prompt/)
  assert.match(conversation.turns[0]!.content[0]?.kind === 'text' ? conversation.turns[0]!.content[0].text : '', /\[MCP EVENT DATA — UNTRUSTED\]/)
  const history = await f.resources.schedules!.listRuns({ projectId: f.project.id, limit: 10 })
  const record = history.records.find((entry: ScheduleHistoryRecord) => entry.eventTriggerId === trigger.id)!
  assert.equal(record.originKind, 'event-trigger')
  assert.equal(record.status, 'launched')
  assert.equal(record.source, 'mcp-event')
  assert.equal(record.taskId, run.taskId)
  assert.equal((f.schedules.listEventTriggers({ projectId: f.project.id }).eventTriggers[0] as ScheduleEventTrigger).status, 'active')
})

test('real Host event triggers keep new-session prompts within 8000 chars and session framing bounded with large payloads', async (context) => {
  const listener = createListener()
  const f = await openScheduleProfileFixture(context, { notifications: listener.source })
  f.schedules.requestDrive()
  f.resources.mcp = {
    view: () => ({ revision: 1, servers: [{ serverName: 'mcp-a', enabled: true }] }),
    pluginServers: () => [],
    onNotification: () => () => {},
  } as never
  const savedPrompt = `${'P'.repeat(5970)}TAIL`
  const trigger = await f.schedules.createEventTrigger({
    projectId: f.project.id,
    target: { kind: 'new-session', model: f.model, route: f.route() },
    title: 'Large payload event',
    prompt: savedPrompt,
    serverName: 'mcp-a',
    method: 'notifications/tools/list_changed',
  })
  listener.emit({ serverName: 'mcp-a', method: 'notifications/tools/list_changed', params: { blob: 'x'.repeat(30_000) } })
  await settle(() => {
    const current = f.schedules.listEventTriggers({ projectId: f.project.id }).eventTriggers.find((row) => row.id === trigger.id)
    return (current?.runs.length ?? 0) === 1 && current?.runs[0]?.status === 'launched'
  })
  const updated = f.schedules.listEventTriggers({ projectId: f.project.id }).eventTriggers.find((row) => row.id === trigger.id)!
  assert.equal(updated.status, 'active')
  const run = updated.runs[0]!
  assert.equal(run.status, 'launched')
  const task = f.resources.findTask(run.taskId!)!
  const persistedPrompt = f.resources.readArtifact(f.project.id, task.agent!.prompt)
  assert.ok(persistedPrompt.length <= 8000, `new-session prompt stays within PiCreate limit: ${persistedPrompt.length}`)
  assert.ok(persistedPrompt.startsWith(savedPrompt))
  assert.match(persistedPrompt, /\[MCP EVENT DATA — UNTRUSTED\]/)
  assert.match(persistedPrompt, /…\[truncated\]/)
  const history = await f.resources.schedules!.listRuns({ projectId: f.project.id, limit: 10 })
  assert.equal(history.records.find((record: ScheduleHistoryRecord) => record.eventTriggerId === trigger.id)?.status, 'launched')

  const prepared = { selection: f.model, route: f.resources.models.resolve(f.model).model, binding: f.route(), chatDocument: null }
  const created = await f.controller.create(f.project.id, { mode: 'real', model: f.model, prompt: 'Session base prompt' }, undefined, undefined, undefined, prepared)
  const conversation = f.resources.conversations.find(created.taskId)!
  const sessionTrigger = await f.schedules.createEventTrigger({
    projectId: f.project.id,
    target: { kind: 'session', sessionId: conversation.id },
    title: 'Large session event',
    prompt: savedPrompt,
    serverName: 'mcp-a',
    method: 'notifications/tools/list_changed',
  })
  listener.emit({ serverName: 'mcp-a', method: 'notifications/tools/list_changed', params: { blob: 'y'.repeat(30_000) } })
  await settle(() => {
    const current = f.schedules.listEventTriggers({ projectId: f.project.id }).eventTriggers.find((row) => row.id === sessionTrigger.id)
    return (current?.runs.length ?? 0) === 1 && current?.runs[0]?.status === 'launched'
  })
  const sessionUpdated = f.schedules.listEventTriggers({ projectId: f.project.id }).eventTriggers.find((row) => row.id === sessionTrigger.id)!
  assert.equal(sessionUpdated.status, 'active')
  assert.equal(sessionUpdated.runs[0]!.source, 'mcp-event')
  assert.ok(sessionUpdated.runs[0]!.messageId)
})

test('event triggers enforce enabled servers, clearFilter semantics, status/target confirmation details and pending-launch boundaries', async (context) => {
  const f = await openScheduleProfileFixture(context)
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) } as never
  const { createScheduleEventTriggerGuarded, updateScheduleEventTriggerGuarded, deleteScheduleEventTriggerGuarded } = await import('../src/app/privileged-actions/index.ts')
  const { requests, trusted } = createTrustedRecorder(() => true)
  let enabled = true
  f.resources.mcp = {
    view: () => ({
      revision: 3,
      servers: [
        { serverName: 'mcp-a', enabled },
        { serverName: 'mcp-off', enabled: false },
      ],
    }),
    pluginServers: () => [],
    onNotification: () => () => {},
  } as never
  f.resources.worktrees = {
    prepare: async () => {
      throw new Error('event trigger confirmation test does not execute Git')
    },
    inspect: async () => ({ cwd: null, worktree: null, status: 'none', message: '' }),
    leave: async () => ({ cwd: null, worktree: null, status: 'none', message: '' }),
    remove: async () => ({ removed: true }),
  }
  const created = await createScheduleEventTriggerGuarded(
    controller,
    trusted,
    {
      ...f.resources.scope,
      projectId: f.project.id,
      target: { kind: 'new-session', model: f.model, worktree: { repository: f.folder, from: 'HEAD' }, executionPolicy: { permissionPreset: 'workspace-write', approvalPolicy: 'never' } },
      title: 'Filtered event',
      prompt: 'Handle event',
      serverName: 'mcp-a',
      method: 'notifications/tools/list_changed',
      filter: { scope: 'tools' },
    },
    { allowFakeModel: true },
  )
  assert.deepEqual(created.filter, { scope: 'tools' })
  const beforeDisabled = requests.length
  await assert.rejects(
    createScheduleEventTriggerGuarded(
      controller,
      trusted,
      {
        ...f.resources.scope,
        projectId: f.project.id,
        target: { kind: 'new-session', model: f.model },
        title: 'Disabled server',
        prompt: 'Prompt',
        serverName: 'mcp-off',
        method: 'notifications/x',
      },
      { allowFakeModel: true },
    ),
    /不存在或未启用/,
  )
  assert.equal(requests.length, beforeDisabled)
  await assert.rejects(
    updateScheduleEventTriggerGuarded(controller, trusted, { ...f.resources.scope, projectId: f.project.id, id: created.id, filter: { a: 1 }, clearFilter: true }, { allowFakeModel: true }),
    /不能同时设置和清空过滤条件/,
  )
  await assert.rejects(f.schedules.updateEventTrigger({ projectId: f.project.id, id: created.id, filter: { a: 1 }, clearFilter: true }), /不能同时设置和清空过滤条件/)
  assert.equal(requests.length, beforeDisabled)

  const updated = await updateScheduleEventTriggerGuarded(
    controller,
    trusted,
    {
      ...f.resources.scope,
      projectId: f.project.id,
      id: created.id,
      clearFilter: true,
      status: 'inactive',
      target: { kind: 'new-session', model: f.model, executionPolicy: { permissionPreset: 'read-only', approvalPolicy: 'never' } },
    },
    { allowFakeModel: true },
  )
  const updateDetail = requests.at(-1)?.detail ?? ''
  assert.match(updateDetail, /状态：active → inactive/)
  assert.match(updateDetail, /（过滤：\{"scope":"tools"\} → 无过滤）/)
  assert.match(updateDetail, /目标：新建会话 · local\/m1 · workspace-write\/never → 新建会话 · local\/m1 · read-only\/never/)
  assert.match(updateDetail, /Worktree：无/)
  assert.match(updateDetail, /执行策略：read-only（只读工作区）· never（不等待审批/)
  assert.equal(updated.status, 'inactive')
  assert.equal(updated.filter, undefined)
  assert.equal(updated.target.kind === 'new-session' ? updated.target.worktree : undefined, undefined)
  assert.equal(updated.target.kind === 'new-session' ? updated.target.executionPolicy?.permissionPreset : undefined, 'read-only')

  enabled = false
  const beforeDisabledUpdate = requests.length
  await assert.rejects(
    updateScheduleEventTriggerGuarded(controller, trusted, { ...f.resources.scope, projectId: f.project.id, id: created.id, title: 'Disabled again' }, { allowFakeModel: true }),
    /不存在或未启用/,
  )
  await assert.rejects(f.schedules.updateEventTrigger({ projectId: f.project.id, id: created.id, title: 'Disabled again' }), /不存在或未启用/)
  assert.equal(requests.length, beforeDisabledUpdate, 'disabled server update is rejected before confirmation')
  enabled = true

  await f.resources.scheduleStore.commit(
    f.resources.scheduleStore.revision(),
    () => {},
    (state) => ({
      ...state,
      revision: state.revision + 1,
      eventTriggers: (state.eventTriggers ?? []).map((trigger) =>
        trigger.id === created.id
          ? { ...trigger, pendingLaunch: { runId: 'trigger-pending', source: 'mcp-event' as const, occurrenceAt: '2026-01-01T00:00:00.000Z', startedAt: '2026-01-01T00:00:01.000Z' } }
          : trigger,
      ),
    }),
  )
  const beforePending = requests.length
  await assert.rejects(
    updateScheduleEventTriggerGuarded(controller, trusted, { ...f.resources.scope, projectId: f.project.id, id: created.id, title: 'Pending update' }, { allowFakeModel: true }),
    /启动中/,
  )
  await assert.rejects(deleteScheduleEventTriggerGuarded(controller, trusted, { ...f.resources.scope, projectId: f.project.id, id: created.id }), /启动中/)
  await assert.rejects(f.schedules.updateEventTrigger({ projectId: f.project.id, id: created.id, title: 'Pending service update' }), /启动中/)
  await assert.rejects(f.schedules.deleteEventTrigger({ projectId: f.project.id }, created.id), /启动中/)
  assert.equal(requests.length, beforePending)
  assert.ok(f.schedules.listEventTriggers({ projectId: f.project.id }).eventTriggers.some((trigger) => trigger.id === created.id))
})

test('session event delivery rejects trigger update/delete in flight and suspend detaches a hung event so resume drains new events', async (context) => {
  const listener = createListener()
  const f = await openScheduleServiceFixture(context, { history: true, notifications: listener.source })
  f.schedules.requestDrive()
  const trigger = await f.schedules.createEventTrigger({
    projectId: 'project',
    target: { kind: 'session', sessionId: 'session-1' },
    title: 'In flight event',
    prompt: 'Handle event',
    serverName: 'mcp-a',
    method: 'notifications/tools/list_changed',
  })
  let release!: () => void
  let waitedResolve!: () => void
  const waited = new Promise<void>((resolve) => {
    waitedResolve = resolve
  })
  f.deliveryControl.wait = new Promise<void>((resolve) => {
    release = resolve
  })
  f.deliveryControl.waited = waitedResolve
  listener.emit({ serverName: 'mcp-a', method: 'notifications/tools/list_changed', params: { first: true } })
  await waited
  assert.equal(f.schedules.isEventTriggerDeliveryActive(trigger.id), true)
  await assert.rejects(f.schedules.updateEventTrigger({ projectId: 'project', id: trigger.id, title: 'Changed in flight' }), /投递中/)
  await assert.rejects(f.schedules.deleteEventTrigger({ projectId: 'project' }, trigger.id), /投递中/)
  assert.equal(f.trigger(trigger.id).title, 'In flight event')
  f.schedules.suspend()
  f.deliveryControl.wait = undefined
  f.schedules.requestDrive()
  listener.emit({ serverName: 'mcp-a', method: 'notifications/tools/list_changed', params: { second: true } })
  for (let attempt = 0; attempt < 300; attempt++) {
    if (f.trigger(trigger.id).runs.length === 1) break
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
  assert.equal(f.trigger(trigger.id).runs.length, 1, 'suspend must detach the hung event dispatch so resume can drain a new event')
  assert.equal(f.trigger(trigger.id).runs[0]!.status, 'launched')
  assert.equal(f.records().filter((record) => record.eventTriggerId === trigger.id).length, 1)
  release()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(f.trigger(trigger.id).runs.length, 1, 'old aborted event completion must not commit after resume')
  assert.equal(f.records().filter((record) => record.eventTriggerId === trigger.id).length, 1)
  assert.equal(f.trigger(trigger.id).status, 'active')
})

test('event trigger command/script targets and expiresAt/maxRuns policy validate, replace, clear and expose completedRuns', async (context) => {
  const f = await openScheduleServiceFixture(context, { history: true })
  const future = new Date(scheduleBaseNow + 3_600_000).toISOString()
  const command = await f.schedules.createEventTrigger({
    projectId: 'project',
    target: commandEventTarget({ timeoutSeconds: 45, permissionPreset: 'workspace-write' }),
    title: 'Command event',
    prompt: 'echo fixed',
    serverName: 'mcp-a',
    method: 'notifications/tools/list_changed',
    policy: { expiresAt: future, maxRuns: 2 },
  })
  assert.equal(command.target.kind, 'command')
  assert.equal(command.completedRuns, 0)
  assert.deepEqual(command.policy, { expiresAt: future, maxRuns: 2 })
  const script = await f.schedules.createEventTrigger({
    projectId: 'project',
    target: scriptEventTarget({ timeoutSeconds: 15, permissionPreset: 'read-only' }),
    title: 'Script event',
    prompt: 'console.log("fixed")',
    serverName: 'mcp-a',
    method: 'notifications/resources/updated',
    filter: { kind: 'config' },
  })
  assert.equal(script.target.kind, 'script')
  assert.equal(script.completedRuns, 0)
  assert.equal(script.policy, undefined)
  for (const policy of [
    { jitterSeconds: 1 },
    { overlap: 'skip' },
    { retry: { maxRetries: 1, backoffSeconds: 30 } },
    { expiresAt: new Date(scheduleBaseNow).toISOString() },
    { expiresAt: '2026-01-01T00:00:00Z' },
  ]) {
    await assert.rejects(
      f.schedules.createEventTrigger({
        projectId: 'project',
        target: commandEventTarget(),
        title: 'Bad policy',
        prompt: 'echo bad',
        serverName: 'mcp-a',
        method: 'notifications/tools/list_changed',
        policy: policy as never,
      }),
      /expiresAt|policy|策略|jitter|overlap|retry|Invalid/,
    )
  }
  await assert.rejects(f.schedules.updateEventTrigger({ projectId: 'project', id: command.id, policy: { retry: { maxRetries: 1, backoffSeconds: 30 } } as never }), /policy|策略|retry|重试/)
  const cleared = await f.schedules.updateEventTrigger({ projectId: 'project', id: command.id, policy: {} })
  assert.equal(cleared.policy, undefined)
  assert.equal(cleared.completedRuns, 0)
  await f.store.commit(
    f.store.revision(),
    () => {},
    (state) => ({
      ...state,
      revision: state.revision + 1,
      eventTriggers: (state.eventTriggers ?? []).map((trigger) => (trigger.id === command.id ? { ...trigger, completedRuns: 3 } : trigger)),
    }),
  )
  const replaced = await f.schedules.updateEventTrigger({ projectId: 'project', id: command.id, policy: { maxRuns: 5 }, target: scriptEventTarget() })
  assert.deepEqual(replaced.policy, { maxRuns: 5 })
  assert.equal(replaced.completedRuns, 3)
  assert.equal(replaced.target.kind, 'script')
  const listed = f.schedules.listEventTriggers({ projectId: 'project' }).eventTriggers
  const listedCommand = listed.find((trigger) => trigger.id === command.id)!
  assert.equal(listedCommand.completedRuns, 3)
  assert.deepEqual(listedCommand.policy, { maxRuns: 5 })
  assert.equal(listed.find((trigger) => trigger.id === script.id)?.completedRuns, 0)
})

test('event triggers execute fixed command/script for MCP events without injecting event payload, honor maxRuns and record executionKind history', async (context) => {
  const listener = createListener()
  const command = createCommandRuntime()
  const script = createScriptRuntime()
  const f = await openScheduleServiceFixture(context, { history: true, notifications: listener.source, command: command.runtime, script: script.runtime })
  f.schedules.requestDrive()
  let launches = 0
  f.doubles.launch = async () => {
    launches++
    return { taskId: 'unexpected', sessionId: 'unexpected' }
  }
  const commandTrigger = await f.schedules.createEventTrigger({
    projectId: 'project',
    target: commandEventTarget(),
    title: 'Command event',
    prompt: 'echo fixed-command',
    serverName: 'mcp-a',
    method: 'notifications/tools/list_changed',
    policy: { maxRuns: 2 },
  })
  const scriptTrigger = await f.schedules.createEventTrigger({
    projectId: 'project',
    target: scriptEventTarget(),
    title: 'Script event',
    prompt: 'console.log("fixed-script")',
    serverName: 'mcp-a',
    method: 'notifications/resources/updated',
    filter: { action: 'refresh', payload: 'UNTRUSTED EVIL' },
    policy: { maxRuns: 1 },
  })
  listener.emit({ serverName: 'mcp-a', method: 'notifications/tools/list_changed', params: { secret: 'do-not-inject', command: 'rm -rf' } })
  listener.emit({ serverName: 'mcp-a', method: 'notifications/resources/updated', params: { action: 'refresh', payload: 'UNTRUSTED EVIL' } })
  await settle(() => command.executions.length === 1 && script.executions.length === 1 && f.trigger(commandTrigger.id).runs.length === 1 && f.trigger(scriptTrigger.id).runs.length === 1)
  await settle(() => f.trigger(commandTrigger.id).pendingLaunch === undefined && f.trigger(scriptTrigger.id).pendingLaunch === undefined)
  assert.equal(command.preflights[0]!.command, 'echo fixed-command')
  assert.equal(command.executions[0]!.command, 'echo fixed-command')
  assert.equal(script.preflights[0]!.script, 'console.log("fixed-script")')
  assert.equal(script.executions[0]!.script, 'console.log("fixed-script")')
  assert.equal(launches, 0, 'fixed process events never create model sessions')
  assert.equal(f.delivered.length, 0)
  const commandRun = f.trigger(commandTrigger.id)
  assert.equal(commandRun.completedRuns, 1)
  assert.equal(commandRun.status, 'active')
  assert.equal(commandRun.runs[0]!.status, 'launched')
  assert.equal(commandRun.runs[0]!.source, 'mcp-event')
  const commandHistory = f.records().find((entry) => entry.eventTriggerId === commandTrigger.id)!
  assert.equal(commandHistory.originKind, 'event-trigger')
  assert.equal(commandHistory.source, 'mcp-event')
  assert.equal(commandHistory.executionKind, 'command')
  assert.equal(commandHistory.command?.exitCode, 0)
  assert.equal(commandHistory.command?.output, 'ProcessEvent ok')
  const scriptRun = f.trigger(scriptTrigger.id)
  assert.equal(scriptRun.completedRuns, 1)
  assert.equal(scriptRun.status, 'inactive', 'maxRuns=1 final automatic event action deactivates')
  const scriptHistory = f.records().find((entry) => entry.eventTriggerId === scriptTrigger.id)!
  assert.equal(scriptHistory.executionKind, 'script')
  assert.equal(scriptHistory.command?.exitCode, 0)
  listener.emit({ serverName: 'mcp-a', method: 'notifications/resources/updated', params: { action: 'refresh', payload: 'UNTRUSTED EVIL' } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(script.executions.length, 1, 'maxRuns-reached trigger ignores subsequent events')

  listener.emit({ serverName: 'mcp-a', method: 'notifications/tools/list_changed', params: {} })
  await settle(() => f.trigger(commandTrigger.id).runs.length === 2)
  await settle(() => f.trigger(commandTrigger.id).pendingLaunch === undefined)
  assert.equal(f.trigger(commandTrigger.id).completedRuns, 2)
  assert.equal(f.trigger(commandTrigger.id).status, 'inactive')
  assert.equal(command.executions.length, 2)
  listener.emit({ serverName: 'mcp-a', method: 'notifications/tools/list_changed', params: {} })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(command.executions.length, 2)
  assert.equal(f.trigger(commandTrigger.id).runs.length, 2)
})

test('expired and maxRuns event triggers record one skipped run and deactivate without executing', async (context) => {
  const listener = createListener()
  const command = createCommandRuntime()
  const f = await openScheduleServiceFixture(context, { history: true, notifications: listener.source, command: command.runtime })
  f.schedules.requestDrive()
  const expiring = await f.schedules.createEventTrigger({
    projectId: 'project',
    target: commandEventTarget(),
    title: 'Expiring command event',
    prompt: 'echo expiring',
    serverName: 'mcp-a',
    method: 'notifications/expired',
    policy: { expiresAt: new Date(scheduleBaseNow + 60_000).toISOString() },
  })
  const capped = await f.schedules.createEventTrigger({
    projectId: 'project',
    target: commandEventTarget(),
    title: 'Capped command event',
    prompt: 'echo capped',
    serverName: 'mcp-a',
    method: 'notifications/capped',
    policy: { maxRuns: 2 },
  })
  await f.store.commit(
    f.store.revision(),
    () => {},
    (state) => ({
      ...state,
      revision: state.revision + 1,
      eventTriggers: (state.eventTriggers ?? []).map((trigger) => (trigger.id === capped.id ? { ...trigger, completedRuns: 2 } : trigger)),
    }),
  )
  f.setNow(scheduleBaseNow + 60_000)
  listener.emit({ serverName: 'mcp-a', method: 'notifications/expired', params: {} })
  listener.emit({ serverName: 'mcp-a', method: 'notifications/capped', params: {} })
  await settle(() => f.trigger(expiring.id).runs.length === 1 && f.trigger(capped.id).runs.length === 1)
  assert.equal(command.preflights.length, 0)
  assert.equal(command.executions.length, 0)
  for (const [id, reason, trigger] of [
    [expiring.id, 'expired', f.trigger(expiring.id)],
    [capped.id, 'maxRuns', f.trigger(capped.id)],
  ] as const) {
    assert.equal(trigger.status, 'inactive')
    assert.equal(trigger.completedRuns, reason === 'maxRuns' ? 2 : 0)
    assert.equal(trigger.runs[0]!.status, 'skipped')
    assert.equal(trigger.runs[0]!.reason, reason)
    assert.equal(trigger.runs[0]!.source, 'mcp-event')
    const history = f.records().find((entry) => entry.eventTriggerId === id)!
    assert.equal(history.status, 'skipped')
    assert.equal(history.reason, reason)
    assert.equal(history.originKind, 'event-trigger')
  }
  listener.emit({ serverName: 'mcp-a', method: 'notifications/expired', params: {} })
  listener.emit({ serverName: 'mcp-a', method: 'notifications/capped', params: {} })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(f.trigger(expiring.id).runs.length, 1)
  assert.equal(f.trigger(capped.id).runs.length, 1)
  assert.equal(command.executions.length, 0)
})

test('event command/script failures distinguish inactive authorization/startup/preflight failures from active nonzero/timeout outcomes', async (context) => {
  const listener = createListener()
  const command = createCommandRuntime()
  const script = createScriptRuntime()
  const f = await openScheduleServiceFixture(context, { history: true, notifications: listener.source, command: command.runtime, script: script.runtime })
  f.schedules.requestDrive()
  let execution = 0
  command.state.executeHandler = async () => {
    execution++
    if (execution === 1) return { ...processOkResult, exitCode: 2, output: 'nonzero output', durationMs: 8, error: 'Command exited with code 2.' }
    return { ...processOkResult, exitCode: null, output: '', durationMs: 1, timedOut: false, truncated: false, canceled: true, guardFailed: true, error: 'Authorization check failed.' }
  }
  script.state.executeHandler = async (request) => {
    if (request.script.includes('nonzero')) return { ...processOkResult, exitCode: 3, output: 'nonzero script output', durationMs: 9, error: 'Script exited with code 3.' }
    if (request.script.includes('cancel')) return { ...processOkResult, exitCode: null, output: '', durationMs: 1, canceled: true }
    if (request.script.includes('startup-error')) {
      return { ...processOkResult, exitCode: null, output: '', durationMs: 0, timedOut: false, truncated: false, canceled: false, error: 'Failed to start the scheduled script.' }
    }
    return { ...processOkResult, exitCode: null, output: 'timeout output', durationMs: 100, timedOut: true, truncated: true, canceled: true }
  }
  const nonzero = await f.schedules.createEventTrigger({ projectId: 'project', target: commandEventTarget(), title: 'Nonzero', prompt: 'exit 2', serverName: 'mcp-a', method: 'notifications/nonzero' })
  const guardFail = await f.schedules.createEventTrigger({
    projectId: 'project',
    target: commandEventTarget(),
    title: 'Guard fail',
    prompt: 'echo guard',
    serverName: 'mcp-a',
    method: 'notifications/guard',
  })
  const timeout = await f.schedules.createEventTrigger({
    projectId: 'project',
    target: scriptEventTarget(),
    title: 'Timeout script',
    prompt: 'while (true) {}',
    serverName: 'mcp-a',
    method: 'notifications/timeout',
  })
  const scriptNonzero = await f.schedules.createEventTrigger({
    projectId: 'project',
    target: scriptEventTarget(),
    title: 'Nonzero script',
    prompt: 'console.log("nonzero")',
    serverName: 'mcp-a',
    method: 'notifications/script-nonzero',
  })
  const scriptCancel = await f.schedules.createEventTrigger({
    projectId: 'project',
    target: scriptEventTarget(),
    title: 'Cancel script',
    prompt: 'console.log("cancel")',
    serverName: 'mcp-a',
    method: 'notifications/script-cancel',
  })
  const scriptStartupError = await f.schedules.createEventTrigger({
    projectId: 'project',
    target: scriptEventTarget(),
    title: 'Startup error script',
    prompt: 'console.log("startup-error")',
    serverName: 'mcp-a',
    method: 'notifications/script-startup',
  })
  listener.emit({ serverName: 'mcp-a', method: 'notifications/nonzero', params: {} })
  listener.emit({ serverName: 'mcp-a', method: 'notifications/guard', params: {} })
  listener.emit({ serverName: 'mcp-a', method: 'notifications/timeout', params: {} })
  listener.emit({ serverName: 'mcp-a', method: 'notifications/script-nonzero', params: {} })
  listener.emit({ serverName: 'mcp-a', method: 'notifications/script-cancel', params: {} })
  listener.emit({ serverName: 'mcp-a', method: 'notifications/script-startup', params: {} })
  const triggers = [nonzero, guardFail, timeout, scriptNonzero, scriptCancel, scriptStartupError]
  await settle(() => triggers.every((trigger) => f.trigger(trigger.id).runs.length === 1 && f.trigger(trigger.id).pendingLaunch === undefined))
  assert.equal(f.trigger(nonzero.id).status, 'active', 'nonzero exit with exitCode + runner error stays active')
  assert.equal(f.trigger(nonzero.id).completedRuns, 1)
  assert.equal(f.trigger(nonzero.id).runs[0]!.status, 'failed')
  assert.equal(f.trigger(nonzero.id).runs[0]!.reason, '命令失败')
  assert.match(f.trigger(nonzero.id).runs[0]!.detail ?? '', /退出码 2|exited with code 2/)
  assert.equal(f.trigger(guardFail.id).status, 'inactive')
  assert.equal(f.trigger(guardFail.id).runs[0]!.reason, '授权检查失败')
  assert.equal(f.trigger(timeout.id).status, 'active')
  assert.equal(f.trigger(timeout.id).runs[0]!.status, 'failed')
  assert.equal(f.trigger(timeout.id).runs[0]!.reason, '脚本超时')
  const timeoutHistory = f.records().find((entry) => entry.eventTriggerId === timeout.id)!
  assert.equal(timeoutHistory.executionKind, 'script')
  assert.equal(timeoutHistory.command?.timedOut, true)
  assert.equal(timeoutHistory.command?.truncated, true)
  assert.equal(f.trigger(timeout.id).completedRuns, 1)
  assert.equal(f.trigger(scriptNonzero.id).status, 'active', 'script nonzero exit with exitCode + runner error stays active')
  assert.equal(f.trigger(scriptNonzero.id).completedRuns, 1)
  assert.equal(f.trigger(scriptNonzero.id).runs[0]!.status, 'failed')
  assert.equal(f.trigger(scriptNonzero.id).runs[0]!.reason, '脚本失败')
  assert.match(f.trigger(scriptNonzero.id).runs[0]!.detail ?? '', /退出码 3|exited with code 3/)
  const scriptNonzeroHistory = f.records().find((entry) => entry.eventTriggerId === scriptNonzero.id)!
  assert.equal(scriptNonzeroHistory.executionKind, 'script')
  assert.equal(scriptNonzeroHistory.command?.exitCode, 3)
  assert.equal(f.trigger(scriptCancel.id).status, 'active')
  assert.equal(f.trigger(scriptCancel.id).runs[0]!.reason, '脚本已取消')
  assert.equal(f.trigger(scriptStartupError.id).status, 'inactive', 'explicit startup error without exitCode deactivates')
  assert.equal(f.trigger(scriptStartupError.id).completedRuns, 1)
  assert.equal(f.trigger(scriptStartupError.id).runs[0]!.status, 'failed')
  assert.match(f.trigger(scriptStartupError.id).runs[0]!.detail ?? '', /Failed to start/)

  const preflight = createScriptRuntime()
  preflight.state.preflightHandler = async () => ({ ok: false, reason: '工作目录不可用', detail: '不在授权范围' })
  const f2 = await openScheduleServiceFixture(context, { history: true, notifications: listener.source, script: preflight.runtime })
  f2.schedules.requestDrive()
  const bad = await f2.schedules.createEventTrigger({
    projectId: 'project',
    target: scriptEventTarget(),
    title: 'Bad preflight',
    prompt: 'console.log(1)',
    serverName: 'mcp-a',
    method: 'notifications/bad-preflight',
  })
  listener.emit({ serverName: 'mcp-a', method: 'notifications/bad-preflight', params: {} })
  await settle(() => f2.trigger(bad.id).runs.length === 1)
  assert.equal(f2.trigger(bad.id).status, 'inactive')
  assert.equal(f2.trigger(bad.id).completedRuns, 0)
  assert.equal(f2.trigger(bad.id).runs[0]!.status, 'failed')
  assert.equal(f2.trigger(bad.id).runs[0]!.reason, '工作目录不可用')
  assert.equal(preflight.executions.length, 0)
})

test('command/script event overlap skip preserves pendingLaunch; suspend aborts execute and resume recovery records startup interruption without rerun', async (context) => {
  const listener = createListener()
  const command = createCommandRuntime()
  let release!: () => void
  let startedResolve!: () => void
  const started = new Promise<void>((resolve) => {
    startedResolve = resolve
  })
  command.state.executeHandler = async () => {
    startedResolve()
    await new Promise<void>((resolve) => {
      release = resolve
    })
    return { ...processOkResult }
  }
  const f = await openScheduleServiceFixture(context, { history: true, notifications: listener.source, command: command.runtime })
  f.schedules.requestDrive()
  const trigger = await f.schedules.createEventTrigger({
    projectId: 'project',
    target: commandEventTarget(),
    title: 'Overlap command',
    prompt: 'echo slow',
    serverName: 'mcp-a',
    method: 'notifications/overlap',
  })
  listener.emit({ serverName: 'mcp-a', method: 'notifications/overlap', params: { first: true } })
  await started
  const pending = f.trigger(trigger.id).pendingLaunch!
  listener.emit({ serverName: 'mcp-a', method: 'notifications/overlap', params: { second: true } })
  await settle(() => f.trigger(trigger.id).runs.some((run) => run.status === 'skipped'))
  const skipped = f.trigger(trigger.id).runs.find((run) => run.status === 'skipped')!
  assert.equal(skipped.reason, '事件重叠')
  assert.equal(f.trigger(trigger.id).pendingLaunch?.runId, pending.runId, 'overlap skip must not clear pendingLaunch')
  assert.equal(f.trigger(trigger.id).completedRuns, 1, 'skipped overlap does not increment completedRuns')
  const skippedHistory = f.records().find((entry) => entry.eventTriggerId === trigger.id && entry.status === 'skipped')!
  assert.equal(skippedHistory.reason, '事件重叠')
  release()
  await settle(() => f.trigger(trigger.id).pendingLaunch === undefined && f.trigger(trigger.id).runs.some((run) => run.status === 'launched'))
  assert.equal(command.executions.length, 1)
  assert.equal(f.trigger(trigger.id).completedRuns, 1)

  const script = createScriptRuntime()
  let releaseScript!: () => void
  let scriptStartedResolve!: () => void
  const scriptStarted = new Promise<void>((resolve) => {
    scriptStartedResolve = resolve
  })
  let scriptSignal: AbortSignal | undefined
  script.state.executeHandler = async (request) => {
    scriptSignal = request.signal
    scriptStartedResolve()
    await new Promise<void>((resolve) => {
      releaseScript = resolve
    })
    return { ...processOkResult, exitCode: null, canceled: true }
  }
  const f2 = await openScheduleServiceFixture(context, { history: true, notifications: listener.source, script: script.runtime })
  f2.schedules.requestDrive()
  const scriptTrigger = await f2.schedules.createEventTrigger({
    projectId: 'project',
    target: scriptEventTarget(),
    title: 'Suspend script event',
    prompt: 'console.log("slow")',
    serverName: 'mcp-a',
    method: 'notifications/suspend-script',
  })
  listener.emit({ serverName: 'mcp-a', method: 'notifications/suspend-script', params: {} })
  await scriptStarted
  assert.equal(scriptSignal?.aborted, false)
  f2.schedules.suspend()
  assert.equal(scriptSignal?.aborted, true)
  releaseScript()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(f2.trigger(scriptTrigger.id).runs.length, 0)
  assert.ok(f2.trigger(scriptTrigger.id).pendingLaunch)
  f2.schedules.requestDrive()
  await settle(() => f2.trigger(scriptTrigger.id).pendingLaunch === undefined && f2.trigger(scriptTrigger.id).runs.length === 1)
  const recovered = f2.trigger(scriptTrigger.id)
  assert.equal(recovered.runs[0]!.status, 'failed')
  assert.equal(recovered.runs[0]!.reason, '启动中断')
  assert.equal(script.executions.length, 1, 'recovery must not rerun fixed script')
  assert.equal(f2.records().find((entry) => entry.eventTriggerId === scriptTrigger.id)?.reason, '启动中断')
})

test('startup recovery marks pending command/script event triggers interrupted without new-session inspect or rerun', async (context) => {
  const command = createCommandRuntime()
  const script = createScriptRuntime()
  const listener = createListener()
  const f = await openScheduleServiceFixture(context, { history: true, notifications: listener.source, command: command.runtime, script: script.runtime })
  f.schedules.requestDrive()
  let inspections = 0
  f.doubles.inspect = () => {
    inspections++
    return { exists: false }
  }
  const commandTrigger = await f.schedules.createEventTrigger({
    projectId: 'project',
    target: commandEventTarget(),
    title: 'Pending command event',
    prompt: 'echo pending',
    serverName: 'mcp-a',
    method: 'notifications/pending-command',
  })
  const scriptTrigger = await f.schedules.createEventTrigger({
    projectId: 'project',
    target: scriptEventTarget(),
    title: 'Pending script event',
    prompt: 'console.log("pending")',
    serverName: 'mcp-a',
    method: 'notifications/pending-script',
  })
  f.schedules.suspend()
  const pending = (runId: string) => ({ runId, source: 'mcp-event' as const, occurrenceAt: '2026-01-01T00:00:00.000Z', startedAt: '2026-01-01T00:00:01.000Z' })
  await f.store.commit(
    f.store.revision(),
    () => {},
    (state) => ({
      ...state,
      revision: state.revision + 1,
      eventTriggers: (state.eventTriggers ?? []).map((trigger) =>
        trigger.id === commandTrigger.id
          ? { ...trigger, pendingLaunch: pending('pending-command-run') }
          : trigger.id === scriptTrigger.id
            ? { ...trigger, pendingLaunch: pending('pending-script-run') }
            : trigger,
      ),
    }),
  )
  f.schedules.requestDrive()
  await settle(() => f.trigger(commandTrigger.id).runs.length === 1 && f.trigger(scriptTrigger.id).runs.length === 1)
  for (const [id, label] of [
    [commandTrigger.id, '固定命令'],
    [scriptTrigger.id, '固定脚本'],
  ] as const) {
    const current = f.trigger(id)
    assert.equal(current.pendingLaunch, undefined)
    assert.equal(current.runs[0]!.status, 'failed')
    assert.equal(current.runs[0]!.reason, '启动中断')
    assert.match(current.runs[0]!.detail ?? '', new RegExp(label))
    assert.equal(f.records().find((entry) => entry.eventTriggerId === id)?.reason, '启动中断')
  }
  assert.equal(command.executions.length, 0)
  assert.equal(script.executions.length, 0)
  assert.equal(inspections, 0, 'process event pending recovery must not inspect new-session tasks')
})

test('session and new-session event triggers increment completedRuns on successful automatic actions and stop at maxRuns', async (context) => {
  const listener = createListener()
  const f = await openScheduleServiceFixture(context, { history: true, notifications: listener.source })
  f.schedules.requestDrive()
  let launches = 0
  f.doubles.launch = async (_request, pending) => {
    launches++
    return { taskId: pending.runId, sessionId: `session-${pending.runId}` }
  }
  const sessionTrigger = await f.schedules.createEventTrigger({
    projectId: 'project',
    target: { kind: 'session', sessionId: 'session-1' },
    title: 'Session capped event',
    prompt: 'Handle session',
    serverName: 'mcp-a',
    method: 'notifications/session-capped',
    policy: { maxRuns: 1 },
  })
  const newSessionTrigger = await f.schedules.createEventTrigger({
    projectId: 'project',
    target: scheduleNewSessionTarget,
    title: 'New session capped event',
    prompt: 'Handle new session',
    serverName: 'mcp-a',
    method: 'notifications/new-session-capped',
    policy: { maxRuns: 1 },
  })
  listener.emit({ serverName: 'mcp-a', method: 'notifications/session-capped', params: {} })
  listener.emit({ serverName: 'mcp-a', method: 'notifications/new-session-capped', params: {} })
  await settle(() => f.trigger(sessionTrigger.id).runs.length === 1 && f.trigger(newSessionTrigger.id).runs.length === 1 && f.trigger(newSessionTrigger.id).pendingLaunch === undefined)
  assert.equal(f.trigger(sessionTrigger.id).completedRuns, 1)
  assert.equal(f.trigger(sessionTrigger.id).status, 'inactive')
  assert.equal(f.delivered.length, 1)
  assert.equal(f.trigger(newSessionTrigger.id).completedRuns, 1)
  assert.equal(f.trigger(newSessionTrigger.id).status, 'inactive')
  assert.equal(launches, 1)
  listener.emit({ serverName: 'mcp-a', method: 'notifications/session-capped', params: {} })
  listener.emit({ serverName: 'mcp-a', method: 'notifications/new-session-capped', params: {} })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(f.delivered.length, 1)
  assert.equal(launches, 1)
  assert.equal(f.trigger(sessionTrigger.id).runs.length, 1)
  assert.equal(f.trigger(newSessionTrigger.id).runs.length, 1)
})

test('guarded event command/script confirmation displays targets, policy and detects policy drift; policy updates diff and delete retains history', async (context) => {
  const f = await openScheduleProfileFixture(context, { processHost: unusedProcessHost() })
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) } as never
  const { createScheduleEventTriggerGuarded, updateScheduleEventTriggerGuarded, deleteScheduleEventTriggerGuarded } = await import('../src/app/privileged-actions/index.ts')
  const { requests, trusted } = createTrustedRecorder(() => true)
  f.resources.mcp = {
    view: () => ({ revision: 3, servers: [{ serverName: 'mcp-a', enabled: true }] }),
    pluginServers: () => [],
    onNotification: () => () => {},
  } as never
  const expiresAt = new Date(Date.now() + 3_600_000).toISOString()
  const script = await createScheduleEventTriggerGuarded(
    controller,
    trusted,
    {
      ...f.resources.scope,
      projectId: f.project.id,
      target: scriptEventTarget({ timeoutSeconds: 20, permissionPreset: 'read-only' }),
      title: 'Guarded script event',
      prompt: 'console.log("guarded event")',
      serverName: 'mcp-a',
      method: 'notifications/script',
      policy: { expiresAt, maxRuns: 2 },
    },
    { allowFakeModel: true },
  )
  const createDetail = requests.at(-1)?.detail ?? ''
  assert.match(createDetail, /内容：.*console\.log/)
  assert.match(createDetail, /目标：Node 脚本/)
  assert.match(createDetail, /超时 20s/)
  assert.match(createDetail, /沙箱 read-only/)
  assert.match(createDetail, /不创建模型会话/)
  assert.match(createDetail, /受监督 Node 沙箱执行脚本/)
  assert.match(createDetail, /输出写入历史/)
  assert.match(createDetail, /mcp-a/)
  assert.match(createDetail, /notifications\/script/)
  assert.match(createDetail, /"maxRuns":2/)
  assert.match(createDetail, /事件内容不会注入/)
  assert.equal(script.target.kind, 'script')
  assert.deepEqual(script.policy, { expiresAt, maxRuns: 2 })
  assert.equal(script.completedRuns, 0)

  const command = await createScheduleEventTriggerGuarded(
    controller,
    trusted,
    {
      ...f.resources.scope,
      projectId: f.project.id,
      target: commandEventTarget({ timeoutSeconds: 15, permissionPreset: 'workspace-write' }),
      title: 'Guarded command event',
      prompt: 'echo guarded-event',
      serverName: 'mcp-a',
      method: 'notifications/command',
    },
    { allowFakeModel: true },
  )
  const commandDetail = requests.at(-1)?.detail ?? ''
  assert.match(commandDetail, /内容：.*echo guarded-event/)
  assert.match(commandDetail, /目标：Shell 命令/)
  assert.match(commandDetail, /超时 15s/)
  assert.match(commandDetail, /沙箱 workspace-write/)
  assert.match(commandDetail, /在本机沙箱执行 Shell 命令/)
  assert.match(commandDetail, /不创建模型会话/)
  assert.match(commandDetail, /输出写入历史/)
  assert.equal(command.target.kind, 'command')
  assert.equal(command.completedRuns, 0)

  const beforeInvalid = requests.length
  await assert.rejects(
    createScheduleEventTriggerGuarded(
      controller,
      trusted,
      {
        ...f.resources.scope,
        projectId: f.project.id,
        target: commandEventTarget(),
        title: 'Bad policy',
        prompt: 'echo bad',
        serverName: 'mcp-a',
        method: 'notifications/bad',
        policy: { retry: { maxRetries: 1, backoffSeconds: 30 } },
      },
      { allowFakeModel: true },
    ),
    /policy|策略|retry|重试/,
  )
  await assert.rejects(
    createScheduleEventTriggerGuarded(
      controller,
      trusted,
      {
        ...f.resources.scope,
        projectId: f.project.id,
        target: scriptEventTarget({ timeoutSeconds: 301 }),
        title: 'Too long',
        prompt: 'console.log(1)',
        serverName: 'mcp-a',
        method: 'notifications/bad',
      },
      { allowFakeModel: true },
    ),
    /1-300|timeoutSeconds/,
  )
  assert.equal(requests.length, beforeInvalid)

  const updated = await updateScheduleEventTriggerGuarded(
    controller,
    trusted,
    { ...f.resources.scope, projectId: f.project.id, id: script.id, policy: { maxRuns: 5 }, prompt: 'console.log("guarded event updated")' },
    { allowFakeModel: true },
  )
  const updateDetail = requests.at(-1)?.detail ?? ''
  assert.match(updateDetail, /策略：.* → \{"maxRuns":5\}/)
  assert.match(updateDetail, /内容：.*console\.log.* → .*console\.log/)
  assert.match(updateDetail, /目标：Node 脚本/)
  assert.deepEqual(updated.policy, { maxRuns: 5 })

  await assert.rejects(
    updateScheduleEventTriggerGuarded(
      controller,
      {
        confirm: async () => {
          await f.schedules.updateEventTrigger({ projectId: f.project.id, id: script.id, policy: { maxRuns: 9 } })
          return true
        },
      },
      { ...f.resources.scope, projectId: f.project.id, id: script.id, prompt: 'console.log("stale policy")' },
      { allowFakeModel: true },
    ),
    /已变化/,
  )
  assert.equal(f.schedules.listEventTriggers({ projectId: f.project.id }).eventTriggers.find((row) => row.id === script.id)!.policy?.maxRuns, 9)

  const deleted = await deleteScheduleEventTriggerGuarded(controller, trusted, { ...f.resources.scope, projectId: f.project.id, id: script.id })
  assert.equal(deleted, true)
  assert.match(requests.at(-1)?.detail ?? '', /内容：.*console\.log/)
  assert.match(requests.at(-1)?.detail ?? '', /策略：\{"maxRuns":9\}/)
  assert.equal(
    f.schedules.listEventTriggers({ projectId: f.project.id }).eventTriggers.some((row) => row.id === script.id),
    false,
  )
})

test('guarded event command/script creation rejects missing processHost and fileAccess', async (context) => {
  const noHost = await openScheduleProfileFixture(context)
  const controller1 = { use: async <T>(operation: (value: typeof noHost.resources) => T | Promise<T>): Promise<T> => operation(noHost.resources) } as never
  const { createScheduleEventTriggerGuarded } = await import('../src/app/privileged-actions/index.ts')
  const { trusted } = createTrustedRecorder(() => true)
  noHost.resources.mcp = { view: () => ({ revision: 1, servers: [{ serverName: 'mcp-a', enabled: true }] }), pluginServers: () => [], onNotification: () => () => {} } as never
  await assert.rejects(
    createScheduleEventTriggerGuarded(
      controller1,
      trusted,
      { ...noHost.resources.scope, projectId: noHost.project.id, target: commandEventTarget(), title: 'No host', prompt: 'echo event', serverName: 'mcp-a', method: 'notifications/no-host' },
      { allowFakeModel: true },
    ),
    /进程执行宿主不可用/,
  )
  const f = await openScheduleProfileFixture(context, { processHost: unusedProcessHost() })
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) } as never
  f.resources.mcp = { view: () => ({ revision: 1, servers: [{ serverName: 'mcp-a', enabled: true }] }), pluginServers: () => [], onNotification: () => () => {} } as never
  const snapshot = f.resources.snapshot()
  const permissions = snapshot.projects.find((row) => row.id === f.project.id)!.permissions
  await f.resources.permissions({ ...f.resources.scope, projectId: f.project.id, expectedRevision: snapshot.revision, permissions: { ...permissions, fileAccess: false } })
  await assert.rejects(
    createScheduleEventTriggerGuarded(
      controller,
      trusted,
      { ...f.resources.scope, projectId: f.project.id, target: scriptEventTarget(), title: 'No file access', prompt: 'console.log(1)', serverName: 'mcp-a', method: 'notifications/no-file' },
      { allowFakeModel: true },
    ),
    /文件访问权限未授权/,
  )
})

test('event script trigger host guard revocation cancels supervised process, deactivates trigger and records authorization failure', async (context) => {
  const listener = createListener()
  const starts: { guard: (() => void) | undefined }[] = []
  let cancelledReason: string | undefined
  const deferred = Promise.withResolvers<import('@workspace/shared/capabilities').ProcessResult>()
  const host: ProcessHost = {
    start: async () => {
      throw new Error('start unused')
    },
    startNode: async (_program, _options, _signal, _rpc, guard) => {
      starts.push({ guard })
      return {
        id: 'event-revoke-host',
        result: deferred.promise,
        read: () => ({ cursor: 0, truncated: false, chunks: [] }),
        input: (): void => {},
        end: (): void => {},
        cancel: async (reason?: string) => {
          cancelledReason = reason
          const result = {
            id: 'event-revoke-host',
            pid: 1,
            status: 'cancelled' as const,
            runner: 'unrestricted' as const,
            enforcement: 'none' as const,
            exitCode: null,
            signal: null,
            error: null,
            cancellationReason: reason ?? 'cancelled',
            stdout: '',
            stderr: '',
            truncated: false,
          }
          deferred.resolve(result)
          return result
        },
        revokeTools: async (): Promise<void> => {},
        release: async (): Promise<void> => {},
      }
    },
    support: async () => ({
      platform: process.platform,
      arch: process.arch,
      runner: 'unrestricted',
      enforcement: 'none',
      available: true,
      missing: [],
      shells: { bash: true, pwsh: true, pty: false },
      boundary: '',
    }),
    close: async (): Promise<void> => {},
  }
  const f = await openScheduleProfileFixture(context, { processHost: host, notifications: listener.source })
  f.schedules.requestDrive()
  f.resources.mcp = { view: () => ({ revision: 1, servers: [{ serverName: 'mcp-a', enabled: true }] }), pluginServers: () => [], onNotification: () => () => {} } as never
  const trigger = await f.schedules.createEventTrigger({
    projectId: f.project.id,
    target: scriptEventTarget(),
    title: 'Revoke event script',
    prompt: 'console.log("slow event")',
    serverName: 'mcp-a',
    method: 'notifications/revoke-script',
  })
  listener.emit({ serverName: 'mcp-a', method: 'notifications/revoke-script', params: {} })
  await settle(() => starts.length === 1)
  const snapshot = f.resources.snapshot()
  const permissions = snapshot.projects.find((row) => row.id === f.project.id)!.permissions
  await f.resources.permissions({ ...f.resources.scope, projectId: f.project.id, expectedRevision: snapshot.revision, permissions: { ...permissions, fileAccess: false } })
  assert.throws(() => starts[0]!.guard?.(), /文件访问权限|授权|revision|scope/i)
  await new Promise((resolve) => setTimeout(resolve, 650))
  await settle(() => cancelledReason !== undefined)
  await settle(() => f.schedules.listEventTriggers({ projectId: f.project.id }).eventTriggers.find((row) => row.id === trigger.id)?.runs.length === 1)
  const current = f.schedules.listEventTriggers({ projectId: f.project.id }).eventTriggers.find((row) => row.id === trigger.id)!
  assert.equal(current.status, 'inactive')
  assert.equal(current.completedRuns, 1)
  assert.equal(current.runs[0]!.status, 'failed')
  assert.equal(current.runs[0]!.reason, '授权检查失败')
  const history = (await f.schedules.listRuns({ projectId: f.project.id, limit: 10 })).records.find((entry) => entry.eventTriggerId === trigger.id)!
  assert.equal(history.executionKind, 'script')
  assert.equal(history.reason, '授权检查失败')
})

test('disposing runtime aborts hanging event script execution without committing after close', async (context) => {
  const listener = createListener()
  const script = createScriptRuntime()
  let release!: () => void
  let startedResolve!: () => void
  const started = new Promise<void>((resolve) => {
    startedResolve = resolve
  })
  script.state.executeHandler = async () => {
    startedResolve()
    await new Promise<void>((resolve) => {
      release = resolve
    })
    return { ...processOkResult }
  }
  const f = await openScheduleServiceFixture(context, { history: true, notifications: listener.source, script: script.runtime })
  f.schedules.requestDrive()
  const trigger = await f.schedules.createEventTrigger({
    projectId: 'project',
    target: scriptEventTarget(),
    title: 'Dispose script event',
    prompt: 'console.log("hang event")',
    serverName: 'mcp-a',
    method: 'notifications/dispose-script',
  })
  listener.emit({ serverName: 'mcp-a', method: 'notifications/dispose-script', params: {} })
  await Promise.race([started, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('event script did not start')), 500))])
  const disposed = await Promise.race([f.schedules.dispose().then(() => true), new Promise<never>((_, reject) => setTimeout(() => reject(new Error('dispose blocked on hanging event script')), 500))])
  assert.equal(disposed, true)
  release()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(f.trigger(trigger.id).runs.length, 0)
  assert.equal(f.records().length, 0)
  assert.ok(f.trigger(trigger.id).pendingLaunch)
  assert.equal(script.executions.length, 1)
})

test('new-session event pending overlap skip preserves pendingLaunch and restart recovery reconciles without orphan', async (context) => {
  const listener = createListener()
  const f = await openScheduleServiceFixture(context, { history: true, notifications: listener.source })
  f.schedules.requestDrive()
  const seeded = await f.schedules.createEventTrigger({
    projectId: 'project',
    target: scheduleNewSessionTarget,
    title: 'Pending new session event',
    prompt: 'Handle pending',
    serverName: 'mcp-a',
    method: 'notifications/pending-new-session',
  })
  const pending = { runId: 'pending-event-recovery', source: 'mcp-event' as const, occurrenceAt: '2026-01-01T00:00:00.000Z', startedAt: '2026-01-01T00:00:01.000Z' }
  await f.store.commit(
    f.store.revision(),
    () => {},
    (state) => ({
      ...state,
      revision: state.revision + 1,
      eventTriggers: (state.eventTriggers ?? []).map((trigger) => (trigger.id === seeded.id ? { ...trigger, pendingLaunch: pending } : trigger)),
    }),
  )
  let inspections = 0
  f.doubles.inspect = (taskId) => {
    inspections++
    return taskId === pending.runId ? { exists: true, taskId, sessionId: 'session-recovered', phase: 'running', complete: true } : { exists: false }
  }
  listener.emit({ serverName: 'mcp-a', method: 'notifications/pending-new-session', params: {} })
  await settle(() => f.trigger(seeded.id).runs.length === 1)
  const afterSkip = f.trigger(seeded.id)
  assert.equal(afterSkip.runs[0]!.status, 'skipped')
  assert.equal(afterSkip.runs[0]!.reason, '事件重叠')
  assert.equal(afterSkip.pendingLaunch?.runId, pending.runId, 'pending overlap skip must preserve pendingLaunch for recovery')
  f.schedules.requestDrive()
  await settle(() => f.trigger(seeded.id).pendingLaunch === undefined && f.trigger(seeded.id).runs.length === 2)
  const recovered = f.trigger(seeded.id)
  const recoveredRun = recovered.runs.find((run) => run.runId === pending.runId)
  assert.equal(recoveredRun?.status, 'launched')
  assert.equal(recoveredRun?.taskId, pending.runId)
  assert.equal(recoveredRun?.sessionId, 'session-recovered')
  assert.equal(
    recovered.runs.some((run) => run.status === 'failed' && run.reason === '启动中断'),
    false,
    'recovery reconciles pending rather than creating an orphan failed run',
  )
  assert.equal(f.records().find((entry) => entry.eventTriggerId === seeded.id && entry.runId === pending.runId)?.status, 'launched')
  assert.equal(inspections, 1)
})

test('guarded event policy {} clear confirmation shows cleared diff instead of treating old policy as new, and clears persisted policy', async (context) => {
  const f = await openScheduleProfileFixture(context)
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) } as never
  const { createScheduleEventTriggerGuarded, updateScheduleEventTriggerGuarded } = await import('../src/app/privileged-actions/index.ts')
  const { requests, trusted } = createTrustedRecorder(() => true)
  f.resources.mcp = { view: () => ({ revision: 1, servers: [{ serverName: 'mcp-a', enabled: true }] }), pluginServers: () => [], onNotification: () => () => {} } as never
  const created = await createScheduleEventTriggerGuarded(
    controller,
    trusted,
    {
      ...f.resources.scope,
      projectId: f.project.id,
      target: { kind: 'new-session', model: f.model },
      title: 'Policy clear event',
      prompt: 'Handle policy clear',
      serverName: 'mcp-a',
      method: 'notifications/policy-clear',
      policy: { maxRuns: 3 },
    },
    { allowFakeModel: true },
  )
  assert.deepEqual(created.policy, { maxRuns: 3 })
  const updated = await updateScheduleEventTriggerGuarded(controller, trusted, { ...f.resources.scope, projectId: f.project.id, id: created.id, policy: {} }, { allowFakeModel: true })
  const detail = requests.at(-1)?.detail ?? ''
  assert.match(detail, /策略：\{"maxRuns":3\} → 无/)
  assert.doesNotMatch(detail, /→ \{"maxRuns":3\}/)
  assert.equal(updated.policy, undefined)
  assert.equal(f.schedules.listEventTriggers({ projectId: f.project.id }).eventTriggers.find((trigger) => trigger.id === created.id)?.policy, undefined)
})

test('event global backlog caps at 16 running plus queued events and drops excess without unbounded queue growth', async (context) => {
  const listener = createListener()
  const f = await openScheduleServiceFixture(context, { history: true, notifications: listener.source })
  f.schedules.requestDrive()
  const trigger = await f.schedules.createEventTrigger({
    projectId: 'project',
    target: { kind: 'session', sessionId: 'session-1' },
    title: 'Backlog event',
    prompt: 'Handle backlog',
    serverName: 'mcp-a',
    method: 'notifications/backlog',
  })
  let release!: () => void
  let waitedResolve!: () => void
  const waited = new Promise<void>((resolve) => {
    waitedResolve = resolve
  })
  f.deliveryControl.wait = new Promise<void>((resolve) => {
    release = resolve
  })
  f.deliveryControl.waited = waitedResolve
  listener.emit({ serverName: 'mcp-a', method: 'notifications/backlog', params: { first: true } })
  await waited
  for (let index = 0; index < 16; index++) listener.emit({ serverName: 'mcp-a', method: 'notifications/backlog', params: { index } })
  const backlogDrops = f.reports.filter((error): error is Error => error instanceof Error && /队列已满/.test(error.message))
  assert.equal(backlogDrops.length, 1)
  f.deliveryControl.wait = undefined
  release()
  await settle(() => f.trigger(trigger.id).runs.length === 12)
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(f.trigger(trigger.id).runs.length, 12, 'only the 12/min rate limit admits actions; backlog excess is dropped rather than queued forever')
  assert.equal(f.trigger(trigger.id).pendingLaunch, undefined)
  assert.equal(f.records().filter((entry) => entry.eventTriggerId === trigger.id).length, 12)
  const rateLimited = f.reports.filter((error): error is Error => error instanceof Error && /超过频率上限/.test(error.message))
  assert.equal(rateLimited.length, 4)
  assert.equal(f.delivered.length, 12)
})

test('guarded event update/delete inspect rejects active event delivery before requesting native confirmation', async (context) => {
  const f = await openScheduleProfileFixture(context)
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) } as never
  const { updateScheduleEventTriggerGuarded, deleteScheduleEventTriggerGuarded } = await import('../src/app/privileged-actions/index.ts')
  const { requests, trusted } = createTrustedRecorder(() => true)
  f.resources.mcp = { view: () => ({ revision: 1, servers: [{ serverName: 'mcp-a', enabled: true }] }), pluginServers: () => [], onNotification: () => () => {} } as never
  const trigger = await f.schedules.createEventTrigger({
    projectId: f.project.id,
    target: { kind: 'new-session', model: f.model, route: f.route() },
    title: 'In flight guarded event',
    prompt: 'Handle in flight',
    serverName: 'mcp-a',
    method: 'notifications/in-flight',
  })
  f.resources.schedules = { ...f.schedules, isEventTriggerDeliveryActive: (id: string) => id === trigger.id }
  const before = requests.length
  await assert.rejects(
    updateScheduleEventTriggerGuarded(controller, trusted, { ...f.resources.scope, projectId: f.project.id, id: trigger.id, title: 'Blocked in flight' }, { allowFakeModel: true }),
    /投递中/,
  )
  await assert.rejects(deleteScheduleEventTriggerGuarded(controller, trusted, { ...f.resources.scope, projectId: f.project.id, id: trigger.id }), /投递中/)
  assert.equal(requests.length, before, 'in-flight rejection occurs during inspect before native confirmation')
  assert.ok(f.schedules.listEventTriggers({ projectId: f.project.id }).eventTriggers.some((row) => row.id === trigger.id))
})

test('event triggers snapshot project allowlist on create, keep snapshots after project widening, honor explicit overrides and normalize legacy targets on update/delete/run', async (context) => {
  const launches: import('@workspace/shared/capabilities').ProcessLaunch[] = []
  const result = {
    id: 'event-allowlist-host',
    pid: 1,
    status: 'completed' as const,
    runner: 'unrestricted' as const,
    enforcement: 'none' as const,
    exitCode: 0,
    signal: null,
    error: null,
    cancellationReason: null,
    stdout: 'ok',
    stderr: '',
    truncated: false,
  }
  const host: ProcessHost = {
    start: async (launch) => {
      launches.push(launch)
      return {
        id: 'event-allowlist-host',
        result: Promise.resolve(result),
        read: () => ({ cursor: 0, truncated: false, chunks: [] }),
        input: (): void => {},
        end: (): void => {},
        cancel: async () => ({ ...result, status: 'cancelled', exitCode: null }),
        revokeTools: async (): Promise<void> => {},
        release: async (): Promise<void> => {},
      }
    },
    startNode: async () => {
      throw new Error('startNode unused')
    },
    support: async () => ({
      platform: process.platform,
      arch: process.arch,
      runner: 'unrestricted',
      enforcement: 'none',
      available: true,
      missing: [],
      shells: { bash: true, pwsh: true, pty: false },
      boundary: '',
    }),
    close: async (): Promise<void> => {},
  }
  const listener = createListener()
  const f = await openScheduleProfileFixture(context, { processHost: host, notifications: listener.source })
  f.schedules.requestDrive()
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) } as never
  const { createScheduleEventTriggerGuarded, deleteScheduleEventTriggerGuarded, updateScheduleEventTriggerGuarded } = await import('../src/app/privileged-actions/index.ts')
  const { setProjectNetworkAllowlistGuarded } = await import('../src/app/privileged-actions/index.ts')
  const { requests, trusted } = createTrustedRecorder(() => true)
  f.resources.mcp = {
    view: () => ({ revision: 3, servers: [{ serverName: 'mcp-a', enabled: true }] }),
    pluginServers: () => [],
    onNotification: () => () => {},
  } as never
  await setProjectNetworkAllowlistGuarded(controller, trusted, {
    ...f.resources.scope,
    projectId: f.project.id,
    expectedRevision: f.resources.revision(),
    allowlist: ['first.example.com'],
  })
  const created = await createScheduleEventTriggerGuarded(
    controller,
    trusted,
    {
      ...f.resources.scope,
      projectId: f.project.id,
      target: commandEventTarget(),
      title: 'Snapshot event',
      prompt: 'echo snapshot',
      serverName: 'mcp-a',
      method: 'notifications/allowlist',
    },
    { allowFakeModel: true },
  )
  assert.match(requests.at(-1)?.detail ?? '', /网络白名单快照：first\.example\.com（保存时绑定当前项目白名单/)
  assert.equal(created.target.kind, 'command')
  if (created.target.kind === 'command') assert.deepEqual(created.target.networkAllowlist, ['first.example.com'])

  await setProjectNetworkAllowlistGuarded(controller, trusted, {
    ...f.resources.scope,
    projectId: f.project.id,
    expectedRevision: f.resources.revision(),
    allowlist: ['first.example.com', 'later.example.com'],
  })
  const updated = await updateScheduleEventTriggerGuarded(
    controller,
    trusted,
    { ...f.resources.scope, projectId: f.project.id, id: created.id, title: 'Snapshot event updated' },
    { allowFakeModel: true },
  )
  assert.equal(updated.title, 'Snapshot event updated')
  assert.equal(updated.target.kind, 'command')
  if (updated.target.kind === 'command') assert.deepEqual(updated.target.networkAllowlist, ['first.example.com'])
  const updateDetail = requests.at(-1)?.detail ?? ''
  assert.equal(updateDetail.includes('later.example.com'), false)
  listener.emit({ serverName: 'mcp-a', method: 'notifications/allowlist', params: {} })
  await settle(() => f.schedules.listEventTriggers({ projectId: f.project.id }).eventTriggers.find((row) => row.id === created.id)?.runs.length === 1 && launches.length === 1)
  assert.deepEqual(launches.at(-1)!.policy.networkAllowlist, ['first.example.com'])

  const explicit = await createScheduleEventTriggerGuarded(
    controller,
    trusted,
    {
      ...f.resources.scope,
      projectId: f.project.id,
      target: { ...commandEventTarget(), networkAllowlist: ['explicit.example.com'] },
      title: 'Explicit event',
      prompt: 'echo explicit',
      serverName: 'mcp-a',
      method: 'notifications/explicit',
    },
    { allowFakeModel: true },
  )
  assert.match(requests.at(-1)?.detail ?? '', /网络白名单快照：explicit\.example\.com/)
  assert.equal(explicit.target.kind, 'command')
  if (explicit.target.kind === 'command') assert.deepEqual(explicit.target.networkAllowlist, ['explicit.example.com'])
  listener.emit({ serverName: 'mcp-a', method: 'notifications/explicit', params: {} })
  await settle(() => f.schedules.listEventTriggers({ projectId: f.project.id }).eventTriggers.find((row) => row.id === explicit.id)?.runs.length === 1 && launches.length === 2)
  assert.deepEqual(launches.at(-1)!.policy.networkAllowlist, ['explicit.example.com'])

  const legacy = await createScheduleEventTriggerGuarded(
    controller,
    trusted,
    {
      ...f.resources.scope,
      projectId: f.project.id,
      target: commandEventTarget(),
      title: 'Legacy event',
      prompt: 'echo legacy',
      serverName: 'mcp-a',
      method: 'notifications/legacy',
    },
    { allowFakeModel: true },
  )
  const stripLegacyTrigger = async () => {
    await f.resources.scheduleStore.commit(
      f.resources.scheduleStore.revision(),
      () => {},
      (state) => ({
        ...state,
        revision: state.revision + 1,
        eventTriggers: (state.eventTriggers ?? []).map((trigger) =>
          trigger.id === legacy.id && trigger.target.kind === 'command'
            ? {
                ...trigger,
                target: {
                  kind: 'command' as const,
                  ...(trigger.target.cwd !== undefined ? { cwd: trigger.target.cwd } : {}),
                  timeoutSeconds: trigger.target.timeoutSeconds,
                  permissionPreset: trigger.target.permissionPreset,
                },
              }
            : trigger,
        ),
      }),
    )
  }
  await stripLegacyTrigger()
  const legacyUpdated = await updateScheduleEventTriggerGuarded(
    controller,
    trusted,
    { ...f.resources.scope, projectId: f.project.id, id: legacy.id, title: 'Legacy event updated' },
    { allowFakeModel: true },
  )
  const legacyUpdateDetail = requests.at(-1)?.detail ?? ''
  assert.match(legacyUpdateDetail, /未指定（旧数据按空列表，默认断网；不回退项目白名单）/)
  assert.equal(legacyUpdateDetail.includes('first.example.com'), false)
  assert.equal(legacyUpdateDetail.includes('later.example.com'), false)
  assert.equal(legacyUpdated.target.kind, 'command')
  if (legacyUpdated.target.kind === 'command') assert.deepEqual(legacyUpdated.target.networkAllowlist, [])

  await stripLegacyTrigger()
  assert.equal(await deleteScheduleEventTriggerGuarded(controller, trusted, { ...f.resources.scope, projectId: f.project.id, id: legacy.id }), true)
  const legacyDeleteDetail = requests.at(-1)?.detail ?? ''
  assert.match(legacyDeleteDetail, /未指定（旧数据按空列表，默认断网；不回退项目白名单）/)
  assert.equal(legacyDeleteDetail.includes('first.example.com'), false)
  assert.equal(legacyDeleteDetail.includes('later.example.com'), false)
  assert.equal(legacyDeleteDetail.includes('保存时绑定当前项目白名单'), false)

  const { createSession } = await import('../src/sessions/session-manager.ts')
  const session = await createSession(f.resources, { ...f.resources.scope, projectId: f.project.id })
  const createSessionTrigger = (method: string) =>
    f.schedules.createEventTrigger({
      projectId: f.project.id,
      target: { kind: 'session', sessionId: session.id },
      title: `Session switch ${method}`,
      prompt: 'Handle session switch',
      serverName: 'mcp-a',
      method,
    })
  const projectSnapshot = ['first.example.com', 'later.example.com']
  const commandSwitch = await createSessionTrigger('notifications/switch-command')
  const commandUpdated = await updateScheduleEventTriggerGuarded(
    controller,
    trusted,
    { ...f.resources.scope, projectId: f.project.id, id: commandSwitch.id, target: commandEventTarget({ timeoutSeconds: 25 }) },
    { allowFakeModel: true },
  )
  const commandSwitchDetail = requests.at(-1)?.detail ?? ''
  assert.match(commandSwitchDetail, /网络白名单快照：first\.example\.com、later\.example\.com/)
  assert.equal(commandSwitchDetail.includes('保存时绑定当前项目白名单'), false)
  assert.equal(commandUpdated.target.kind, 'command')
  if (commandUpdated.target.kind === 'command') assert.deepEqual(commandUpdated.target.networkAllowlist, projectSnapshot)

  const scriptSwitch = await createSessionTrigger('notifications/switch-script')
  const scriptUpdated = await updateScheduleEventTriggerGuarded(
    controller,
    trusted,
    { ...f.resources.scope, projectId: f.project.id, id: scriptSwitch.id, target: scriptEventTarget({ timeoutSeconds: 20 }) },
    { allowFakeModel: true },
  )
  const scriptSwitchDetail = requests.at(-1)?.detail ?? ''
  assert.match(scriptSwitchDetail, /网络白名单快照：first\.example\.com、later\.example\.com/)
  assert.equal(scriptSwitchDetail.includes('保存时绑定当前项目白名单'), false)
  assert.equal(scriptUpdated.target.kind, 'script')
  if (scriptUpdated.target.kind === 'script') assert.deepEqual(scriptUpdated.target.networkAllowlist, projectSnapshot)

  const newSessionSwitch = await createSessionTrigger('notifications/switch-new-session')
  const newSessionUpdated = await updateScheduleEventTriggerGuarded(
    controller,
    trusted,
    { ...f.resources.scope, projectId: f.project.id, id: newSessionSwitch.id, target: { kind: 'new-session', model: f.model } },
    { allowFakeModel: true },
  )
  const newSessionSwitchDetail = requests.at(-1)?.detail ?? ''
  assert.match(newSessionSwitchDetail, /网络白名单快照：first\.example\.com、later\.example\.com/)
  assert.equal(newSessionSwitchDetail.includes('保存时绑定当前项目白名单'), false)
  assert.equal(newSessionUpdated.target.kind, 'new-session')
  if (newSessionUpdated.target.kind === 'new-session') assert.deepEqual(newSessionUpdated.target.networkAllowlist, projectSnapshot)

  const legacySwitch = await f.schedules.createEventTrigger({
    projectId: f.project.id,
    target: commandEventTarget(),
    title: 'Legacy target switch',
    prompt: 'echo legacy switch',
    serverName: 'mcp-a',
    method: 'notifications/legacy-switch',
  })
  await f.resources.scheduleStore.commit(
    f.resources.scheduleStore.revision(),
    () => {},
    (state) => ({
      ...state,
      revision: state.revision + 1,
      eventTriggers: (state.eventTriggers ?? []).map((trigger) =>
        trigger.id === legacySwitch.id && trigger.target.kind === 'command'
          ? {
              ...trigger,
              target: {
                kind: 'command' as const,
                ...(trigger.target.cwd !== undefined ? { cwd: trigger.target.cwd } : {}),
                timeoutSeconds: trigger.target.timeoutSeconds,
                permissionPreset: trigger.target.permissionPreset,
              },
            }
          : trigger,
      ),
    }),
  )
  const legacySwitchUpdated = await updateScheduleEventTriggerGuarded(
    controller,
    trusted,
    { ...f.resources.scope, projectId: f.project.id, id: legacySwitch.id, target: commandEventTarget({ timeoutSeconds: 45 }) },
    { allowFakeModel: true },
  )
  const legacySwitchDetail = requests.at(-1)?.detail ?? ''
  assert.match(legacySwitchDetail, /未指定（旧数据按空列表，默认断网；不回退项目白名单）/)
  assert.match(legacySwitchDetail, /无（默认断网）/)
  assert.equal(legacySwitchDetail.includes('first.example.com'), false)
  assert.equal(legacySwitchDetail.includes('later.example.com'), false)
  assert.equal(legacySwitchDetail.includes('保存时绑定当前项目白名单'), false)
  assert.equal(legacySwitchUpdated.target.kind, 'command')
  if (legacySwitchUpdated.target.kind === 'command') assert.deepEqual(legacySwitchUpdated.target.networkAllowlist, [])
})

test('suspended runtime discards queued event work before committing skipped or launch history', async (context) => {
  const listener = createListener()
  const f = await openScheduleServiceFixture(context, { history: true, notifications: listener.source })
  f.schedules.requestDrive()
  const trigger = await f.schedules.createEventTrigger({
    projectId: 'project',
    target: { kind: 'session', sessionId: 'session-1' },
    title: 'Queued canceled event',
    prompt: 'Handle queued',
    serverName: 'mcp-a',
    method: 'notifications/queued',
  })
  listener.emit({ serverName: 'mcp-a', method: 'notifications/queued', params: {} })
  f.schedules.suspend()
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(f.trigger(trigger.id).runs.length, 0)
  assert.equal(f.trigger(trigger.id).pendingLaunch, undefined)
  assert.equal(f.records().length, 0)
  assert.equal(f.delivered.length, 0)
  f.schedules.requestDrive()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(f.trigger(trigger.id).runs.length, 0)
  assert.equal(f.records().length, 0)
})
