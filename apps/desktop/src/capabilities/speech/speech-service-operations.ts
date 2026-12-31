/**
 * Module: capabilities/speech/speech-service-operations
 * Responsibility: speech settings persistence operations, model inspection/preparation and runtime lifecycle.
 * Boundary: uses DurableStore and the speech runtime; no Electron or app-layer policy.
 */
import { isAbsolute, join } from 'node:path'
import { type SpeechBridge, type SpeechStatus, type SpeechTranscribe, SpeechSettingsSchema, validateSpeechWav } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'
import type { DurableStore } from '../../storage/durable-store.ts'
import type { ProcessHost } from '../../platform/process/process-host.ts'
import { downloadSpeechAsset, matchesSpeechAsset, speechAssets } from './speech-assets.ts'
import { createSpeechRuntime, speechNativeSupport } from './speech-runtime.ts'

/** Storage record persisted for speech settings. */
export interface SpeechSettingsState {
  revision: number
  config: SpeechStatus['config']
}

/** Options injected into the speech service. */
export interface SpeechServiceOptions {
  /** Profile-local directory for persisted speech settings. */
  directory: string
  /** Machine-wide root for the shared speech model cache. */
  userData: string
  processes: ProcessHost
  publish: (status: SpeechStatus) => void
}

/** Live mutable state for one speech service instance. */
export interface SpeechServiceState {
  options: SpeechServiceOptions
  store: DurableStore<SpeechSettingsState>
  cache: string
  current: SpeechStatus
  closed: boolean
  inspection?: Promise<SpeechStatus> | undefined
  preparation?: Promise<SpeechStatus> | undefined
  preparationAbort?: AbortController | undefined
  inspectingAbort?: AbortController | undefined
}

type SpeechRuntime = ReturnType<typeof createSpeechRuntime>

const updateSpeechStatus = (state: SpeechServiceState, patch: Partial<SpeechStatus>): SpeechStatus => {
  state.current = { ...state.current, ...patch }
  state.options.publish(structuredClone(state.current))
  return structuredClone(state.current)
}

const speechModelDirectory = (state: SpeechServiceState): string => {
  const { config } = state.store.read()
  return config.source === 'offline' ? config.offlineDirectory : state.cache
}

const checkSpeechAssets = async (state: SpeechServiceState, signal: AbortSignal): Promise<boolean> => {
  for (const asset of speechAssets) if (!(await matchesSpeechAsset(speechModelDirectory(state), asset, signal))) return false
  signal.throwIfAborted()
  return true
}

const inspectSpeechStatus = (state: SpeechServiceState): Promise<SpeechStatus> => {
  if (state.preparation || state.closed) return Promise.resolve(structuredClone(state.current))
  if (state.inspection) return state.inspection
  const unsupported = speechNativeSupport()
  if (unsupported) return Promise.resolve(updateSpeechStatus(state, { phase: 'unsupported', stage: '平台检查', error: unsupported }))
  const abort = new AbortController()
  state.inspectingAbort = abort
  const timer = setTimeout(() => abort.abort(new Error('缓存校验超时。')), 120000)
  const inspection = (async (): Promise<SpeechStatus> => {
    updateSpeechStatus(state, { phase: 'checking', directory: speechModelDirectory(state), stage: '校验本地缓存', error: null })
    try {
      const ready = await checkSpeechAssets(state, abort.signal)
      return updateSpeechStatus(state, { phase: ready ? 'standby' : 'unprepared', stage: ready ? '缓存已校验，录音时加载模型' : '等待准备模型', error: null })
    } catch (error: unknown) {
      return updateSpeechStatus(state, { phase: 'failed', error: `缓存检查：${error instanceof Error ? error.message : '无法读取资源'}`.slice(0, 1000) })
    } finally {
      clearTimeout(timer)
      state.inspectingAbort = undefined
    }
  })().finally((): void => {
    state.inspection = undefined
  })
  state.inspection = inspection
  return inspection
}

const cancelSpeechPreparation = async (state: SpeechServiceState): Promise<SpeechStatus> => {
  state.preparationAbort?.abort(new Error('用户取消准备。'))
  if (state.preparation) return await state.preparation
  return structuredClone(state.current)
}

/** Create the speech runtime bound to one service state. */
export const createSpeechServiceRuntime = (state: SpeechServiceState): SpeechRuntime =>
  createSpeechRuntime({
    directory: state.options.directory,
    processes: state.options.processes,
    changed: (worker): void => {
      updateSpeechStatus(state, { worker })
    },
    verify: async (signal): Promise<string> => {
      const verified = await inspectSpeechStatus(state)
      signal.throwIfAborted()
      if (verified.phase !== 'standby') throw new Error(verified.error ?? '模型尚未准备，请在语音设置中准备。')
      return speechModelDirectory(state)
    },
  })

const downloadSpeechAssets = async (state: SpeechServiceState, config: SpeechStatus['config'], target: string, signal: AbortSignal): Promise<void> => {
  for (const asset of speechAssets) {
    updateSpeechStatus(state, { stage: `校验 ${asset.name}`, completedBytes: 0 })
    if (await matchesSpeechAsset(target, asset, signal)) continue
    if (config.source === 'offline') throw new Error(`${asset.name} 缺失、大小或 SHA-256 不符；离线模式不会下载。`)
    const origin = config.source === 'mirror' ? 'https://hf-mirror.com' : 'https://huggingface.co'
    updateSpeechStatus(state, { phase: 'downloading', stage: `下载 ${asset.name}`, totalBytes: asset.bytes, completedBytes: 0 })
    await downloadSpeechAsset(target, asset, origin, signal, (completedBytes): void => {
      updateSpeechStatus(state, { completedBytes })
    })
  }
}

