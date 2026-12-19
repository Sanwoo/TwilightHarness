import type { RuntimeResources } from '@workspace/shared/capabilities'
import { cp, lstat, mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { runtimeFingerprint, RuntimeResourceError, verifyRuntimePayload } from './payload.ts'
import { smokeRuntimePayload } from './runtime-commands.ts'
import { lock, runtimePaths, runtimeTarget, runtimeVersions, type RuntimePaths } from './runtime-definition.ts'

export interface RuntimeResolver {
  status: () => Promise<RuntimeResources>
  prepare: () => Promise<RuntimeResources>
  cancel: () => Promise<RuntimeResources>
  /** For trusted main consumers only. Resolves complete dependencies, preparing offline on first use. */
  resolve: () => Promise<RuntimePaths>
  close: () => Promise<void>
}

interface RuntimeResolverState {
  options: { source: string; manifestPin: string; directory: string; publish: (status: RuntimeResources) => void }
  current: RuntimeResources
  job: Promise<RuntimeResources> | undefined
  inspection: Promise<RuntimeResources> | undefined
  controller: AbortController | undefined
  inspectionController: AbortController | undefined
  closed: boolean
  inspected: boolean
  verified: { path: string; digest: string; fingerprint: string } | undefined
}

const publishResolverStatus = (state: RuntimeResolverState, status: RuntimeResources): RuntimeResources => {
  state.current = status
  state.options.publish(structuredClone(status))
  return structuredClone(status)
}

const failRuntimePreparation = (state: RuntimeResolverState, error: unknown, cancelled = false): RuntimeResources => {
  state.verified = undefined
  const code = cancelled ? 'cancelled' : error instanceof RuntimeResourceError ? error.code : (error as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'missing' : 'execution'
  return publishResolverStatus(state, {
    ...state.current,
    phase: cancelled ? 'cancelled' : 'failed',
    progress: '',
    diagnostic: {
      code,
      message: cancelled
        ? '准备已取消，未发布新的运行环境。可重新准备。'
        : `${error instanceof Error ? error.message : '运行环境准备失败。'} 请重试准备；若安装资源缺失或损坏，请重新安装应用。`.slice(0, 1000),
      retryable: true,
    },
  })
}

const readRuntimePin = async (options: RuntimeResolverState['options']): Promise<string> => {
  const digest = (await readFile(options.manifestPin, 'utf8')).trim()
  if (!/^[a-f0-9]{64}$/.test(digest)) throw new RuntimeResourceError('integrity', '运行资源的应用校验锚点无效。')
  return digest
}

const verifyRuntimePayloadAt = (path: string, digest: string, signal?: AbortSignal): Promise<unknown> => verifyRuntimePayload(path, digest, process.platform, process.arch, signal)

const inspectRuntimeState = async (state: RuntimeResolverState): Promise<RuntimeResources> => {
  const abort = new AbortController()
  state.inspectionController = abort
  try {
    const digest = await readRuntimePin(state.options)
    const destination = join(state.options.directory, digest)
    const installed = await lstat(destination).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
      return undefined
    })
    const path = installed ? destination : state.options.source
    const fingerprint = await runtimeFingerprint(path, abort.signal)
    if (state.verified?.path !== path || state.verified.digest !== digest || state.verified.fingerprint !== fingerprint) {
      state.verified = undefined
      await verifyRuntimePayloadAt(path, digest, abort.signal)
      if ((await runtimeFingerprint(path, abort.signal)) !== fingerprint) throw new RuntimeResourceError('integrity', '运行资源在校验期间发生变化。')
      state.verified = { path, digest, fingerprint }
    }
    if (state.job) return structuredClone(state.current)
    if (installed) return publishResolverStatus(state, { ...state.current, phase: 'ready', progress: '运行环境已校验', diagnostic: null })
    if (state.current.phase === 'cancelled' || state.current.phase === 'failed') return structuredClone(state.current)
    return publishResolverStatus(state, {
      ...state.current,
      phase: 'unprepared',
      progress: '',
      diagnostic: { code: 'not_prepared', message: '安装资源已校验，可离线准备工作区依赖。', retryable: true },
    })
  } catch (error: unknown) {
    return state.job ? structuredClone(state.current) : failRuntimePreparation(state, error)
  } finally {
    state.inspectionController = undefined
  }
}

const observeRuntimeState = (state: RuntimeResolverState): Promise<RuntimeResources> => {
  if (state.closed) return Promise.resolve(structuredClone(state.current))
  if (state.job) return Promise.resolve(structuredClone(state.current))
  if (state.current.phase === 'unsupported')
    return Promise.resolve(
      publishResolverStatus(state, {
        ...state.current,
        diagnostic: { code: 'incompatible', message: `暂不支持 ${process.platform}/${process.arch} 的独立运行资源。其他本地功能可继续使用。`, retryable: false },
      }),
    )
  if (state.inspected) return Promise.resolve(structuredClone(state.current))
  state.inspection ??= inspectRuntimeState(state).finally((): void => {
    state.inspected = true
    state.inspection = undefined
  })
  return state.inspection
}

