import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { Duplex } from 'node:stream'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { defaultPtcSettings, type PtcSettings } from '@workspace/shared/capabilities'
import type { JsonValue } from '@workspace/shared/common'
import { createPtcHost, type PtcHost } from '../src/execution/ptc/ptc-host.ts'
import type { ToolContext } from '../src/execution/tools/tool-registry.ts'
import { readJsonLines } from '../src/platform/process/json-lines.ts'
import { parseWorkerLimits } from '../src/execution/ptc/ptc-worker-support.ts'
import type { ProcessHost } from '../src/platform/process/process-host.ts'

const createFixture = (
  overrides: Partial<PtcSettings> = {},
  invoke: ToolContext['invoke'] = async () => ({ value: null, content: [] }),
): {
  host: PtcHost
  run: (code: string) => ReturnType<ReturnType<PtcHost['bind']>['execute']>
} => {
  const settings: PtcSettings = { ...defaultPtcSettings(), ...overrides }
  const cwd = process.cwd()
  const processes: Pick<ProcessHost, 'startNode' | 'support'> = {
    support: async () => ({
      platform: process.platform,
      arch: process.arch,
      runner: 'unrestricted',
      enforcement: 'none',
      available: true,
      missing: [],
      shells: { bash: true, pwsh: false, pty: false },
      boundary: '',
    }),
    startNode: async (_program, options, signal, rpc, guard) => {
      assert.ok(rpc)
      guard?.()
      const worker = fileURLToPath(new URL('../src/execution/ptc/ptc-worker.ts', import.meta.url))
      const child = spawn(
        process.execPath,
        [
          worker,
          JSON.stringify({
            maxMessageBytes: settings.maxMessageBytes,
            maxOldGenerationSizeMb: settings.maxOldGenerationSizeMb,
            timeoutMs: settings.timeoutMs,
            maxOutputBytes: settings.maxOutputBytes,
            maxPendingCalls: settings.maxPendingCalls,
          }),
        ],
        {
          cwd: options.cwd,
          // Windows requires FILE_FLAG_OVERLAPPED for a full-duplex fd 7 pipe wrapped by the child's net.Socket.
          stdio: ['ignore', 'ignore', 'pipe', 'ignore', 'ignore', 'ignore', 'ignore', process.platform === 'win32' ? 'overlapped' : 'pipe'],
        },
      )
      const channel = child.stdio.at(7)
      assert.ok(channel instanceof Duplex)
      channel.on('error', () => {})
      const abort = (): void => {
        child.kill()
      }
      signal.addEventListener('abort', abort, { once: true })
      const result = new Promise<never>((resolve) => {
        child.on('close', (exitCode, exitSignal): void => {
          signal.removeEventListener('abort', abort)
          resolve({
            id: 'ptc-test',
            pid: child.pid ?? null,
            status: signal.aborted ? 'cancelled' : exitCode === 0 ? 'completed' : 'failed',
            runner: 'unrestricted',
            enforcement: 'none',
            exitCode,
            signal: exitSignal,
            error: null,
            cancellationReason: null,
            stdout: '',
            stderr: '',
            truncated: false,
          } as never)
        })
      })
      readJsonLines(
        channel,
        settings.maxMessageBytes,
        (line): void => {
          const request = JSON.parse(line) as { id: number; name: string; args: JsonValue }
          void rpc.invoke(request.name, request.args, signal).then(
            (value): void => {
              if (!channel.destroyed) channel.write(`${JSON.stringify({ type: 'result', id: request.id, result: value })}\n`)
            },
            (error: unknown): void => {
              if (!channel.destroyed) channel.write(`${JSON.stringify({ type: 'result', id: request.id, result: { error: { code: 'PROCESS_RPC_FAILED', message: String(error) } } })}\n`)
            },
          )
        },
        abort,
      )
      return {
        id: 'ptc-test',
        result,
        read: () => ({ cursor: 0, truncated: false, chunks: [] }),
        input: (): void => {},
        end: (): void => {},
        cancel: async () => {
          child.kill()
          return result
        },
        revokeTools: async (): Promise<void> => {},
        release: async (): Promise<void> => {},
      }
    },
  }
  const host = createPtcHost(processes, { processPolicy: () => ({ cwd, policy: { mode: 'read-only', workspaceRoot: cwd, additionalWritableRoots: [] } }) }, () => settings)
  const controller = new AbortController()
  return {
    host,
    run: async (code) => {
      const binding = host.bind({ projectId: 'project', taskId: 'task', sessionId: 'session', signal: controller.signal, authorized: () => true, authority: () => 'authority', tools: ['small'] })
      const args = { code, description: 'Code-mode test', timeoutMs: 10000 }
      await binding.authorize(args)
      const context: ToolContext = {
        callId: 'call',
        rootCallId: 'call',
        sessionId: 'session',
        stepId: 'step',
        projectId: 'project',
        signal: controller.signal,
        attachments: { handle: () => ({ kind: 'handle', id: 'unused' }) },
        inputs: { list: () => [], readText: () => '' },
        builtin: async () => null,
        invoke,
      }
      return binding.execute(args, context)
    },
  }
}

