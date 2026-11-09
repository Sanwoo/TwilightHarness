import { randomUUID, createHash } from 'node:crypto'
import { readFile, access } from 'node:fs/promises'
import { constants } from 'node:fs'
import { release } from 'node:os'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { Type } from 'typebox'
import { parseDto, JsonValueSchema, type JsonValue } from '@workspace/shared'
import type { ManagedProcess, ProcessHost } from '../process/process-host.ts'
import { ToolExecutionError } from '../tools/tool-registry.ts'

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
    sourceSha256: Type.String({ pattern: '^[a-f0-9]{64}$' }),
    sha256: Type.String({ pattern: '^[a-f0-9]{64}$' }),
  },
  exact,
)
const frameSchema = Type.Union([
  Type.Object({ id: Type.String(), result: JsonValueSchema }, exact),
  Type.Object({ id: Type.Union([Type.String(), Type.Null()]), error: Type.Object({ code: Type.String(), message: Type.String() }, exact) }, exact),
  Type.Object({ type: Type.Literal('diagnostic'), requestId: Type.String(), stage: Type.String(), elapsedMs: Type.Number(), errorCode: Type.Optional(Type.String()) }, exact),
])
export const nativeHelperDirectory = fileURLToPath(new URL('./', import.meta.url)).replace('app.asar/', 'app.asar.unpacked/')
export const nativeHelperSupport = async (): Promise<{ phase: 'ready' | 'unsupported' | 'missing' | 'failed'; message: string }> => {
  if (process.platform !== 'darwin' || Number(release().split('.')[0]) < 23 || !['arm64', 'x64'].includes(process.arch))
    return { phase: 'unsupported', message: '原生 CUA 仅支持 macOS 14+ arm64/x64。' }
  try {
    const contents = await readFile(join(nativeHelperDirectory, 'manifest.json'), 'utf8')
    const pin = await readFile(new URL('../native.sha256', import.meta.url), 'utf8')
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

/** One Session owns one B12 process and its handles. Cancellation waits for native cleanup acknowledgement. */
export const createNativeRuntime = (processes: ProcessHost, directory: string): NativeRuntime => {
  let handle: ManagedProcess | undefined
  let starting: Promise<ManagedProcess> | undefined
  let closed = false
  let failure: Error | undefined
  let pending: { id: string; resolve: (value: JsonValue) => void; reject: (error: Error) => void } | undefined
  let closeWork: Promise<void> | undefined
  const startupAbort = new AbortController()
  let parts: string[] = []
  let bytes = 0
  const fail = (error: Error): void => {
    failure ??= error
    pending?.reject(error)
    parts = []
    bytes = 0
  }
  const receive = (chunk: string, truncated: boolean): void => {
    if (failure) return
    try {
      if (truncated) throw new Error('B12 丢失了原生协议输出；全部句柄已失效。')
      const lines = chunk.split('\n')
      lines.forEach((part, index): void => {
        parts.push(part)
        bytes += Buffer.byteLength(part)
        if (bytes > 8388608) throw new Error('原生响应超过 8 MiB。')
        if (index === lines.length - 1) return
        const line = parts.join('')
        parts = []
        bytes = 0
        const frame = parseDto(frameSchema, JSON.parse(line))
        if ('type' in frame) return
        if (!pending || frame.id !== pending.id) throw new Error('原生协议响应身份不符。')
        if ('error' in frame) pending.reject(new ToolExecutionError(frame.error.code, frame.error.message))
        else pending.resolve(frame.result)
      })
    } catch (error: unknown) {
      fail(new ToolExecutionError('NATIVE_PROTOCOL', error instanceof Error ? error.message : '原生协议无效。'))
      void handle?.cancel('native-protocol-invalid')
    }
  }
  const ensure = (): Promise<ManagedProcess> =>
    (starting ??= (async (): Promise<ManagedProcess> => {
      const support = await nativeHelperSupport()
      if (support.phase !== 'ready') throw new ToolExecutionError('NATIVE_UNAVAILABLE', support.message)
      if (closed) throw new Error('原生执行已关闭。')
      handle = await processes.start(
        {
          executable: join(nativeHelperDirectory, 'twilight-cua-native'),
          args: ['--max-response-bytes', '8388608', '--ax-timeout-ms', '3000', '--timeout-ms', '30000', '--screenshot-timeout-ms', '10000', '--shutdown-grace-ms', '3000'],
          cwd: directory,
          policy: { mode: 'danger-full-access', workspaceRoot: directory, additionalWritableRoots: [] },
          timeoutMs: 300000,
          pty: false,
        },
        startupAbort.signal,
        undefined,
        undefined,
        (chunk, truncated): void => {
          if (chunk.stream === 'stdout') receive(chunk.text, truncated)
        },
        { env: {}, ownerDeadline: true, maxOutputBytes: 12 * 1024 * 1024 },
      )
      void handle.result.then(
        (): void => fail(new ToolExecutionError('NATIVE_CLOSED', '原生进程已退出；请重新选择应用。')),
        (error: unknown): void => fail(new Error(String(error))),
      )
      return handle
    })().catch((error: unknown): never => {
      const diagnostic = error instanceof Error ? error : new Error('原生进程启动失败。')
      fail(diagnostic)
      throw diagnostic
    }))
  const write = (process: ManagedProcess, text: string): void => {
    for (let offset = 0; offset < text.length;) {
      let end = Math.min(offset + 16000, text.length)
      if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end--
      process.input(text.slice(offset, end))
      offset = end
    }
  }
  return {
    unavailable: () => closed || !!failure,
    request: async (method, params, signal) => {
      signal.throwIfAborted()
      if (closed || failure) throw failure ?? new ToolExecutionError('NATIVE_CLOSED', '原生进程已关闭。')
      if (pending) throw new Error('原生调用必须按顺序执行。')
      const abortStartup = (): void => {
        startupAbort.abort(signal.reason)
      }
      if (!handle) signal.addEventListener('abort', abortStartup, { once: true })
      const process = await ensure().finally((): void => {
        signal.removeEventListener('abort', abortStartup)
      })
      signal.throwIfAborted()
      if (closed || failure) throw failure ?? new Error('原生进程已关闭。')
      const id = randomUUID()
      const { promise: result, resolve: resolveResult, reject: rejectResult } = Promise.withResolvers<JsonValue>()
      pending = { id, resolve: resolveResult, reject: rejectResult }
      let interrupted = false
      let cleanup: NodeJS.Timeout | undefined
      const abort = (): void => {
        if (interrupted) return
        interrupted = true
        try {
          write(process, JSON.stringify({ type: 'cancel', id }) + '\n')
        } catch (error: unknown) {
          fail(new Error(String(error)))
        }
        cleanup = setTimeout((): void => {
          fail(new ToolExecutionError('NATIVE_CLEANUP_UNKNOWN', '原生取消未确认；效果未知，请重新观察。'))
          void process.cancel('native-cleanup-timeout')
        }, 9500)
      }
      signal.addEventListener('abort', abort, { once: true })
      const timeout = setTimeout(abort, 31000)
      try {
        const frame = JSON.stringify({ id, method, params }) + '\n'
        if (Buffer.byteLength(frame) > 1048576) throw new Error('原生请求超过 1 MiB。')
        write(process, frame)
        const value = await result
        if (interrupted || signal.aborted) throw new ToolExecutionError('NATIVE_CANCELLED', '操作取消，可能存在部分效果；请重新观察。')
        if (failure) throw failure
        return value
      } finally {
        clearTimeout(timeout)
        clearTimeout(cleanup)
        signal.removeEventListener('abort', abort)
        pending = undefined
      }
    },
    close: (): Promise<void> =>
      (closeWork ??= (async (): Promise<void> => {
        closed = true
        if (!handle) startupAbort.abort(new Error('Native startup cancelled'))
        await starting?.catch((): void => {})
        if (!handle) return
        handle.end()
        const timer = setTimeout((): void => {
          void handle?.cancel('native-close-timeout')
        }, 9500)
        try {
          await handle.result
          await handle.release()
        } finally {
          clearTimeout(timer)
          fail(new ToolExecutionError('NATIVE_CLOSED', '原生句柄已释放。'))
        }
      })()),
  }
}
