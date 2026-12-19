import { JsonValueSchema, parseDto, Sha256Schema, type JsonValue } from '@workspace/shared/common'
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { access, readFile } from 'node:fs/promises'
import { release } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Type } from 'typebox'
import { createJsonLineReader } from '../../platform/process/json-lines.ts'
import type { ManagedProcess, ProcessHost } from '../../platform/process/process-host.ts'
import { unpackedPath } from '../../storage/asar-path.ts'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'

const exact = { additionalProperties: false }
const manifestSchema = Type.Object(
  {
    protocol: Type.Literal(1),
    platform: Type.Literal('darwin'),
    arch: Type.String(),
    minimumOs: Type.Literal(14),
    swift: Type.Literal(6),
    upstream: Type.Literal('f3803c96974ad4a94195fb97e5c637e9c2a3afe3'),
    signing: Type.Literal('development-adhoc'),
    sourceSha256: Sha256Schema,
    sha256: Sha256Schema,
  },
  exact,
)
const frameSchema = Type.Union([
  Type.Object({ id: Type.String(), result: JsonValueSchema }, exact),
  Type.Object({ id: Type.Union([Type.String(), Type.Null()]), error: Type.Object({ code: Type.String(), message: Type.String() }, exact) }, exact),
  Type.Object({ type: Type.Literal('diagnostic'), requestId: Type.String(), stage: Type.String(), elapsedMs: Type.Number(), errorCode: Type.Optional(Type.String()) }, exact),
])
export const nativeHelperDirectory = unpackedPath(fileURLToPath(new URL('../../native/', import.meta.url)))
export const nativeHelperSupport = async (): Promise<{ phase: 'ready' | 'unsupported' | 'missing' | 'failed'; message: string }> => {
  if (process.platform !== 'darwin' || Number(release().split('.')[0]) < 23 || !['arm64', 'x64'].includes(process.arch))
    return { phase: 'unsupported', message: '原生 CUA 仅支持 macOS 14+ arm64/x64。' }
  try {
    const contents = await readFile(join(nativeHelperDirectory, 'manifest.json'), 'utf8')
    const pin = await readFile(new URL('../../native.sha256', import.meta.url), 'utf8')
    if (createHash('sha256').update(contents).digest('hex') !== pin.trim()) return { phase: 'failed', message: '原生 helper 资源清单完整性不符，请重新构建或安装。' }
    const manifest = parseDto(manifestSchema, JSON.parse(contents))
    const binary = join(nativeHelperDirectory, 'twilight-cua-native')
    await access(binary, constants.X_OK)
    if (
      manifest.arch !== process.arch ||
      createHash('sha256')
        .update(await readFile(binary))
        .digest('hex') !== manifest.sha256
    )
      return { phase: 'failed', message: '原生 helper 架构或 SHA-256 不符。请重新构建或安装应用。' }
    return { phase: 'ready', message: '原生控制资源已就绪；应用许可与 macOS 系统权限分别授权。' }
  } catch (error: unknown) {
    return { phase: 'missing', message: `原生 helper 缺失或清单无效，请运行 pnpm --filter @workspace/desktop native:build 或重新安装。${error instanceof Error ? error.message.slice(0, 200) : ''}` }
  }
}

export interface NativeRuntime {
  unavailable: () => boolean
  request: (method: string, params: Record<string, JsonValue>, signal: AbortSignal) => Promise<JsonValue>
  close: () => Promise<void>
}
type FrameReader = ReturnType<typeof createJsonLineReader>
interface NativeRuntimeState {
  processes: ProcessHost
  directory: string
  handle?: ManagedProcess
  starting?: Promise<ManagedProcess>
  closed: boolean
  failure?: Error
  pending?: { id: string; resolve: (value: JsonValue) => void; reject: (error: Error) => void } | undefined
  closeWork?: Promise<void>
  startupAbort: AbortController
}

const failNativeRuntime = (state: NativeRuntimeState, frames: FrameReader, error: Error): void => {
  state.failure ??= error
  state.pending?.reject(error)
  frames.close()
}

const protocolFailure = (state: NativeRuntimeState, frames: FrameReader, error: Error): void => {
  failNativeRuntime(state, frames, new ToolExecutionError('NATIVE_PROTOCOL', error.message))
  void state.handle?.cancel('native-protocol-invalid')
}

const receiveNativeFrame = (state: NativeRuntimeState, frames: FrameReader, line: string): void => {
  const frame = parseDto(frameSchema, JSON.parse(line))
  if ('type' in frame) return
  const pending = state.pending
  if (!pending || frame.id !== pending.id) throw new Error('原生协议响应身份不符。')
  if ('error' in frame) pending.reject(new ToolExecutionError(frame.error.code, frame.error.message))
  else pending.resolve(frame.result)
}

const receiveNativeOutput = (state: NativeRuntimeState, frames: FrameReader, chunk: string, truncated: boolean): void => {
  if (state.failure) return
  if (truncated) protocolFailure(state, frames, new Error('B12 丢失了原生协议输出；全部句柄已失效。'))
  else frames.write(chunk)
}

