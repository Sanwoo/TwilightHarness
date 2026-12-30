import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'
import { unpackedPath } from '../../storage/asar-path.ts'

const searchProcessLimits = { stdoutBytes: 20_000_000, stderrBytes: 65_536, timeoutMs: 30_000, graceMs: 3_000 } as const

let binary: Promise<string> | undefined
/** Dynamically required by the packaged search audit; keep exported. */
export const resolveSearchBinary = (): Promise<string> => (binary ??= import('@vscode/ripgrep').then(({ rgPath }) => unpackedPath(rgPath)))

interface SearchProcessChild {
  pid?: number | undefined
  kill: (signal?: NodeJS.Signals) => boolean
}
interface SearchProcessState {
  chunks: Buffer[]
  bytes: number
  stderr: Buffer
  stderrTruncated: boolean
  failure: ToolExecutionError | undefined
  grace: ReturnType<typeof setTimeout> | undefined
}

const loadSearchExecutable = async (): Promise<string> => {
  try {
    return await resolveSearchBinary()
  } catch (error: unknown) {
    throw new ToolExecutionError('SEARCH_FAILED', `Packaged ripgrep could not be loaded: ${String(error)}`)
  }
}

const terminateSearchProcess = (child: SearchProcessChild, force: boolean): void => {
  if (!child.pid) return
  if (process.platform === 'win32') {
    const killer = spawn(join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/pid', String(child.pid), '/T', ...(force ? ['/F'] : [])], {
      stdio: 'ignore',
      windowsHide: true,
    })
    killer.once('error', (): void => {
      child.kill(force ? 'SIGKILL' : 'SIGTERM')
    })
  } else {
    try {
      process.kill(-child.pid, force ? 'SIGKILL' : 'SIGTERM')
    } catch {
      child.kill(force ? 'SIGKILL' : 'SIGTERM')
    }
  }
}

const stopSearchProcess = (state: SearchProcessState, child: SearchProcessChild): void => {
  if (state.grace) return
  terminateSearchProcess(child, false)
  state.grace = setTimeout(() => terminateSearchProcess(child, true), searchProcessLimits.graceMs)
}

const appendSearchStdout = (state: SearchProcessState, child: SearchProcessChild, chunk: Buffer): void => {
  if (state.failure) return
  state.bytes += chunk.length
  if (state.bytes > searchProcessLimits.stdoutBytes) {
    state.failure = new ToolExecutionError('SEARCH_RAW_OUTPUT_OVERFLOW', 'Search exceeded the 20000000-byte raw output limit; narrow pattern, path, or include and retry')
    state.chunks.length = 0
    stopSearchProcess(state, child)
    return
  }
  state.chunks.push(chunk)
}

const appendSearchStderr = (state: SearchProcessState, chunk: Buffer): void => {
  const combined = Buffer.concat([state.stderr, chunk])
  state.stderrTruncated ||= combined.length > searchProcessLimits.stderrBytes
  state.stderr = combined.subarray(Math.max(0, combined.length - searchProcessLimits.stderrBytes))
}

const finishSearchProcess = (
  state: SearchProcessState,
  signal: AbortSignal,
  aborted: () => ToolExecutionError,
  abortListener: () => void,
  code: number | null,
  killed: NodeJS.Signals | null,
  resolve: (value: { stdout: string; noMatches: boolean }) => void,
  reject: (reason?: unknown) => void,
): void => {
  clearTimeout(state.grace)
  signal.removeEventListener('abort', abortListener)
  if (signal.aborted) return reject(aborted())
  if (state.failure) return reject(state.failure)
  if (killed || code === null) return reject(new ToolExecutionError('SEARCH_FAILED', `ripgrep was terminated by ${killed ?? 'an unknown signal'}`))
  if (code !== 0 && code !== 1) {
    const detail = `${state.stderr.toString('utf8').trim()}${state.stderrTruncated ? ' [stderr truncated]' : ''}`
    return reject(new ToolExecutionError(/regex parse error|error parsing glob/i.test(detail) ? 'SEARCH_INVALID_PATTERN' : 'SEARCH_FAILED', `ripgrep search failed (exit ${code}): ${detail}`))
  }
  resolve({ stdout: Buffer.concat(state.chunks, state.bytes).toString('utf8'), noMatches: code === 1 })
}

const executeSearchProcess = (executable: string, args: string[], cwd: string, signal: AbortSignal, aborted: () => ToolExecutionError): Promise<{ stdout: string; noMatches: boolean }> => {
  return new Promise<{ stdout: string; noMatches: boolean }>((resolve, reject): void => {
    const child = spawn(executable, ['--no-config', ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true })
    const state: SearchProcessState = { chunks: [], bytes: 0, stderr: Buffer.alloc(0), stderrTruncated: false, failure: undefined, grace: undefined }
    const abort = (): void => {
      state.failure = aborted()
      stopSearchProcess(state, child)
    }
    signal.addEventListener('abort', abort, { once: true })
    child.stdout.on('data', (chunk: Buffer): void => appendSearchStdout(state, child, chunk))
    child.stderr.on('data', (chunk: Buffer): void => appendSearchStderr(state, chunk))
    child.once('error', (error): void => {
      state.failure ??= new ToolExecutionError('SEARCH_FAILED', `ripgrep could not start: ${error.message}`)
    })
    child.once('close', (code, killed): void => finishSearchProcess(state, signal, aborted, abort, code, killed, resolve, reject))
    if (signal.aborted) abort()
  })
}

/** A packaged executable and plain argv keep shell expansion and host ripgrep configuration outside this boundary. */
export const runWorkspaceSearch = async (args: string[], cwd: string, caller: AbortSignal, check: () => void = (): void => {}): Promise<{ stdout: string; noMatches: boolean }> => {
  const signal = AbortSignal.any([caller, AbortSignal.timeout(searchProcessLimits.timeoutMs)])
  const aborted = (): ToolExecutionError => new ToolExecutionError('SEARCH_ABORTED', 'Search aborted by its caller or the 30 second timeout')
  if (signal.aborted) throw aborted()
  const executable = await loadSearchExecutable()
  if (signal.aborted) throw aborted()
  check()
  return executeSearchProcess(executable, args, cwd, signal, aborted).catch((error: unknown): never => {
    if (error instanceof ToolExecutionError) throw error
    if (signal.aborted) throw aborted()
    throw new ToolExecutionError('SEARCH_FAILED', `ripgrep could not start: ${String(error)}`)
  })
}
