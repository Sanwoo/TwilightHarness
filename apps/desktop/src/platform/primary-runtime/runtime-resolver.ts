import type { RuntimeResources } from '@workspace/shared/capabilities'
import { cp, lstat, mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { runtimeFingerprint, RuntimeResourceError, verifyRuntimePayload, verifyRuntimePayloadMetadata } from './payload.ts'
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
  check: Promise<RuntimeResources> | undefined
  controller: AbortController | undefined
  inspectionController: AbortController | undefined
  checkController: AbortController | undefined
  closed: boolean
  inspected: boolean
  checked: boolean
  verified: { path: string; digest: string; fingerprint: string } | undefined
}

const publishResolverStatus = (state: RuntimeResolverState, status: RuntimeResources): RuntimeResources => {
  state.current = status
  state.options.publish(structuredClone(status))
  return structuredClone(status)
}

const runtimeFailureCode = (error: unknown): RuntimeResourceError['code'] => (error instanceof RuntimeResourceError ? error.code : 'execution')

const failRuntimePreparation = (state: RuntimeResolverState, error: unknown, options: { cancelled?: boolean; retryable?: boolean } = {}): RuntimeResources => {
  state.verified = undefined
  const cancelled = options.cancelled === true
  const code = cancelled ? 'cancelled' : runtimeFailureCode(error)
  const retryable = cancelled ? true : (options.retryable ?? true)
  const detail = error instanceof RuntimeResourceError ? error.message : undefined
  const message = cancelled
    ? '准备已取消。'
    : code === 'missing'
      ? retryable
        ? (detail ?? '缺少运行资源。')
        : `${detail ?? '缺少运行资源。'}请重装应用。`
      : code === 'incompatible'
        ? retryable
          ? (detail ?? '运行资源版本不匹配。')
          : `${detail ?? '运行资源版本不匹配。'}请重装应用。`
        : code === 'integrity'
          ? retryable
            ? (detail ?? '运行资源校验失败。')
            : `${detail ?? '运行资源校验失败。'}请重装应用。`
          : '运行环境准备失败。请检查磁盘空间或权限后重试。'
  return publishResolverStatus(state, {
    ...state.current,
    phase: cancelled ? 'cancelled' : 'failed',
    progress: '',
    diagnostic: { code, message: message.slice(0, 1000), retryable },
  })
}

const readRuntimePin = async (options: RuntimeResolverState['options']): Promise<string> => {
  const digest = (
    await readFile(options.manifestPin, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') throw new RuntimeResourceError('missing', '缺少运行校验文件。')
      throw error
    })
  ).trim()
  if (!/^[a-f0-9]{64}$/.test(digest)) throw new RuntimeResourceError('integrity', '运行校验文件无效。')
  return digest
}

const verifyRuntimePayloadAt = (path: string, digest: string, signal?: AbortSignal): Promise<unknown> => verifyRuntimePayload(path, digest, process.platform, process.arch, signal)

const observeUnsupported = (state: RuntimeResolverState): RuntimeResources =>
  publishResolverStatus(state, {
    ...state.current,
    diagnostic: { code: 'incompatible', message: '暂不支持当前平台运行资源。', retryable: false },
  })

const installedDestination = async (state: RuntimeResolverState): Promise<{ digest: string; destination: string; installed: boolean }> => {
  const digest = await readRuntimePin(state.options)
  const destination = join(state.options.directory, digest)
  const installed = await lstat(destination).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return undefined
  })
  return { digest, destination, installed: Boolean(installed) }
}

/** Lightweight status check: metadata and inventory shape only, never hashing every payload byte. */
const checkRuntimeState = async (state: RuntimeResolverState, abort: AbortController): Promise<RuntimeResources> => {
  let installed = false
  let pinValidated = false
  try {
    const destination = await installedDestination(state)
    pinValidated = true
    installed = destination.installed
    const path = installed ? destination.destination : state.options.source
    await verifyRuntimePayloadMetadata(path, destination.digest, process.platform, process.arch, abort.signal)
    if (state.job) return structuredClone(state.current)
    if (state.current.phase === 'cancelled' || state.current.phase === 'failed') return structuredClone(state.current)
    if (installed) return publishResolverStatus(state, { ...state.current, phase: 'ready', progress: '运行环境已就绪', diagnostic: null })
    return publishResolverStatus(state, {
      ...state.current,
      phase: 'unprepared',
      progress: '',
      diagnostic: { code: 'not_prepared', message: '尚未准备运行环境。', retryable: true },
    })
  } catch (error: unknown) {
    if (state.job || abort.signal.aborted) return structuredClone(state.current)
    const code = runtimeFailureCode(error)
    return failRuntimePreparation(state, error, { retryable: code === 'execution' || (installed && pinValidated && code !== 'incompatible') })
  }
}

