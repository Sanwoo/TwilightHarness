import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import type { ProcessLaunch, ProcessResult } from '@workspace/shared/capabilities'
import type { ScheduleCommandExecutionResult, ScheduleCommandPreflightResult, ScheduleCommandRuntime } from '../src/automation/schedules/schedule-runtime.ts'
import type { ManagedProcess, ProcessHost } from '../src/platform/process/process-host.ts'
import { createTrustedRecorder } from './fixtures/authorization.ts'
import { openScheduleProfileFixture } from './fixtures/schedule-profile.ts'
import { openScheduleServiceFixture, scheduleBaseNow } from './fixtures/schedule-service.ts'

const settle = async (check: () => boolean): Promise<void> => {
  for (let attempt = 0; attempt < 300; attempt++) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
  assert.fail('schedule command did not settle')
}

const quick = async <T>(promise: Promise<T>): Promise<T> => {
  const timeout = new Promise<never>((_, reject) => {
    const timer = setTimeout(() => reject(new Error('operation was blocked by slow command I/O')), 500)
    timer.unref()
  })
  return Promise.race([promise, timeout])
}

const commandTarget = (overrides: Partial<{ cwd: string; timeoutSeconds: number; permissionPreset: 'read-only' | 'workspace-write' }> = {}) => ({
  kind: 'command' as const,
  ...overrides,
  timeoutSeconds: overrides.timeoutSeconds ?? 30,
  permissionPreset: overrides.permissionPreset ?? ('read-only' as const),
})

const okResult = {
  exitCode: 0,
  output: 'done',
  durationMs: 12,
  timedOut: false,
  truncated: false,
  canceled: false,
}

const createCommandRuntime = () => {
  const preflights: import('../src/automation/schedules/schedule-runtime.ts').ScheduleCommandRequest[] = []
  const executions: {
    request: import('../src/automation/schedules/schedule-runtime.ts').ScheduleCommandRequest
    prepared: import('../src/automation/schedules/schedule-runtime.ts').ScheduleCommandPrepared
  }[] = []
  const state: {
    preflightHandler?:
      ((request: import('../src/automation/schedules/schedule-runtime.ts').ScheduleCommandRequest) => Promise<ScheduleCommandPreflightResult> | ScheduleCommandPreflightResult) | undefined
    executeHandler?:
      | ((
          request: import('../src/automation/schedules/schedule-runtime.ts').ScheduleCommandRequest,
          prepared: import('../src/automation/schedules/schedule-runtime.ts').ScheduleCommandPrepared,
        ) => Promise<ScheduleCommandExecutionResult> | ScheduleCommandExecutionResult)
      | undefined
  } = {}
  const runtime: ScheduleCommandRuntime = {
    preflight: async (request) => {
      preflights.push(request)
      if (state.preflightHandler) return state.preflightHandler(request)
      if (request.target.kind !== 'command') throw new Error('not command')
      return {
        ok: true,
        prepared: {
          cwd: '/work/project',
          policy: { mode: request.target.permissionPreset, workspaceRoot: '/work/project', additionalWritableRoots: [] },
          timeoutMs: request.target.timeoutSeconds * 1000,
        },
      }
    },
    execute: async (request, prepared) => {
      executions.push({ request, prepared })
      if (state.executeHandler) return state.executeHandler(request, prepared)
      return { ...okResult }
    },
  }
  return { runtime, preflights, executions, state }
}

