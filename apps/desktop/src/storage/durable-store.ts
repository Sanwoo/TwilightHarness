import { createSerialQueue } from '@workspace/shared/common'
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { cleanupJsonPartials, writeJsonText } from './atomic-json.ts'
import { parseSnapshotState, snapshotEnvelope } from './envelope.ts'
import { RevisionConflict, StorageRecoveryError } from './local-error.ts'
import { DURABLE_STORE_VERSION } from './storage-format.ts'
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
  onWriteFailure?: (() => void) | undefined
}
interface DurableRuntime<T extends { revision: number }> {
  version: number
  path: string
  limit: number
  validate: (value: unknown) => T
  onWriteFailure?: (() => void) | undefined
  queue: ReturnType<typeof createSerialQueue>
  state: { confirmed: T; firstWrite: boolean; frozen: boolean; closed: boolean }
}
const opened = new Set<string>()

const readDiskFile = <T>(path: string, version: number, limit: number): StorageValue<T> | null => {
  if (!existsSync(path)) return null
  const info = lstatSync(path)
  if (info.isSymbolicLink() || !info.isFile() || info.size > limit) throw new Error('Storage file exceeds limit or is not a regular file')
  const data: unknown = JSON.parse(readFileSync(path, 'utf8'))
  return { state: parseSnapshotState(data, version, (state) => state as T), version }
}

const readRuntimeDisk = <T extends { revision: number }>(runtime: DurableRuntime<T>): StorageValue<T> | null => readDiskFile(runtime.path, runtime.version, runtime.limit)

const freezeStore = <T extends { revision: number }>(runtime: DurableRuntime<T>, message: string): never => {
  runtime.state.frozen = true
  runtime.onWriteFailure?.()
  throw new StorageRecoveryError(message)
}

/** Only verified disk contents become visible to readers and later commits. */
const writeConfirmed = <T extends { revision: number }>(runtime: DurableRuntime<T>, next: T, envelopeText: string): T => {
  try {
    writeJsonText(runtime.path, envelopeText)
    const actual = readRuntimeDisk(runtime)
    if (!actual || actual.version !== runtime.version || JSON.stringify(actual.state) !== JSON.stringify(next)) throw new Error('Disk verification failed')
    return structuredClone(runtime.validate(actual.state))
  } catch {
    return freezeStore(runtime, '本地保存失败；执行已冻结，请修复磁盘后核对恢复。')
  }
}

/** Check closure and unresolved write failures at the time each queued action runs. */
const availableStore = <T extends { revision: number }>(runtime: DurableRuntime<T>): void => {
  if (runtime.state.closed) throw new Error('Store is closed')
  if (runtime.state.frozen) throw new StorageRecoveryError('Store is frozen; disk recovery required')
}

const assertDiskUnchanged = <T extends { revision: number }>(runtime: DurableRuntime<T>): void => {
  const { confirmed, firstWrite } = runtime.state
  let actual: StorageValue<T> | null
  try {
    actual = readRuntimeDisk(runtime)
  } catch {
    return freezeStore(runtime, '本地保存失败；磁盘内容已变化，需核对恢复。')
  }
  if (!actual && !firstWrite) freezeStore(runtime, '本地保存失败；磁盘内容已变化，需核对恢复。')
  if (!actual) return
  if (actual.version !== runtime.version) freezeStore(runtime, '本地保存失败；磁盘内容已变化，需核对恢复。')
  let validated: T
  try {
    validated = runtime.validate(actual.state)
  } catch {
    return freezeStore(runtime, '本地保存失败；磁盘内容校验失败，需核对恢复。')
  }
  // Compare normalized state so legacy profiles can drop retired fields on their first confirmed write.
  if (JSON.stringify(validated) !== JSON.stringify(confirmed)) freezeStore(runtime, '本地保存失败；磁盘内容已变化，需核对恢复。')
}

/** Compare revision inside the queue and acknowledge only the verified write. */
const commitDurable = <T extends { revision: number }>(runtime: DurableRuntime<T>, expectedRevision: number, guard: () => void, update: (state: T) => T): T => {
  availableStore(runtime)
  guard()
  const state = runtime.state
  if (state.confirmed.revision !== expectedRevision) throw new RevisionConflict()
  assertDiskUnchanged(runtime)
  const next = runtime.validate(update(structuredClone(state.confirmed)))
  if (next.revision !== state.confirmed.revision + 1) throw new Error('Invalid revision increment')
  const envelopeText = JSON.stringify(snapshotEnvelope(runtime.version, next))
  if (Buffer.byteLength(envelopeText) > runtime.limit) throw new Error('Snapshot exceeds limit')
  state.confirmed = writeConfirmed(runtime, next, envelopeText)
  state.firstWrite = false
  return structuredClone(state.confirmed)
}