const inspectRuntimeState = async (state: RuntimeResolverState, abort: AbortController): Promise<RuntimeResources> => {
  let installed = false
  let pinValidated = false
  try {
    const destination = await installedDestination(state)
    pinValidated = true
    installed = destination.installed
    const path = installed ? destination.destination : state.options.source
    const fingerprint = await runtimeFingerprint(path, abort.signal)
    if (state.verified?.path !== path || state.verified.digest !== destination.digest || state.verified.fingerprint !== fingerprint) {
      state.verified = undefined
      await verifyRuntimePayloadAt(path, destination.digest, abort.signal)
      if ((await runtimeFingerprint(path, abort.signal)) !== fingerprint) throw new RuntimeResourceError('integrity', '运行资源已变化。')
      state.verified = { path, digest: destination.digest, fingerprint }
    }
    if (state.job) return structuredClone(state.current)
    if (installed) return publishResolverStatus(state, { ...state.current, phase: 'ready', progress: '运行环境已校验', diagnostic: null })
    if (state.current.phase === 'cancelled' || state.current.phase === 'failed') return structuredClone(state.current)
    return publishResolverStatus(state, {
      ...state.current,
      phase: 'unprepared',
      progress: '',
      diagnostic: { code: 'not_prepared', message: '尚未准备运行环境。', retryable: true },
    })
  } catch (error: unknown) {
    if (state.job || abort.signal.aborted) return structuredClone(state.current)
    const code = runtimeFailureCode(error)
    return failRuntimePreparation(state, error, { retryable: code === 'execution' || (installed && pinValidated && code !== 'incompatible') })
  }
}

const observeRuntimeState = (state: RuntimeResolverState): Promise<RuntimeResources> => {
  if (state.closed || state.job) return Promise.resolve(structuredClone(state.current))
  if (state.current.phase === 'unsupported') return Promise.resolve(observeUnsupported(state))
  if (state.inspected) return Promise.resolve(structuredClone(state.current))
  if (state.inspection) return state.inspection
  const abort = new AbortController()
  state.inspectionController = abort
  const pendingCheck = state.check
  state.inspection = (pendingCheck ? pendingCheck.then(() => undefined) : Promise.resolve())
    .then((): Promise<RuntimeResources> => (state.closed || state.job || abort.signal.aborted ? Promise.resolve(structuredClone(state.current)) : inspectRuntimeState(state, abort)))
    .finally((): void => {
      if (!abort.signal.aborted && !state.closed && !state.job) state.inspected = true
      if (state.inspectionController === abort) {
        state.inspectionController = undefined
        state.inspection = undefined
      }
    })
  return state.inspection
}

const observeRuntimeStatus = (state: RuntimeResolverState): Promise<RuntimeResources> => {
  if (state.closed || state.job) return Promise.resolve(structuredClone(state.current))
  if (state.current.phase === 'unsupported') return Promise.resolve(observeUnsupported(state))
  if (state.inspected || state.checked) return Promise.resolve(structuredClone(state.current))
  if (state.inspection) return state.inspection
  if (state.check) return state.check
  const abort = new AbortController()
  state.checkController = abort
  state.check = checkRuntimeState(state, abort).finally((): void => {
    if (!abort.signal.aborted && !state.closed && !state.job) state.checked = true
    if (state.checkController === abort) {
      state.checkController = undefined
      state.check = undefined
    }
  })
  return state.check
}

const prepareRuntimePayload = async (state: RuntimeResolverState, abort: AbortController): Promise<RuntimeResources> => {
  let staging: string | undefined
  let sourceVerified = false
  try {
    await state.inspection
    const digest = await readRuntimePin(state.options)
    await verifyRuntimePayloadAt(state.options.source, digest, abort.signal)
    sourceVerified = true
    await mkdir(state.options.directory, { recursive: true, mode: 0o700 })
    if ((await lstat(state.options.directory)).isSymbolicLink()) throw new RuntimeResourceError('integrity', '准备目录无效。')
    staging = await mkdtemp(join(state.options.directory, '.preparing-'))
    const payload = join(staging, 'payload')
    publishResolverStatus(state, { ...state.current, progress: '正在复制运行资源…' })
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
    publishResolverStatus(state, { ...state.current, progress: '正在检查运行环境…' })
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
    const cancelled = abort.signal.aborted
    const code = runtimeFailureCode(error)
    return failRuntimePreparation(state, error, { cancelled, retryable: sourceVerified || code === 'execution' })
  } finally {
    if (staging) await rm(staging, { recursive: true, force: true })
  }
}

const runRuntimePreparation = (state: RuntimeResolverState): Promise<RuntimeResources> => {
  if (state.job) return state.job
  if (state.closed || state.current.phase === 'unsupported') return observeRuntimeState(state)
  state.inspected = false
  state.checked = false
  state.verified = undefined
  const abort = new AbortController()
  state.controller = abort
  state.inspectionController?.abort()
  state.checkController?.abort()
  publishResolverStatus(state, { ...state.current, phase: 'preparing', progress: '正在校验安装资源…', diagnostic: null })
  state.job = prepareRuntimePayload(state, abort).finally((): void => {
    state.job = undefined
    state.inspected = false
    state.checked = false
    state.controller = undefined
    state.checkController = undefined
    state.inspectionController = undefined
    state.check = undefined
    state.inspection = undefined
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
    check: undefined,
    controller: undefined,
    inspectionController: undefined,
    checkController: undefined,
    closed: false,
    inspected: false,
    checked: false,
    verified: undefined,
  }
  return {
    status: () => observeRuntimeStatus(state),
    prepare: () => runRuntimePreparation(state),
    cancel: async (): Promise<RuntimeResources> => {
      const job = state.job
      state.controller?.abort()
      state.inspectionController?.abort()
      state.checkController?.abort()
      const observations = Promise.all([state.inspection, state.check])
      state.inspectionController = undefined
      state.checkController = undefined
      state.inspection = undefined
      state.check = undefined
      state.inspected = false
      state.checked = false
      await observations
      return job ? await job : structuredClone(state.current)
    },
    resolve: async (): Promise<RuntimePaths> => {
      state.inspected = false
      state.checked = false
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
      state.checkController?.abort()
      const pending = Promise.all([state.job, state.inspection, state.check])
      await pending
    },
  }
}
