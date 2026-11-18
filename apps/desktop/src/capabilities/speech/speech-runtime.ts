import { speechLimits, type SpeechTranscribe, type SpeechTranscript } from '@workspace/shared/capabilities'
import { createSerialQueue, parseDto, type JsonValue } from '@workspace/shared/common'
import { existsSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { workerResources } from '../../app/packaged-resources.ts'
import { unpackedFileUrl, unpackedPath } from '../../storage/asar-path.ts'

import type { ManagedProcess, ProcessHost } from '../../platform/process/process-host.ts'
import { SpeechWorkerResultSchema } from './speech-protocol.ts'

interface Worker {
  abort: AbortController
  handle?: ManagedProcess
  ready: Promise<void>
  starting?: Promise<void>
  next?: (value: JsonValue) => void
  active?: { data: { id: string; audio: string; language: SpeechTranscribe['language'] }; dispatched: boolean; resolve: (result: SpeechTranscript) => void; reject: (error: Error) => void }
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

export const createSpeechRuntime = (options: {
  processes: ProcessHost
  directory: string
  verify: (signal: AbortSignal) => Promise<string>
  changed: (worker: 'idle' | 'loading' | 'ready') => void
}): { wake: (id: string) => Promise<void>; transcribe: (input: SpeechTranscribe) => Promise<SpeechTranscript>; cancel: (id: string) => Promise<void>; suspend: () => Promise<void> } => {
  const queue = createSerialQueue()
  const jobs = new Map<string, { abort: AbortController; done: Promise<unknown> }>()
  let activeId: string | undefined
  let worker: Worker | undefined
  let idle: ReturnType<typeof setTimeout> | undefined
  let suspension: Promise<void> | undefined
  const stop = async (owner: Worker): Promise<void> => {
    clearTimeout(idle)
    owner.abort.abort()
    owner.next?.(null)
    owner.active?.reject(new Error('本地语音进程已停止。'))
    await owner.starting
    await owner.handle?.release()
    if (worker === owner) {
      worker = undefined
      options.changed('idle')
    }
  }
  const ensure = async (signal: AbortSignal): Promise<Worker> => {
    if (worker) {
      await worker.ready
      signal.throwIfAborted()
      return worker
    }
    const unsupported = speechNativeSupport()
    if (unsupported) throw new Error(unsupported)
    const directory = await options.verify(signal)
    signal.throwIfAborted()
    const ready = Promise.withResolvers<void>()
    const owner: Worker = { abort: new AbortController(), ready: ready.promise }
    worker = owner
    options.changed('loading')
    const timer = setTimeout(() => {
      ready.reject(new Error('加载本地模型超时（120 秒）。'))
      owner.abort.abort()
    }, speechLimits.prepareMs)
    const abort = (): void => {
      ready.reject(new Error('唤醒已取消。'))
      owner.abort.abort()
    }
    signal.addEventListener('abort', abort, { once: true })
    owner.starting = (async (): Promise<void> => {
      const config = {
        model: join(directory, 'model.int8.onnx'),
        tokens: join(directory, 'tokens.txt'),
        vad: join(directory, 'silero_vad.onnx'),
        library: unpackedPath(createRequire(import.meta.url).resolve('sherpa-onnx-node')),
      }
      const bootstrap = unpackedFileUrl(new URL(`../../${workerResources.speech.file}`, import.meta.url))
      owner.handle = await options.processes.start(
        {
          executable: 'node',
          args: ['--input-type=module', '--eval', `process.argv[2]=${JSON.stringify(JSON.stringify(config))}; await import(${JSON.stringify(bootstrap)});`],
          cwd: realpathSync(options.directory),
          policy: { mode: 'read-only', workspaceRoot: realpathSync(options.directory), additionalWritableRoots: [] },
          timeoutMs: 300000,
          pty: false,
        },
        owner.abort.signal,
        {
          tools: ['speech_ready', 'speech_next', 'speech_result'],
          ownerDeadline: true,
          maxMessageBytes: 4194304,
          maxPendingCalls: 1,
          invoke: async (name, raw, rpcSignal): Promise<JsonValue> => {
            if (rpcSignal.aborted || owner.abort.signal.aborted) return null
            if (name === 'speech_ready') {
              ready.resolve()
              options.changed('ready')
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
          },
        },
      )
      void owner.handle.result.then(
        (exit): void => {
          const error = new Error(`本地语音进程退出：${exit.error?.message ?? exit.status}。${exit.stderr.slice(-500)}`)
          ready.reject(error)
          owner.active?.reject(error)
          if (worker === owner) void stop(owner).catch((): void => {})
        },
        (error: unknown): void => {
          ready.reject(error)
          owner.active?.reject(new Error('语音进程回收失败。'))
        },
      )
    })().catch((error: unknown): void => {
      ready.reject(error)
    })
    try {
      await owner.ready
      signal.throwIfAborted()
      return owner
    } catch (error: unknown) {
      await stop(owner)
      throw error
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
    }
  }
  const enqueue = <T>(id: string, run: (signal: AbortSignal) => Promise<T>): Promise<T> => {
    if (suspension || jobs.size >= speechLimits.maxPending || jobs.has(id)) return Promise.reject(new Error('语音队列已满或请求重复，请稍后重试。'))
    const abort = new AbortController()
    const waiting = setTimeout(() => abort.abort(new Error('语音排队超时。')), speechLimits.queueMs)
    // The existing serial queue owns ordering; abort rejects the caller immediately and skips its turn.
    const cancelled = Promise.withResolvers<never>()
    const onAbort = (): void => cancelled.reject(abort.signal.reason ?? new Error('语音已取消。'))
    abort.signal.addEventListener('abort', onAbort, { once: true })
    const work = queue.run(async (): Promise<T> => {
      clearTimeout(waiting)
      try {
        abort.signal.throwIfAborted()
        activeId = id
        clearTimeout(idle)
        return await run(abort.signal)
      } finally {
        activeId = undefined
        jobs.delete(id)
        clearTimeout(idle)
        const owner = worker
        if (owner)
          idle = setTimeout(() => {
            void stop(owner).catch((): void => {})
          }, speechLimits.idleMs)
      }
    })
    jobs.set(id, { abort, done: work })
    return Promise.race([work, cancelled.promise]).finally((): void => {
      clearTimeout(waiting)
      abort.signal.removeEventListener('abort', onAbort)
    })
  }
  return {
    wake: (id) =>
      enqueue(id, async (signal): Promise<void> => {
        await ensure(signal)
      }),
    transcribe: (input) =>
      enqueue(input.id, async (signal): Promise<SpeechTranscript> => {
        const owner = await ensure(signal)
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
          await stop(owner)
          throw error
        } finally {
          clearTimeout(timer)
          signal.removeEventListener('abort', abort)
        }
      }),
    cancel: async (id): Promise<void> => {
      const job = jobs.get(id)
      job?.abort.abort(new Error('语音已取消。'))
      if (activeId === id) await job?.done.catch((): void => {})
    },
    suspend: (): Promise<void> => {
      if (suspension) return suspension
      jobs.forEach(({ abort }) => abort.abort(new Error('语音已取消。')))
      suspension = (async (): Promise<void> => {
        if (worker) await stop(worker)
        await queue.drain()
      })().finally((): void => {
        suspension = undefined
      })
      return suspension
    },
  }
}
