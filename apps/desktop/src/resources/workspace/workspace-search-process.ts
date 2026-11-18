import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'
import { unpackedPath } from '../../storage/asar-path.ts'

export const searchProcessLimits = { stdoutBytes: 20_000_000, stderrBytes: 65_536, timeoutMs: 30_000, graceMs: 3_000 } as const

let binary: Promise<string> | undefined
export const resolveSearchBinary = (): Promise<string> => (binary ??= import('@vscode/ripgrep').then(({ rgPath }) => unpackedPath(rgPath)))

/** A packaged executable and plain argv keep shell expansion and host ripgrep configuration outside this boundary. */
export const runWorkspaceSearch = async (args: string[], cwd: string, caller: AbortSignal, check: () => void = (): void => {}): Promise<{ stdout: string; noMatches: boolean }> => {
  const signal = AbortSignal.any([caller, AbortSignal.timeout(searchProcessLimits.timeoutMs)])
  const aborted = (): ToolExecutionError => new ToolExecutionError('SEARCH_ABORTED', 'Search aborted by its caller or the 30 second timeout')
  if (signal.aborted) throw aborted()
  let executable: string
  try {
    executable = await resolveSearchBinary()
  } catch (error) {
    throw new ToolExecutionError('SEARCH_FAILED', `Packaged ripgrep could not be loaded: ${String(error)}`)
  }
  if (signal.aborted) throw aborted()
  check()
  return new Promise<{ stdout: string; noMatches: boolean }>((resolve, reject): void => {
    const child = spawn(executable, ['--no-config', ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true })
    const chunks: Buffer[] = []
    let bytes = 0
    let stderr = Buffer.alloc(0)
    let stderrTruncated = false
    let failure: ToolExecutionError | undefined
    let grace: ReturnType<typeof setTimeout> | undefined
    const terminate = (force: boolean): void => {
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
    const stop = (): void => {
      if (grace) return
      terminate(false)
      grace = setTimeout(() => terminate(true), searchProcessLimits.graceMs)
    }
    const abort = (): void => {
      failure = aborted()
      stop()
    }
    signal.addEventListener('abort', abort, { once: true })
    child.stdout.on('data', (chunk: Buffer): void => {
      if (failure) return
      bytes += chunk.length
      if (bytes > searchProcessLimits.stdoutBytes) {
        failure = new ToolExecutionError('SEARCH_RAW_OUTPUT_OVERFLOW', 'Search exceeded the 20000000-byte raw output limit; narrow pattern, path, or include and retry')
        chunks.length = 0
        stop()
        return
      }
      chunks.push(chunk)
    })
    child.stderr.on('data', (chunk: Buffer): void => {
      const combined = Buffer.concat([stderr, chunk])
      stderrTruncated ||= combined.length > searchProcessLimits.stderrBytes
      stderr = combined.subarray(Math.max(0, combined.length - searchProcessLimits.stderrBytes))
    })
    child.once('error', (error): void => {
      failure ??= new ToolExecutionError('SEARCH_FAILED', `ripgrep could not start: ${error.message}`)
    })
    child.once('close', (code, killed): void => {
      clearTimeout(grace)
      signal.removeEventListener('abort', abort)
      if (signal.aborted) return reject(aborted())
      if (failure) return reject(failure)
      if (killed || code === null) return reject(new ToolExecutionError('SEARCH_FAILED', `ripgrep was terminated by ${killed ?? 'an unknown signal'}`))
      if (code !== 0 && code !== 1) {
        const detail = `${stderr.toString('utf8').trim()}${stderrTruncated ? ' [stderr truncated]' : ''}`
        return reject(new ToolExecutionError(/regex parse error|error parsing glob/i.test(detail) ? 'SEARCH_INVALID_PATTERN' : 'SEARCH_FAILED', `ripgrep search failed (exit ${code}): ${detail}`))
      }
      resolve({ stdout: Buffer.concat(chunks, bytes).toString('utf8'), noMatches: code === 1 })
    })
    if (signal.aborted) abort()
  }).catch((error: unknown): never => {
    if (error instanceof ToolExecutionError) throw error
    if (signal.aborted) throw aborted()
    throw new ToolExecutionError('SEARCH_FAILED', `ripgrep could not start: ${String(error)}`)
  })
}
