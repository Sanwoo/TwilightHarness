import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { dirname, delimiter, join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { Value } from 'typebox/value'
import {
  parseDto,
  snapshotJsonValue,
  ProcessLaunchSchema,
  ProcessResultSchema,
  type ProcessLaunch,
  type ProcessPolicy,
  type ProcessOutput,
  type ProcessResult,
  type JsonValue,
  type SandboxSupport,
} from '@workspace/shared'
import type { RuntimeResolver } from '../primary-runtime/runtime-resolver.ts'
import { runtimeEnvironment } from '../primary-runtime/execute.ts'
import { createSandbox, executablePath, systemPath, type ConfinedProcess } from '../sandbox/sandbox.ts'
import { ProcessEventSchema, type ProcessCommand } from './process-protocol.ts'
import { ToolExecutionError } from '../tools/tool-registry.ts'

export interface ProcessRpc {
  tools: readonly string[]
  /** Only side-effect-free waits may bypass the serial invocation queue. */
  concurrentReads?: readonly string[]
  /** A language host can own per-evaluation deadlines while retaining an idle process. */
  ownerDeadline?: boolean
  maxMessageBytes?: number
  maxPendingCalls?: number
  /** The owner must honor revocation and await the actual tool effect before resolving. */
  invoke: (name: string, args: JsonValue, signal: AbortSignal) => Promise<JsonValue>
}
export interface ProcessServiceOptions {
  env: Record<string, string>
  ownerDeadline: boolean
  maxOutputBytes: number
}
export interface ManagedProcess {
  id: string
  result: Promise<ProcessResult>
  read: (after?: number) => ProcessOutput
  input: (text: string) => void
  end: () => void
  cancel: (reason?: string) => Promise<ProcessResult>
  revokeTools: () => Promise<void>
  release: () => Promise<void>
}
export interface ProcessHost {
  start: (
    launch: ProcessLaunch,
    signal: AbortSignal,
    rpc?: ProcessRpc,
    guard?: () => void,
    output?: (chunk: ProcessOutput['chunks'][number], truncated: boolean) => void,
    service?: ProcessServiceOptions,
  ) => Promise<ManagedProcess>
  startNode: (
    program: string,
    options: { cwd: string; policy: ProcessPolicy; timeoutMs: number; heapMb?: number },
    signal: AbortSignal,
    rpc?: ProcessRpc,
    guard?: () => void,
    output?: (chunk: ProcessOutput['chunks'][number], truncated: boolean) => void,
  ) => Promise<ManagedProcess>
  support: () => Promise<SandboxSupport>
  close: () => Promise<void>
}

/** Main owns admission and records. A separate standalone Node supervisor owns each process tree. */
export const createProcessHost = (runtime: Pick<RuntimeResolver, 'resolve'>): ProcessHost => {
  const sandbox = createSandbox()
  const active = new Set<ManagedProcess>()
  const starts = new Set<Promise<ManagedProcess>>()
  let closing = false
  let closingWork: Promise<void> | undefined
  const start = (
    input: ProcessLaunch,
    signal: AbortSignal,
    rpc?: ProcessRpc,
    guard?: () => void,
    output?: Parameters<ProcessHost['start']>[4],
    service?: ProcessServiceOptions,
    node = false,
  ): Promise<ManagedProcess> => {
    const work = (async (): Promise<ManagedProcess> => {
      const launch = structuredClone(parseDto(ProcessLaunchSchema, input))
      if (closing || active.size + starts.size >= 32) throw new ToolExecutionError('PROCESS_HOST_UNAVAILABLE', 'Process host is closed or at capacity')
      signal.throwIfAborted()
      let abortPreparation = (): void => {}
      const paths = await Promise.race([
        runtime.resolve(),
        new Promise<never>((_resolve, reject) => {
          abortPreparation = (): void => reject(signal.reason)
          signal.addEventListener('abort', abortPreparation, { once: true })
        }),
      ]).finally(() => signal.removeEventListener('abort', abortPreparation))
      if (node) launch.executable = paths.node
      const path = [dirname(paths.node), dirname(paths.python), systemPath()].join(delimiter)
      launch.executable = await executablePath(launch.executable, path)
      const confined = await sandbox.confine(launch, paths.node, !!rpc)
      signal.throwIfAborted()
      guard?.()
      if (closing) throw new ToolExecutionError('PROCESS_HOST_UNAVAILABLE', 'Process host is closing')
      const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-process-'))
      try {
        await mkdir(join(directory, 'config'))
        signal.throwIfAborted()
        guard?.()
        if (closing) throw new ToolExecutionError('PROCESS_HOST_UNAVAILABLE', 'Process host is closing')
      } catch (error: unknown) {
        await rm(directory, { recursive: true, force: true })
        throw error
      }
      const env = Object.fromEntries(
        Object.entries({ ...runtimeEnvironment(paths, directory), PATH: path, LANG: 'en_US.UTF-8', LC_ALL: 'C', ...(rpc ? { TWILIGHT_PROCESS_CONTROL: 'pipe' } : {}) }).filter(
          (entry): entry is [string, string] => entry[1] !== undefined,
        ),
      )
      const id = randomUUID()
      const workerEntry = fileURLToPath(new URL('../process-worker.cjs', import.meta.url)).replace('app.asar/', 'app.asar.unpacked/')
      const child = spawn(paths.node, [workerEntry], { cwd: directory, env, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true })
      let pid: number | null = null
      let exit: Extract<import('./process-protocol.ts').ProcessEvent, { type: 'exit' }> | undefined
      let cancelled: string | null = null
      let failure: ProcessResult['error'] = null
      let exited = false
      let sequence = 0
      let size = 0
      let truncated = false
      let inputClosed = !launch.pty && launch.input !== undefined
      let started = (): void => {}
      const readiness = new Promise<void>((resolve) => {
        started = resolve
      })
      const chunks: ProcessOutput['chunks'] = []
      const rpcAbort = new AbortController()
      const allowed = new Set(rpc?.tools)
      let lastRpc = 0
      let pendingRpc = 0
      let rpcWork = Promise.resolve()
      const reads = new Set<Promise<void>>()
      const send = (command: ProcessCommand): void => {
        if (!exited && child.connected) child.send(command, (): void => {})
      }
      const revoke = async (): Promise<void> => {
        rpcAbort.abort(new Error('Process tool authority revoked'))
        await rpcWork
        await Promise.all(reads)
      }
      const abort = (): void => {
        cancelled ??= signal.reason instanceof Error ? signal.reason.message.slice(0, 300) : 'aborted'
        rpcAbort.abort()
        send({ type: 'cancel', reason: cancelled })
      }
      signal.addEventListener('abort', abort, { once: true })
      child.on('message', (message: unknown): void => {
        if (!Value.Check(ProcessEventSchema, message)) {
          failure = { code: 'PROCESS_PROTOCOL_INVALID', message: 'Supervisor returned an invalid frame' }
          abort()
          return
        }
        if (message.type === 'started') {
          pid = message.pid
          started()
        } else if (message.type === 'output') {
          chunks.push({ sequence: ++sequence, stream: message.stream, text: message.text })
          output?.({ sequence, stream: message.stream, text: message.text }, message.truncated)
          truncated ||= message.truncated
          size += Buffer.byteLength(message.text)
          while (size > 131072 || chunks.length > 256) {
            size -= Buffer.byteLength(chunks.shift()!.text)
            truncated = true
          }
        } else if (message.type === 'exit') {
          exit = message
          rpcAbort.abort()
        } else {
          const call = message
          if (!rpc || rpcAbort.signal.aborted || signal.aborted || call.id <= lastRpc || !allowed.has(call.name) || pendingRpc >= (rpc.maxPendingCalls ?? 16)) {
            send({ type: 'rpc-result', id: call.id, result: { error: { code: 'PROCESS_RPC_DENIED', message: 'Unregistered, revoked, repeated or excessive tool request' } } })
            return
          }
          lastRpc = call.id
          pendingRpc++
          const invoke = async (): Promise<void> => {
            try {
              rpcAbort.signal.throwIfAborted()
              const result = snapshotJsonValue(await rpc.invoke(call.name, call.args, rpcAbort.signal))
              if (Buffer.byteLength(JSON.stringify(result)) > (rpc.maxMessageBytes ?? 65536)) throw new Error('Tool RPC result exceeds the control message limit')
              if (!rpcAbort.signal.aborted) send({ type: 'rpc-result', id: call.id, result })
            } catch (error: unknown) {
              if (!rpcAbort.signal.aborted)
                send({ type: 'rpc-result', id: call.id, result: { error: { code: 'PROCESS_RPC_FAILED', message: error instanceof Error ? error.message.slice(0, 2000) : 'Tool RPC failed' } } })
            } finally {
              pendingRpc--
            }
          }
          if (rpc.concurrentReads?.includes(call.name)) {
            const work = invoke()
            reads.add(work)
            void work.finally(() => reads.delete(work)).catch(() => {})
          } else rpcWork = rpcWork.then(invoke)
        }
      })
      child.once('error', (error): void => {
        failure = { code: 'PROCESS_HOST_FAILED', message: error.message.slice(0, 2000) }
      })
      const result = new Promise<ProcessResult>((resolve, reject): void => {
        child.once('close', (): void => {
          exited = true
          started()
          signal.removeEventListener('abort', abort)
          void (async (): Promise<void> => {
            await revoke()
            await rm(directory, { recursive: true, force: true })
            const stdout = chunks
              .filter((chunk) => chunk.stream !== 'stderr')
              .map((chunk) => chunk.text)
              .join('')
            const stderr = chunks
              .filter((chunk) => chunk.stream === 'stderr')
              .map((chunk) => chunk.text)
              .join('')
            const error = failure ?? exit?.error ?? (!exit ? { code: 'PROCESS_HOST_FAILED', message: 'Supervisor exited without a cleanup acknowledgement; effects are unknown' } : null)
            const reason = cancelled ?? exit?.cancellationReason ?? null
            const classification = classifyProcess(confined, exit?.exitCode ?? null, launch.pty ? stdout + stderr : stderr, error, reason)
            resolve(
              parseDto(ProcessResultSchema, {
                id,
                pid,
                ...classification,
                runner: confined.runner,
                enforcement: confined.enforcement,
                exitCode: exit?.exitCode ?? null,
                signal: exit?.signal ?? null,
                cancellationReason: reason,
                stdout,
                stderr,
                truncated,
              }),
            )
          })().catch(reject)
        })
      })
      const handle: ManagedProcess = {
        id,
        result,
        read: (after = 0) => ({
          cursor: sequence,
          truncated: (chunks[0]?.sequence ?? sequence + 1) > after + 1 || truncated,
          chunks: chunks.filter((chunk) => chunk.sequence > after).map((chunk) => ({ ...chunk })),
        }),
        input: (text): void => {
          if (inputClosed || exited || exit || cancelled || signal.aborted) throw new ToolExecutionError('PROCESS_CLOSED', 'Process input is closed')
          if (text.length > 32768) throw new ToolExecutionError('PROCESS_INPUT_LIMIT', 'Process input exceeds 32 KiB')
          send({ type: 'input', text })
        },
        end: (): void => {
          if (!inputClosed) {
            inputClosed = true
            send({ type: 'end' })
          }
        },
        cancel: (reason = 'cancelled') => {
          if (!exit && !exited && !cancelled) {
            cancelled = reason.slice(0, 300)
            rpcAbort.abort()
            send({ type: 'cancel', reason: cancelled })
          }
          return result
        },
        revokeTools: revoke,
        release: async (): Promise<void> => {
          await handle.cancel('released')
          active.delete(handle)
        },
      }
      active.add(handle)
      child.once('spawn', (): void => {
        send({
          type: 'start',
          launch,
          executable: confined.executable,
          args: confined.args,
          env: { ...env, ...service?.env },
          ...(service ? { ownerDeadline: service.ownerDeadline, maxOutputBytes: service.maxOutputBytes } : {}),
          control: !!rpc,
          ...(rpc ? { ownerDeadline: rpc.ownerDeadline ?? false, maxMessageBytes: rpc.maxMessageBytes ?? 65536, maxPendingCalls: rpc.maxPendingCalls ?? 16 } : {}),
        })
        if (signal.aborted) abort()
      })
      if (signal.aborted) abort()
      await readiness
      return handle
    })()
    starts.add(work)
    void work.finally(() => starts.delete(work)).catch(() => {})
    return work
  }
  return {
    start,
    startNode: async (program, options, signal, rpc, guard, output) => {
      if (Buffer.byteLength(program) > 65536) throw new ToolExecutionError('PROCESS_PROGRAM_LIMIT', 'Node program exceeds 64 KiB')
      const { heapMb, ...launch } = options
      return start(
        { executable: 'node', args: [...(heapMb ? [`--max-old-space-size=${heapMb}`] : []), '--input-type=module', '--eval', program], ...launch, pty: false },
        signal,
        rpc,
        guard,
        output,
        undefined,
        true,
      )
    },
    support: sandbox.support,
    close: (): Promise<void> => {
      closing = true
      return (closingWork ??= (async (): Promise<void> => {
        await Promise.allSettled([...active].map((handle) => handle.cancel('host-closed')))
        await Promise.allSettled(starts)
        await Promise.all(
          [...active].map(async (handle): Promise<void> => {
            await handle.cancel('host-closed')
            await handle.release()
          }),
        )
      })())
    },
  }
}

const classifyProcess = (runner: ConfinedProcess, code: number | null, stderr: string, error: ProcessResult['error'], reason: string | null): Pick<ProcessResult, 'status' | 'error'> => {
  if (error)
    return {
      status: error.code === 'ENOENT' && runner.runner !== 'unrestricted' ? 'sandbox-unavailable' : 'runner-failed',
      error: { ...error, code: error.code === 'ENOENT' && runner.runner !== 'unrestricted' ? 'SANDBOX_UNAVAILABLE' : error.code },
    }
  const lines = stderr
    .toLowerCase()
    .split('\n')
    .filter((line) => !line.includes('partial enforcement (older landlock abi)'))
  if ((runner.failureExit === undefined || runner.failureExit === code) && lines.some((line) => runner.failureSignatures.some((signature) => line.includes(signature))))
    return { status: 'runner-failed', error: { code: 'SANDBOX_RUNNER_FAILED', message: stderr.slice(-2000) } }
  if (reason) return { status: 'cancelled', error: null }
  if (code === 0) return { status: 'completed', error: null }
  if (runner.denialSignatures.some((signature) => stderr.toLowerCase().includes(signature))) return { status: 'policy-denied', error: { code: 'SANDBOX_POLICY_DENIED', message: stderr.slice(-2000) } }
  return { status: 'failed', error: { code: 'PROCESS_EXIT_FAILED', message: `Program exited with code ${code}` } }
}