/** Explicitly reconcile with disk after a failure; do not retry the failed candidate. */
const recoverDurable = async <T extends { revision: number }>(runtime: DurableRuntime<T>): Promise<void> => {
  await runtime.queue.drain()
  if (runtime.state.closed) throw new Error('Store is closed')
  const value = readRuntimeDisk(runtime)
  if (!value && !runtime.state.frozen && runtime.state.confirmed.revision === 0) return
  if (!value || value.version !== runtime.version) throw new Error('Recovery requires a valid saved snapshot')
  if (value.state.revision < runtime.state.confirmed.revision) throw new Error('Recovery copy is older than the acknowledged revision; review required')
  runtime.state.confirmed = structuredClone(runtime.validate(value.state))
  runtime.state.firstWrite = false
  runtime.state.frozen = false
}

/** Drain accepted writes and prevent normal exit/switch while a failure is unresolved. */
const drainDurable = async <T extends { revision: number }>(runtime: DurableRuntime<T>): Promise<void> => {
  await runtime.queue.drain()
  availableStore(runtime)
}

/** Release the unique file owner only after all writes have succeeded. */
const closeDurable = async <T extends { revision: number }>(runtime: DurableRuntime<T>): Promise<void> => {
  await runtime.queue.drain()
  availableStore(runtime)
  runtime.state.closed = true
  opened.delete(runtime.path)
}

const createDurableStoreApi = <T extends { revision: number }>(runtime: DurableRuntime<T>): DurableStore<T> => ({
  read: (): T => structuredClone(runtime.state.confirmed),
  revision: (): number => runtime.state.confirmed.revision,
  /** Copy only the selected confirmed facts; projections cannot mutate the typed source. */
  select: <R>(project: (state: ReadonlyState<T>) => R): MutableState<R> => structuredClone(project(runtime.state.confirmed as ReadonlyState<T>)) as MutableState<R>,
  /** Compare revision inside the queue and acknowledge only the verified write. */
  commit: (expectedRevision: number, guard: () => void, update: (state: T) => T): Promise<T> => runtime.queue.run(() => commitDurable(runtime, expectedRevision, guard, update)),
  /** Explicitly reconcile with disk after a failure; do not retry the failed candidate. */
  recover: (): Promise<void> => recoverDurable(runtime),
  /** Drain accepted writes and prevent normal exit/switch while a failure is unresolved. */
  drain: (): Promise<void> => drainDurable(runtime),
  /** Release the unique file owner only after all writes have succeeded. */
  close: (): Promise<void> => closeDurable(runtime),
})

/**
 * 项目、偏好等配置的 JSON 存储；会话实体由 SessionJournal 提供同一 DurableStore 接口。
 * commit 在队列内核验 revision，写盘确认后才更新可读状态；返回值均与内部状态隔离。
 * 写入失败或磁盘被外部修改后冻结存储，必须显式 recover 核对磁盘，不能自动重试候选状态。
 */
export const openDurableStore = async <T extends { revision: number }>(options: Options<T>): Promise<DurableStore<T>> => {
  const { name, limit, validate } = options
  const version = options.version ?? DURABLE_STORE_VERSION
  mkdirSync(options.directory, { recursive: true, mode: 0o700 })
  if (lstatSync(options.directory).isSymbolicLink()) throw new Error('Store directory must not be a symlink')
  const directory = realpathSync.native(options.directory)
  cleanupJsonPartials(directory, name)
  const path = join(directory, `${name}.json`)
  if (opened.has(path)) throw new Error('Store already open')
  opened.add(path)
  try {
    const initial = readDiskFile(path, version, limit)
    const runtime: DurableRuntime<T> = {
      version,
      path,
      limit,
      validate,
      onWriteFailure: options.onWriteFailure,
      queue: createSerialQueue(),
      state: { confirmed: structuredClone(validate(initial ? initial.state : options.initial)), firstWrite: initial === null, frozen: false, closed: false },
    }
    return createDurableStoreApi(runtime)
  } catch (error: unknown) {
    opened.delete(path)
    throw error
  }
}
