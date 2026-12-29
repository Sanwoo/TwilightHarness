import type { ProcessOutput, ProcessPolicy, ProcessResult } from '@workspace/shared/capabilities'
import type { ManagedProcess, ProcessHost } from '../../platform/process/process-host.ts'
import { sanitizeScheduledProcessError } from './scheduled-process-error.ts'

export interface ScheduledScriptLaunch {
  script: string
  cwd: string
  policy: ProcessPolicy
  timeoutMs: number
  signal: AbortSignal
  guard?: () => void
}

export interface ScheduledScriptResult {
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
const GUARD_POLL_MS = 500
const MAX_SCRIPT_BYTES = 65536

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
const processFailureMessage = (result: ProcessResult): string => {
  if (result.status === 'failed') return result.exitCode === null ? 'Scheduled script failed.' : `Script exited with code ${result.exitCode}.`
  if (result.status === 'policy-denied') return 'Script was denied by the process sandbox policy.'
  if (result.status === 'sandbox-unavailable') return 'Process sandbox is unavailable on this host.'
  if (result.status === 'runner-failed') return result.error ? `Scheduled script failed (${sanitizeScheduledProcessError(result.error.code, 'PROCESS_FAILED')}).` : 'Scheduled script failed.'
  return 'Scheduled script failed.'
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
const checkGuard = (launch: ScheduledScriptLaunch, state: ScheduledRunState): void => {
  if (!launch.guard) return
  try {
    launch.guard()
  } catch (error) {
    state.guardFailed = true
    throw error
  }
}
const prepareScript = (launch: ScheduledScriptLaunch, state: ScheduledRunState): boolean => {
  const aborted = (): boolean => {
    if (!launch.signal.aborted) return false
    state.canceled = true
    return true
  }
  if (launch.script.trim().length === 0) {
    state.failure = 'Scheduled script is empty.'
    return false
  }
  if (Buffer.byteLength(launch.script) > MAX_SCRIPT_BYTES) {
    state.failure = 'Scheduled script exceeds 64 KiB.'
    return false
  }
  try {
    checkGuard(launch, state)
  } catch (error) {
    state.canceled = true
    state.failure = sanitizeScheduledProcessError(error, 'Authorization check failed.')
    return false
  }
  return !aborted()
}
const createCancellation = (launch: ScheduledScriptLaunch, state: ScheduledRunState, stopPoll: () => void): Cancellation => {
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
    timeoutController.abort(new Error('Scheduled script timed out'))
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
const startScheduledNode = async (host: ProcessHost, launch: ScheduledScriptLaunch, cancellation: Cancellation, state: ScheduledRunState): Promise<ManagedProcess | undefined> => {
  let handle: ManagedProcess
  try {
    handle = await host.startNode(
      launch.script,
      { cwd: launch.cwd, policy: launch.policy, timeoutMs: launch.timeoutMs },
      cancellation.signal,
      undefined,
      launch.guard === undefined ? undefined : (): void => checkGuard(launch, state),
      (chunk: ProcessOutput['chunks'][number], chunkTruncated): void => {
        state.sawChunk = true
        state.output.append(chunk.text, chunkTruncated)
      },
    )
  } catch (error) {
    cancellation.stop()
    if (state.timedOut || state.canceled) return undefined
    state.canceled = state.guardFailed
    state.failure = sanitizeScheduledProcessError(error, state.guardFailed ? 'Authorization check failed.' : 'Failed to start the scheduled script.')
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
const startGuardPoll = (launch: ScheduledScriptLaunch, state: ScheduledRunState, cancellation: Cancellation): (() => void) => {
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
const finishResult = (state: ScheduledRunState, startedAt: number): ScheduledScriptResult => ({
  exitCode: state.exitCode,
  output: state.output.finish(),
  durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
  timedOut: state.timedOut,
  truncated: state.output.isTruncated(),
  canceled: state.canceled,
  ...(state.guardFailed ? { guardFailed: true } : {}),
  ...(state.failure === undefined ? {} : { error: state.failure }),
})

/** Run one inline ESM script through the supervised process host with bounded output and cancellation. */
export const runScheduledScript = async (host: ProcessHost, launch: ScheduledScriptLaunch): Promise<ScheduledScriptResult> => {
  const startedAt = performance.now()
  const state = createRunState()
  if (!prepareScript(launch, state)) return finishResult(state, startedAt)
  const poll: { stop: () => void } = { stop: (): void => {} }
  const cancellation = createCancellation(launch, state, () => poll.stop())
  if (launch.signal.aborted || state.canceled) {
    if (!state.timedOut) state.canceled = true
    cancellation.stop()
    return finishResult(state, startedAt)
  }
  const handle = await startScheduledNode(host, launch, cancellation, state)
  if (handle === undefined) return finishResult(state, startedAt)
  poll.stop = startGuardPoll(launch, state, cancellation)
  let result: ProcessResult | undefined
  try {
    result = await handle.result
  } catch (error) {
    if (!state.timedOut && !state.canceled) state.failure ??= sanitizeScheduledProcessError(error, 'Scheduled script failed.')
  } finally {
    poll.stop()
    cancellation.stop()
    await handle.release().catch((error: unknown): void => {
      state.failure ??= sanitizeScheduledProcessError(error, 'Failed to release the scheduled script process.')
    })
  }
  applyResult(state, result)
  return finishResult(state, startedAt)
}
