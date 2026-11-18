import { createSerialQueue } from '@workspace/shared/common'
import Conf from 'conf'
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { RevisionConflict, StorageRecoveryError } from './local-error.ts'
interface StorageValue<T> {
  state: T
  version: number
}

/** Limit trusted projections to readonly facts; returned projections are always detached copies. */
export type ReadonlyState<T> = T extends object ? { readonly [K in keyof T]: ReadonlyState<T[K]> } : T
export type MutableState<T> = T extends object ? { -readonly [K in keyof T]: MutableState<T[K]> } : T

export interface DurableStore<T> {
  read: () => T
  revision: () => number
  select: <R>(project: (state: ReadonlyState<T>) => R) => MutableState<R>
  commit: (expectedRevision: number, guard: () => void, update: (state: T) => T) => Promise<T>
  recover: () => Promise<void>
  drain: () => Promise<void>
  close: () => Promise<void>
}
interface Options<T> {
  version?: number
  directory: string
  name: string
  limit: number
  initial: T
  validate: (value: unknown) => T
  onWriteFailure?: () => void
}
const opened = new Set<string>()

/**
 * 项目、偏好等配置的 JSON 存储；会话实体由 SessionJournal 提供同一 DurableStore 接口。
 * commit 在队列内核验 revision，写盘确认后才更新可读状态；返回值均与内部状态隔离。
 * 写入失败或磁盘被外部修改后冻结存储，必须显式 recover 核对磁盘，不能自动重试候选状态。
 */
export const openDurableStore = async <T extends { revision: number }>(options: Options<T>): Promise<DurableStore<T>> => {
  const { name, limit, validate } = options
  const version = options.version ?? 1
  mkdirSync(options.directory, { recursive: true, mode: 0o700 })
  if (lstatSync(options.directory).isSymbolicLink()) throw new Error('Store directory must not be a symlink')
  const directory = realpathSync(options.directory)
  const path = join(directory, `${name}.json`)
  if (opened.has(path)) throw new Error('Store already open')
  opened.add(path)
  try {
    /** Decode only the envelope; domain validation belongs to hydration and commit boundaries. */
    const envelope = (value: unknown): StorageValue<T> => {
      if (!value || typeof value !== 'object' || !('state' in value) || !('version' in value) || Object.keys(value).length !== 2) throw new Error('Invalid stored envelope')
      if (value.version !== version) throw new Error('Unsupported storage version')
      return { state: value.state as T, version }
    }
    /** Read the actual bounded file, preserving corrupt JSON instead of allowing defaults. */
    const readDisk = (): StorageValue<T> | null => {
      if (!existsSync(path)) return null
      const info = lstatSync(path)
      if (info.isSymbolicLink() || !info.isFile() || info.size > limit) throw new Error('Storage file exceeds limit or is not a regular file')
      const data: unknown = JSON.parse(readFileSync(path, 'utf8'))
      if (!data || typeof data !== 'object' || !('snapshot' in data) || Object.keys(data).length !== 1) throw new Error('Invalid storage file')
      return envelope(data.snapshot)
    }
    const initial = readDisk()
    let firstWrite = initial === null
    const disk = new Conf<{ snapshot: StorageValue<T> }>({ cwd: directory, configName: name, clearInvalidConfig: false, serialize: (value: Record<string, unknown>): string => JSON.stringify(value) })
    let frozen = false
    let closed = false
    let confirmed = structuredClone(validate(initial ? initial.state : options.initial))
    /** Only verified disk contents become visible to readers and later commits. */
    const write = (next: T): T => {
      const snapshot = { state: next, version }
      try {
        disk.store = { snapshot }
        const actual = readDisk()
        if (!actual || JSON.stringify(actual) !== JSON.stringify(snapshot)) throw new Error('Disk verification failed')
        return structuredClone(validate(actual.state))
      } catch {
        frozen = true
        options.onWriteFailure?.()
        throw new StorageRecoveryError('本地保存失败；执行已冻结，请修复磁盘后核对恢复。')
      }
    }
    const queue = createSerialQueue()
    /** Check closure and unresolved write failures at the time each queued action runs. */
    const available = (): void => {
      if (closed) throw new Error('Store is closed')
      if (frozen) throw new StorageRecoveryError('Store is frozen; disk recovery required')
    }
    return {
      /** Return the last disk-confirmed state. */
      read: (): T => structuredClone(confirmed),
      revision: (): number => confirmed.revision,
      /** Copy only the selected confirmed facts; projections cannot mutate the typed source. */
      select: <R>(project: (state: ReadonlyState<T>) => R): MutableState<R> => structuredClone(project(confirmed as ReadonlyState<T>)) as MutableState<R>,
      /** Compare revision inside the queue and acknowledge only the verified write. */
      commit: (expectedRevision: number, guard: () => void, update: (state: T) => T): Promise<T> => {
        return queue.run((): T => {
          available()
          guard()
          if (confirmed.revision !== expectedRevision) throw new RevisionConflict()
          try {
            const actual = readDisk()
            if ((!actual && !firstWrite) || (actual && (actual.version !== version || JSON.stringify(actual.state) !== JSON.stringify(confirmed))))
              throw new Error('Disk changed outside the commit queue')
          } catch {
            frozen = true
            options.onWriteFailure?.()
            throw new StorageRecoveryError('本地保存失败；磁盘内容已变化，需核对恢复。')
          }
          const next = validate(update(structuredClone(confirmed)))
          if (next.revision !== confirmed.revision + 1) throw new Error('Invalid revision increment')
          if (Buffer.byteLength(JSON.stringify({ snapshot: { state: next, version } })) > limit) throw new Error('Snapshot exceeds limit')
          confirmed = write(next)
          firstWrite = false
          return structuredClone(confirmed)
        })
      },
      /** Explicitly reconcile with disk after a failure; do not retry the failed candidate. */
      recover: async (): Promise<void> => {
        await queue.drain()
        if (closed) throw new Error('Store is closed')
        const value = readDisk()
        if (!value && !frozen && confirmed.revision === 0) return
        if (!value || value.version !== version) throw new Error('Recovery requires a valid saved snapshot')
        if (value.state.revision < confirmed.revision) throw new Error('Recovery copy is older than the acknowledged revision; review required')
        confirmed = structuredClone(validate(value.state))
        firstWrite = false
        frozen = false
      },
      /** Drain accepted writes and prevent normal exit/switch while a failure is unresolved. */
      drain: async (): Promise<void> => {
        await queue.drain()
        available()
      },
      /** Release the unique file owner only after all writes have succeeded. */
      close: async (): Promise<void> => {
        await queue.drain()
        available()
        closed = true
        opened.delete(path)
      },
    }
  } catch (error: unknown) {
    opened.delete(path)
    throw error
  }
}
