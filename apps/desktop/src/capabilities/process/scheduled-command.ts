import type { ProcessLaunch, ProcessOutput, ProcessPolicy, ProcessResult, ShellName } from '@workspace/shared/capabilities'
import type { ManagedProcess, ProcessHost } from '../../platform/process/process-host.ts'
import { shellExecutable } from '../../platform/sandbox/sandbox.ts'
import { sanitizeScheduledProcessError } from './scheduled-process-error.ts'

export interface ScheduledCommandLaunch {
  command: string
  cwd: string
  policy: ProcessPolicy
  timeoutMs: number
  signal: AbortSignal
  guard?: () => void
}

export interface ScheduledCommandResult {
  exitCode: number | null
  /** Bounded preview of merged stdout/stderr, at most 8000 UTF-16 code units including any truncation marker. */
  output: string
  durationMs: number
  timedOut: boolean
  truncated: boolean
  canceled: boolean
  guardFailed?: boolean
  error?: string
}

export interface ScheduledShell {
  shell: ShellName
  args: string[]
}

interface OutputCollector {
  append: (text: string, chunkTruncated?: boolean) => void
  markTruncated: () => void
  isTruncated: () => boolean
  finish: () => string
}

interface ScheduledRunState {
  output: OutputCollector
  timedOut: boolean
  canceled: boolean
  guardFailed: boolean
  failure: string | undefined
  exitCode: number | null
  sawChunk: boolean
}

interface Cancellation {
  signal: AbortSignal
  cancel: (reason: string) => void
  attach: (handle: ManagedProcess) => void
  stop: () => void
}

const MAX_OUTPUT_CHARS = 8000
const TRUNCATION_MARKER = '\n…[truncated]'
const MAX_CONTENT_CHARS = MAX_OUTPUT_CHARS - TRUNCATION_MARKER.length

/** Choose the fixed shell per platform using the same executable/argument rules as the shell tools. */
export const selectScheduledShell = (command: string, platform: NodeJS.Platform = process.platform): ScheduledShell =>
  platform === 'win32' ? { shell: 'pwsh', args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command] } : { shell: 'bash', args: ['--noprofile', '--norc', '-c', command] }

