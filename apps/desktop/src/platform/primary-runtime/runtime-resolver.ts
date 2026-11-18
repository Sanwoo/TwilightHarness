import type { RuntimeResources } from '@workspace/shared'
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

/** All paths originate in main. Preparation owns only its private Profile runtime directory. */
export const createRuntimeResolver = (options: { source: string; manifestPin: string; directory: string; publish: (status: RuntimeResources) => void }): RuntimeResolver => {
  let current: RuntimeResources = {
    phase: runtimeTarget(process.platform, process.arch) ? 'unprepared' : 'unsupported',
    platform: process.platform,
    arch: process.arch,
    versions: runtimeVersions,
    pythonPackages: lock.pythonPackages,
    officeEngine: process.platform === 'linux' ? 'wasm' : 'native',
    progress: '',
    diagnostic: null,
  }
  let job: Promise<RuntimeResources> | undefined
  let inspection: Promise<RuntimeResources> | undefined
  let controller: AbortController | undefined
  let inspectionController: AbortController | undefined
  let closed = false
  let inspected = false
  let verified: { path: string; digest: string; fingerprint: string } | undefined
  const publish = (status: RuntimeResources): RuntimeResources => {
    current = status
    options.publish(structuredClone(status))
    return structuredClone(status)
  }
  const fail = (error: unknown, cancelled = false): RuntimeResources => {
    verified = undefined
    const code = cancelled ? 'cancelled' : error instanceof RuntimeResourceError ? error.code : (error as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'missing' : 'execution'
    return publish({
      ...current,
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
  const pin = async (): Promise<string> => {
    const digest = (await readFile(options.manifestPin, 'utf8')).trim()
    if (!/^[a-f0-9]{64}$/.test(digest)) throw new RuntimeResourceError('integrity', '运行资源的应用校验锚点无效。')
    return digest
  }
  const verify = (path: string, digest: string, signal?: AbortSignal): Promise<unknown> => verifyRuntimePayload(path, digest, process.platform, process.arch, signal)
  const inspect = async (): Promise<RuntimeResources> => {
    const abort = new AbortController()
    inspectionController = abort
    try {
      const digest = await pin()
      const destination = join(options.directory, digest)
      const installed = await lstat(destination).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
        return undefined
      })
      const path = installed ? destination : options.source
      const fingerprint = await runtimeFingerprint(path, abort.signal)
      if (verified?.path !== path || verified.digest !== digest || verified.fingerprint !== fingerprint) {
        verified = undefined
        await verify(path, digest, abort.signal)
        if ((await runtimeFingerprint(path, abort.signal)) !== fingerprint) throw new RuntimeResourceError('integrity', '运行资源在校验期间发生变化。')
        verified = { path, digest, fingerprint }
      }
      if (job) return structuredClone(current)
      if (installed) return publish({ ...current, phase: 'ready', progress: '运行环境已校验', diagnostic: null })
      if (current.phase === 'cancelled' || current.phase === 'failed') return structuredClone(current)
      return publish({ ...current, phase: 'unprepared', progress: '', diagnostic: { code: 'not_prepared', message: '安装资源已校验，可离线准备工作区依赖。', retryable: true } })
    } catch (error: unknown) {
      return job ? structuredClone(current) : fail(error)
    } finally {
      inspectionController = undefined
    }
  }
  const status = (): Promise<RuntimeResources> => {
    if (closed) return Promise.resolve(structuredClone(current))
    if (job) return Promise.resolve(structuredClone(current))
    if (current.phase === 'unsupported')
      return Promise.resolve(
        publish({ ...current, diagnostic: { code: 'incompatible', message: `暂不支持 ${process.platform}/${process.arch} 的独立运行资源。其他本地功能可继续使用。`, retryable: false } }),
      )
    if (inspected) return Promise.resolve(structuredClone(current))
    inspection ??= inspect().finally((): void => {
      inspected = true
      inspection = undefined
    })
    return inspection
  }
  const prepare = (): Promise<RuntimeResources> => {
    if (job) return job
    if (closed || current.phase === 'unsupported') return status()
    inspected = false
    verified = undefined
    const abort = new AbortController()
    controller = abort
    inspectionController?.abort()
    publish({ ...current, phase: 'preparing', progress: '正在校验安装资源…', diagnostic: null })
    job = (async (): Promise<RuntimeResources> => {
      let staging: string | undefined
      try {
        await inspection
        const digest = await pin()
        await verify(options.source, digest, abort.signal)
        await mkdir(options.directory, { recursive: true, mode: 0o700 })
        if ((await lstat(options.directory)).isSymbolicLink()) throw new RuntimeResourceError('integrity', '运行环境准备目录不能为符号链接。')
        staging = await mkdtemp(join(options.directory, '.preparing-'))
        const payload = join(staging, 'payload')
        publish({ ...current, progress: '正在复制内置运行资源…' })
        await cp(options.source, payload, {
          recursive: true,
          verbatimSymlinks: true,
          filter: (): boolean => {
            abort.signal.throwIfAborted()
            return true
          },
        })
        publish({ ...current, progress: '正在核对复制内容…' })
        await verify(payload, digest, abort.signal)
        publish({ ...current, progress: '正在检查解释器、文档库与 Office 引擎…' })
        await smokeRuntimePayload(runtimePaths(payload, process.platform), join(staging, 'check'), abort.signal)
        await verify(payload, digest, abort.signal)
        abort.signal.throwIfAborted()
        const destination = join(options.directory, digest)
        // Only replace this application's hash-addressed runtime, after the replacement is complete.
        await rm(destination, { recursive: true, force: true })
        abort.signal.throwIfAborted()
        await rename(payload, destination)
        if (abort.signal.aborted) {
          await rm(destination, { recursive: true, force: true })
          abort.signal.throwIfAborted()
        }
        return publish({ ...current, phase: 'ready', progress: '运行环境已准备并校验', diagnostic: null })
      } catch (error: unknown) {
        return fail(error, abort.signal.aborted)
      } finally {
        if (staging) await rm(staging, { recursive: true, force: true })
      }
    })().finally((): void => {
      job = undefined
      inspected = false
      controller = undefined
    })
    return job
  }
  return {
    status,
    prepare,
    cancel: async (): Promise<RuntimeResources> => {
      controller?.abort()
      inspectionController?.abort()
      return job ? await job : structuredClone(current)
    },
    resolve: async (): Promise<RuntimePaths> => {
      inspected = false
      const observation = await status()
      const ready = observation.phase === 'ready' ? observation : await prepare()
      if (closed || ready.phase !== 'ready') throw new Error(ready.diagnostic?.message ?? '运行环境尚未就绪。')
      const digest = await pin()
      return runtimePaths(join(options.directory, digest), process.platform)
    },
    close: async (): Promise<void> => {
      closed = true
      verified = undefined
      controller?.abort()
      inspectionController?.abort()
      await job
      await inspection
    },
  }
}
