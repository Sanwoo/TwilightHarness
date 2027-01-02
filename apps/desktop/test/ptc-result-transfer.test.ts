import { defaultPtcSettings, PtcRunResultSchema, type ProcessResult, type PtcSettings } from '@workspace/shared/capabilities'
import { parseDto, type JsonValue } from '@workspace/shared/common'
import { WorkspaceSearchResultSchema } from '@workspace/shared/resources'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Duplex } from 'node:stream'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createPtcHost, type PtcHost } from '../src/execution/ptc/ptc-host.ts'
import { createPiBroker } from '../src/execution/agent/pi-broker.ts'
import { releasePiAgent } from '../src/execution/runtime/pi-agent-runtime.ts'
import type { PiReply } from '../src/execution/runtime/runtime-protocol.ts'
import type { ToolContext } from '../src/execution/tools/tool-registry.ts'
import { readJsonLines } from '../src/platform/process/json-lines.ts'
import type { ProcessHost } from '../src/platform/process/process-host.ts'
import { createWorkspaceFiles } from '../src/resources/workspace/workspace-tools.ts'
import { createPiFixture } from './fixtures/pi.ts'

// Replace only process launch/confinement; both ends execute the production PTC protocol.
const createFixture = (
  invoke: ToolContext['invoke'],
  options: { cwd?: string } = {},
): {
  host: PtcHost
  run: (code: string) => ReturnType<ReturnType<PtcHost['bind']>['execute']>
  traffic: string[]
  frames: number[]
  beforeRequest: (callback: (name: string) => void) => void
  revoke: () => void
} => {
  const settings: PtcSettings = { ...defaultPtcSettings(), maxMessageBytes: 65536, maxOutputBytes: 16384 }
  const workerLimits = {
    maxMessageBytes: settings.maxMessageBytes,
    maxOldGenerationSizeMb: settings.maxOldGenerationSizeMb,
    timeoutMs: settings.timeoutMs,
    maxOutputBytes: settings.maxOutputBytes,
    maxPendingCalls: settings.maxPendingCalls,
  }
  const cwd = options.cwd ?? process.cwd()
  const traffic: string[] = []
  const frames: number[] = []
  let authorized = true
  let beforeRequest: (name: string) => void = (): void => {}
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
      const child = spawn(process.execPath, [fileURLToPath(new URL('../src/execution/ptc/ptc-worker.ts', import.meta.url)), JSON.stringify(workerLimits)], {
        cwd: options.cwd,
        // Windows requires FILE_FLAG_OVERLAPPED for the full-duplex control pipe wrapped by the worker's net.Socket.
        stdio: ['ignore', 'ignore', 'pipe', 'ignore', 'ignore', 'ignore', 'ignore', 'overlapped'],
      })
      const channel = child.stdio.at(7)
      assert.ok(channel instanceof Duplex)
      channel.on('error', () => {})
      let stderr = ''
      child.stderr!.on('data', (chunk: Buffer): void => {
        stderr += chunk.toString()
      })
      const abort = (): void => {
        child.kill()
      }
      signal.addEventListener('abort', abort, { once: true })
      const result = new Promise<ProcessResult>((resolve) => {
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
            stderr,
            truncated: false,
          })
        })
      })
      readJsonLines(
        channel,
        settings.maxMessageBytes,
        (line): void => {
          const request = JSON.parse(line) as { id: number; name: string; args: JsonValue }
          traffic.push(request.name)
          beforeRequest(request.name)
          void rpc.invoke(request.name, request.args, signal).then(
            (value): void => {
              const frame = `${JSON.stringify({ type: 'result', id: request.id, result: value })}\n`
              frames.push(Buffer.byteLength(frame))
              if (!channel.destroyed) channel.write(frame)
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
  return {
    host,
    traffic,
    frames,
    beforeRequest: (callback): void => {
      beforeRequest = callback
    },
    revoke: (): void => {
      authorized = false
    },
    run: async (code) => {
      const controller = new AbortController()
      const binding = host.bind({
        projectId: 'project',
        taskId: 'task',
        sessionId: 'session',
        signal: controller.signal,
        authorized: () => authorized,
        authority: () => 'authority',
        tools: ['glob', 'grep', 'small'],
      })
      const args = { code, description: 'Transfer result test', timeoutMs: 10000 }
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
      try {
        return await binding.execute(args, context)
      } finally {
        controller.abort()
      }
    },
  }
}

test('PTC revocation during transfer prevents further delivery and releases the environment', { timeout: 15000 }, async (): Promise<void> => {
  const fixture = createFixture(async () => ({ value: { files: ['x'.repeat(200000)] }, content: [] }))
  fixture.beforeRequest((name): void => {
    if (name === 'ptc_result_chunk') fixture.revoke()
  })
  try {
    const result = await fixture.run('return (await tools.grep({})).files.length')
    assert.equal(result.error?.kind, 'protocol')
    assert.match(result.error.message, /authority is unavailable/)
    assert.equal(result.value, undefined)
    assert.equal(fixture.traffic.filter((name) => name === 'ptc_result_chunk').length, 1)
  } finally {
    await fixture.host.close()
  }
})

test('default PTC mode consumes complete grep values above the blob limit while replay stays bounded', { timeout: 30000 }, async (context): Promise<void> => {
  const directory = realpathSync.native(mkdtempSync(join(tmpdir(), 'TwilightHarness-ptc-search-')))
  context.after(() => rmSync(directory, { recursive: true, force: true }))
  const content = `needle ${'💡'.repeat(2_750_000)} final-marker`
  assert.ok(Buffer.byteLength(content) > 11_000_000)
  writeFileSync(join(directory, 'large.txt'), `${content}\n`)
  const stat = statSync(directory, { bigint: true })

  const f = await createPiFixture()
  const processFixture = createFixture(
    async (): Promise<never> => {
      throw new Error('Use the real broker for nested dispatch')
    },
    { cwd: directory },
  )
  f.resources.ptc = processFixture.host
  f.resources.workspace = createWorkspaceFiles({
    project: () => ({
      id: f.current().projectId,
      name: 'Project',
      files: [],
      permissions: { fileAccess: true },
      networkAllowlist: [],
      grants: [{ id: 'grant', name: 'Workspace', root: directory, active: true, device: String(stat.dev), inode: String(stat.ino) }],
    }),
    cwd: () => directory,
    setCwd: async (): Promise<void> => {},
    preset: () => 'read-only',
    artifact: (): never => {
      throw new Error('Unexpected workspace mutation')
    },
    saveImage: async (): Promise<never> => {
      throw new Error('Unexpected image read')
    },
    attachment: () => undefined,
  })
  const write = f.resources.writeArtifact
  f.resources.writeArtifact = (input, bytes) => {
    assert.ok(bytes.length <= 10_000_000, 'full results must never enter the bounded history artifact')
    return write(input, bytes)
  }
  const broker = createPiBroker({ resources: f.resources, task: f.current(), admit: async (): Promise<void> => {}, signal: f.abort.signal })
  try {
    await broker.handle({ kind: 'load' })
    const summary = '({matches: result.matches.length, chars: result.matches[0].text.length, tail: result.matches[0].text.slice(-20)})'
    const code = `var result = await tools.grep({pattern: 'needle'}); return ${summary}`
    const admitted = await broker.handle({ kind: 'intent', callId: 'program', name: 'run_code', args: JSON.stringify({ code, description: 'Read all large search matches' }) })
    assert.equal(admitted.isError, false)
    const reply = await broker.handle({ kind: 'tool', callId: 'program' })
    assert.equal(reply.isError, false, reply.text)
    assert.ok('result' in reply && reply.result)
    assert.deepEqual(parseDto(PtcRunResultSchema, reply.result.value).value, {
      matches: 1,
      chars: content.length,
      tail: content.slice(-20),
    })
    const nested = f.current().tools.find((row) => row.parentCallId === 'program')
    assert.ok(nested?.result)
    const record = JSON.parse(f.resources.readArtifact(f.current().projectId, nested.result)) as PiReply
    const projected = parseDto(WorkspaceSearchResultSchema, record.result?.value)
    assert.equal(projected.matches.length, 1)
    assert.ok(Buffer.byteLength(projected.matches[0]!.text) <= 2000)
    assert.equal(projected.matches[0]!.truncated, true)
    assert.equal(projected.contentHash?.length, 64)
    assert.deepEqual(record.result?.meta?.data, projected)
    assert.ok(processFixture.traffic.filter((name) => name === 'ptc_result_chunk').length > 100)
    assert.ok(processFixture.frames.every((bytes) => bytes <= 65536))
  } finally {
    await broker.close()
    await processFixture.host.close()
    releasePiAgent(f.current().agent!.sessionId)
  }
})
