import assert from 'node:assert/strict'
import { test } from 'node:test'
import { scheduleMethods } from '@workspace/shared/schedules'
import { createFakeIpcMain, createFakeWindow, createTrustedRecorder, loadMainIpcBundle } from './fixtures/authorization.ts'

test('schedule IPC registers every contract method including group/history/update/event channels and enforces scope/project authorization', async () => {
  const electron = createFakeIpcMain()
  const fake = createFakeWindow('file:///app/index.html')
  const module = await loadMainIpcBundle('automation/schedules/schedule-ipc.ts', { ipcMain: electron.ipcMain })
  const registerScheduleIpc = module.registerScheduleIpc as (controller: unknown, window: unknown, url: string, trusted: unknown) => () => void
  const project = { id: 'project-1', name: 'Project One', permissions: { fileAccess: true }, grants: [], files: [] }
  const calls: { method: string; input: unknown }[] = []
  const scheduleRecord = { id: 'sched-1', title: 'Paused', prompt: 'Prompt', kind: 'at' as const, scheduledAt: '2026-01-01T00:00:00.000Z' }
  const record = {
    runId: 'run-1',
    projectId: 'project-1',
    scheduleId: 'schedule-1',
    originKind: 'schedule' as const,
    title: 'Run',
    source: 'timer' as const,
    startedAt: '2026-01-01T00:00:01.000Z',
    status: 'launched' as const,
  }
  const resources = {
    assertScope: (input: { scopeId: string; generation: string }): void => {
      if (input.scopeId !== 'scope' || input.generation !== 'generation') throw new Error('Profile scope or Runtime generation expired')
    },
    projectSnapshot: (id: string) => (id === project.id ? project : undefined),
    revision: (): number => 3,
    conversations: { identities: () => [{ id: 'session-1', projectId: project.id, rootTaskId: 'task-1', latestTaskId: 'task-1' }] },
    executionPolicy: { allowFakeModel: true },
    schedules: {
      list: (input: unknown) => {
        calls.push({ method: 'list', input })
        return { revision: 1, tasks: [], eventTriggers: [] }
      },
      delete: async (binding: unknown, id: unknown) => {
        calls.push({ method: 'delete', input: { binding, id } })
        return true
      },
      pause: async (binding: unknown, id: unknown) => {
        calls.push({ method: 'pause', input: { binding, id } })
        return scheduleRecord
      },
      stopSession: async (sessionId: unknown) => {
        calls.push({ method: 'stopSession', input: { sessionId } })
        return 0
      },
      listRuns: async (input: unknown) => {
        calls.push({ method: 'listRuns', input })
        return { revision: 2, records: [], unreadCount: 4 }
      },
      updateRun: async (input: unknown) => {
        calls.push({ method: 'updateRun', input })
        return { ...record, readAt: '2026-01-01T00:00:02.000Z' }
      },
      markAllScheduleRunsRead: async (input: unknown) => {
        calls.push({ method: 'markAllRunsRead', input })
        return { updated: 2 }
      },
      getScheduleGroup: async (input: unknown) => {
        calls.push({ method: 'getGroup', input })
        return { revision: 2, tasks: [] }
      },
      deleteGroup: async (input: unknown) => {
        calls.push({ method: 'deleteGroup', input })
        return true
      },
      listEventTriggers: (input: unknown) => {
        calls.push({ method: 'listEventTriggers', input })
        return { revision: 2, eventTriggers: [] }
      },
    },
  }
  const controller = { use: async <T>(operation: (value: typeof resources) => T | Promise<T>): Promise<T> => operation(resources) }
  const { trusted } = createTrustedRecorder(() => true)
  const dispose = registerScheduleIpc(controller, fake.window, 'file:///app/index.html', trusted)
  const invoke = async (method: keyof typeof scheduleMethods, input: unknown): Promise<unknown> => {
    const handler = electron.handlers.get(scheduleMethods[method].channel)
    assert.ok(handler, `handler registered for ${method}`)
    return await handler(fake.event, input)
  }
  try {
    for (const method of Object.values(scheduleMethods)) assert.ok(electron.handlers.has(method.channel), `handler registered for ${method.channel}`)

    const scope = { scopeId: 'scope', generation: 'generation' }
    assert.deepEqual(await invoke('listScheduleRuns', { ...scope, projectId: project.id }), { revision: 2, records: [], unreadCount: 4 })
    assert.deepEqual(calls.at(-1), { method: 'listRuns', input: { ...scope, projectId: project.id } })
    assert.equal((await invoke('updateScheduleRun', { ...scope, projectId: project.id, runId: 'run-1', action: 'read' })) instanceof Object, true)
    assert.deepEqual(await invoke('markAllScheduleRunsRead', { ...scope, projectId: project.id, scheduleId: 'schedule-1' }), { updated: 2 })
    assert.deepEqual(await invoke('getScheduleGroup', { ...scope, projectId: project.id, groupId: 'group-1' }), { revision: 2, tasks: [] })
    assert.deepEqual(await invoke('getScheduleEventTriggers', { ...scope, projectId: project.id }), { revision: 2, eventTriggers: [] })
    assert.equal(await invoke('deleteScheduleGroup', { ...scope, projectId: project.id, groupId: 'group-1' }), true)
    assert.equal(JSON.stringify(calls.find((call) => call.method === 'deleteGroup')?.input), JSON.stringify({ projectId: project.id, groupId: 'group-1' }))
    assert.equal(await invoke('deleteSchedule', { ...scope, projectId: project.id, id: 'sched' }), true)
    assert.equal(await invoke('pauseSchedule', { ...scope, projectId: project.id, id: 'sched' }).then((value) => (value as { id: string }).id), 'sched-1')
    assert.equal(await invoke('stopSessionSchedules', { ...scope, projectId: project.id, sessionId: 'session-1' }), 0)

    const badScope = { scopeId: 'bad', generation: 'generation' }
    for (const [method, input] of [
      ['listScheduleRuns', { ...badScope, projectId: project.id }],
      ['updateScheduleRun', { ...badScope, projectId: project.id, runId: 'run-1', action: 'read' }],
      ['markAllScheduleRunsRead', { ...badScope, projectId: project.id }],
      ['getScheduleEventTriggers', { ...badScope, projectId: project.id }],
      ['deleteScheduleGroup', { ...badScope, projectId: project.id, groupId: 'g' }],
      ['getScheduleGroup', { ...badScope, projectId: project.id, groupId: 'g' }],
      ['createScheduleGroup', { ...badScope, projectIds: ['a', 'b'], target: { kind: 'new-session', model: { provider: 'p', model: 'm' } }, request: { title: 'T', prompt: 'P', every_seconds: 60 } }],
      ['updateScheduleEventTrigger', { ...badScope, projectId: project.id, id: 't', clearFilter: true }],
      ['deleteScheduleEventTrigger', { ...badScope, projectId: project.id, id: 't' }],
      ['cleanupScheduleWorktree', { ...badScope, projectId: project.id, runId: 'run-1' }],
    ] as const) {
      await assert.rejects(
        invoke(method as keyof typeof scheduleMethods, input),
        /本地操作未完成|Profile scope or Runtime generation expired|本机数据或工作区状态已变化/,
        `bad scope rejected for ${method}`,
      )
    }
    await assert.rejects(invoke('listScheduleRuns', { ...scope, projectId: 'missing' }), /本地操作未完成|项目不可用|项目不存在或不可访问/)
    await assert.rejects(invoke('markAllScheduleRunsRead', { ...scope, projectId: 'missing' }), /本地操作未完成|项目不可用|项目不存在或不可访问/)
    await assert.rejects(invoke('updateScheduleRun', { ...scope, projectId: project.id, runId: 'run-1', action: 'invalid' }), /Invalid request|本地操作未完成/)
    await assert.rejects(
      invoke('createSchedule', {
        ...scope,
        projectId: project.id,
        target: { kind: 'command', timeoutSeconds: 30, permissionPreset: 'read-only', networkAllowlist: ['https://evil.example.com'] },
        request: { title: 'Bad allowlist', prompt: 'echo bad', every_seconds: 60 },
      }),
      /networkAllowlist 必须是有效的域名或主机白名单列表/,
    )
    await assert.rejects(
      invoke('createSchedule', {
        ...scope,
        projectId: project.id,
        target: { kind: 'script', timeoutSeconds: 30, permissionPreset: 'read-only', networkAllowlist: ['*.com'] },
        request: { title: 'Bad allowlist', prompt: 'console.log(1)', every_seconds: 60 },
      }),
      /networkAllowlist 必须是有效的域名或主机白名单列表/,
    )

    const before = calls.length
    await assert.rejects(invoke('deleteScheduleGroup', { ...scope, projectId: 'missing', groupId: 'g' }), /本地操作未完成|项目不可用|项目不存在或不可访问|scope/)
    assert.equal(calls.length, before, 'project authorization rejects before schedule service call')
  } finally {
    dispose()
  }
})