const prepareRuntimePayload = async (state: RuntimeResolverState, abort: AbortController): Promise<RuntimeResources> => {
  let staging: string | undefined
  try {
    await state.inspection
    const digest = await readRuntimePin(state.options)
    await verifyRuntimePayloadAt(state.options.source, digest, abort.signal)
    await mkdir(state.options.directory, { recursive: true, mode: 0o700 })
    if ((await lstat(state.options.directory)).isSymbolicLink()) throw new RuntimeResourceError('integrity', '运行环境准备目录不能为符号链接。')
    staging = await mkdtemp(join(state.options.directory, '.preparing-'))
    const payload = join(staging, 'payload')
    publishResolverStatus(state, { ...state.current, progress: '正在复制内置运行资源…' })
    await cp(state.options.source, payload, {
      recursive: true,
      verbatimSymlinks: true,
      filter: (): boolean => {
        abort.signal.throwIfAborted()
        return true
      },
    })
    publishResolverStatus(state, { ...state.current, progress: '正在核对复制内容…' })
    await verifyRuntimePayloadAt(payload, digest, abort.signal)
    publishResolverStatus(state, { ...state.current, progress: '正在检查解释器、文档库与 Office 引擎…' })
    await smokeRuntimePayload(runtimePaths(payload, process.platform), join(staging, 'check'), abort.signal)
    await verifyRuntimePayloadAt(payload, digest, abort.signal)
    abort.signal.throwIfAborted()
    const destination = join(state.options.directory, digest)
    // Only replace this application's hash-addressed runtime, after the replacement is complete.
    await rm(destination, { recursive: true, force: true })
    abort.signal.throwIfAborted()
    await rename(payload, destination)
    if (abort.signal.aborted) {
      await rm(destination, { recursive: true, force: true })
      abort.signal.throwIfAborted()
    }
    return publishResolverStatus(state, { ...state.current, phase: 'ready', progress: '运行环境已准备并校验', diagnostic: null })
  } catch (error: unknown) {
    return failRuntimePreparation(state, error, abort.signal.aborted)
  } finally {
    if (staging) await rm(staging, { recursive: true, force: true })
  }
}

const runRuntimePreparation = (state: RuntimeResolverState): Promise<RuntimeResources> => {
  if (state.job) return state.job
  if (state.closed || state.current.phase === 'unsupported') return observeRuntimeState(state)
  state.inspected = false
  state.verified = undefined
  const abort = new AbortController()
  state.controller = abort
  state.inspectionController?.abort()
  publishResolverStatus(state, { ...state.current, phase: 'preparing', progress: '正在校验安装资源…', diagnostic: null })
  state.job = prepareRuntimePayload(state, abort).finally((): void => {
    state.job = undefined
    state.inspected = false
    state.controller = undefined
  })
  return state.job
}

/** All paths originate in main. Preparation owns only its private Profile runtime directory. */
export const createRuntimeResolver = (options: RuntimeResolverState['options']): RuntimeResolver => {
  const state: RuntimeResolverState = {
    options,
    current: {
      phase: runtimeTarget(process.platform, process.arch) ? 'unprepared' : 'unsupported',
      platform: process.platform,
      arch: process.arch,
      versions: runtimeVersions,
      pythonPackages: lock.pythonPackages,
      officeEngine: process.platform === 'linux' ? 'wasm' : 'native',
      progress: '',
      diagnostic: null,
    },
    job: undefined,
    inspection: undefined,
    controller: undefined,
    inspectionController: undefined,
    closed: false,
    inspected: false,
    verified: undefined,
  }
  return {
    status: () => observeRuntimeState(state),
    prepare: () => runRuntimePreparation(state),
    cancel: async (): Promise<RuntimeResources> => {
      state.controller?.abort()
      state.inspectionController?.abort()
      return state.job ? await state.job : structuredClone(state.current)
    },
    resolve: async (): Promise<RuntimePaths> => {
      state.inspected = false
      const observation = await observeRuntimeState(state)
      const ready = observation.phase === 'ready' ? observation : await runRuntimePreparation(state)
      if (state.closed || ready.phase !== 'ready') throw new Error(ready.diagnostic?.message ?? '运行环境尚未就绪。')
      const digest = await readRuntimePin(state.options)
      return runtimePaths(join(state.options.directory, digest), process.platform)
    },
    close: async (): Promise<void> => {
      state.closed = true
      state.verified = undefined
      state.controller?.abort()
      state.inspectionController?.abort()
      await state.job
      await state.inspection
    },
  }
}
