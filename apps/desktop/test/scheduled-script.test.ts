import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import { test } from 'node:test'
import type { ProcessOutput, ProcessPolicy, ProcessResult } from '@workspace/shared/capabilities'
import type { ManagedProcess, ProcessHost } from '../src/platform/process/process-host.ts'
import { runScheduledScript, type ScheduledScriptLaunch } from '../src/capabilities/process/scheduled-script.ts'

const policy: ProcessPolicy = { mode: 'read-only', workspaceRoot: '/tmp/work', additionalWritableRoots: [] }

const launchFor = (overrides: Partial<ScheduledScriptLaunch> = {}): ScheduledScriptLaunch => ({
  script: 'console.log("ok")',
  cwd: '/tmp/work',
  policy,
  timeoutMs: 5000,
  signal: new AbortController().signal,
  ...overrides,
})

interface RecordedStart {
  program: string
  options: { cwd: string; policy: ProcessPolicy; timeoutMs: number }
  signal: AbortSignal
  guard: (() => void) | undefined
  output: ((chunk: ProcessOutput['chunks'][number], truncated: boolean) => void) | undefined
}

interface FakeHostOptions {
  startError?: unknown
  syncStartError?: unknown
  holdCancel?: boolean
  onStart?: () => void
}

const createFakeHost = (options: FakeHostOptions = {}) => {
  const starts: RecordedStart[] = []
  const cancelCalls: string[] = []
  const started = Promise.withResolvers<void>()
  let releaseCalls = 0
  let outputCallback: ((chunk: ProcessOutput['chunks'][number], truncated: boolean) => void) | undefined
  let deferred = Promise.withResolvers<ProcessResult>()
  let settled = false
  let sequence = 0

  const resultFor = (overrides: Partial<ProcessResult>): ProcessResult => ({
    id: 'scheduled-script-fake',
    pid: 1,
    status: 'completed',
    runner: 'unrestricted',
    enforcement: 'none',
    exitCode: 0,
    signal: null,
    error: null,
    cancellationReason: null,
    stdout: '',
    stderr: '',
    truncated: false,
    ...overrides,
  })
  const resolve = (overrides: Partial<ProcessResult>): void => {
    if (settled) return
    settled = true
    deferred.resolve(resultFor(overrides))
  }
  const cancel = async (reason = 'cancelled'): Promise<ProcessResult> => {
    cancelCalls.push(reason)
    if (!settled && !options.holdCancel) {
      settled = true
      deferred.resolve(resultFor({ status: 'cancelled', exitCode: null, cancellationReason: reason }))
    }
    return deferred.promise
  }
  const emit = (text: string, stream: ProcessOutput['chunks'][number]['stream'] = 'stdout', chunkTruncated = false): void => {
    outputCallback?.({ sequence: ++sequence, stream, text }, chunkTruncated)
  }

  const startNode: ProcessHost['startNode'] = (program, launchOptions, signal, _rpc, guard, output) => {
    starts.push({ program, options: launchOptions, signal, guard, output })
    if ('syncStartError' in options) throw options.syncStartError
    if ('startError' in options) return Promise.reject(options.startError)
    outputCallback = output
    deferred = Promise.withResolvers<ProcessResult>()
    settled = false
    const handle: ManagedProcess = {
      id: 'scheduled-script-fake',
      result: deferred.promise,
      read: () => ({ cursor: 0, truncated: false, chunks: [] }),
      input: (): void => {},
      end: (): void => {},
      cancel,
      revokeTools: async (): Promise<void> => {},
      release: async (): Promise<void> => {
        releaseCalls += 1
        if (!settled) await cancel('released')
      },
    }
    options.onStart?.()
    started.resolve()
    return Promise.resolve(handle)
  }
  const host: ProcessHost = {
    start: async () => {
      throw new Error('start is not used by scheduled script tests')
    },
    startNode,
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

  return { host, starts, cancelCalls, started: started.promise, emit, resolve, releaseCalls: (): number => releaseCalls }
}

const nextTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))
const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