const createOutputCollector = (): OutputCollector => {
  let output = ''
  let truncated = false
  return {
    append: (text, chunkTruncated = false): void => {
      if (chunkTruncated) truncated = true
      if (!text) return
      const remaining = MAX_CONTENT_CHARS - output.length
      if (remaining <= 0) {
        truncated = true
        return
      }
      output = `${output}${text.slice(0, remaining)}`
      if (text.length > remaining) truncated = true
    },
    markTruncated: (): void => {
      truncated = true
    },
    isTruncated: (): boolean => truncated,
    finish: (): string => (truncated ? `${output.slice(0, MAX_CONTENT_CHARS)}${TRUNCATION_MARKER}` : output),
  }
}
const GUARD_POLL_MS = 500
const processFailureMessage = (result: ProcessResult): string => {
  if (result.status === 'failed') return result.exitCode === null ? 'Scheduled command failed.' : `Command exited with code ${result.exitCode}.`
  if (result.status === 'policy-denied') return 'Command was denied by the process sandbox policy.'
  if (result.status === 'sandbox-unavailable') return 'Process sandbox is unavailable on this host.'
  if (result.status === 'runner-failed') return result.error ? `Scheduled command failed (${sanitizeScheduledProcessError(result.error.code, 'PROCESS_FAILED')}).` : 'Scheduled command failed.'
  return 'Scheduled command failed.'
}
const createRunState = (): ScheduledRunState => ({
  output: createOutputCollector(),
  timedOut: false,
  canceled: false,
  guardFailed: false,
  failure: undefined,
  exitCode: null,
  sawChunk: false,
})
const checkGuard = (launch: ScheduledCommandLaunch, state: ScheduledRunState): void => {
  if (!launch.guard) return
  try {
    launch.guard()
  } catch (error) {
    state.guardFailed = true
    throw error
  }
}
const prepareCommand = async (launch: ScheduledCommandLaunch, shell: ScheduledShell, state: ScheduledRunState): Promise<string | undefined> => {
  const aborted = (): boolean => {
    if (!launch.signal.aborted) return false
    state.canceled = true
    return true
  }
  try {
    checkGuard(launch, state)
  } catch (error) {
    state.canceled = true
    state.failure = sanitizeScheduledProcessError(error, 'Authorization check failed.')
    return undefined
  }
  if (aborted()) return undefined
  try {
    const executable = await shellExecutable(shell.shell)
    return aborted() ? undefined : executable
  } catch (error) {
    if (aborted()) return undefined
    state.failure = sanitizeScheduledProcessError(error, 'Scheduled shell is unavailable on this host.')
    return undefined
  }
}
const createCancellation = (launch: ScheduledCommandLaunch, state: ScheduledRunState, stopPoll: () => void): Cancellation => {
  const timeoutController = new AbortController()
  const tracked: { handle: ManagedProcess | undefined; reason: string | undefined } = { handle: undefined, reason: undefined }
  let timer: NodeJS.Timeout | undefined
  const clearTimer = (): void => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
  }
  const request = (reason: string): void => {
    if (tracked.reason !== undefined) return
    tracked.reason = reason
    void tracked.handle?.cancel(reason).catch(() => {})
  }
  const onAbort = (): void => {
    if (state.timedOut) return
    state.canceled = true
    clearTimer()
    stopPoll()
    request('cancelled')
  }
  timer = setTimeout((): void => {
    if (state.canceled) return
    state.timedOut = true
    clearTimer()
    stopPoll()
    launch.signal.removeEventListener('abort', onAbort)
    timeoutController.abort(new Error('Scheduled command timed out'))
    request('timed-out')
  }, launch.timeoutMs)
  timer.unref()
  launch.signal.addEventListener('abort', onAbort, { once: true })
  if (launch.signal.aborted) {
    launch.signal.removeEventListener('abort', onAbort)
    onAbort()
  }
  return {
    signal: AbortSignal.any([launch.signal, timeoutController.signal]),
    cancel: request,
    attach: (handle: ManagedProcess): void => {
      tracked.handle = handle
      if (tracked.reason !== undefined) void handle.cancel(tracked.reason).catch(() => {})
    },
    stop: (): void => {
      clearTimer()
      launch.signal.removeEventListener('abort', onAbort)
    },
  }
}
const startScheduledProcess = async (
  host: ProcessHost,
  launch: ScheduledCommandLaunch,
  processLaunch: ProcessLaunch,
  cancellation: Cancellation,
  state: ScheduledRunState,
): Promise<ManagedProcess | undefined> => {
  let handle: ManagedProcess
  try {
    handle = await host.start(
      processLaunch,
      cancellation.signal,
      undefined,
      launch.guard === undefined ? undefined : (): void => checkGuard(launch, state),
      (chunk: ProcessOutput['chunks'][number], chunkTruncated): void => {
        state.sawChunk = true
        state.output.append(chunk.text, chunkTruncated)
      },
    )
  } catch (error: unknown) {
    cancellation.stop()
    if (state.timedOut || state.canceled) return undefined
    state.canceled = state.guardFailed
    state.failure = sanitizeScheduledProcessError(error, state.guardFailed ? 'Authorization check failed.' : 'Failed to start the scheduled command.')
    return undefined
  }
  cancellation.attach(handle)
  if (state.timedOut || state.canceled || launch.signal.aborted) {
    if (!state.timedOut && !state.canceled) state.canceled = true
    if (!state.timedOut && !state.guardFailed) cancellation.cancel('cancelled')
    cancellation.stop()
    return handle
  }
  try {
    checkGuard(launch, state)
  } catch (error) {
    state.canceled = true
    state.failure = sanitizeScheduledProcessError(error, 'Authorization check failed.')
    cancellation.stop()
    cancellation.cancel('guard-failed')
  }
  return handle
}
const startGuardPoll = (launch: ScheduledCommandLaunch, state: ScheduledRunState, cancellation: Cancellation): (() => void) => {
  if (launch.guard === undefined || state.canceled || state.timedOut) return (): void => {}
  const timer = setInterval((): void => {
    try {
      checkGuard(launch, state)
    } catch (error) {
      clearInterval(timer)
      state.guardFailed = true
      state.canceled = true
      state.failure = sanitizeScheduledProcessError(error, 'Authorization check failed.')
      cancellation.stop()
      cancellation.cancel('guard-failed')
    }
  }, GUARD_POLL_MS)
  timer.unref()
  return (): void => {
    clearInterval(timer)
  }
}
const applyResult = (state: ScheduledRunState, result: ProcessResult | undefined): void => {
  if (result === undefined) return
  if (!state.sawChunk) {
    state.output.append(result.stdout)
    state.output.append(result.stderr)
  }
  if (result.truncated) state.output.markTruncated()
  if (result.status === 'cancelled' && result.cancellationReason === 'timeout' && !state.canceled) state.timedOut = true
  if (result.status === 'cancelled') state.canceled = true
  if (!state.timedOut && !state.canceled && result.status !== 'completed') state.failure ??= processFailureMessage(result)
  state.exitCode = state.timedOut || state.canceled ? null : (result.exitCode ?? null)
}
const finishResult = (state: ScheduledRunState, startedAt: number): ScheduledCommandResult => ({
  exitCode: state.exitCode,
  output: state.output.finish(),
  durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
  timedOut: state.timedOut,
  truncated: state.output.isTruncated(),
  canceled: state.canceled,
  ...(state.guardFailed ? { guardFailed: true } : {}),
  ...(state.failure === undefined ? {} : { error: state.failure }),
})

/** Run one fixed shell command through the supervised process host with bounded output and cancellation. */
export const runScheduledCommand = async (host: ProcessHost, launch: ScheduledCommandLaunch): Promise<ScheduledCommandResult> => {
  const startedAt = performance.now()
  const state = createRunState()
  const shell = selectScheduledShell(launch.command)
  const executable = await prepareCommand(launch, shell, state)
  if (executable === undefined) return finishResult(state, startedAt)
  const poll: { stop: () => void } = { stop: (): void => {} }
  const cancellation = createCancellation(launch, state, () => poll.stop())
  if (launch.signal.aborted || state.canceled) {
    if (!state.timedOut) state.canceled = true
    cancellation.stop()
    return finishResult(state, startedAt)
  }
  const processLaunch: ProcessLaunch = {
    executable,
    args: shell.args,
    cwd: launch.cwd,
    policy: launch.policy,
    timeoutMs: launch.timeoutMs,
    pty: false,
    input: '',
  }
  const handle = await startScheduledProcess(host, launch, processLaunch, cancellation, state)
  if (handle === undefined) return finishResult(state, startedAt)
  poll.stop = startGuardPoll(launch, state, cancellation)
  let result: ProcessResult | undefined
  try {
    result = await handle.result
  } catch (error) {
    if (!state.timedOut && !state.canceled) state.failure ??= sanitizeScheduledProcessError(error, 'Scheduled command failed.')
  } finally {
    poll.stop()
    cancellation.stop()
    await handle.release().catch((error: unknown): void => {
      state.failure ??= sanitizeScheduledProcessError(error, 'Failed to release the scheduled command process.')
    })
  }
  applyResult(state, result)
  return finishResult(state, startedAt)
}