/** Inspect cached speech assets and publish the resulting status. */
export const inspectSpeech = inspectSpeechStatus

/** Cancel any in-flight model preparation. */
export const cancelSpeechModelPreparation = cancelSpeechPreparation

/** Save configured speech settings and refresh model inspection. */
export const configureSpeech = async (state: SpeechServiceState, runtime: SpeechRuntime, input: Parameters<SpeechBridge['configureSpeech']>[0]): Promise<SpeechStatus> => {
  if (state.closed || state.preparation) throw new Error('请先结束模型准备，再修改语音设置。')
  if (input.config.source === 'offline' && (!isAbsolute(input.config.offlineDirectory) || input.config.offlineDirectory.includes('\0'))) throw new Error('请选择包含三个固定资源文件的绝对路径。')
  await runtime.suspend()
  await state.inspection
  const saved = await state.store.commit(
    input.expectedRevision,
    (): void => {
      if (state.closed || state.preparation) throw new Error('语音已关闭或正在准备。')
    },
    (current) => ({ revision: current.revision + 1, config: input.config }),
  )
  updateSpeechStatus(state, { ...saved, directory: speechModelDirectory(state), phase: 'unprepared', error: null })
  return inspectSpeechStatus(state)
}

/** Prepare or download the configured model assets and publish progress. */
export const prepareSpeechModel = (state: SpeechServiceState, runtime: SpeechRuntime): Promise<SpeechStatus> => {
  if (state.preparation) return state.preparation
  if (state.closed) return Promise.reject(new Error('语音已关闭。'))
  const unsupported = speechNativeSupport()
  if (unsupported) return Promise.resolve(updateSpeechStatus(state, { phase: 'unsupported', error: unsupported }))
  const abort = new AbortController()
  state.preparationAbort = abort
  const timer = setTimeout(() => abort.abort(new Error('模型准备超时（60 分钟）。')), 3600000)
  const preparation = (async (): Promise<SpeechStatus> => {
    await runtime.suspend()
    await state.inspection
    updateSpeechStatus(state, { phase: 'checking', stage: '校验已有资源', error: null, completedBytes: 0 })
    try {
      const config = state.store.read().config
      const target = speechModelDirectory(state)
      if (!target) throw new Error('请先选择离线模型目录。')
      await downloadSpeechAssets(state, config, target, abort.signal)
      updateSpeechStatus(state, { phase: 'checking', stage: '最终校验模型、tokens 与 VAD' })
      if (!(await checkSpeechAssets(state, abort.signal))) throw new Error('资源最终校验失败。')
      return updateSpeechStatus(state, { phase: 'standby', directory: target, stage: '缓存已校验，录音时加载模型', error: null })
    } catch (error: unknown) {
      return updateSpeechStatus(state, {
        phase: abort.signal.aborted ? 'cancelled' : 'failed',
        error: `${state.current.stage}：${abort.signal.aborted ? String(abort.signal.reason?.message ?? '准备已取消，完整资源保留。') : error instanceof Error ? error.message : '准备失败'}`.slice(
          0,
          1000,
        ),
      })
    } finally {
      clearTimeout(timer)
    }
  })().finally((): void => {
    state.preparation = undefined
    state.preparationAbort = undefined
  })
  state.preparation = preparation
  return preparation
}

/** Wake the local speech worker through the runtime. */
export const wakeSpeechService = async (state: SpeechServiceState, runtime: SpeechRuntime, id: string): Promise<void> => {
  if (state.closed || state.preparation) throw new Error('模型准备尚未结束。')
  await runtime.wake(id)
}

/** Validate and forward one speech transcription request. */
export const transcribeSpeechService = async (state: SpeechServiceState, runtime: SpeechRuntime, input: SpeechTranscribe): ReturnType<SpeechBridge['transcribeSpeech']> => {
  if (state.closed || state.preparation) throw new Error('模型准备尚未结束。')
  const audio = Buffer.from(input.audio, 'base64')
  if (audio.toString('base64') !== input.audio) throw new Error('音频编码无效。')
  validateSpeechWav(audio)
  return runtime.transcribe(input)
}

/** Suspend model preparation and runtime state. */
export const suspendSpeechService = async (state: SpeechServiceState, runtime: SpeechRuntime): Promise<void> => {
  await cancelSpeechPreparation(state)
  await runtime.suspend()
}

/** Close the speech service after cancelling preparation and inspection. */
export const closeSpeechService = async (state: SpeechServiceState, runtime: SpeechRuntime): Promise<void> => {
  state.closed = true
  state.inspectingAbort?.abort()
  await cancelSpeechPreparation(state)
  await runtime.suspend()
  await state.inspection
  await state.store.close()
}

/** Build the initial speech status projection from persisted settings and static assets. */
export const initialSpeechStatus = (store: DurableStore<SpeechSettingsState>, cache: string): SpeechStatus => ({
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
})

/** Open the machine-wide cache path shared by all profiles for speech model assets. */
export const speechCacheDirectory = (userData: string): string => join(userData, 'speech-models', 'sensevoice-int8')

/** Validate persisted speech settings at the store boundary. */
export const validateSpeechSettings = (value: unknown): SpeechSettingsState => parseDto(SpeechSettingsSchema, value)