const createFakeProcessHost = (overrides: Partial<ProcessResult> = {}) => {
  const starts: { launch: ProcessLaunch; signal: AbortSignal }[] = []
  const resultFor = (): ProcessResult => ({
    id: 'scheduled-host',
    pid: 1,
    status: 'completed',
    runner: 'unrestricted',
    enforcement: 'none',
    exitCode: 0,
    signal: null,
    error: null,
    cancellationReason: null,
    stdout: 'host ok',
    stderr: '',
    truncated: false,
    ...overrides,
  })
  const host: ProcessHost = {
    start: async (launch, signal, _rpc, guard) => {
      starts.push({ launch, signal })
      guard?.()
      const resolved = resultFor()
      const handle: ManagedProcess = {
        id: 'scheduled-host',
        result: Promise.resolve(resolved),
        read: () => ({ cursor: 0, truncated: false, chunks: [] }),
        input: (): void => {},
        end: (): void => {},
        cancel: async (): Promise<ProcessResult> => ({ ...resolved, status: 'cancelled', exitCode: null, cancellationReason: 'cancelled' }),
        revokeTools: async (): Promise<void> => {},
        release: async (): Promise<void> => {},
      }
      return handle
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
  return { host, starts }
}

test('command target create/update/event/group/parallel validation and parallel overlap rejection', async (context) => {
  const command = createCommandRuntime()
  const f = await openScheduleServiceFixture(context, { history: true, command: command.runtime })
  const created = await f.schedules.create(
    { projectId: 'project', target: commandTarget({ cwd: 'scripts', permissionPreset: 'workspace-write' }) },
    { title: 'Echo', prompt: 'echo hello', every_seconds: 60, policy: { jitterSeconds: 5 } },
  )
  f.schedules.suspend()
  const stored = f.task(created.id)
  assert.equal(stored.target.kind, 'command')
  if (stored.target.kind === 'command') {
    assert.equal(stored.target.cwd, 'scripts')
    assert.equal(stored.target.timeoutSeconds, 30)
    assert.equal(stored.target.permissionPreset, 'workspace-write')
  }
  assert.equal(stored.record.prompt, 'echo hello')
  assert.equal(stored.completedRuns, 0)
  assert.equal(stored.policy?.jitterSeconds, 5)
  const updated = await f.schedules.update(
    { projectId: 'project' },
    {
      id: created.id,
      expected: { record: stored.record, target: stored.target },
      prompt: 'echo updated',
      target: { kind: 'command', cwd: 'other', timeoutSeconds: 10, permissionPreset: 'read-only' },
    },
  )
  assert.equal(updated.prompt, 'echo updated')
  const after = f.task(created.id)
  assert.equal(after.target.kind === 'command' ? after.target.cwd : undefined, 'other')
  assert.equal(after.target.kind === 'command' ? after.target.timeoutSeconds : undefined, 10)
  await assert.rejects(f.schedules.update({ projectId: 'project' }, { id: created.id, expected: { record: after.record, target: after.target }, policy: { overlap: 'parallel' } }), /overlap|并行/)
  await assert.rejects(
    f.schedules.create({ projectId: 'project', target: commandTarget() }, { title: 'Bad overlap skip', prompt: 'echo hi', after_seconds: 60, policy: { overlap: 'skip' } }),
    /overlap/,
  )
  await assert.rejects(
    f.schedules.create({ projectId: 'project', target: commandTarget() }, { title: 'Bad retry', prompt: 'echo hi', after_seconds: 60, policy: { retry: { maxRetries: 1, backoffSeconds: 30 } } }),
    /retry|重试/,
  )
  await assert.rejects(
    f.schedules.update({ projectId: 'project' }, { id: created.id, expected: { record: after.record, target: after.target }, policy: { retry: { maxRetries: 1, backoffSeconds: 30 } } }),
    /retry|重试/,
  )
  const allowedCommandPolicy = await f.schedules.create(
    { projectId: 'project', target: commandTarget() },
    { title: 'Allowed command policy', prompt: 'echo policy', after_seconds: 3600, policy: { jitterSeconds: 2, expiresAt: new Date(scheduleBaseNow + 3_600_000).toISOString(), maxRuns: 2 } },
  )
  f.schedules.suspend()
  assert.deepEqual(f.task(allowedCommandPolicy.id).policy, {
    jitterSeconds: 2,
    expiresAt: new Date(scheduleBaseNow + 3_600_000).toISOString(),
    maxRuns: 2,
  })
  const eventCommand = await f.schedules.createEventTrigger({
    projectId: 'project',
    target: commandTarget() as never,
    title: 'Event command',
    prompt: 'echo event',
    serverName: 'mcp-a',
    method: 'notifications/tools/list_changed',
  })
  assert.equal(eventCommand.target.kind, 'command')
  assert.equal(eventCommand.completedRuns, 0)
  await assert.rejects(
    f.schedules.create({ projectId: 'project', target: commandTarget({ timeoutSeconds: 301 }) }, { title: 'Too long', prompt: 'echo no', after_seconds: 60 }),
    /1-300|timeoutSeconds/,
  )
  const maxTimeout = await f.schedules.create({ projectId: 'project', target: commandTarget({ timeoutSeconds: 300 }) }, { title: 'Max timeout', prompt: 'echo max', after_seconds: 3600 })
  f.schedules.suspend()
  const maxTask = f.task(maxTimeout.id)
  assert.equal(maxTask.target.kind === 'command' ? maxTask.target.timeoutSeconds : undefined, 300)
  await assert.rejects(
    f.schedules.update({ projectId: 'project' }, { id: created.id, expected: { record: after.record, target: after.target }, target: { ...commandTarget({ timeoutSeconds: 301 }), cwd: 'other' } }),
    /1-300|timeoutSeconds/,
  )
  const trigger = await f.schedules.createEventTrigger({
    projectId: 'project',
    target: { kind: 'session', sessionId: 'session-1' },
    title: 'Event',
    prompt: 'Handle',
    serverName: 'mcp-a',
    method: 'notifications/tools/list_changed',
  })
  const updatedEvent = await f.schedules.updateEventTrigger({ projectId: 'project', id: trigger.id, target: commandTarget() as never, prompt: 'echo event updated' })
  assert.equal(updatedEvent.target.kind, 'command')
  await assert.rejects(
    f.schedules.createGroup({ projectIds: ['project-a', 'project-b'], target: commandTarget() as never, request: { title: 'Group cmd', prompt: 'echo', every_seconds: 60 } }),
    /仅支持新建会话/,
  )
})

test('command timer drive preflights, commits pendingLaunch, executes externally, and writes bounded command history', async (context) => {
  const command = createCommandRuntime()
  const f = await openScheduleServiceFixture(context, { history: true, command: command.runtime })
  const record = await f.schedules.create(
    { projectId: 'project', target: commandTarget({ cwd: 'scripts', timeoutSeconds: 45, permissionPreset: 'workspace-write' }) },
    { title: 'Timer command', prompt: 'echo run', every_seconds: 60 },
  )
  f.schedules.suspend()
  f.setNow(scheduleBaseNow + 60_000)
  f.schedules.requestDrive()
  await settle(() => f.task(record.id).runs.length === 1 && f.task(record.id).pendingLaunch === undefined)
  assert.equal(command.preflights.length, 1)
  assert.equal(command.preflights[0]!.command, 'echo run')
  assert.equal(command.preflights[0]!.scheduleId, record.id)
  assert.equal(command.executions.length, 1)
  assert.equal(command.executions[0]!.prepared.cwd, '/work/project')
  assert.equal(command.executions[0]!.prepared.timeoutMs, 45_000)
  assert.equal(command.executions[0]!.prepared.policy.mode, 'workspace-write')
  const task = f.task(record.id)
  assert.equal(task.status, 'active')
  assert.equal(task.completedRuns, 1)
  assert.equal(task.record.scheduledAt, '2026-01-01T00:02:00.000Z')
  assert.equal(task.pendingLaunch, undefined)
  assert.equal(task.runs[0]!.status, 'launched')
  assert.equal(task.runs[0]!.source, 'timer')
  const history = f.records().find((entry) => entry.scheduleId === record.id)!
  assert.equal(history.status, 'launched')
  assert.deepEqual(history.command, { exitCode: 0, output: 'done', durationMs: 12, timedOut: false, truncated: false })
})

test('command non-zero exit and timeout record failed runs/history without auto retry', async (context) => {
  const failing = createCommandRuntime()
  failing.state.executeHandler = async () => ({ ...okResult, exitCode: 2, output: 'failed output', durationMs: 7 })
  const f = await openScheduleServiceFixture(context, { history: true, command: failing.runtime })
  const record = await f.schedules.create({ projectId: 'project', target: commandTarget() }, { title: 'Failing command', prompt: 'exit 2', every_seconds: 60 })
  f.schedules.suspend()
  f.setNow(scheduleBaseNow + 60_000)
  f.schedules.requestDrive()
  await settle(() => f.task(record.id).runs.length === 1 && f.task(record.id).pendingLaunch === undefined)
  const task = f.task(record.id)
  assert.equal(task.runs[0]!.status, 'failed')
  assert.equal(task.runs[0]!.reason, '命令失败')
  assert.match(task.runs[0]!.detail ?? '', /退出码 2/)
  assert.equal(task.retryState, undefined, 'command failures never auto retry')
  assert.equal(task.status, 'active')
  assert.equal(task.record.scheduledAt, '2026-01-01T00:02:00.000Z')
  const history = f.records().find((entry) => entry.scheduleId === record.id)!
  assert.equal(history.status, 'failed')
  assert.equal(history.command?.exitCode, 2)
  assert.equal(history.command?.output, 'failed output')
  f.setNow(scheduleBaseNow + 90_000)
  f.schedules.requestDrive()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(failing.executions.length, 1, 'command failure does not create retryState')

  const timedOut = createCommandRuntime()
  timedOut.state.executeHandler = async () => ({ exitCode: null, output: 'timeout output', durationMs: 100, timedOut: true, truncated: true, canceled: true })
  const f2 = await openScheduleServiceFixture(context, { history: true, command: timedOut.runtime })
  const timeoutRecord = await f2.schedules.create({ projectId: 'project', target: commandTarget({ timeoutSeconds: 1 }) }, { title: 'Timeout', prompt: 'sleep 99', every_seconds: 60 })
  f2.schedules.suspend()
  f2.setNow(scheduleBaseNow + 60_000)
  f2.schedules.requestDrive()
  await settle(() => f2.task(timeoutRecord.id).runs.length === 1 && f2.task(timeoutRecord.id).pendingLaunch === undefined)
  const timeoutHistory = f2.records().find((entry) => entry.scheduleId === timeoutRecord.id)!
  assert.equal(f2.task(timeoutRecord.id).runs[0]!.status, 'failed')
  assert.equal(f2.task(timeoutRecord.id).runs[0]!.reason, '命令超时')
  assert.equal(timeoutHistory.command?.timedOut, true)
  assert.equal(timeoutHistory.command?.truncated, true)
  assert.equal(timeoutHistory.command?.exitCode, null)
})

test('command preflight failure fails closed inactive without executing, pending, or retrying', async (context) => {
  const command = createCommandRuntime()
  command.state.preflightHandler = async () => ({ ok: false, reason: '工作目录不可用', detail: '目录不在授权范围' })
  const f = await openScheduleServiceFixture(context, { history: true, command: command.runtime })
  const record = await f.schedules.create({ projectId: 'project', target: commandTarget() }, { title: 'Bad cwd command', prompt: 'echo nope', every_seconds: 60 })
  f.schedules.suspend()
  f.setNow(scheduleBaseNow + 60_000)
  f.schedules.requestDrive()
  await settle(() => f.task(record.id).runs.length === 1)
  const task = f.task(record.id)
  assert.equal(task.status, 'inactive')
  assert.equal(task.pendingLaunch, undefined)
  assert.equal(task.retryState, undefined)
  assert.equal(task.completedRuns, 0)
  assert.equal(task.runs[0]!.status, 'failed')
  assert.equal(task.runs[0]!.reason, '工作目录不可用')
  assert.equal(command.executions.length, 0)
  assert.equal(f.records().find((entry) => entry.scheduleId === record.id)?.status, 'failed')
})

test('command runNow executes manual commands without timer accounting and respects pending overlap', async (context) => {
  const command = createCommandRuntime()
  const f = await openScheduleServiceFixture(context, { history: true, command: command.runtime })
  const periodic = await f.schedules.create({ projectId: 'project', target: commandTarget() }, { title: 'Manual command', prompt: 'echo manual', every_seconds: 60 })
  const scheduled = f.task(periodic.id).record.scheduledAt
  const run = await f.schedules.runNow({ projectId: 'project' }, periodic.id)
  assert.equal(run.status, 'launched')
  assert.equal(run.source, 'manual')
  const task = f.task(periodic.id)
  assert.equal(task.status, 'active')
  assert.equal(task.record.scheduledAt, scheduled)
  assert.equal(task.completedRuns, 0)
  assert.equal(task.pendingLaunch, undefined)
  assert.equal(command.executions.length, 1)
  const history = f.records().find((entry) => entry.scheduleId === periodic.id)!
  assert.equal(history.source, 'manual')
  assert.equal(history.command?.exitCode, 0)

  const once = await f.schedules.create({ projectId: 'project', target: commandTarget() }, { title: 'One shot command', prompt: 'echo once', after_seconds: 60 })
  const onceRun = await f.schedules.runNow({ projectId: 'project' }, once.id)
  assert.equal(onceRun.status, 'launched')
  assert.equal(f.task(once.id).status, 'inactive')
  assert.equal(f.task(once.id).completedRuns, 0)
  assert.equal(command.executions.length, 2)
  await assert.rejects(f.schedules.runNow({ projectId: 'project' }, once.id), /停用|结束/)

  let release!: () => void
  let waitedResolve!: () => void
  const waited = new Promise<void>((resolve) => {
    waitedResolve = resolve
  })
  command.state.executeHandler = async () => {
    waitedResolve()
    await new Promise<void>((resolve) => {
      release = resolve
    })
    return { ...okResult }
  }
  const pendingRun = f.schedules.runNow({ projectId: 'project' }, periodic.id)
  await quick(waited)
  assert.ok(f.task(periodic.id).pendingLaunch)
  await assert.rejects(f.schedules.runNow({ projectId: 'project' }, periodic.id), /启动中|稍后/)
  release()
  const completed = await pendingRun
  assert.equal(completed.status, 'launched')
  assert.equal(f.task(periodic.id).pendingLaunch, undefined)
  assert.equal(f.task(periodic.id).completedRuns, 0)
})

test('command suspend aborts the process signal, leaves pendingLaunch, and recovery records startup interruption without retry', async (context) => {
  const command = createCommandRuntime()
  let release!: () => void
  let waitedResolve!: () => void
  const waited = new Promise<void>((resolve) => {
    waitedResolve = resolve
  })
  let executeSignal: AbortSignal | undefined
  command.state.executeHandler = async (request) => {
    executeSignal = request.signal
    waitedResolve()
    await new Promise<void>((resolve) => {
      release = resolve
    })
    return { exitCode: null, output: '', durationMs: 0, timedOut: false, truncated: false, canceled: true }
  }
  const f = await openScheduleServiceFixture(context, { history: true, command: command.runtime })
  const record = await f.schedules.create({ projectId: 'project', target: commandTarget() }, { title: 'Suspend command', prompt: 'echo slow', every_seconds: 60 })
  f.schedules.suspend()
  f.setNow(scheduleBaseNow + 60_000)
  f.schedules.requestDrive()
  await quick(waited)
  assert.ok(f.task(record.id).pendingLaunch)
  assert.equal(executeSignal?.aborted, false)
  f.schedules.suspend()
  assert.equal(executeSignal?.aborted, true)
  release()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(f.task(record.id).runs.length, 0, 'cancelled generation must not commit command result')
  assert.equal(f.records().length, 0)
  assert.ok(f.task(record.id).pendingLaunch)
  f.schedules.requestDrive()
  await settle(() => f.task(record.id).pendingLaunch === undefined && f.task(record.id).runs.length === 1)
  const recovered = f.task(record.id)
  assert.equal(recovered.runs[0]!.status, 'failed')
  assert.equal(recovered.runs[0]!.reason, '启动中断')
  assert.equal(recovered.retryState, undefined)
  assert.equal(command.executions.length, 1, 'recovery must not re-execute the command')
  assert.equal(f.records().find((entry) => entry.scheduleId === record.id)?.reason, '启动中断')
})

test('command runtime dispose aborts without waiting hanging execute and writes nothing after close', async (context) => {
  const command = createCommandRuntime()
  let release!: () => void
  let waitedResolve!: () => void
  const waited = new Promise<void>((resolve) => {
    waitedResolve = resolve
  })
  command.state.executeHandler = async () => {
    waitedResolve()
    await new Promise<void>((resolve) => {
      release = resolve
    })
    return { ...okResult }
  }
  const f = await openScheduleServiceFixture(context, { history: true, command: command.runtime })
  const record = await f.schedules.create({ projectId: 'project', target: commandTarget() }, { title: 'Dispose command', prompt: 'echo hang', every_seconds: 60 })
  f.schedules.suspend()
  f.setNow(scheduleBaseNow + 60_000)
  f.schedules.requestDrive()
  await quick(waited)
  const disposed = await quick(f.schedules.dispose().then(() => true))
  assert.equal(disposed, true)
  release()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(f.task(record.id).runs.length, 0)
  assert.equal(f.records().length, 0)
  assert.ok(f.task(record.id).pendingLaunch)
})

test('command guard failure reports authorization failure instead of cancellation', async (context) => {
  const command = createCommandRuntime()
  command.state.executeHandler = async () => ({
    exitCode: null,
    output: '',
    durationMs: 0,
    timedOut: false,
    truncated: false,
    canceled: true,
    guardFailed: true,
    error: 'Authorization check failed.',
  })
  const f = await openScheduleServiceFixture(context, { history: true, command: command.runtime })
  const record = await f.schedules.create({ projectId: 'project', target: commandTarget() }, { title: 'Guard failure', prompt: 'echo guarded', every_seconds: 60 })
  f.schedules.suspend()
  f.setNow(scheduleBaseNow + 60_000)
  f.schedules.requestDrive()
  await settle(() => f.task(record.id).runs.length === 1 && f.task(record.id).pendingLaunch === undefined)
  const task = f.task(record.id)
  assert.equal(task.runs[0]!.status, 'failed')
  assert.equal(task.runs[0]!.reason, '授权检查失败')
  assert.match(task.runs[0]!.detail ?? '', /Authorization check failed/)
  assert.equal(task.retryState, undefined)
  const history = f.records().find((entry) => entry.scheduleId === record.id)!
  assert.equal(history.status, 'failed')
  assert.equal(history.reason, '授权检查失败')
  assert.equal(history.command?.exitCode, null)
})

test('command timer final claim rechecks expiry after async preflight and records skipped history immediately', async (context) => {
  const command = createCommandRuntime()
  let release!: () => void
  let waitedResolve!: () => void
  const waited = new Promise<void>((resolve) => {
    waitedResolve = resolve
  })
  command.state.preflightHandler = async () => {
    waitedResolve()
    await new Promise<void>((resolve) => {
      release = resolve
    })
    return {
      ok: true,
      prepared: { cwd: '/work/project', policy: { mode: 'read-only', workspaceRoot: '/work/project', additionalWritableRoots: [] }, timeoutMs: 1000 },
    }
  }
  const f = await openScheduleServiceFixture(context, { history: true, command: command.runtime })
  const record = await f.schedules.create(
    { projectId: 'project', target: commandTarget() },
    { title: 'Expired during preflight', prompt: 'echo late', every_seconds: 60, policy: { expiresAt: new Date(scheduleBaseNow + 70_000).toISOString() } },
  )
  f.schedules.suspend()
  f.setNow(scheduleBaseNow + 60_000)
  f.schedules.requestDrive()
  await quick(waited)
  f.setNow(scheduleBaseNow + 70_000)
  release()
  await settle(() => f.task(record.id).runs.length === 1)
  const task = f.task(record.id)
  assert.equal(command.executions.length, 0)
  assert.equal(task.status, 'inactive')
  assert.equal(task.pendingLaunch, undefined)
  assert.equal(task.completedRuns, 0)
  assert.equal(task.runs[0]!.status, 'skipped')
  assert.equal(task.runs[0]!.reason, 'expired')
  assert.equal(f.records().find((entry) => entry.scheduleId === record.id)?.status, 'skipped')
})

test('command timer preflight race with manual runNow preserves manual pendingLaunch and does not launch twice', async (context) => {
  const command = createCommandRuntime()
  let releasePreflight!: () => void
  let preflightStartedResolve!: () => void
  const preflightStarted = new Promise<void>((resolve) => {
    preflightStartedResolve = resolve
  })
  let calls = 0
  command.state.preflightHandler = async () => {
    calls++
    if (calls === 1) {
      preflightStartedResolve()
      await new Promise<void>((resolve) => {
        releasePreflight = resolve
      })
    }
    return {
      ok: true,
      prepared: { cwd: '/work/project', policy: { mode: 'read-only', workspaceRoot: '/work/project', additionalWritableRoots: [] }, timeoutMs: 1000 },
    }
  }
  let releaseExecute!: () => void
  let executeStartedResolve!: () => void
  const executeStarted = new Promise<void>((resolve) => {
    executeStartedResolve = resolve
  })
  let executeCalls = 0
  command.state.executeHandler = async () => {
    executeCalls++
    if (executeCalls === 1) {
      executeStartedResolve()
      await new Promise<void>((resolve) => {
        releaseExecute = resolve
      })
    }
    return { ...okResult }
  }
  const f = await openScheduleServiceFixture(context, { history: true, command: command.runtime })
  const record = await f.schedules.create({ projectId: 'project', target: commandTarget() }, { title: 'Command race', prompt: 'echo race', after_seconds: 60 })
  f.schedules.suspend()
  f.setNow(scheduleBaseNow + 60_000)
  f.schedules.requestDrive()
  await quick(preflightStarted)
  const manualPromise = f.schedules.runNow({ projectId: 'project' }, record.id)
  await quick(executeStarted)
  const pending = f.task(record.id).pendingLaunch!
  assert.equal(pending.source, 'manual')
  assert.equal(f.task(record.id).status, 'inactive')
  await assert.rejects(f.schedules.runNow({ projectId: 'project' }, record.id), /启动中|稍后/)
  releasePreflight()
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(executeCalls, 1)
  assert.equal(f.task(record.id).pendingLaunch?.runId, pending.runId)
  assert.equal(f.task(record.id).runs.length, 0, 'timer must abort without writing a skipped run')
  releaseExecute()
  const run = await manualPromise
  assert.equal(run.status, 'launched')
  await settle(() => f.task(record.id).pendingLaunch === undefined && f.task(record.id).runs.length === 1)
  assert.equal(executeCalls, 1)
  assert.equal(f.task(record.id).runs[0]!.source, 'manual')
  f.schedules.requestDrive()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(executeCalls, 1, 'consumed one-shot must not be relaunched by timer')
})

test('manual command preflight race sees timer pendingLaunch and skips without clearing it', async (context) => {
  const command = createCommandRuntime()
  let releaseManualPreflight!: () => void
  let manualPreflightStartedResolve!: () => void
  const manualPreflightStarted = new Promise<void>((resolve) => {
    manualPreflightStartedResolve = resolve
  })
  let preflightCalls = 0
  command.state.preflightHandler = async () => {
    preflightCalls++
    if (preflightCalls === 1) {
      manualPreflightStartedResolve()
      await new Promise<void>((resolve) => {
        releaseManualPreflight = resolve
      })
    }
    return {
      ok: true,
      prepared: { cwd: '/work/project', policy: { mode: 'read-only', workspaceRoot: '/work/project', additionalWritableRoots: [] }, timeoutMs: 1000 },
    }
  }
  let releaseTimerExecute!: () => void
  let timerExecuteStartedResolve!: () => void
  const timerExecuteStarted = new Promise<void>((resolve) => {
    timerExecuteStartedResolve = resolve
  })
  let executeCalls = 0
  command.state.executeHandler = async () => {
    executeCalls++
    if (executeCalls === 1) {
      timerExecuteStartedResolve()
      await new Promise<void>((resolve) => {
        releaseTimerExecute = resolve
      })
    }
    return { ...okResult }
  }
  const f = await openScheduleServiceFixture(context, { history: true, command: command.runtime })
  const record = await f.schedules.create({ projectId: 'project', target: commandTarget() }, { title: 'Command reverse race', prompt: 'echo reverse', every_seconds: 60 })
  await new Promise((resolve) => setTimeout(resolve, 20))
  f.setNow(scheduleBaseNow + 60_000)
  const manualPromise = f.schedules.runNow({ projectId: 'project' }, record.id)
  await quick(manualPreflightStarted)
  f.schedules.requestDrive()
  await quick(timerExecuteStarted)
  const timerPending = f.task(record.id).pendingLaunch!
  assert.equal(timerPending.source, 'timer')
  releaseManualPreflight()
  const manualRun = await manualPromise
  assert.equal(manualRun.status, 'skipped')
  assert.equal(manualRun.reason, '日程重叠')
  assert.equal(f.task(record.id).pendingLaunch?.runId, timerPending.runId)
  assert.equal(f.task(record.id).runs.length, 1)
  assert.equal(f.task(record.id).runs[0]!.source, 'manual')
  assert.equal(f.task(record.id).runs[0]!.status, 'skipped')
  releaseTimerExecute()
  await settle(() => f.task(record.id).pendingLaunch === undefined && f.task(record.id).runs.length === 2)
  const task = f.task(record.id)
  assert.equal(executeCalls, 1)
  assert.equal(
    task.runs.some((entry) => entry.source === 'timer' && entry.status === 'launched'),
    true,
  )
  assert.equal(task.status, 'active')
  assert.equal(task.record.scheduledAt, '2026-01-01T00:02:00.000Z')
  assert.equal(task.completedRuns, 1)
})

test('manual command crossing scheduledAt triggers the next timer occurrence after completion', async (context) => {
  const command = createCommandRuntime()
  let releaseManual!: () => void
  let manualStartedResolve!: () => void
  const manualStarted = new Promise<void>((resolve) => {
    manualStartedResolve = resolve
  })
  let calls = 0
  command.state.executeHandler = async () => {
    calls++
    if (calls === 1) {
      manualStartedResolve()
      await new Promise<void>((resolve) => {
        releaseManual = resolve
      })
    }
    return { ...okResult }
  }
  const f = await openScheduleServiceFixture(context, { history: true, command: command.runtime })
  const record = await f.schedules.create({ projectId: 'project', target: commandTarget() }, { title: 'Manual crossing', prompt: 'echo cross', every_seconds: 60 })
  const runPromise = f.schedules.runNow({ projectId: 'project' }, record.id)
  await quick(manualStarted)
  f.setNow(scheduleBaseNow + 60_000)
  releaseManual()
  const run = await runPromise
  assert.equal(run.status, 'launched')
  await settle(() => f.task(record.id).runs.length === 2 && f.task(record.id).pendingLaunch === undefined)
  const task = f.task(record.id)
  assert.equal(command.executions.length, 2, 'manual completion must re-arm and fire the scheduled timer occurrence')
  assert.equal(task.runs.filter((entry) => entry.source === 'manual').length, 1)
  assert.equal(task.runs.filter((entry) => entry.source === 'timer').length, 1)
  assert.equal(task.completedRuns, 1, 'only the timer execution counts completedRuns')
  assert.equal(task.record.scheduledAt, '2026-01-01T00:02:00.000Z')
})

test('host command revoke during execution cancels process and records failed history', async (context) => {
  const starts: { guard: (() => void) | undefined }[] = []
  let cancelledReason: string | undefined
  const deferred = Promise.withResolvers<ProcessResult>()
  const host: ProcessHost = {
    start: async (_launch, _signal, _rpc, guard) => {
      starts.push({ guard })
      return {
        id: 'revoke-host',
        result: deferred.promise,
        read: () => ({ cursor: 0, truncated: false, chunks: [] }),
        input: (): void => {},
        end: (): void => {},
        cancel: async (reason?: string): Promise<ProcessResult> => {
          cancelledReason = reason
          const result: ProcessResult = {
            id: 'revoke-host',
            pid: 1,
            status: 'cancelled',
            runner: 'unrestricted',
            enforcement: 'none',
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
  const f = await openScheduleProfileFixture(context, { processHost: host })
  const record = await f.schedules.create({ projectId: f.project.id, target: commandTarget() }, { title: 'Revoke command', prompt: 'echo slow', every_seconds: 60 })
  f.setNow(scheduleBaseNow + 60_000)
  f.schedules.requestDrive()
  await settle(() => starts.length === 1)
  const snapshot = f.resources.snapshot()
  const permissions = snapshot.projects.find((row) => row.id === f.project.id)!.permissions
  await f.resources.permissions({ ...f.resources.scope, projectId: f.project.id, expectedRevision: snapshot.revision, permissions: { ...permissions, fileAccess: false } })
  assert.throws(() => starts[0]!.guard?.(), /文件访问权限|授权|revision|scope/i)
  await new Promise((resolve) => setTimeout(resolve, 650))
  await settle(() => cancelledReason !== undefined)
  await settle(() => f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === record.id)?.runs.length === 1)
  const task = f.schedules.list({ projectId: f.project.id }).tasks.find((entry) => entry.record.id === record.id)!
  assert.equal(task.runs[0]!.status, 'failed')
  assert.equal(task.runs[0]!.reason, '授权检查失败')
  const history = (await f.schedules.listRuns({ projectId: f.project.id, limit: 10 })).records.find((entry) => entry.scheduleId === record.id)!
  assert.equal(history.status, 'failed')
  assert.equal(history.reason, '授权检查失败')
  assert.equal(history.command?.exitCode, null)
})

test('host command preflight authorizes cwd/preset/timeout, guarded confirmations bind policy and command, update/reconfirm/run work', async (context) => {
  const fake = createFakeProcessHost()
  const f = await openScheduleProfileFixture(context, { processHost: fake.host })
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) } as never
  const { createScheduleGuarded, updateScheduleGuarded, reconfirmScheduleGuarded, runScheduleGuarded } = await import('../src/app/privileged-actions/index.ts')
  const { requests, trusted } = createTrustedRecorder(() => true)
  const subdir = join(f.folder, 'scripts')
  await mkdir(subdir, { recursive: true })
  const expiresAt = new Date(Date.now() + 3_600_000).toISOString()

  // Command schedules only need project file access, not modelSend.
  const snapshot = f.resources.snapshot()
  const permissions = snapshot.projects.find((row) => row.id === f.project.id)!.permissions
  await f.resources.permissions({ ...f.resources.scope, projectId: f.project.id, expectedRevision: snapshot.revision, permissions: { ...permissions, modelSend: false } })
  const beforeInvalidRequests = requests.length
  await assert.rejects(
    createScheduleGuarded(
      controller,
      trusted,
      {
        ...f.resources.scope,
        projectId: f.project.id,
        target: commandTarget({ timeoutSeconds: 301 }),
        request: { title: 'Too long guarded', prompt: 'echo too long', after_seconds: 60 },
      },
      { allowFakeModel: true },
    ),
    /1-300|timeoutSeconds/,
  )
  assert.equal(requests.length, beforeInvalidRequests, 'invalid command timeout is rejected before confirmation')

  const created = await createScheduleGuarded(
    controller,
    trusted,
    {
      ...f.resources.scope,
      projectId: f.project.id,
      target: commandTarget({ cwd: 'scripts', timeoutSeconds: 20, permissionPreset: 'read-only' }),
      request: {
        title: 'Host command',
        prompt: 'echo host',
        every_seconds: 60,
        policy: { jitterSeconds: 4, expiresAt, maxRuns: 3 },
      },
    },
    { allowFakeModel: true },
  )
  const createDetail = requests.at(-1)?.detail ?? ''
  assert.match(createDetail, /固定 Shell 命令/)
  assert.match(createDetail, /固定命令（JSON）：/)
  assert.match(createDetail, /"echo host"/)
  assert.match(createDetail, /工作目录（cwd）：scripts/)
  assert.match(createDetail, /超时时间：20 秒/)
  assert.match(createDetail, /允许 1-300 秒/)
  assert.match(createDetail, /沙箱权限预设：read-only/)
  assert.match(createDetail, /"jitterSeconds":4/)
  assert.doesNotMatch(createDetail, /"retry"|"overlap"/)
  assert.match(createDetail, /不会创建模型会话/)
  assert.match(createDetail, /不会自动发送模型请求/)
  const createdTask = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)!
  assert.equal(createdTask.target.kind, 'command')
  assert.equal(createdTask.policy?.maxRuns, 3)

  f.setNow(scheduleBaseNow + 65_000)
  f.schedules.requestDrive()
  await settle(() => f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)?.runs.length === 1)
  assert.equal(fake.starts.length, 1)
  assert.ok(fake.starts[0]!.launch.cwd.replaceAll('\\', '/').endsWith('/ScheduleProfile/scripts'))
  assert.equal(fake.starts[0]!.launch.policy.mode, 'read-only')
  assert.equal(fake.starts[0]!.launch.timeoutMs, 20_000)
  assert.equal(fake.starts[0]!.launch.pty, false)
  const history = await f.schedules.listRuns({ projectId: f.project.id, status: 'launched', limit: 10 })
  const record = history.records.find((entry) => entry.scheduleId === created.id)!
  assert.equal(record.command?.exitCode, 0)
  assert.equal(record.command?.output, 'host ok')

  const current = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)!
  await updateScheduleGuarded(
    controller,
    trusted,
    {
      ...f.resources.scope,
      projectId: f.project.id,
      request: {
        id: created.id,
        expected: { record: current.record, target: current.target },
        prompt: 'echo updated host',
        target: { kind: 'command', cwd: 'scripts', timeoutSeconds: 15, permissionPreset: 'workspace-write' },
        policy: { maxRuns: 5 },
      },
    },
    { allowFakeModel: true },
  )
  const updateDetail = requests.at(-1)?.detail ?? ''
  assert.match(updateDetail, /当前固定命令（JSON）：/)
  assert.match(updateDetail, /新固定命令（JSON）：/)
  assert.match(updateDetail, /"echo updated host"/)
  assert.match(updateDetail, /超时时间：20 秒 → 15 秒/)
  assert.match(updateDetail, /允许 1-300 秒/)
  assert.match(updateDetail, /沙箱权限预设：read-only → workspace-write/)
  assert.match(updateDetail, /新调度策略（JSON）：/)
  const updated = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)!
  assert.equal(updated.record.prompt, 'echo updated host')
  assert.equal(updated.target.kind === 'command' ? updated.target.permissionPreset : undefined, 'workspace-write')
  assert.deepEqual(updated.policy, { maxRuns: 5 })

  await f.schedules.pause({ projectId: f.project.id }, created.id)
  const paused = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)!
  const reconfirmed = await reconfirmScheduleGuarded(
    controller,
    trusted,
    { ...f.resources.scope, projectId: f.project.id, request: { id: created.id, expected: { record: paused.record, target: paused.target } } },
    { allowFakeModel: true },
  )
  assert.equal(requests.at(-1)?.title, '重新确认并启用固定 Shell 命令日程')
  assert.match(requests.at(-1)?.detail ?? '', /固定命令（JSON）：/)
  assert.match(requests.at(-1)?.detail ?? '', /沙箱权限预设：workspace-write/)
  assert.equal(reconfirmed.id, created.id)
  assert.equal(f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)!.status, 'active')

  const run = await runScheduleGuarded(controller, trusted, { ...f.resources.scope, projectId: f.project.id, id: created.id }, { allowFakeModel: true })
  assert.equal(run.status, 'launched')
  assert.equal(requests.at(-1)?.title, '立即运行固定 Shell 命令日程')
  assert.match(requests.at(-1)?.detail ?? '', /工作目录（cwd）：scripts/)
  assert.match(requests.at(-1)?.detail ?? '', /沙箱权限预设：workspace-write/)
  assert.equal(fake.starts.length, 2)

  // Outside-grant absolute cwd fails closed at run preflight and deactivates.
  await f.schedules.pause({ projectId: f.project.id }, created.id)
  const outside = join(f.directory, 'outside-command')
  await mkdir(outside, { recursive: true })
  const bad = await f.schedules.create({ projectId: f.project.id, target: commandTarget({ cwd: outside }) }, { title: 'Outside cwd', prompt: 'echo bad', after_seconds: 5 })
  f.setNow(scheduleBaseNow + 130_000)
  f.schedules.requestDrive()
  await settle(() => f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === bad.id)?.runs.length === 1)
  const badTask = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === bad.id)!
  assert.equal(badTask.status, 'inactive')
  assert.equal(badTask.runs[0]!.status, 'failed')
  assert.equal(badTask.runs[0]!.reason, '工作目录不可用')
  assert.equal(fake.starts.length, 2, 'unauthorized cwd must not spawn a process')
})