test('runs an inline script through ProcessHost.startNode and merges callback output', async () => {
  const fake = createFakeHost()
  const controller = new AbortController()
  const work = runScheduledScript(fake.host, launchFor({ signal: controller.signal }))
  await fake.started
  const recorded = fake.starts[0]!
  assert.equal(recorded.program, 'console.log("ok")')
  assert.deepEqual(recorded.options, { cwd: '/tmp/work', policy, timeoutMs: 5000 })
  assert.equal(recorded.guard, undefined)
  assert.equal(typeof recorded.output, 'function')
  assert.equal(recorded.signal.aborted, false)
  fake.emit('hello ')
  fake.emit('world', 'stderr')
  fake.resolve({ status: 'completed', exitCode: 0 })
  const result = await work
  assert.equal(result.exitCode, 0)
  assert.equal(result.output, 'hello world')
  assert.equal(result.timedOut, false)
  assert.equal(result.truncated, false)
  assert.equal(result.canceled, false)
  assert.equal(result.guardFailed, undefined)
  assert.equal(result.error, undefined)
  assert.equal(Number.isInteger(result.durationMs), true)
  assert.equal(fake.releaseCalls(), 1)
  assert.deepEqual(fake.cancelCalls, [])
  controller.abort(new Error('late abort after completion'))
  assert.deepEqual(fake.cancelCalls, [])
})

test('times out, cancels the process and always releases the handle', async () => {
  const fake = createFakeHost()
  const work = runScheduledScript(fake.host, launchFor({ timeoutMs: 20 }))
  await fake.started
  const result = await work
  assert.equal(result.timedOut, true)
  assert.equal(result.canceled, true)
  assert.equal(result.exitCode, null)
  assert.equal(result.error, undefined)
  assert.equal(result.durationMs >= 10, true)
  assert.equal(fake.cancelCalls.includes('timed-out'), true)
  assert.equal(fake.starts[0]!.signal.aborted, true)
  assert.equal(fake.releaseCalls(), 1)
})

test('aborting the launch signal cancels the running process and releases it', async () => {
  const controller = new AbortController()
  const fake = createFakeHost()
  const work = runScheduledScript(fake.host, launchFor({ signal: controller.signal }))
  await fake.started
  await nextTurn()
  controller.abort(new Error('stop schedule'))
  const result = await work
  assert.equal(result.canceled, true)
  assert.equal(result.timedOut, false)
  assert.equal(result.exitCode, null)
  assert.equal(result.error, undefined)
  assert.equal(fake.cancelCalls.includes('cancelled'), true)
  assert.equal(fake.starts[0]!.signal.aborted, true)
  assert.equal(fake.releaseCalls(), 1)
})

test('an already aborted signal does not start the process', async () => {
  const controller = new AbortController()
  controller.abort(new Error('already stopped'))
  const fake = createFakeHost()
  const result = await runScheduledScript(fake.host, launchFor({ signal: controller.signal }))
  assert.equal(fake.starts.length, 0)
  assert.equal(result.canceled, true)
  assert.equal(result.exitCode, null)
  assert.equal(result.output, '')
  assert.equal(fake.releaseCalls(), 0)
})

test('rejects an empty script without starting a process', async () => {
  const fake = createFakeHost()
  const result = await runScheduledScript(fake.host, launchFor({ script: '' }))
  assert.equal(fake.starts.length, 0)
  assert.equal(fake.releaseCalls(), 0)
  assert.equal(result.exitCode, null)
  assert.equal(result.canceled, false)
  assert.match(result.error ?? '', /empty/u)
})

test('rejects a script over 65536 bytes without starting a process', async () => {
  const fake = createFakeHost()
  const result = await runScheduledScript(fake.host, launchFor({ script: 'a'.repeat(65537) }))
  assert.equal(fake.starts.length, 0)
  assert.equal(fake.releaseCalls(), 0)
  assert.equal(result.exitCode, null)
  assert.equal(result.canceled, false)
  assert.match(result.error ?? '', /64 KiB/u)
})

test('guard failure cancels before start, redacts paths and secrets, and never starts the process', async () => {
  const fake = createFakeHost()
  const result = await runScheduledScript(
    fake.host,
    launchFor({
      guard: () => {
        throw new Error('file-authority-revoked at /secret/path/token with API_KEY=super-secret')
      },
    }),
  )
  assert.equal(fake.starts.length, 0)
  assert.equal(fake.releaseCalls(), 0)
  assert.equal(result.canceled, true)
  assert.equal(result.guardFailed, true)
  assert.equal(result.exitCode, null)
  assert.equal(result.timedOut, false)
  assert.equal(result.output, '')
  assert.match(result.error ?? '', /file-authority-revoked/u)
  assert.doesNotMatch(result.error ?? '', /\/secret\/path/u)
  assert.doesNotMatch(result.error ?? '', /super-secret/u)
})

