import { type ProcessLaunch, type ProcessOutput, type ProcessPolicy, type ProcessResult, type SandboxSupport } from '@workspace/shared/capabilities'
import type { JsonValue } from '@workspace/shared/common'
import { spawn } from 'node:child_process'
import { rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { workerResources } from '../resources/packaged-resources.ts'
import type { RuntimeResolver } from '../primary-runtime/runtime-resolver.ts'
import { createSandbox, type SandboxOptions } from '../sandbox/sandbox.ts'
import { unpackedPath } from '../../storage/asar-path.ts'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'
import { prepareProcessLaunch } from './process-launch.ts'
import { abortLiveProcessSession, createProcessHandle, createProcessSession, sendProcessCommand, sendProcessStartCommand, type ProcessSession } from './process-session.ts'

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

export interface ProcessHostOptions {
  sandbox?: SandboxOptions | undefined
  /** Profile directory whose sensitive paths are always denied for restricted launches. */
  profileDirectory?: string | undefined
}

/** Shared admission state owned by one process host instance and passed to launch/session helpers. */
export interface ProcessHostContext {
  runtime: Pick<RuntimeResolver, 'resolve'>
  sandbox: ReturnType<typeof createSandbox>
  active: Set<ManagedProcess>
  starts: Set<Promise<ManagedProcess>>
  state: { closing: boolean }
  closeWork: Promise<void> | undefined
}

/** Main owns admission and records. A separate standalone Node supervisor owns each process tree. */
export const createProcessHost = (runtime: Pick<RuntimeResolver, 'resolve'>, options: ProcessHostOptions = {}): ProcessHost => {
  const sandbox = createSandbox({ ...options.sandbox, ...(options.profileDirectory ? { profileDirectory: options.profileDirectory } : {}) })
  const context: ProcessHostContext = {
    runtime,
    sandbox,
    active: new Set(),
    starts: new Set(),
    state: { closing: false },
    closeWork: undefined,
  }
  const start = createProcessStarter(context)
  return {
    start,
    startNode: createNodeStarter(start),
    support: sandbox.support,
    close: createHostCloser(context),
  }
}

type ProcessStarter = (
  launch: ProcessLaunch,
  signal: AbortSignal,
  rpc?: ProcessRpc,
  guard?: () => void,
  output?: (chunk: ProcessOutput['chunks'][number], truncated: boolean) => void,
  service?: ProcessServiceOptions,
  node?: boolean,
) => Promise<ManagedProcess>

const createProcessStarter = (context: ProcessHostContext): ProcessStarter => {
  return (input, signal, rpc, guard, output, service, node = false): Promise<ManagedProcess> => {
    const work = startProcess(context, input, signal, rpc, guard, output, service, node)
    context.starts.add(work)
    void work.finally(() => context.starts.delete(work)).catch(() => {})
    return work
  }
}

const startProcess = async (
  context: ProcessHostContext,
  input: ProcessLaunch,
  signal: AbortSignal,
  rpc: ProcessRpc | undefined,
  guard: (() => void) | undefined,
  output: ((chunk: ProcessOutput['chunks'][number], truncated: boolean) => void) | undefined,
  service: ProcessServiceOptions | undefined,
  node: boolean,
): Promise<ManagedProcess> => {
  const prepared = await prepareProcessLaunch(context, input, rpc, signal, guard, node)
  const id = randomUUID()
  const workerEntry = unpackedPath(fileURLToPath(new URL(`../../${workerResources.process.file}`, import.meta.url)))
  let child: ReturnType<typeof spawn>
  try {
    child = spawn(prepared.paths.node, [workerEntry], { cwd: prepared.directory, env: prepared.env, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true })
  } catch (error: unknown) {
    await prepared.confined.release?.().catch(() => {})
    await rm(prepared.tempDirectory, { recursive: true, force: true }).catch(() => {})
    await rm(prepared.directory, { recursive: true, force: true }).catch(() => {})
    throw error
  }
  const session = createProcessSession({
    context,
    id,
    launch: prepared.launch,
    confined: prepared.confined,
    directory: prepared.directory,
    tempDirectory: prepared.tempDirectory,
    env: prepared.env,
    child,
    rpc,
    service,
    signal,
    output,
  })
  const handle = createProcessHandle(session)
  context.active.add(handle)
  attachSpawnStart(session)
  if (signal.aborted) abortLiveProcessSession(session)
  await session.readiness
  return handle
}

const attachSpawnStart = (session: ProcessSession): void => {
  session.child.once('spawn', (): void => {
    if (session.failure) {
      sendProcessCommand(session, { type: 'cancel', reason: session.cancelled ?? 'sandbox-session-failed' })
      return
    }
    sendProcessStartCommand(session)
    if (session.signal.aborted) abortLiveProcessSession(session)
  })
}

const createNodeStarter = (start: ProcessStarter): ProcessHost['startNode'] => {
  return async (program, options, signal, rpc, guard, output) => {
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
  }
}

const settleWithin = async (work: Promise<unknown>, ms = 15_000): Promise<void> => {
  let timer: NodeJS.Timeout | undefined
  try {
    await Promise.race([
      work.then(
        () => undefined,
        () => undefined,
      ),
      new Promise<void>((resolve): void => {
        timer = setTimeout(resolve, ms)
        timer.unref?.()
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

const createHostCloser = (context: ProcessHostContext): ProcessHost['close'] => {
  return (): Promise<void> => {
    context.state.closing = true
    context.closeWork ??= (async (): Promise<void> => {
      await Promise.allSettled([...context.active].map((handle) => settleWithin(handle.cancel('host-closed'))))
      await settleWithin(Promise.allSettled(context.starts))
      await Promise.all(
        [...context.active].map(async (handle): Promise<void> => {
          await settleWithin(handle.cancel('host-closed'))
          await settleWithin(handle.release())
        }),
      )
      await context.sandbox.close()
    })()
    return context.closeWork
  }
}
