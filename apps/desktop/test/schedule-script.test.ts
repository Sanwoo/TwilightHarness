import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ProcessLaunch, ProcessResult } from '@workspace/shared/capabilities'
import { scheduleJitterOffsetMs, type ScheduleTask } from '@workspace/shared/schedules'
import type { ScheduleScriptExecutionResult, ScheduleScriptPreflightResult, ScheduleScriptRuntime } from '../src/automation/schedules/schedule-runtime.ts'
import type { ManagedProcess, ProcessHost } from '../src/platform/process/process-host.ts'
import { createTrustedRecorder } from './fixtures/authorization.ts'
import { openScheduleProfileFixture } from './fixtures/schedule-profile.ts'
import { openScheduleServiceFixture, scheduleBaseNow } from './fixtures/schedule-service.ts'

const settle = async (check: () => boolean): Promise<void> => {
  for (let attempt = 0; attempt < 400; attempt++) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
  assert.fail('schedule script did not settle')
}

const quick = async <T>(promise: Promise<T>): Promise<T> => {
  const timeout = new Promise<never>((_, reject) => {
    const timer = setTimeout(() => reject(new Error('operation was blocked by slow script I/O')), 500)
    timer.unref()
  })
  return Promise.race([promise, timeout])
}

const scriptTarget = (overrides: Partial<{ timeoutSeconds: number; permissionPreset: 'read-only' | 'workspace-write' }> = {}) => ({
  kind: 'script' as const,
  timeoutSeconds: overrides.timeoutSeconds ?? 30,
  permissionPreset: overrides.permissionPreset ?? ('read-only' as const),
})

const okResult: ScheduleScriptExecutionResult = {
  exitCode: 0,
  output: 'done',
  durationMs: 12,
  timedOut: false,
  truncated: false,
  canceled: false,
}

