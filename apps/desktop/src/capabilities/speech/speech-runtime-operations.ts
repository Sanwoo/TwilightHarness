/**
 * Module: capabilities/speech/speech-runtime-operations
 * Responsibility: speech worker process lifecycle, serial job queue, cancellation and native support probing.
 * Boundary: supervises the packaged worker via ProcessHost; no Electron or storage access.
 */
import { speechLimits, type SpeechTranscribe, type SpeechTranscript } from '@workspace/shared/capabilities'
import { createSerialQueue, parseDto, type JsonValue } from '@workspace/shared/common'
import { existsSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { workerResources } from '../../platform/resources/packaged-resources.ts'
import { unpackedFileUrl, unpackedPath } from '../../storage/asar-path.ts'
import type { ManagedProcess, ProcessHost } from '../../platform/process/process-host.ts'
import { SpeechWorkerResultSchema } from './speech-protocol.ts'

interface SpeechWorker {
  abort: AbortController
  handle?: ManagedProcess
  ready: Promise<void>
  starting?: Promise<void>
  next?: ((value: JsonValue) => void) | undefined
  active?: { data: { id: string; audio: string; language: SpeechTranscribe['language'] }; dispatched: boolean; resolve: (result: SpeechTranscript) => void; reject: (error: Error) => void } | undefined
}

/** Runtime options injected by the speech service. */
export interface SpeechRuntimeOptions {
  processes: ProcessHost
  directory: string
  verify: (signal: AbortSignal) => Promise<string>
  changed: (worker: 'idle' | 'loading' | 'ready') => void
}

/** Mutable state for one speech runtime instance. */
export interface SpeechRuntimeState {
  options: SpeechRuntimeOptions
  queue: ReturnType<typeof createSerialQueue>
  jobs: Map<string, { abort: AbortController; done: Promise<unknown> }>
  activeId?: string | undefined
  worker?: SpeechWorker | undefined
  idle?: ReturnType<typeof setTimeout>
  suspension?: Promise<void> | undefined
}

/** Keep the supported matrix identical to the pinned DSH provider; musl has no verified binary. */
export const speechNativeSupport = (): string | null => {
  const target = `${process.platform}-${process.arch}`
  if (!['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-x64'].includes(target)) return `未验证的平台：${target}。支持 macOS arm64/x64、Linux glibc arm64/x64、Windows x64。`
  if (process.platform === 'linux') {
    const report = process.report.getReport() as { header?: { glibcVersionRuntime?: string } }
    if (!report.header?.glibcVersionRuntime) return 'Linux musl 尚无已验证的 SenseVoice native 包。'
  }
  try {
    const require = createRequire(import.meta.url)
    const native = createRequire(require.resolve('sherpa-onnx-node/package.json'))
    const name = `sherpa-onnx-${process.platform === 'win32' ? 'win' : process.platform}-${process.arch}`
    if ((native(`${name}/package.json`) as { version: string }).version !== '1.13.8' || !existsSync(unpackedPath(native.resolve(`${name}/sherpa-onnx.node`))))
      return '本机语音原生库缺失或版本错误，请重新安装应用。'
    return null
  } catch {
    return '本机语音原生包缺失，请重新安装应用。'
  }
}

const stopSpeechWorker = async (state: SpeechRuntimeState, owner: SpeechWorker): Promise<void> => {
  clearTimeout(state.idle)
  owner.abort.abort()
  owner.next?.(null)
  owner.active?.reject(new Error('本地语音进程已停止。'))
  await owner.starting
  await owner.handle?.release()
  if (state.worker === owner) {
    state.worker = undefined
    state.options.changed('idle')
  }
}

const createSpeechWorkerInvoke = (
  owner: SpeechWorker,
  ready: PromiseWithResolvers<void>,
  changed: SpeechRuntimeOptions['changed'],
): ((name: string, raw: unknown, rpcSignal: AbortSignal) => Promise<JsonValue>) => {
  return async (name, raw, rpcSignal): Promise<JsonValue> => {
    if (rpcSignal.aborted || owner.abort.signal.aborted) return null
    if (name === 'speech_ready') {
      ready.resolve()
      changed('ready')
      return null
    }
    if (name === 'speech_result') {
      const result = parseDto(SpeechWorkerResultSchema, raw)
      if (!owner.active || result.id !== owner.active.data.id || !owner.active.dispatched) throw new Error('语音结果身份不符。')
      owner.active.resolve({ text: result.text, audioSeconds: result.audioSeconds })
      owner.active = undefined
      return null
    }
    if (owner.active && !owner.active.dispatched) {
      owner.active.dispatched = true
      return owner.active.data
    }
    return new Promise<JsonValue>((resolve) => {
      const finish = (value: JsonValue): void => {
        rpcSignal.removeEventListener('abort', abort)
        owner.next = undefined
        resolve(value)
      }
      const abort = (): void => finish(null)
      owner.next = finish
      rpcSignal.addEventListener('abort', abort, { once: true })
      if (rpcSignal.aborted) abort()
    })
  }
}

const startSpeechWorkerProcess = async (state: SpeechRuntimeState, owner: SpeechWorker, ready: PromiseWithResolvers<void>, directory: string): Promise<void> => {
  const config = {
    model: join(directory, 'model.int8.onnx'),
    tokens: join(directory, 'tokens.txt'),
    vad: join(directory, 'silero_vad.onnx'),
    library: unpackedPath(createRequire(import.meta.url).resolve('sherpa-onnx-node')),
  }
  const bootstrap = unpackedFileUrl(new URL(`../../${workerResources.speech.file}`, import.meta.url))
  owner.handle = await state.options.processes.start(
    {
      executable: 'node',
      args: ['--input-type=module', '--eval', `process.argv[2]=${JSON.stringify(JSON.stringify(config))}; await import(${JSON.stringify(bootstrap)});`],
      cwd: realpathSync.native(state.options.directory),
      policy: { mode: 'read-only', workspaceRoot: realpathSync.native(state.options.directory), additionalWritableRoots: [] },
      timeoutMs: 300000,
      pty: false,
    },
    owner.abort.signal,
    {
      tools: ['speech_ready', 'speech_next', 'speech_result'],
      ownerDeadline: true,
      maxMessageBytes: 4194304,
      maxPendingCalls: 1,
      invoke: createSpeechWorkerInvoke(owner, ready, (worker): void => {
        state.options.changed(worker)
      }),
    },
  )
  void owner.handle.result.then(
    (exit): void => {
      const error = new Error(`本地语音进程退出：${exit.error?.message ?? exit.status}。${exit.stderr.slice(-500)}`)
      ready.reject(error)
      owner.active?.reject(error)
      if (state.worker === owner) void stopSpeechWorker(state, owner).catch((): void => {})
    },
    (error: unknown): void => {
      ready.reject(error)
      owner.active?.reject(new Error('语音进程回收失败。'))
    },
  )
}

const ensureSpeechWorker = async (state: SpeechRuntimeState, signal: AbortSignal): Promise<SpeechWorker> => {
  if (state.worker) {
    await state.worker.ready
    signal.throwIfAborted()
    return state.worker
  }
  const unsupported = speechNativeSupport()
  if (unsupported) throw new Error(unsupported)
  const directory = await state.options.verify(signal)
  signal.throwIfAborted()
  const ready = Promise.withResolvers<void>()
  const owner: SpeechWorker = { abort: new AbortController(), ready: ready.promise }
  state.worker = owner
  state.options.changed('loading')
  const timer = setTimeout(() => {
    ready.reject(new Error('加载本地模型超时（120 秒）。'))
    owner.abort.abort()
  }, speechLimits.prepareMs)
  const abort = (): void => {
    ready.reject(new Error('唤醒已取消。'))
    owner.abort.abort()
  }
  signal.addEventListener('abort', abort, { once: true })
  owner.starting = startSpeechWorkerProcess(state, owner, ready, directory).catch((error: unknown): void => {
    ready.reject(error)
  })
  try {
    await owner.ready
    signal.throwIfAborted()
    return owner
  } catch (error: unknown) {
    await stopSpeechWorker(state, owner)
    throw error
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
  }
}

const enqueueSpeechJob = <T>(state: SpeechRuntimeState, id: string, run: (signal: AbortSignal) => Promise<T>): Promise<T> => {
  if (state.suspension || state.jobs.size >= speechLimits.maxPending || state.jobs.has(id)) return Promise.reject(new Error('语音队列已满或请求重复，请稍后重试。'))
  const abort = new AbortController()
  const waiting = setTimeout(() => abort.abort(new Error('语音排队超时。')), speechLimits.queueMs)
  // The existing serial queue owns ordering; abort rejects the caller immediately and skips its turn.
  const cancelled = Promise.withResolvers<never>()
  const onAbort = (): void => cancelled.reject(abort.signal.reason ?? new Error('语音已取消。'))
  abort.signal.addEventListener('abort', onAbort, { once: true })
  const work = state.queue.run(async (): Promise<T> => {
    clearTimeout(waiting)
    try {
      abort.signal.throwIfAborted()
      state.activeId = id
      clearTimeout(state.idle)
      return await run(abort.signal)
    } finally {
      state.activeId = undefined
      state.jobs.delete(id)
      clearTimeout(state.idle)
      const owner = state.worker
      if (owner)
        state.idle = setTimeout(() => {
          void stopSpeechWorker(state, owner).catch((): void => {})
        }, speechLimits.idleMs)
    }
  })
  state.jobs.set(id, { abort, done: work })
  return Promise.race([work, cancelled.promise]).finally((): void => {
    clearTimeout(waiting)
    abort.signal.removeEventListener('abort', onAbort)
  })
}

const transcribeSpeechJob = (state: SpeechRuntimeState, input: SpeechTranscribe): Promise<SpeechTranscript> =>
  enqueueSpeechJob(state, input.id, async (signal): Promise<SpeechTranscript> => {
    const owner = await ensureSpeechWorker(state, signal)
    const completion = Promise.withResolvers<SpeechTranscript>()
    const abort = (): void => {
      completion.reject(signal.reason ?? new Error('语音已取消。'))
      owner.abort.abort()
    }
    signal.addEventListener('abort', abort, { once: true })
    const timer = setTimeout(() => {
      completion.reject(new Error('本地转写超时（120 秒）。'))
      owner.abort.abort()
    }, speechLimits.inferenceMs)
    owner.active = { data: { id: input.id, audio: input.audio, language: input.language }, dispatched: false, resolve: completion.resolve, reject: completion.reject }
    if (owner.next) {
      owner.active.dispatched = true
      owner.next(owner.active.data)
    }
    try {
      return await completion.promise
    } catch (error: unknown) {
      await stopSpeechWorker(state, owner)
      throw error
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
    }
  })

const cancelSpeechJob = async (state: SpeechRuntimeState, id: string): Promise<void> => {
  const job = state.jobs.get(id)
  job?.abort.abort(new Error('语音已取消。'))
  if (state.activeId === id) await job?.done.catch((): void => {})
}

const suspendSpeechRuntime = (state: SpeechRuntimeState): Promise<void> => {
  if (state.suspension) return state.suspension
  state.jobs.forEach(({ abort }) => abort.abort(new Error('语音已取消。')))
  state.suspension = (async (): Promise<void> => {
    if (state.worker) await stopSpeechWorker(state, state.worker)
    await state.queue.drain()
  })().finally((): void => {
    state.suspension = undefined
  })
  return state.suspension
}

/** Create mutable state for one speech runtime. */
export const createSpeechRuntimeState = (options: SpeechRuntimeOptions): SpeechRuntimeState => ({
  options,
  queue: createSerialQueue(),
  jobs: new Map(),
})

/** Enqueue one speech job on the runtime's serial queue. */
export const runSpeechJob = <T>(state: SpeechRuntimeState, id: string, run: (signal: AbortSignal) => Promise<T>): Promise<T> => enqueueSpeechJob(state, id, run)

/** Ensure the speech worker is loaded and ready for a job signal. */
export const prepareSpeechWorker = (state: SpeechRuntimeState, signal: AbortSignal): Promise<unknown> => ensureSpeechWorker(state, signal)

/** Transcribe one queued speech request. */
export const transcribeSpeech = transcribeSpeechJob

/** Cancel a queued or active speech request. */
export const cancelSpeech = cancelSpeechJob

/** Suspend the worker and drain the speech queue. */
export const suspendSpeech = suspendSpeechRuntime