test('per-call mode executes TypeScript and isolates JSON state while inspect emits logs', { timeout: 30000 }, async () => {
  const fixture = createFixture()
  try {
    const first = await fixture.run('const value: number = 2; inspect("hello", value); store("count", value); return value + 1')
    assert.equal(first.value, 3)
    assert.match(first.logs.join('\n'), /hello/)
    assert.equal(first.error, undefined)
    const second = await fixture.run('store("count", (load("count") ?? 0) + 1); return load("count")')
    assert.equal(second.value, 1)
  } finally {
    await fixture.host.close()
  }
})

test('persistent modes keep JSON store/load state across calls and vm-script returns the final expression', { timeout: 30000 }, async () => {
  const fixture = createFixture({ executionMode: 'persistent-in-memory' })
  try {
    const first = await fixture.run('store("count", (load("count") ?? 0) + 1); load("count")')
    assert.equal(first.value, 1)
    const second = await fixture.run('store("count", (load("count") ?? 0) + 1); load("count")')
    assert.equal(second.value, 2)
  } finally {
    await fixture.host.close()
  }
  const script = createFixture({ executionMode: 'vm-script', scriptPersistence: true })
  try {
    assert.equal((await script.run('store("x", 4); load("x")')).value, 4)
    assert.equal((await script.run('(load("x") ?? 0) + 1')).value, 5)
  } finally {
    await script.host.close()
  }
})

test('worker limits require the complete strict deployment payload while blank arguments use defaults', (): void => {
  const limits = parseWorkerLimits(undefined)
  assert.deepEqual(limits, {
    maxMessageBytes: 1_048_576,
    maxOldGenerationSizeMb: 512,
    timeoutMs: 120_000,
    maxOutputBytes: 131_072,
    maxPendingCalls: 128,
  })
  assert.deepEqual(parseWorkerLimits('   '), limits)
  assert.deepEqual(JSON.parse(JSON.stringify(limits)), limits)
  const valid = { ...limits, timeoutMs: 600_000, maxMessageBytes: 65_536, maxOutputBytes: 1_024, maxPendingCalls: 1, maxOldGenerationSizeMb: 16 }
  assert.deepEqual(parseWorkerLimits(JSON.stringify(valid)), valid)
  for (const invalid of [
    'null',
    '[]',
    '1',
    '{}',
    JSON.stringify({ ...valid, maxPendingCalls: 129 }),
    JSON.stringify({ ...valid, maxOutputBytes: 512 }),
    JSON.stringify({ ...valid, maxMessageBytes: 1.5 }),
    JSON.stringify({ ...valid, timeoutMs: '1000' }),
    JSON.stringify({ ...valid, extra: true }),
  ]) {
    assert.throws(() => parseWorkerLimits(invalid), /Invalid request or response/)
  }
  assert.throws(() => parseWorkerLimits('{'), SyntaxError)
})