test('host rejects missing processHost and missing file access for command targets', async (context) => {
  const f = await openScheduleProfileFixture(context)
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) } as never
  const { createScheduleGuarded } = await import('../src/app/privileged-actions/index.ts')
  const { trusted } = createTrustedRecorder(() => true)
  await assert.rejects(
    createScheduleGuarded(
      controller,
      trusted,
      {
        ...f.resources.scope,
        projectId: f.project.id,
        target: commandTarget(),
        request: { title: 'No host', prompt: 'echo no', after_seconds: 60 },
      },
      { allowFakeModel: true },
    ),
    /进程执行宿主不可用/,
  )
  const snapshot = f.resources.snapshot()
  const permissions = snapshot.projects.find((row) => row.id === f.project.id)!.permissions
  await f.resources.permissions({ ...f.resources.scope, projectId: f.project.id, expectedRevision: snapshot.revision, permissions: { ...permissions, fileAccess: false } })
  await assert.rejects(
    createScheduleGuarded(
      controller,
      trusted,
      {
        ...f.resources.scope,
        projectId: f.project.id,
        target: commandTarget(),
        request: { title: 'No file access', prompt: 'echo no', after_seconds: 60 },
      },
      { allowFakeModel: true },
    ),
    /文件访问权限未授权/,
  )
})
