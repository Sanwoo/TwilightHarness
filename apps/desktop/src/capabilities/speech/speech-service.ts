import { isAbsolute, join } from 'node:path'
import type { SpeechBridge, SpeechStatus, SpeechTranscribe } from '@workspace/shared'
import { parseDto } from '@workspace/shared/common'
import { SpeechSettingsSchema, validateSpeechWav } from '@workspace/shared/capabilities'
import { openDurableStore } from '../../storage/durable-store.ts'
import { downloadSpeechAsset, matchesSpeechAsset, speechAssets } from './speech-assets.ts'
import { createSpeechRuntime, speechNativeSupport } from './speech-runtime.ts'
import type { ProcessHost } from '../../platform/process/process-host.ts'

export interface SpeechService {
  status: SpeechBridge['getSpeechStatus']
  inspect: SpeechBridge['inspectSpeech']
  configure: SpeechBridge['configureSpeech']
  prepare: SpeechBridge['prepareSpeech']
  cancelPreparation: SpeechBridge['cancelSpeechPreparation']
  wake: (id: string) => Promise<void>
  transcribe: (input: SpeechTranscribe) => ReturnType<SpeechBridge['transcribeSpeech']>
  cancel: (id: string) => Promise<void>
  suspend: () => Promise<void>
  close: () => Promise<void>
}