const createScriptRuntime = () => {
  const preflights: import('../src/automation/schedules/schedule-runtime.ts').ScheduleScriptRequest[] = []
  const executions: {
    request: import('../src/automation/schedules/schedule-runtime.ts').ScheduleScriptRequest
    prepared: import('../src/automation/schedules/schedule-runtime.ts').ScheduleScriptPrepared
  }[] = []
  const state: {
    preflightHandler?:
      ((request: import('../src/automation/schedules/schedule-runtime.ts').ScheduleScriptRequest) => Promise<ScheduleScriptPreflightResult> | ScheduleScriptPreflightResult) | undefined
    executeHandler?:
      | ((
          request: import('../src/automation/schedules/schedule-runtime.ts').ScheduleScriptRequest,
          prepared: import('../src/automation/schedules/schedule-runtime.ts').ScheduleScriptPrepared,
        ) => Promise<ScheduleScriptExecutionResult> | ScheduleScriptExecutionResult)
      | undefined
  } = {}
  const runtime: ScheduleScriptRuntime = {
    preflight: async (request) => {
      preflights.push(request)
      if (state.preflightHandler) return state.preflightHandler(request)
      if (request.target.kind !== 'script') throw new Error('not script')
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

const createFakeScriptHost = (overrides: Partial<ProcessResult> = {}) => {
  const starts: { program: string; options: { cwd: string; policy: import('@workspace/shared/capabilities').ProcessPolicy; timeoutMs: number }; signal: AbortSignal }[] = []
  const resultFor = (): ProcessResult => ({
    id: 'scheduled-script-host',
    pid: 1,
    status: 'completed',
    runner: 'unrestricted',
    enforcement: 'none',
    exitCode: 0,
    signal: null,
    error: null,
    cancellationReason: null,
    stdout: 'script host ok',
    stderr: '',
    truncated: false,
    ...overrides,
  })
  const host: ProcessHost = {
    start: async (_launch: ProcessLaunch): Promise<ManagedProcess> => {
      throw new Error('start unused')
    },
    startNode: async (program, options, signal, _rpc, guard) => {
      starts.push({ program, options, signal })
      guard?.()
      const resolved = resultFor()
      return {
        id: 'scheduled-script-host',
        result: Promise.resolve(resolved),
        read: () => ({ cursor: 0, truncated: false, chunks: [] }),
        input: (): void => {},
        end: (): void => {},
        cancel: async (): Promise<ProcessResult> => ({ ...resolved, status: 'cancelled', exitCode: null, cancellationReason: 'cancelled' }),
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
  return { host, starts }
}

test('script target create/update/delete/policy validation and group/session exclusions', async (context) => {
  const script = createScriptRuntime()
  const f = await openScheduleServiceFixture(context, { history: true, script: script.runtime })
  const created = await f.schedules.create(
    { projectId: 'project', target: scriptTarget({ timeoutSeconds: 45, permissionPreset: 'workspace-write' }) },
    { title: 'Script', prompt: 'console.log("hello")', every_seconds: 60, policy: { jitterSeconds: 5, expiresAt: new Date(scheduleBaseNow + 3_600_000).toISOString(), maxRuns: 2 } },
  )
  f.schedules.suspend()
  const stored = f.task(created.id)
  assert.equal(stored.target.kind, 'script')
  if (stored.target.kind === 'script') {
    assert.equal(stored.target.timeoutSeconds, 45)
    assert.equal(stored.target.permissionPreset, 'workspace-write')
  }
  assert.equal(stored.record.prompt, 'console.log("hello")')
  assert.equal(stored.completedRuns, 0)
  assert.equal(stored.policy?.jitterSeconds, 5)
  const updated = await f.schedules.update(
    { projectId: 'project' },
    {
      id: created.id,
      expected: { record: stored.record, target: stored.target },
      prompt: 'console.log("updated")',
      target: { kind: 'script', timeoutSeconds: 10, permissionPreset: 'read-only' },
    },
  )
  assert.equal(updated.prompt, 'console.log("updated")')
  const after = f.task(created.id)
  assert.equal(after.target.kind === 'script' ? after.target.timeoutSeconds : undefined, 10)
  assert.equal(after.target.kind === 'script' ? after.target.permissionPreset : undefined, 'read-only')
  for (const policy of [{ overlap: 'skip' as const }, { overlap: 'parallel' as const }, { retry: { maxRetries: 1, backoffSeconds: 30 } }]) {
    await assert.rejects(f.schedules.update({ projectId: 'project' }, { id: created.id, expected: { record: after.record, target: after.target }, policy }), /overlap|retry|重叠|重试/)
    await assert.rejects(f.schedules.create({ projectId: 'project', target: scriptTarget() }, { title: 'Bad policy', prompt: 'console.log(1)', after_seconds: 60, policy }), /overlap|retry|重叠|重试/)
  }
  await assert.rejects(
    f.schedules.create({ projectId: 'project', target: scriptTarget({ timeoutSeconds: 301 }) }, { title: 'Too long', prompt: 'console.log(1)', after_seconds: 60 }),
    /1-300|timeoutSeconds/,
  )
  await assert.rejects(f.schedules.create({ projectId: 'project', target: { ...scriptTarget(), cwd: 'scripts' } as never }, { title: 'Bad cwd', prompt: 'console.log(1)', after_seconds: 60 }), /cwd/)
  const maxTimeout = await f.schedules.create({ projectId: 'project', target: scriptTarget({ timeoutSeconds: 300 }) }, { title: 'Max timeout', prompt: 'console.log(300)', after_seconds: 3600 })
  f.schedules.suspend()
  assert.equal(f.task(maxTimeout.id).target.kind === 'script' ? (f.task(maxTimeout.id).target as { timeoutSeconds: number }).timeoutSeconds : undefined, 300)
  await assert.rejects(
    f.schedules.createGroup({ projectIds: ['a', 'b'], target: scriptTarget() as never, request: { title: 'Group script', prompt: 'console.log(1)', every_seconds: 60 } }),
    /仅支持新建会话/,
  )
  assert.equal(await f.schedules.stopSession('session-1'), 0)
  assert.equal(await f.schedules.removeSession('session-1'), 0)
  assert.ok(
    f.schedules.list({ projectId: 'project' }).tasks.some((row) => row.record.id === created.id),
    'session cleanup must not remove script schedules',
  )
  assert.equal(f.task(created.id).target.kind, 'script')
  const once = await f.schedules.create({ projectId: 'project', target: scriptTarget() }, { title: 'Once script', prompt: 'console.log("once")', after_seconds: 60 })
  const run = await f.schedules.runNow({ projectId: 'project' }, once.id)
  assert.equal(run.status, 'launched')
  assert.equal(f.task(once.id).status, 'inactive')
  assert.equal(f.task(once.id).completedRuns, 0)
})

test('script timer drive preflights, commits pendingLaunch, executes through runtime, and writes executionKind history', async (context) => {
  const script = createScriptRuntime()
  const f = await openScheduleServiceFixture(context, { history: true, script: script.runtime })
  const record = await f.schedules.create(
    { projectId: 'project', target: scriptTarget({ timeoutSeconds: 45, permissionPreset: 'workspace-write' }) },
    { title: 'Timer script', prompt: 'console.log("run")', every_seconds: 60 },
  )
  f.schedules.suspend()
  f.setNow(scheduleBaseNow + 60_000)
  f.schedules.requestDrive()
  await settle(() => f.task(record.id).runs.length === 1 && f.task(record.id).pendingLaunch === undefined)
  assert.equal(script.preflights.length, 1)
  assert.equal(script.preflights[0]!.script, 'console.log("run")')
  assert.equal(script.preflights[0]!.scheduleId, record.id)
  assert.equal(script.executions.length, 1)
  assert.equal(script.executions[0]!.prepared.timeoutMs, 45_000)
  assert.equal(script.executions[0]!.prepared.policy.mode, 'workspace-write')
  const task = f.task(record.id)
  assert.equal(task.status, 'active')
  assert.equal(task.completedRuns, 1)
  assert.equal(task.record.scheduledAt, '2026-01-01T00:02:00.000Z')
  assert.equal(task.runs[0]!.status, 'launched')
  const history = f.records().find((entry) => entry.scheduleId === record.id)!
  assert.equal(history.status, 'launched')
  assert.equal(history.executionKind, 'script')
  assert.deepEqual(history.command, { exitCode: 0, output: 'done', durationMs: 12, timedOut: false, truncated: false })
})

test('script nonzero exit, timeout, cancel, guard failure and preflight failure record failed history without auto retry', async (context) => {
  const failures: { name: string; result: Partial<ScheduleScriptExecutionResult>; reason: string; detail: RegExp; inactive?: boolean }[] = [
    { name: 'nonzero', result: { exitCode: 2, output: 'failed output', durationMs: 7 }, reason: '脚本失败', detail: /退出码 2/ },
    { name: 'timeout', result: { exitCode: null, output: 'timeout output', durationMs: 100, timedOut: true, truncated: true, canceled: true }, reason: '脚本超时', detail: /固定脚本执行失败/ },
    { name: 'cancel', result: { exitCode: null, output: '', durationMs: 1, timedOut: false, truncated: false, canceled: true }, reason: '脚本已取消', detail: /固定脚本/ },
    {
      name: 'guard',
      result: { exitCode: null, output: '', durationMs: 1, timedOut: false, truncated: false, canceled: true, guardFailed: true, error: 'Authorization check failed.' },
      reason: '授权检查失败',
      detail: /Authorization/,
    },
  ]
  for (const failure of failures) {
    const script = createScriptRuntime()
    script.state.executeHandler = async () => ({ ...okResult, ...failure.result })
    const f = await openScheduleServiceFixture(context, { history: true, script: script.runtime })
    const record = await f.schedules.create({ projectId: 'project', target: scriptTarget() }, { title: failure.name, prompt: 'console.log(1)', every_seconds: 60 })
    f.schedules.suspend()
    f.setNow(scheduleBaseNow + 60_000)
    f.schedules.requestDrive()
    await settle(() => f.task(record.id).runs.length === 1 && f.task(record.id).pendingLaunch === undefined)
    const task = f.task(record.id)
    assert.equal(task.runs[0]!.status, 'failed')
    assert.equal(task.runs[0]!.reason, failure.reason)
    assert.match(task.runs[0]!.detail ?? '', failure.detail)
    assert.equal(task.retryState, undefined)
    assert.equal(task.status, 'active')
    const history = f.records().find((entry) => entry.scheduleId === record.id)!
    assert.equal(history.status, 'failed')
    assert.equal(history.executionKind, 'script')
    assert.ok(history.command)
    f.setNow(scheduleBaseNow + 90_000)
    f.schedules.requestDrive()
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(script.executions.length, 1, 'script failures never auto retry')
  }

  const preflightFail = createScriptRuntime()
  preflightFail.state.preflightHandler = async () => ({ ok: false, reason: '工作目录不可用', detail: '目录不在授权范围' })
  const f2 = await openScheduleServiceFixture(context, { history: true, script: preflightFail.runtime })
  const bad = await f2.schedules.create({ projectId: 'project', target: scriptTarget() }, { title: 'Bad script cwd', prompt: 'console.log(1)', every_seconds: 60 })
  f2.schedules.suspend()
  f2.setNow(scheduleBaseNow + 60_000)
  f2.schedules.requestDrive()
  await settle(() => f2.task(bad.id).runs.length === 1)
  assert.equal(f2.task(bad.id).status, 'inactive')
  assert.equal(f2.task(bad.id).runs[0]!.status, 'failed')
  assert.equal(f2.task(bad.id).runs[0]!.reason, '工作目录不可用')
  assert.equal(preflightFail.executions.length, 0)

  const f3 = await openScheduleServiceFixture(context, { history: true })
  const missing = await f3.schedules.create({ projectId: 'project', target: scriptTarget() }, { title: 'No script runtime', prompt: 'console.log(1)', every_seconds: 60 })
  f3.schedules.suspend()
  f3.setNow(scheduleBaseNow + 60_000)
  f3.schedules.requestDrive()
  await settle(() => f3.task(missing.id).runs.length === 1)
  assert.equal(f3.task(missing.id).status, 'inactive')
  assert.equal(f3.task(missing.id).runs[0]!.status, 'failed')
  assert.equal(f3.task(missing.id).runs[0]!.reason, '执行器不可用')
})

test('script manual runNow, one-shot consumption, pending overlap and crossing scheduledAt are consistent with command', async (context) => {
  const script = createScriptRuntime()
  const f = await openScheduleServiceFixture(context, { history: true, script: script.runtime })
  const periodic = await f.schedules.create({ projectId: 'project', target: scriptTarget() }, { title: 'Manual script', prompt: 'console.log("manual")', every_seconds: 60 })
  const scheduled = f.task(periodic.id).record.scheduledAt
  const run = await f.schedules.runNow({ projectId: 'project' }, periodic.id)
  assert.equal(run.status, 'launched')
  assert.equal(f.task(periodic.id).record.scheduledAt, scheduled)
  assert.equal(f.task(periodic.id).completedRuns, 0)
  assert.equal(script.executions.length, 1)
  const history = f.records().find((entry) => entry.scheduleId === periodic.id)!
  assert.equal(history.source, 'manual')
  assert.equal(history.executionKind, 'script')

  let release!: () => void
  let waitedResolve!: () => void
  const waited = new Promise<void>((resolve) => {
    waitedResolve = resolve
  })
  let calls = 0
  script.state.executeHandler = async () => {
    calls++
    if (calls === 1) {
      waitedResolve()
      await new Promise<void>((resolve) => {
        release = resolve
      })
    }
    return { ...okResult }
  }
  const runPromise = f.schedules.runNow({ projectId: 'project' }, periodic.id)
  await quick(waited)
  assert.ok(f.task(periodic.id).pendingLaunch)
  await assert.rejects(f.schedules.runNow({ projectId: 'project' }, periodic.id), /启动中|稍后/)
  f.setNow(scheduleBaseNow + 60_000)
  release()
  assert.equal((await runPromise).status, 'launched')
  await settle(() => f.task(periodic.id).runs.length === 3 && f.task(periodic.id).pendingLaunch === undefined)
  const task = f.task(periodic.id)
  assert.equal(script.executions.length, 3, 'manual completion re-arms timer for next occurrence')
  assert.equal(task.runs.filter((entry) => entry.source === 'manual').length, 2)
  assert.equal(task.runs.filter((entry) => entry.source === 'timer').length, 1)
  assert.equal(task.completedRuns, 1)
  assert.equal(task.record.scheduledAt, '2026-01-01T00:02:00.000Z')
})

test('script suspend and dispose abort in-flight execution, recovery records startup interruption without retry', async (context) => {
  const script = createScriptRuntime()
  let release!: () => void
  let waitedResolve!: () => void
  const waited = new Promise<void>((resolve) => {
    waitedResolve = resolve
  })
  let executeSignal: AbortSignal | undefined
  script.state.executeHandler = async (request) => {
    executeSignal = request.signal
    waitedResolve()
    await new Promise<void>((resolve) => {
      release = resolve
    })
    return { exitCode: null, output: '', durationMs: 0, timedOut: false, truncated: false, canceled: true }
  }
  const f = await openScheduleServiceFixture(context, { history: true, script: script.runtime })
  const record = await f.schedules.create({ projectId: 'project', target: scriptTarget() }, { title: 'Suspend script', prompt: 'console.log("slow")', every_seconds: 60 })
  f.schedules.suspend()
  f.setNow(scheduleBaseNow + 61_000)
  f.schedules.requestDrive()
  await quick(waited)
  assert.ok(f.task(record.id).pendingLaunch)
  f.schedules.suspend()
  assert.equal(executeSignal?.aborted, true)
  release()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(f.task(record.id).runs.length, 0)
  assert.equal(f.records().length, 0)
  f.schedules.requestDrive()
  await settle(() => f.task(record.id).pendingLaunch === undefined && f.task(record.id).runs.length === 1)
  const task = f.task(record.id)
  assert.equal(task.runs[0]!.status, 'failed')
  assert.equal(task.runs[0]!.reason, '启动中断')
  assert.equal(task.retryState, undefined)
  assert.equal(script.executions.length, 1)

  const script2 = createScriptRuntime()
  let release2!: () => void
  let waited2Resolve!: () => void
  const waited2 = new Promise<void>((resolve) => {
    waited2Resolve = resolve
  })
  script2.state.executeHandler = async () => {
    waited2Resolve()
    await new Promise<void>((resolve) => {
      release2 = resolve
    })
    return { ...okResult }
  }
  const f2 = await openScheduleServiceFixture(context, { history: true, script: script2.runtime })
  const disposeRecord = await f2.schedules.create({ projectId: 'project', target: scriptTarget() }, { title: 'Dispose script', prompt: 'console.log("hang")', every_seconds: 60 })
  f2.schedules.suspend()
  f2.setNow(scheduleBaseNow + 61_000)
  f2.schedules.requestDrive()
  await quick(waited2)
  const disposed = await quick(f2.schedules.dispose().then(() => true))
  assert.equal(disposed, true)
  release2()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(f2.task(disposeRecord.id).runs.length, 0)
  assert.equal(f2.records().length, 0)
  assert.ok(f2.task(disposeRecord.id).pendingLaunch)
})

test('script timer and manual preflight race preserves manual pendingLaunch without duplicate execution', async (context) => {
  const script = createScriptRuntime()
  let releasePreflight!: () => void
  let preflightStartedResolve!: () => void
  const preflightStarted = new Promise<void>((resolve) => {
    preflightStartedResolve = resolve
  })
  let preflights = 0
  script.state.preflightHandler = async () => {
    preflights++
    if (preflights === 1) {
      preflightStartedResolve()
      await new Promise<void>((resolve) => {
        releasePreflight = resolve
      })
    }
    return { ok: true, prepared: { cwd: '/work/project', policy: { mode: 'read-only', workspaceRoot: '/work/project', additionalWritableRoots: [] }, timeoutMs: 1000 } }
  }
  let releaseExecute!: () => void
  let executeStartedResolve!: () => void
  const executeStarted = new Promise<void>((resolve) => {
    executeStartedResolve = resolve
  })
  let executions = 0
  script.state.executeHandler = async () => {
    executions++
    if (executions === 1) {
      executeStartedResolve()
      await new Promise<void>((resolve) => {
        releaseExecute = resolve
      })
    }
    return { ...okResult }
  }
  const f = await openScheduleServiceFixture(context, { history: true, script: script.runtime })
  const record = await f.schedules.create({ projectId: 'project', target: scriptTarget() }, { title: 'Script race', prompt: 'console.log(1)', after_seconds: 60 })
  f.schedules.suspend()
  f.setNow(scheduleBaseNow + 60_000)
  f.schedules.requestDrive()
  await quick(preflightStarted)
  const manualPromise = f.schedules.runNow({ projectId: 'project' }, record.id)
  await quick(executeStarted)
  const pending = f.task(record.id).pendingLaunch!
  assert.equal(pending.source, 'manual')
  releasePreflight()
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(executions, 1)
  assert.equal(f.task(record.id).pendingLaunch?.runId, pending.runId)
  assert.equal(f.task(record.id).runs.length, 0)
  releaseExecute()
  assert.equal((await manualPromise).status, 'launched')
  await settle(() => f.task(record.id).pendingLaunch === undefined && f.task(record.id).runs.length === 1)
  assert.equal(executions, 1)
})

test('real createSchedules host runs script through startNode with cwd/policy/timeout and guarded confirmations bind script + policy', async (context) => {
  const fake = createFakeScriptHost()
  const f = await openScheduleProfileFixture(context, { processHost: fake.host })
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) } as never
  const { createScheduleGuarded, updateScheduleGuarded, reconfirmScheduleGuarded, runScheduleGuarded } = await import('../src/app/privileged-actions/index.ts')
  const { requests, trusted } = createTrustedRecorder(() => true)
  const expiresAt = new Date(Date.now() + 3_600_000).toISOString()
  const created = await createScheduleGuarded(
    controller,
    trusted,
    {
      ...f.resources.scope,
      projectId: f.project.id,
      target: scriptTarget({ timeoutSeconds: 20, permissionPreset: 'read-only' }),
      request: { title: 'Host script', prompt: 'console.log("host")', every_seconds: 60, policy: { jitterSeconds: 4, expiresAt, maxRuns: 3 } },
    },
    { allowFakeModel: true },
  )
  const createDetail = requests.at(-1)?.detail ?? ''
  assert.match(createDetail, /固定脚本/)
  assert.match(createDetail, /固定脚本（JSON）：/)
  assert.match(createDetail, /console\.log/)
  assert.match(createDetail, /工作目录（cwd）：/)
  assert.match(createDetail, /超时时间：20 秒/)
  assert.match(createDetail, /允许 1-300 秒/)
  assert.match(createDetail, /沙箱权限预设：read-only/)
  assert.match(createDetail, /不会创建模型会话/)
  assert.match(createDetail, /受监督 Node 沙箱/)
  assert.match(createDetail, /输出/)
  assert.match(createDetail, /"jitterSeconds":4/)
  assert.equal(f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)!.target.kind, 'script')

  f.setNow(scheduleBaseNow + 65_000)
  f.schedules.requestDrive()
  await settle(() => f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)?.runs.length === 1)
  assert.equal(fake.starts.length, 1)
  assert.equal(fake.starts[0]!.program, 'console.log("host")')
  assert.ok(fake.starts[0]!.options.cwd.replaceAll('\\', '/').endsWith('/ScheduleProfile'))
  assert.equal(fake.starts[0]!.options.policy.mode, 'read-only')
  assert.equal(fake.starts[0]!.options.timeoutMs, 20_000)
  const history = (await f.schedules.listRuns({ projectId: f.project.id, limit: 10 })).records.find((entry) => entry.scheduleId === created.id)!
  assert.equal(history.executionKind, 'script')
  assert.equal(history.command?.exitCode, 0)
  assert.equal(history.command?.output, 'script host ok')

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
        prompt: 'console.log("updated")',
        target: scriptTarget({ timeoutSeconds: 15, permissionPreset: 'workspace-write' }),
        policy: { maxRuns: 5 },
      },
    },
    { allowFakeModel: true },
  )
  const updateDetail = requests.at(-1)?.detail ?? ''
  assert.match(updateDetail, /当前固定脚本（JSON）：/)
  assert.match(updateDetail, /新固定脚本（JSON）：/)
  assert.match(updateDetail, /超时时间：20 秒 → 15 秒/)
  assert.match(updateDetail, /沙箱权限预设：read-only → workspace-write/)
  assert.match(updateDetail, /新调度策略（JSON）：/)
  const updated = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)!
  assert.equal(updated.record.prompt, 'console.log("updated")')
  assert.equal(updated.policy?.maxRuns, 5)

  await f.schedules.pause({ projectId: f.project.id }, created.id)
  const paused = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)!
  await reconfirmScheduleGuarded(
    controller,
    trusted,
    { ...f.resources.scope, projectId: f.project.id, request: { id: created.id, expected: { record: paused.record, target: paused.target } } },
    { allowFakeModel: true },
  )
  assert.equal(requests.at(-1)?.title, '重新确认并启用固定脚本日程')
  assert.match(requests.at(-1)?.detail ?? '', /固定脚本（JSON）：/)
  assert.match(requests.at(-1)?.detail ?? '', /沙箱权限预设：workspace-write/)

  const run = await runScheduleGuarded(controller, trusted, { ...f.resources.scope, projectId: f.project.id, id: created.id }, { allowFakeModel: true })
  assert.equal(run.status, 'launched')
  assert.equal(requests.at(-1)?.title, '立即运行固定脚本日程')
  assert.match(requests.at(-1)?.detail ?? '', /固定脚本（JSON）：/)
  assert.match(requests.at(-1)?.detail ?? '', /沙箱权限预设：workspace-write/)
  assert.equal(fake.starts.length, 2, 'runNow crossing scheduledAt may also fire timer after completion')
})