test('guard failure after process start cancels the running process and returns its error', async () => {
  let calls = 0
  const fake = createFakeHost()
  const work = runScheduledScript(
    fake.host,
    launchFor({
      guard: () => {
        calls += 1
        if (calls > 1) throw new Error('schedule revoked')
      },
    }),
  )
  await fake.started
  const result = await work
  assert.equal(calls >= 2, true)
  assert.equal(typeof fake.starts[0]!.guard, 'function')
  assert.equal(result.canceled, true)
  assert.equal(result.guardFailed, true)
  assert.equal(result.exitCode, null)
  assert.match(result.error ?? '', /schedule revoked/u)
  assert.equal(fake.releaseCalls(), 1)
})

test('bounds huge output to 8000 UTF-16 characters with a truncation marker', async () => {
  const fake = createFakeHost()
  const work = runScheduledScript(fake.host, launchFor())
  await fake.started
  for (let index = 0; index < 10; index++) fake.emit('a'.repeat(8192))
  fake.emit('😀'.repeat(100))
  fake.resolve({ status: 'completed', exitCode: 0 })
  const result = await work
  assert.equal(result.truncated, true)
  assert.equal(result.output.length <= 8000, true)
  assert.equal(result.output.length, 8000)
  assert.equal(result.output.endsWith('…[truncated]'), true)
  assert.equal(result.output.startsWith('a'.repeat(100)), true)
  assert.equal(result.exitCode, 0)
  assert.equal(fake.releaseCalls(), 1)
})

test('uses ProcessResult stdout/stderr when no output callback chunks arrive', async () => {
  const first = createFakeHost()
  const work = runScheduledScript(first.host, launchFor())
  await first.started
  first.resolve({ status: 'completed', exitCode: 0, stdout: 'out', stderr: 'err' })
  const result = await work
  assert.equal(result.output, 'outerr')
  assert.equal(result.truncated, false)

  const second = createFakeHost()
  const truncatedWork = runScheduledScript(second.host, launchFor())
  await second.started
  second.resolve({ status: 'completed', exitCode: 0, stdout: 'tail', truncated: true })
  const truncatedResult = await truncatedWork
  assert.equal(truncatedResult.truncated, true)
  assert.equal(truncatedResult.output, 'tail\n…[truncated]')
})

test('preserves non-zero exit codes and maps sandbox failures to readable errors', async () => {
  const failed = createFakeHost()
  const failedWork = runScheduledScript(failed.host, launchFor())
  await failed.started
  failed.resolve({ status: 'failed', exitCode: 7, error: { code: 'PROCESS_EXIT_FAILED', message: 'Program exited with code 7' } })
  const failedResult = await failedWork
  assert.equal(failedResult.exitCode, 7)
  assert.equal(failedResult.timedOut, false)
  assert.match(failedResult.error ?? '', /code 7/u)

  const denied = createFakeHost()
  const deniedWork = runScheduledScript(denied.host, launchFor())
  await denied.started
  denied.resolve({ status: 'policy-denied', exitCode: 1, error: { code: 'SANDBOX_POLICY_DENIED', message: 'stderr mentions /secret/path' } })
  const deniedResult = await deniedWork
  assert.equal(deniedResult.exitCode, 1)
  assert.equal(deniedResult.error, 'Script was denied by the process sandbox policy.')

  const runner = createFakeHost()
  const runnerWork = runScheduledScript(runner.host, launchFor())
  await runner.started
  runner.resolve({ status: 'runner-failed', exitCode: null, error: { code: 'RUNNER_KEY=secret-value', message: 'leak /private/var/x' } })
  const runnerResult = await runnerWork
  assert.equal(runnerResult.exitCode, null)
  assert.equal(runnerResult.error, 'Scheduled script failed (RUNNER_KEY=[redacted]).')
})

test('redacts ProcessHost.startNode errors without leaking paths', async () => {
  const fake = createFakeHost({ startError: new Error('spawn failed at /private/var/folders/x/node ENOENT') })
  const result = await runScheduledScript(fake.host, launchFor())
  assert.equal(result.canceled, false)
  assert.equal(result.guardFailed, undefined)
  assert.equal(result.exitCode, null)
  assert.equal(result.timedOut, false)
  assert.match(result.error ?? '', /spawn failed at \[path\] ENOENT/u)
  assert.doesNotMatch(result.error ?? '', /\/private\/var/u)
  assert.equal(fake.releaseCalls(), 0)
})

