import { exact, JsonValueSchema, parseDto, type JsonValue } from '@workspace/shared/common'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { release } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Type } from 'typebox'
import { createJsonLineReader } from '../../platform/process/json-lines.ts'
import type { ManagedProcess, ProcessHost } from '../../platform/process/process-host.ts'
import { workerResources } from '../../platform/resources/packaged-resources.ts'
import { unpackedFileUrl, unpackedPath } from '../../storage/asar-path.ts'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'

const frameSchema = Type.Union([
  Type.Object({ id: Type.String(), result: JsonValueSchema }, exact),
  Type.Object({ id: Type.Union([Type.String(), Type.Null()]), error: Type.Object({ code: Type.String(), message: Type.String() }, exact) }, exact),
  Type.Object({ type: Type.Literal('diagnostic'), requestId: Type.String(), stage: Type.String(), elapsedMs: Type.Number(), errorCode: Type.Optional(Type.String()) }, exact),
])

const agentDesktopBinaryName = (): string | undefined => {
  if (process.platform !== 'darwin') return undefined
  return process.arch === 'arm64' ? 'agent-desktop-darwin-arm64' : process.arch === 'x64' ? 'agent-desktop-darwin-x64' : undefined
}

const agentDesktopBinary = (): string => {
  const name = agentDesktopBinaryName()
  if (!name) throw new ToolExecutionError('NATIVE_UNAVAILABLE', 'agent-desktop is unavailable for this platform')
  const packageDirectory = dirname(createRequire(import.meta.url).resolve('agent-desktop/package.json'))
  return unpackedPath(join(packageDirectory, 'bin', name))
}

export const nativeHelperDirectory = agentDesktopBinaryName() === undefined ? '' : dirname(agentDesktopBinary())
export const nativeHelperSupport = async (): Promise<{ phase: 'ready' | 'unsupported' | 'missing' | 'failed'; message: string }> => {
  if (process.platform !== 'darwin' || Number(release().split('.')[0]) < 23 || !['arm64', 'x64'].includes(process.arch))
    return { phase: 'unsupported', message: '原生 CUA 仅支持 macOS 14+ arm64/x64。' }
  try {
    await access(agentDesktopBinary(), constants.X_OK)
    await access(unpackedPath(fileURLToPath(new URL(`../../${workerResources.nativeHelper.file}`, import.meta.url))), constants.F_OK)
    return { phase: 'ready', message: '原生控制资源已就绪；应用许可与 macOS 系统权限分别授权。' }
  } catch (error: unknown) {
    return { phase: 'missing', message: `agent-desktop 原生资源缺失，请重新安装依赖或重新构建应用。${error instanceof Error ? error.message.slice(0, 200) : ''}` }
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
  const helper = unpackedFileUrl(new URL(`../../${workerResources.nativeHelper.file}`, import.meta.url))
  const configuration = JSON.stringify({ binary: agentDesktopBinary(), session: `twilight-${randomUUID()}` })
  const program = `process.argv[2]=${JSON.stringify(configuration)}; await import(${JSON.stringify(helper)});`
  const handle = await state.processes.startNode(
    program,
    { cwd: state.directory, policy: { mode: 'danger-full-access', workspaceRoot: state.directory, additionalWritableRoots: [] }, timeoutMs: 300000 },
    state.startupAbort.signal,
    undefined,
    undefined,
    (chunk, truncated): void => {
      if (chunk.stream === 'stdout') receiveNativeOutput(state, frames, chunk.text, truncated)
    },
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