test('host script guard revoke during execution cancels supervised process and records authorization failure', async (context) => {
  const starts: { guard: (() => void) | undefined }[] = []
  let cancelledReason: string | undefined
  const deferred = Promise.withResolvers<ProcessResult>()
  const host: ProcessHost = {
    start: async (_launch: ProcessLaunch): Promise<ManagedProcess> => {
      throw new Error('start unused')
    },
    startNode: async (_program, _options, _signal, _rpc, guard) => {
      starts.push({ guard })
      return {
        id: 'revoke-script-host',
        result: deferred.promise,
        read: () => ({ cursor: 0, truncated: false, chunks: [] }),
        input: (): void => {},
        end: (): void => {},
        cancel: async (reason?: string): Promise<ProcessResult> => {
          cancelledReason = reason
          const result: ProcessResult = {
            id: 'revoke-script-host',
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
  const record = await f.schedules.create({ projectId: f.project.id, target: scriptTarget() }, { title: 'Revoke script', prompt: 'console.log("slow")', every_seconds: 60 })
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
  assert.equal(history.executionKind, 'script')
  assert.equal(history.reason, '授权检查失败')
})

test('host rejects missing processHost, fileAccess, unauthorized timeout/policy and missing workspace preflight for script schedules', async (context) => {
  const f = await openScheduleProfileFixture(context)
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) } as never
  const { createScheduleGuarded } = await import('../src/app/privileged-actions/index.ts')
  const { trusted } = createTrustedRecorder(() => true)
  await assert.rejects(
    createScheduleGuarded(
      controller,
      trusted,
      { ...f.resources.scope, projectId: f.project.id, target: scriptTarget(), request: { title: 'No host', prompt: 'console.log(1)', after_seconds: 60 } },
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
      { ...f.resources.scope, projectId: f.project.id, target: scriptTarget(), request: { title: 'No file access', prompt: 'console.log(1)', after_seconds: 60 } },
      { allowFakeModel: true },
    ),
    /文件访问权限未授权/,
  )
  const fake = createFakeScriptHost()
  const f2 = await openScheduleProfileFixture(context, { processHost: fake.host })
  const c2 = { use: async <T>(operation: (value: typeof f2.resources) => T | Promise<T>): Promise<T> => operation(f2.resources) } as never
  await assert.rejects(
    createScheduleGuarded(
      c2,
      trusted,
      { ...f2.resources.scope, projectId: f2.project.id, target: scriptTarget({ timeoutSeconds: 301 }), request: { title: 'Too long', prompt: 'console.log(1)', after_seconds: 60 } },
      { allowFakeModel: true },
    ),
    /1-300|timeoutSeconds/,
  )
  await assert.rejects(
    createScheduleGuarded(
      c2,
      trusted,
      {
        ...f2.resources.scope,
        projectId: f2.project.id,
        target: scriptTarget(),
        request: { title: 'Bad policy', prompt: 'console.log(1)', after_seconds: 60, policy: { retry: { maxRetries: 1, backoffSeconds: 30 } } },
      },
      { allowFakeModel: true },
    ),
    /retry|重试/,
  )
  const originalCwd = f2.resources.workspace.cwd
  f2.resources.workspace.cwd = () => undefined
  const missing = await f2.schedules.create({ projectId: f2.project.id, target: scriptTarget() }, { title: 'Missing workspace', prompt: 'console.log(1)', after_seconds: 5 })
  f2.setNow(scheduleBaseNow + 5_000)
  f2.schedules.requestDrive()
  await settle(() => f2.schedules.list({ projectId: f2.project.id }).tasks.find((row) => row.record.id === missing.id)?.runs.length === 1)
  const failedTask = f2.schedules.list({ projectId: f2.project.id }).tasks.find((row) => row.record.id === missing.id)!
  assert.equal(failedTask.status, 'inactive')
  assert.equal(failedTask.runs[0]!.status, 'failed')
  assert.equal(failedTask.runs[0]!.reason, '工作目录不可用')
  assert.equal(fake.starts.length, 0, 'missing workspace must fail preflight without spawning a script')
  f2.resources.workspace.cwd = originalCwd
})

const scriptTask = (id: string, overrides: Partial<ScheduleTask> = {}): ScheduleTask => ({
  projectId: 'project',
  target: scriptTarget(),
  record: { id, title: id, prompt: 'console.log("policy")', kind: 'every', everySeconds: 60, scheduledAt: '2026-01-01T00:01:00.000Z' },
  completedRuns: 0,
  status: 'active',
  deliveries: [],
  earlierRecordsPruned: false,
  runs: [],
  ...overrides,
})

test('script domain jitter/expiresAt/maxRuns policy skips, final claim rechecks and reconfirm rejection', async (context) => {
  const scheduledAt = '2026-01-01T00:01:00.000Z'
  let jitterSeconds = 1
  let offset = 0
  for (let candidate = 1; candidate <= 3600; candidate++) {
    const value = scheduleJitterOffsetMs('script-jitter', scheduledAt, candidate)
    if (value > 0 && value < 60_000) {
      jitterSeconds = candidate
      offset = value
      break
    }
  }
  assert.ok(offset > 0, 'test needs a deterministic positive jitter offset')
  const script = createScriptRuntime()
  const f = await openScheduleServiceFixture(context, {
    history: true,
    script: script.runtime,
    initial: {
      revision: 1,
      tasks: [
        scriptTask('script-jitter', { policy: { jitterSeconds } }),
        scriptTask('script-expired', { policy: { expiresAt: new Date(scheduleBaseNow + 60_000).toISOString() } }),
        scriptTask('script-capped', { policy: { maxRuns: 1 } }),
      ],
    },
  })
  f.setNow(scheduleBaseNow + 60_000)
  f.schedules.requestDrive()
  await settle(() => script.executions.some((entry) => entry.request.scheduleId === 'script-capped'))
  await settle(() => f.task('script-capped').pendingLaunch === undefined)
  assert.equal(
    script.executions.some((entry) => entry.request.scheduleId === 'script-jitter'),
    false,
    'jitter delays script firing beyond scheduledAt',
  )
  assert.equal(
    script.executions.some((entry) => entry.request.scheduleId === 'script-expired'),
    false,
    'expired script must not preflight or execute',
  )
  const expired = f.task('script-expired')
  assert.equal(expired.status, 'inactive')
  assert.equal(expired.runs[0]!.status, 'skipped')
  assert.equal(expired.runs[0]!.reason, 'expired')
  const capped = f.task('script-capped')
  assert.equal(capped.status, 'inactive', 'maxRuns=1 final script run executes then deactivates')
  assert.equal(capped.completedRuns, 1)
  assert.equal(capped.runs[0]!.status, 'launched')
  assert.equal(f.records().find((entry) => entry.scheduleId === 'script-expired')?.status, 'skipped')
  assert.equal(f.records().find((entry) => entry.scheduleId === 'script-expired')?.reason, 'expired')

  f.setNow(scheduleBaseNow + 60_000 + offset)
  f.schedules.requestDrive()
  await settle(() => script.executions.some((entry) => entry.request.scheduleId === 'script-jitter'))
  await settle(() => f.task('script-jitter').pendingLaunch === undefined)
  const jitterTask = f.task('script-jitter')
  assert.equal(jitterTask.runs[0]!.status, 'launched')
  assert.equal(jitterTask.runs[0]!.occurrenceAt, scheduledAt)
  assert.equal(jitterTask.runs[0]!.startedAt, new Date(scheduleBaseNow + 60_000 + offset).toISOString())
  assert.equal(jitterTask.record.scheduledAt, '2026-01-01T00:02:00.000Z')
  assert.equal(jitterTask.completedRuns, 1)
  f.setNow(scheduleBaseNow + 200_000)
  const before = script.executions.length
  f.schedules.requestDrive()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(script.executions.filter((entry) => entry.request.scheduleId === 'script-capped').length, 1, 'maxRuns-inactive script never executes again')
  assert.ok(script.executions.length >= before)

  await assert.rejects(f.schedules.reconfirm({ projectId: 'project' }, { id: 'script-expired', expected: { record: expired.record, target: expired.target } }), /过期/)
  await assert.rejects(f.schedules.reconfirm({ projectId: 'project' }, { id: 'script-capped', expected: { record: capped.record, target: capped.target } }), /最大运行次数/)
})

test('script timer final claim rechecks expiresAt and maxRuns after async preflight without executing', async (context) => {
  const runScenario = async (kind: 'expired' | 'maxRuns') => {
    const script = createScriptRuntime()
    let release!: () => void
    let waitedResolve!: () => void
    const waited = new Promise<void>((resolve) => {
      waitedResolve = resolve
    })
    script.state.preflightHandler = async () => {
      waitedResolve()
      await new Promise<void>((resolve) => {
        release = resolve
      })
      return { ok: true, prepared: { cwd: '/work/project', policy: { mode: 'read-only', workspaceRoot: '/work/project', additionalWritableRoots: [] }, timeoutMs: 1000 } }
    }
    const record = {
      ...scriptTask(kind === 'expired' ? 'script-claim-expired' : 'script-claim-capped'),
      policy: kind === 'expired' ? { expiresAt: new Date(scheduleBaseNow + 70_000).toISOString() } : { maxRuns: 1 },
    }
    const f = await openScheduleServiceFixture(context, { history: true, script: script.runtime, initial: { revision: 1, tasks: [record] } })
    f.setNow(scheduleBaseNow + 60_000)
    f.schedules.requestDrive()
    await quick(waited)
    if (kind === 'expired') {
      f.setNow(scheduleBaseNow + 70_000)
    } else {
      await f.store.commit(
        f.store.revision(),
        () => {},
        (state) => ({
          ...state,
          revision: state.revision + 1,
          tasks: state.tasks.map((task) => (task.record.id === record.record.id ? { ...task, completedRuns: 1 } : task)),
        }),
      )
    }
    release()
    await settle(() => f.task(record.record.id).runs.length === 1)
    const task = f.task(record.record.id)
    assert.equal(script.executions.length, 0)
    assert.equal(task.status, 'inactive')
    assert.equal(task.pendingLaunch, undefined)
    assert.equal(task.runs[0]!.status, 'skipped')
    assert.equal(task.runs[0]!.reason, kind)
    assert.equal(f.records().find((entry) => entry.scheduleId === record.record.id)?.status, 'skipped')
  }
  await runScenario('expired')
  await runScenario('maxRuns')
})

test('guarded script create/update/reconfirm/run reject binding drift before commit', async (context) => {
  const fake = createFakeScriptHost()
  const f = await openScheduleProfileFixture(context, { processHost: fake.host })
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) } as never
  const { createScheduleGuarded, updateScheduleGuarded, reconfirmScheduleGuarded, runScheduleGuarded } = await import('../src/app/privileged-actions/index.ts')
  const permissionToggle = async (permissions: { fileAccess: boolean; modelSend: boolean; browserAccess: boolean }, modelSend: boolean) => {
    const snapshot = f.resources.snapshot()
    const current = snapshot.projects.find((row) => row.id === f.project.id)!.permissions
    await f.resources.permissions({ ...f.resources.scope, projectId: f.project.id, expectedRevision: snapshot.revision, permissions: { ...current, ...permissions, modelSend } })
  }
  const currentPermissions = f.resources.snapshot().projects.find((row) => row.id === f.project.id)!.permissions
  await assert.rejects(
    createScheduleGuarded(
      controller,
      {
        confirm: async () => {
          await permissionToggle(currentPermissions, false)
          return true
        },
      },
      { ...f.resources.scope, projectId: f.project.id, target: scriptTarget(), request: { title: 'Drifted create', prompt: 'console.log(1)', after_seconds: 60 } },
      { allowFakeModel: true },
    ),
    /已变化/,
  )
  await permissionToggle(currentPermissions, true)
  assert.equal(
    f.schedules.list({ projectId: f.project.id }).tasks.some((task) => task.record.title === 'Drifted create'),
    false,
  )
  const { trusted } = createTrustedRecorder(() => true)
  const created = await createScheduleGuarded(
    controller,
    trusted,
    { ...f.resources.scope, projectId: f.project.id, target: scriptTarget(), request: { title: 'Guarded script drift', prompt: 'console.log("base")', every_seconds: 3600 } },
    { allowFakeModel: true },
  )
  const initial = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)!
  await assert.rejects(
    updateScheduleGuarded(
      controller,
      {
        confirm: async () => {
          const current = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)!
          await f.schedules.update({ projectId: f.project.id }, { id: created.id, expected: { record: current.record, target: current.target }, title: 'Changed during script prompt' })
          return true
        },
      },
      { ...f.resources.scope, projectId: f.project.id, request: { id: created.id, expected: { record: initial.record, target: initial.target }, prompt: 'console.log("changed")' } },
      { allowFakeModel: true },
    ),
    /已变化/,
  )
  assert.equal(f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)!.record.title, 'Changed during script prompt')
  await f.schedules.pause({ projectId: f.project.id }, created.id)
  const paused = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)!
  await assert.rejects(
    reconfirmScheduleGuarded(
      controller,
      {
        confirm: async () => {
          await permissionToggle(currentPermissions, false)
          return true
        },
      },
      { ...f.resources.scope, projectId: f.project.id, request: { id: created.id, expected: { record: paused.record, target: paused.target } } },
      { allowFakeModel: true },
    ),
    /已变化/,
  )
  await permissionToggle(currentPermissions, true)
  await reconfirmScheduleGuarded(
    controller,
    trusted,
    { ...f.resources.scope, projectId: f.project.id, request: { id: created.id, expected: { record: paused.record, target: paused.target } } },
    { allowFakeModel: true },
  )
  await assert.rejects(
    runScheduleGuarded(
      controller,
      {
        confirm: async () => {
          await permissionToggle(currentPermissions, false)
          return true
        },
      },
      { ...f.resources.scope, projectId: f.project.id, id: created.id },
      { allowFakeModel: true },
    ),
    /已变化/,
  )
  await permissionToggle(currentPermissions, true)
  assert.equal(fake.starts.length, 0)
})