const startNativeRuntimeProcess = async (state: NativeRuntimeState, frames: FrameReader): Promise<ManagedProcess> => {
  const support = await nativeHelperSupport()
  if (support.phase !== 'ready') throw new ToolExecutionError('NATIVE_UNAVAILABLE', support.message)
  if (state.closed) throw new Error('原生执行已关闭。')
  const handle = await state.processes.start(
    {
      executable: join(nativeHelperDirectory, 'twilight-cua-native'),
      args: ['--max-response-bytes', '8388608', '--ax-timeout-ms', '3000', '--timeout-ms', '30000', '--screenshot-timeout-ms', '10000', '--shutdown-grace-ms', '3000'],
      cwd: state.directory,
      policy: { mode: 'danger-full-access', workspaceRoot: state.directory, additionalWritableRoots: [] },
      timeoutMs: 300000,
      pty: false,
    },
    state.startupAbort.signal,
    undefined,
    undefined,
    (chunk, truncated): void => {
      if (chunk.stream === 'stdout') receiveNativeOutput(state, frames, chunk.text, truncated)
    },
    { env: {}, ownerDeadline: true, maxOutputBytes: 12 * 1024 * 1024 },
  )
  state.handle = handle
  void handle.result.then(
    (): void => failNativeRuntime(state, frames, new ToolExecutionError('NATIVE_CLOSED', '原生进程已退出；请重新选择应用。')),
    (error: unknown): void => failNativeRuntime(state, frames, new Error(String(error))),
  )
  return handle
}

const ensureNativeProcess = (state: NativeRuntimeState, frames: FrameReader): Promise<ManagedProcess> =>
  (state.starting ??= startNativeRuntimeProcess(state, frames).catch((error: unknown): never => {
    const diagnostic = error instanceof Error ? error : new Error('原生进程启动失败。')
    failNativeRuntime(state, frames, diagnostic)
    throw diagnostic
  }))

const writeNativeInput = (process: ManagedProcess, text: string): void => {
  for (let offset = 0; offset < text.length;) {
    let end = Math.min(offset + 16000, text.length)
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end--
    process.input(text.slice(offset, end))
    offset = end
  }
}

const requestNativeRuntime = async (state: NativeRuntimeState, frames: FrameReader, method: string, params: Record<string, JsonValue>, signal: AbortSignal): Promise<JsonValue> => {
  signal.throwIfAborted()
  if (state.closed || state.failure) throw state.failure ?? new ToolExecutionError('NATIVE_CLOSED', '原生进程已关闭。')
  if (state.pending) throw new Error('原生调用必须按顺序执行。')
  const abortStartup = (): void => {
    state.startupAbort.abort(signal.reason)
  }
  if (!state.handle) signal.addEventListener('abort', abortStartup, { once: true })
  const process = await ensureNativeProcess(state, frames).finally((): void => {
    signal.removeEventListener('abort', abortStartup)
  })
  signal.throwIfAborted()
  if (state.closed || state.failure) throw state.failure ?? new Error('原生进程已关闭。')
  const id = randomUUID()
  const { promise: result, resolve: resolveResult, reject: rejectResult } = Promise.withResolvers<JsonValue>()
  state.pending = { id, resolve: resolveResult, reject: rejectResult }
  let interrupted = false
  let cleanup: NodeJS.Timeout | undefined
  const abort = (): void => {
    if (interrupted) return
    interrupted = true
    try {
      writeNativeInput(process, JSON.stringify({ type: 'cancel', id }) + '\n')
    } catch (error: unknown) {
      failNativeRuntime(state, frames, new Error(String(error)))
    }
    cleanup = setTimeout((): void => {
      failNativeRuntime(state, frames, new ToolExecutionError('NATIVE_CLEANUP_UNKNOWN', '原生取消未确认；效果未知，请重新观察。'))
      void process.cancel('native-cleanup-timeout')
    }, 9500)
  }
  signal.addEventListener('abort', abort, { once: true })
  const timeout = setTimeout(abort, 31000)
  try {
    const frame = JSON.stringify({ id, method, params }) + '\n'
    if (Buffer.byteLength(frame) > 1048576) throw new Error('原生请求超过 1 MiB。')
    writeNativeInput(process, frame)
    const value = await result
    if (interrupted || signal.aborted) throw new ToolExecutionError('NATIVE_CANCELLED', '操作取消，可能存在部分效果；请重新观察。')
    if (state.failure) throw state.failure
    return value
  } finally {
    clearTimeout(timeout)
    clearTimeout(cleanup)
    signal.removeEventListener('abort', abort)
    state.pending = undefined
  }
}

const closeNativeRuntime = (state: NativeRuntimeState, frames: FrameReader): Promise<void> =>
  (state.closeWork ??= (async (): Promise<void> => {
    state.closed = true
    if (!state.handle) state.startupAbort.abort(new Error('Native startup cancelled'))
    await state.starting?.catch((): void => {})
    const handle = state.handle
    if (!handle) return
    handle.end()
    const timer = setTimeout((): void => {
      void handle.cancel('native-close-timeout')
    }, 9500)
    try {
      await handle.result
      await handle.release()
    } finally {
      clearTimeout(timer)
      failNativeRuntime(state, frames, new ToolExecutionError('NATIVE_CLOSED', '原生句柄已释放。'))
    }
  })())

/** One Session owns one managed process and its handles. Cancellation waits for native cleanup acknowledgement. */
export const createNativeRuntime = (processes: ProcessHost, directory: string): NativeRuntime => {
  const state: NativeRuntimeState = { processes, directory, closed: false, startupAbort: new AbortController() }
  const frames = createJsonLineReader({
    maxBytes: 8388608,
    budget: 'frame',
    limitMessage: '原生响应超过 8 MiB。',
    receive: (line): void => receiveNativeFrame(state, frames, line),
    fail: (error): void => protocolFailure(state, frames, error),
  })
  return {
    unavailable: () => state.closed || !!state.failure,
    request: (method, params, signal) => requestNativeRuntime(state, frames, method, params, signal),
    close: () => closeNativeRuntime(state, frames),
  }
}