/** Persist configuration through the existing durable store; readiness always comes from actual files. */
export const openSpeechService = async (options: { directory: string; processes: ProcessHost; publish: (status: SpeechStatus) => void }): Promise<SpeechService> => {
  const store = await openDurableStore<{ revision: number; config: SpeechStatus['config'] }>({
    directory: options.directory,
    name: 'speech',
    limit: 65536,
    initial: { revision: 0, config: { source: 'huggingface', offlineDirectory: '', language: 'auto' } },
    validate: (value) => parseDto(SpeechSettingsSchema, value),
  })
  const cache = join(options.directory, 'speech-models', 'sensevoice-int8')
  let current: SpeechStatus = {
    ...store.read(),
    phase: 'unprepared',
    worker: 'idle',
    directory: cache,
    cacheDirectory: cache,
    platform: `${process.platform}-${process.arch}`,
    stage: '',
    completedBytes: 0,
    totalBytes: speechAssets.reduce((sum, asset) => sum + asset.bytes, 0),
    error: null,
    assets: speechAssets.map(({ name, bytes, sha256 }) => ({ name, bytes, sha256 })),
  }
  let closed = false
  let inspection: Promise<SpeechStatus> | undefined
  let preparation: Promise<SpeechStatus> | undefined
  let preparationAbort: AbortController | undefined
  let inspectingAbort: AbortController | undefined
  const update = (patch: Partial<SpeechStatus>): SpeechStatus => {
    current = { ...current, ...patch }
    options.publish(structuredClone(current))
    return structuredClone(current)
  }
  const directory = (): string => (store.read().config.source === 'offline' ? store.read().config.offlineDirectory : cache)
  const check = async (signal: AbortSignal): Promise<boolean> => {
    for (const asset of speechAssets) if (!(await matchesSpeechAsset(directory(), asset, signal))) return false
    signal.throwIfAborted()
    return true
  }
  const inspect = (): Promise<SpeechStatus> => {
    if (preparation || closed) return Promise.resolve(structuredClone(current))
    if (inspection) return inspection
    const unsupported = speechNativeSupport()
    if (unsupported) return Promise.resolve(update({ phase: 'unsupported', stage: '平台检查', error: unsupported }))
    const abort = new AbortController()
    inspectingAbort = abort
    const timer = setTimeout(() => abort.abort(new Error('缓存校验超时。')), 120000)
    inspection = (async (): Promise<SpeechStatus> => {
      update({ phase: 'checking', directory: directory(), stage: '校验本地缓存', error: null })
      try {
        const ready = await check(abort.signal)
        return update({ phase: ready ? 'standby' : 'unprepared', stage: ready ? '缓存已校验，录音时加载模型' : '等待准备模型', error: null })
      } catch (error: unknown) {
        return update({ phase: 'failed', error: `缓存检查：${error instanceof Error ? error.message : '无法读取资源'}`.slice(0, 1000) })
      } finally {
        clearTimeout(timer)
        inspectingAbort = undefined
      }
    })().finally((): void => {
      inspection = undefined
    })
    return inspection
  }
  const runtime = createSpeechRuntime({
    directory: options.directory,
    processes: options.processes,
    changed: (worker): void => {
      update({ worker })
    },
    verify: async (signal): Promise<string> => {
      const verified = await inspect()
      signal.throwIfAborted()
      if (verified.phase !== 'standby') throw new Error(verified.error ?? '模型尚未准备，请在语音设置中准备。')
      return directory()
    },
  })
  const cancelPreparation = async (): Promise<SpeechStatus> => {
    preparationAbort?.abort(new Error('用户取消准备。'))
    return preparation ? await preparation : structuredClone(current)
  }
  return {
    status: async () => structuredClone(current),
    inspect,
    configure: async (input): Promise<SpeechStatus> => {
      if (closed || preparation) throw new Error('请先结束模型准备，再修改语音设置。')
      if (input.config.source === 'offline' && (!isAbsolute(input.config.offlineDirectory) || input.config.offlineDirectory.includes('\0'))) throw new Error('请选择包含三个固定资源文件的绝对路径。')
      await runtime.suspend()
      await inspection
      const saved = await store.commit(
        input.expectedRevision,
        (): void => {
          if (closed || preparation) throw new Error('语音已关闭或正在准备。')
        },
        (state) => ({ revision: state.revision + 1, config: input.config }),
      )
      update({ ...saved, directory: directory(), phase: 'unprepared', error: null })
      return inspect()
    },
    prepare: (): Promise<SpeechStatus> => {
      if (preparation) return preparation
      if (closed) return Promise.reject(new Error('语音已关闭。'))
      const unsupported = speechNativeSupport()
      if (unsupported) return Promise.resolve(update({ phase: 'unsupported', error: unsupported }))
      const abort = new AbortController()
      preparationAbort = abort
      const timer = setTimeout(() => abort.abort(new Error('模型准备超时（60 分钟）。')), 3600000)
      preparation = (async (): Promise<SpeechStatus> => {
        await runtime.suspend()
        await inspection
        update({ phase: 'checking', stage: '校验已有资源', error: null, completedBytes: 0 })
        try {
          const config = store.read().config
          const target = directory()
          if (!target) throw new Error('请先选择离线模型目录。')
          for (const asset of speechAssets) {
            update({ stage: `校验 ${asset.name}`, completedBytes: 0 })
            if (await matchesSpeechAsset(target, asset, abort.signal)) continue
            if (config.source === 'offline') throw new Error(`${asset.name} 缺失、大小或 SHA-256 不符；离线模式不会下载。`)
            const origin = config.source === 'mirror' ? 'https://hf-mirror.com' : 'https://huggingface.co'
            update({ phase: 'downloading', stage: `下载 ${asset.name}`, totalBytes: asset.bytes, completedBytes: 0 })
            await downloadSpeechAsset(target, asset, origin, abort.signal, (completedBytes): void => {
              update({ completedBytes })
            })
          }
          update({ phase: 'checking', stage: '最终校验模型、tokens 与 VAD' })
          if (!(await check(abort.signal))) throw new Error('资源最终校验失败。')
          return update({ phase: 'standby', directory: target, stage: '缓存已校验，录音时加载模型', error: null })
        } catch (error: unknown) {
          return update({
            phase: abort.signal.aborted ? 'cancelled' : 'failed',
            error: `${current.stage}：${abort.signal.aborted ? String(abort.signal.reason?.message ?? '准备已取消，完整资源保留。') : error instanceof Error ? error.message : '准备失败'}`.slice(
              0,
              1000,
            ),
          })
        } finally {
          clearTimeout(timer)
        }
      })().finally((): void => {
        preparation = undefined
        preparationAbort = undefined
      })
      return preparation
    },
    cancelPreparation,
    wake: async (id): Promise<void> => {
      if (closed || preparation) throw new Error('模型准备尚未结束。')
      await runtime.wake(id)
    },
    transcribe: async (input) => {
      if (closed || preparation) throw new Error('模型准备尚未结束。')
      const audio = Buffer.from(input.audio, 'base64')
      if (audio.toString('base64') !== input.audio) throw new Error('音频编码无效。')
      validateSpeechWav(audio)
      return runtime.transcribe(input)
    },
    cancel: runtime.cancel,
    suspend: async (): Promise<void> => {
      await cancelPreparation()
      await runtime.suspend()
    },
    close: async (): Promise<void> => {
      closed = true
      inspectingAbort?.abort()
      await cancelPreparation()
      await runtime.suspend()
      await inspection
      await store.close()
    },
  }
}