test('synchronously thrown startNode errors clean up timers and abort listeners and redact secrets', async () => {
  const controller = new AbortController()
  let guardCalls = 0
  const fake = createFakeHost({
    syncStartError: new Error('start failed /secret/path Authorization: Bearer auth-token Bearer bare-token ?token=querysecret API_KEY=raw-secret'),
  })
  const result = await runScheduledScript(
    fake.host,
    launchFor({
      timeoutMs: 20,
      signal: controller.signal,
      guard: () => {
        guardCalls += 1
      },
    }),
  )
  assert.equal(fake.starts.length, 1)
  assert.equal(result.exitCode, null)
  assert.equal(result.canceled, false)
  assert.equal(result.timedOut, false)
  assert.match(result.error ?? '', /start failed/u)
  assert.doesNotMatch(result.error ?? '', /\/secret\/path/u)
  assert.doesNotMatch(result.error ?? '', /auth-token/u)
  assert.doesNotMatch(result.error ?? '', /bare-token/u)
  assert.doesNotMatch(result.error ?? '', /querysecret/u)
  assert.doesNotMatch(result.error ?? '', /raw-secret/u)
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
  assert.equal(guardCalls, 1)
  assert.equal(fake.starts[0]!.signal.aborted, false)
  await delay(60)
  assert.equal(fake.starts[0]!.signal.aborted, false)
  assert.equal(guardCalls, 1)
  assert.equal(fake.releaseCalls(), 0)
  assert.deepEqual(fake.cancelCalls, [])
})

test('polling guard failure cancels the running process, reports guardFailed and clears the poll timer', async () => {
  const fake = createFakeHost()
  let calls = 0
  const work = runScheduledScript(
    fake.host,
    launchFor({
      guard: () => {
        calls += 1
        if (calls >= 3) throw new Error('project permission revoked at /secret/path/token')
      },
    }),
  )
  const result = await work
  assert.equal(calls, 3)
  assert.equal(result.guardFailed, true)
  assert.equal(result.canceled, true)
  assert.equal(result.timedOut, false)
  assert.equal(result.exitCode, null)
  assert.match(result.error ?? '', /project permission revoked/u)
  assert.doesNotMatch(result.error ?? '', /\/secret\/path/u)
  assert.equal(fake.cancelCalls.includes('guard-failed'), true)
  assert.equal(fake.releaseCalls(), 1)
  await delay(600)
  assert.equal(calls, 3)
  assert.deepEqual(fake.cancelCalls, ['guard-failed'])
})

test('successful completion clears the guard poll timer', async () => {
  const fake = createFakeHost()
  let calls = 0
  const work = runScheduledScript(
    fake.host,
    launchFor({
      guard: () => {
        calls += 1
      },
    }),
  )
  await fake.started
  await nextTurn()
  fake.resolve({ status: 'completed', exitCode: 0 })
  const result = await work
  assert.equal(result.guardFailed, undefined)
  assert.equal(calls, 2)
  assert.equal(fake.releaseCalls(), 1)
  await delay(600)
  assert.equal(calls, 2)
})

test('external cancellation clears the timeout timer and late timeout never marks timedOut', async () => {
  const controller = new AbortController()
  const fake = createFakeHost({ holdCancel: true })
  const work = runScheduledScript(fake.host, launchFor({ timeoutMs: 25, signal: controller.signal }))
  await fake.started
  await nextTurn()
  controller.abort(new Error('stop schedule'))
  assert.deepEqual(fake.cancelCalls, ['cancelled'])
  await delay(60)
  assert.deepEqual(fake.cancelCalls, ['cancelled'])
  fake.resolve({ status: 'cancelled', exitCode: null, cancellationReason: 'cancelled' })
  const result = await work
  assert.equal(result.timedOut, false)
  assert.equal(result.canceled, true)
  assert.equal(result.exitCode, null)
  assert.equal(result.error, undefined)
  assert.equal(fake.releaseCalls(), 1)
})

test('signal aborted as ProcessHost.startNode resolves still returns a clean canceled result', async () => {
  const controller = new AbortController()
  let abortedAtStart = false
  const fake = createFakeHost({
    onStart: () => {
      queueMicrotask(() => {
        abortedAtStart = true
        controller.abort(new Error('abort on start resolve'))
      })
    },
  })
  const result = await runScheduledScript(fake.host, launchFor({ signal: controller.signal }))
  assert.equal(abortedAtStart, true)
  assert.equal(fake.starts.length, 1)
  assert.equal(result.canceled, true)
  assert.equal(result.timedOut, false)
  assert.equal(result.exitCode, null)
  assert.equal(result.guardFailed, undefined)
  assert.equal(result.error, undefined)
  assert.equal(fake.cancelCalls.includes('cancelled'), true)
  assert.equal(fake.releaseCalls(), 1)
})
