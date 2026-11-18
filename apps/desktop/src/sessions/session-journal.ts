import type { SessionEvent, SessionHeader } from '@workspace/shared'
import { parseDto } from '@workspace/shared/common'
import { SessionEventSchema, SessionHeaderSchema } from '@workspace/shared/sessions'
import { randomUUID } from 'node:crypto'
import {
  closeSync,
  existsSync,
  fsyncSync,
  ftruncateSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { constants, zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import { Type } from 'typebox'
import type { DurableStore, MutableState, ReadonlyState } from '../storage/durable-store.ts'
import { RevisionConflict, StorageRecoveryError } from '../storage/local-error.ts'
import { replaySessionOperations, sessionOperations } from './session-events.ts'
import { acquireSessionLease, publishSessionFile, syncSessionDirectory } from './session-filesystem.ts'

export interface JournalEntry {
  session: string
  key: string
  metadata: unknown
}
interface Index {
  bytes: number
  seq: number
  fingerprint?: string
  entries: JournalEntry[]
}
interface Session {
  header: SessionHeader
  fingerprint?: string
  acknowledged: number
  path: string
  index: Index
  values?: Map<string, unknown>
  sizes?: Map<string, number>
  valueBytes?: number
  torn?: number
  recovered: SessionEvent[]
  queue: Promise<void>
  frozen: boolean
  claims: number
  release?: () => void
  seed?: SessionEvent[]
}
export interface SessionSeed {
  events: SessionEvent[]
  inheritedEventCount: number
}
interface EntityOptions<T> {
  session: string
  key: string
  projectId?: string
  parentSession?: string
  delegationDepth?: number
  initial?: T
  validate: (value: unknown) => T
  metadata?: (value: T) => unknown
  seed?: SessionSeed
}
/**
 * 会话持久化的共同底座；ConversationStore 与任务存储在同一日志中维护各自的实体。
 * 日志是已提交事实的来源，*.index.json 和内存快照只是可重建的读取加速数据。
 * 重放只重建状态，不执行历史工具；新增实体应通过 open 提交，避免旁路写文件破坏确认边界。
 */
export interface SessionJournal {
  events: (session: string, after?: number) => SessionEvent[]
  subscribe: (listener: (session: string, event: SessionEvent) => void) => () => void
  entries: (prefix: string) => JournalEntry[]
  entry: (key: string) => JournalEntry | undefined
  open: <T extends { revision: number }>(options: EntityOptions<T>) => DurableStore<T>
  read: <T>(entry: JournalEntry, validate: (value: unknown) => T, revision?: number) => T
  visit: (visitor: (key: string, value: unknown) => void) => void
  files: () => string[]
  root: string
  header: (session: string) => SessionHeader
}
interface JournalOptions {
  root?: string
  compression?: 'zstd' | 'none'
}
const frameLimit = 8 * 1024 * 1024
const snapshotCacheLimit = 8 * 1024 * 1024
const writers = new Set<string>()
const fingerprint = (path: string): string | undefined => {
  if (!existsSync(path)) return undefined
  const stat = lstatSync(path, { bigint: true })
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Invalid session file')
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
}
const frameEnd = (bytes: Buffer): number | undefined => {
  if (bytes.length < 4) {
    if (!bytes.equals(Buffer.from([0x28, 0xb5, 0x2f, 0xfd]).subarray(0, bytes.length))) throw new Error('Invalid session frame magic')
    return undefined
  }
  if (bytes.readUInt32LE(0) !== 0xfd2fb528) throw new Error('Invalid session frame magic')
  if (bytes.length < 5) return undefined
  const descriptor = bytes[4]!
  if (!(descriptor & 4) || descriptor & 0x18) throw new Error('Invalid session frame header')
  const sizeFlag = descriptor >>> 6,
    single = !!(descriptor & 0x20),
    dictionary = descriptor & 3
  let offset = 5 + (single ? 0 : 1) + (dictionary === 3 ? 4 : dictionary) + (sizeFlag ? 1 << sizeFlag : single ? 1 : 0)
  if (offset > bytes.length) return undefined
  while (true) {
    if (offset + 3 > bytes.length) return undefined
    const block = bytes.readUIntLE(offset, 3)
    if (((block >>> 1) & 3) === 3) throw new Error('Invalid session frame block')
    offset += 3 + (((block >>> 1) & 3) === 1 ? 1 : block >>> 3)
    if (offset > bytes.length) return undefined
    if (block & 1) break
  }
  offset += descriptor & 4 ? 4 : 0
  return offset <= bytes.length ? offset : undefined
}
const segment = (id: string): string => encodeURIComponent(id).replaceAll('.', '%2E')

/** Session-owned logs; readers never acquire write leases or publish indexes. */
export const openSessionJournal = (directory: string, freeze: () => void = (): void => {}, options: JournalOptions = {}): SessionJournal => {
  const listeners = new Set<(session: string, event: SessionEvent) => void>()
  const requestedRoot = options.root ?? join(directory, 'sessions-v2')
  let ancestor = resolve(requestedRoot)
  while (!existsSync(ancestor)) ancestor = dirname(ancestor)
  if (ancestor === resolve(requestedRoot) && lstatSync(ancestor).isSymbolicLink()) throw new Error('Invalid session directory')
  const root = join(realpathSync(ancestor), relative(ancestor, resolve(requestedRoot)))
  const compressed = options.compression !== 'none'
  const filename = `session.v2.jsonl${compressed ? '.zstd' : ''}`
  const encodingPath = join(root, 'storage.json')
  const assertEncoding = (): void => {
    if (!existsSync(encodingPath)) return
    if (lstatSync(encodingPath).isSymbolicLink() || statSync(encodingPath).size > 1024) throw new Error('Invalid session root configuration')
    const config = parseDto(
      Type.Object({ version: Type.Literal(2), compression: Type.Enum(['zstd', 'none']) }, { additionalProperties: false }),
      JSON.parse(readFileSync(encodingPath, 'utf8')) as unknown,
    )
    if (config.compression !== (compressed ? 'zstd' : 'none')) throw new Error('Session root has a different encoding')
  }
  assertEncoding()
  const claimEncoding = async (): Promise<void> => {
    if (existsSync(encodingPath)) {
      assertEncoding()
      return
    }
    const staging = `${encodingPath}.${randomUUID()}.partial`
    writeFileSync(staging, JSON.stringify({ version: 2, compression: compressed ? 'zstd' : 'none' }), { flag: 'wx', mode: 0o600, flush: true })
    try {
      await publishSessionFile(staging, encodingPath)
    } catch (error) {
      if (!existsSync(encodingPath)) throw error
    } finally {
      if (existsSync(staging)) unlinkSync(staging)
    }
    assertEncoding()
  }

  const sessions = new Map<string, Session>(),
    recent = new Map<Session, number>()
  const entriesByKey = new Map<string, JournalEntry>()
  let recentBytes = 0
  const touch = (session: Session, bytes = recent.get(session) ?? 0): void => {
    recentBytes += bytes - (recent.get(session) ?? 0)
    recent.delete(session)
    recent.set(session, bytes)
    // One root with eight children spans nine Sessions; bound snapshot bytes rather than thrashing by actor count.
    while (recentBytes > snapshotCacheLimit) {
      const [first, size] = recent.entries().next().value!
      recent.delete(first)
      recentBytes -= size
      first.values = undefined
      first.sizes = undefined
      first.valueBytes = undefined
    }
  }
  const cache = (session: Session): void => {
    const path = `${session.path}.index.json`
    try {
      writeFileSync(`${path}.tmp`, JSON.stringify(session.index), { mode: 0o600 })
      renameSync(`${path}.tmp`, path)
    } catch {
      /* Rebuildable indexes never acknowledge persistence. */
    }
  }
  const encode = (value: unknown): Buffer => {
    const plain = Buffer.from(`${JSON.stringify(value)}\n`)
    if (plain.length > frameLimit) throw new Error('Session record exceeds transport limit')
    return compressed ? zstdCompressSync(plain, { params: { [constants.ZSTD_c_checksumFlag]: 1 } }) : plain
  }
  const load = (session: Session, visitor?: (key: string, value: unknown) => void, until?: { key: string; revision: number }, observe?: (event: SessionEvent) => void): Map<string, unknown> => {
    if (session.values && !visitor && !until && !observe) {
      touch(session)
      return session.values
    }
    const values = new Map<string, unknown>(),
      entries = new Map<string, JournalEntry>()
    let seq = 0,
      offset = 0,
      header = false,
      stopped = false
    let pending: Buffer = Buffer.alloc(0)
    const recovered: SessionEvent[] = []
    const apply = (line: string, salvage = false): void => {
      const value: unknown = JSON.parse(line)
      if (!header) {
        const actual = parseDto(SessionHeaderSchema, value)
        if (actual.id !== session.header.id || actual.projectId !== session.header.projectId) throw new Error('Session header identity changed')
        session.header = actual
        header = true
        return
      }
      const event = parseDto(SessionEventSchema, value)
      if (event.seq !== seq++) throw new Error('Session sequence is not contiguous')
      const next = replaySessionOperations(values.get(event.key), event.operations)
      if (!next || typeof next !== 'object' || !('revision' in next) || next.revision !== event.revision) throw new Error('Invalid session revision')
      values.set(event.key, next)
      visitor?.(event.key, structuredClone(next))
      observe?.(structuredClone(event))
      // Immutable submitted inputs remain readable for attachment verification; inherited work never registers as live entities.
      if (event.seq >= (session.header.seedEventCount ?? 0) || event.key.startsWith('input:'))
        entries.set(event.key, { session: relative(root, dirname(session.path)), key: event.key, metadata: event.metadata })
      if (salvage) recovered.push(event)
      if (until?.key === event.key && until.revision === event.revision) stopped = true
    }
    if (existsSync(session.path)) {
      if (lstatSync(session.path).isSymbolicLink()) throw new Error('Invalid session file')
      const fd = openSync(session.path, 'r')
      try {
        const chunk = Buffer.alloc(65536)
        while (!stopped) {
          const length = readSync(fd, chunk)
          if (!length) break
          pending = Buffer.concat([pending, chunk.subarray(0, length)])
          while (!stopped) {
            const end = compressed ? frameEnd(pending) : pending.indexOf(10) < 0 ? undefined : pending.indexOf(10) + 1
            if (end === undefined) break
            const plain = compressed ? zstdDecompressSync(pending.subarray(0, end), { maxOutputLength: frameLimit }) : pending.subarray(0, end)
            if (!plain.toString('utf8').endsWith('\n')) throw new Error('Incomplete committed session record')
            for (const line of plain.toString('utf8').trimEnd().split('\n')) {
              apply(line)
              if (stopped) break
            }
            offset += end
            pending = pending.subarray(end)
          }
          if (pending.length > frameLimit) throw new Error('Session frame exceeds limit')
        }
      } finally {
        closeSync(fd)
      }
      if (!stopped && pending.length) {
        session.torn = offset
        if (compressed && header && pending.length >= 5) {
          const plain = zstdDecompressSync(pending, { maxOutputLength: frameLimit, finishFlush: constants.ZSTD_e_continue }).toString('utf8')
          for (const line of plain
            .slice(0, plain.lastIndexOf('\n') + 1)
            .split('\n')
            .filter(Boolean))
            apply(line, true)
        }
      }
      if (!header) throw new StorageRecoveryError(session.acknowledged ? '本地日志回退，请恢复已确认的数据。' : 'Incomplete session header')
    }
    if (!existsSync(session.path) && session.seed) {
      apply(JSON.stringify(session.header))
      for (const event of session.seed) apply(JSON.stringify(event))
    }
    if (session.header.seedEventCount !== undefined && (seq < session.header.seedEventCount || (session.header.inheritedEventCount ?? 0) > session.header.seedEventCount))
      throw new StorageRecoveryError('分支历史种子不完整。')
    if (until) {
      if (!stopped) throw new Error('Pinned session revision unavailable')
      return values
    }
    session.recovered = recovered
    session.acknowledged = Math.max(session.acknowledged, seq)
    session.fingerprint = fingerprint(session.path)
    session.index = { bytes: offset + pending.length, seq, fingerprint: session.fingerprint, entries: [...entries.values()] }
    session.index.entries.forEach((entry) => entriesByKey.set(entry.key, entry))
    session.values = values
    session.sizes = new Map([...values].map(([key, value]) => [key, Buffer.byteLength(JSON.stringify([key, value]))]))
    session.valueBytes = 2 + Math.max(0, values.size - 1) + [...session.sizes.values()].reduce((sum, bytes) => sum + bytes, 0)
    touch(session, session.valueBytes)
    return values
  }
  const get = (id: string, projectId = '_host', parentSession?: string, delegationDepth?: number): Session => {
    const existing = sessions.get(id) ?? [...sessions.values()].find((row) => row.header.id === id)
    if (existing) return existing
    const location = `${segment(projectId)}/${segment(id)}`
    const path = join(root, location, filename)
    const session: Session = {
      header: { type: 'session', version: 2, id, projectId, createdAt: Date.now(), ...(parentSession ? { parentSession, origin: 'subagent', delegationDepth: delegationDepth ?? 1 } : {}) },
      path,
      acknowledged: 0,
      index: { bytes: 0, seq: 0, entries: [] },
      recovered: [],
      queue: Promise.resolve(),
      frozen: false,
      claims: 0,
    }
    sessions.set(location, session)
    return session
  }
  for (const project of (existsSync(root) ? readdirSync(root, { withFileTypes: true }) : []).filter((row) => row.isDirectory() && !row.isSymbolicLink())) {
    for (const dir of readdirSync(join(root, project.name), { withFileTypes: true }).filter((row) => row.isDirectory() && !row.isSymbolicLink())) {
      const folder = join(root, project.name, dir.name)
      const logs = readdirSync(folder).filter((name) => /^session(?:\.v\d+)?\.jsonl(?:\.zstd)?$/.test(name))
      if (!logs.length) continue
      if (logs.some((name) => name !== filename)) throw new Error(`Unsupported session generation or mixed encoding: ${folder}`)
      const session = get(decodeURIComponent(dir.name), decodeURIComponent(project.name))
      const path = `${session.path}.index.json`
      if (existsSync(path)) {
        try {
          const value = parseDto(
            Type.Object(
              {
                bytes: Type.Integer({ minimum: 0 }),
                seq: Type.Integer({ minimum: 0 }),
                fingerprint: Type.Optional(Type.String()),
                entries: Type.Array(Type.Object({ session: Type.String(), key: Type.String(), metadata: Type.Unknown() }, { additionalProperties: false })),
              },
              { additionalProperties: false },
            ),
            JSON.parse(readFileSync(path, 'utf8')) as unknown,
          )
          if (value.fingerprint !== fingerprint(session.path) || value.bytes !== statSync(session.path).size || value.entries.some((entry) => entry.session !== relative(root, folder)))
            throw new Error('Stale session index')
          session.index = value
          value.entries.forEach((entry) => entriesByKey.set(entry.key, entry))
          session.fingerprint = value.fingerprint
          session.acknowledged = value.seq
        } catch {
          load(session)
        }
      } else load(session)
    }
  }
  return {
    root,
    events: (id, after = -1) => {
      const events: SessionEvent[] = []
      load(get(id), undefined, undefined, (event) => {
        if (event.seq > after) events.push(event)
      })
      return events
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return (): void => {
        listeners.delete(listener)
      }
    },
    header: (id) => {
      const session = get(id)
      // Cached indexes omit header routing; load the durable header before checking actor ownership.
      load(session)
      return structuredClone(session.header)
    },
    entry: (key) => {
      const entry = entriesByKey.get(key)
      return entry ? structuredClone(entry) : undefined
    },
    entries: (prefix) => [...sessions.values()].flatMap((session) => session.index.entries.filter((entry) => entry.key.startsWith(prefix))).map((entry) => structuredClone(entry)),
    visit: (visitor) => {
      for (const session of sessions.values()) load(session, visitor)
    },
    files: () => [...sessions.values()].filter((session) => existsSync(session.path)).map((session) => session.path),
    read: (entry, validate, revision) => {
      const session = get(entry.session)
      const latest = load(session).get(entry.key)
      return validate(
        structuredClone(
          revision === undefined || (latest as { revision?: number } | undefined)?.revision === revision ? latest : load(session, undefined, { key: entry.key, revision }).get(entry.key),
        ),
      )
    },
    open: <T extends { revision: number }>(provided: EntityOptions<T>): DurableStore<T> => {
      const input = { ...provided }
      const session = get(input.session, input.projectId, input.parentSession, input.delegationDepth)
      if (input.seed && !existsSync(session.path) && !session.seed) {
        if (input.seed.events.some((event, index) => event.seq !== index) || input.seed.inheritedEventCount < 1 || input.seed.inheritedEventCount > input.seed.events.length)
          throw new Error('Invalid fork seed')
        session.seed = structuredClone(input.seed.events)
        session.header = { ...session.header, inheritedEventCount: input.seed.inheritedEventCount, seedEventCount: input.seed.events.length }
      }
      const writer = `${session.path}:${input.key}`
      let closed = false
      let claimed = false
      const read = (): T => input.validate(structuredClone(load(session).get(input.key) ?? input.initial))
      const available = (): void => {
        if (closed || session.frozen) throw new StorageRecoveryError('本地日志不可写，请核对恢复。')
      }
      return {
        read,
        revision: () => (load(session).get(input.key) as T | undefined)?.revision ?? input.initial!.revision,
        select: (project) => structuredClone(project(read() as ReadonlyState<T>)) as MutableState<ReturnType<typeof project>>,
        commit: (revision, guard, update) => {
          const pending = session.queue.then(async (): Promise<T> => {
            // Warm commits otherwise chain only microtasks and can starve main's control heartbeat.
            await setImmediate()
            available()
            guard()
            if (!claimed) {
              if (writers.has(writer)) throw new Error('Session entity already open')
              writers.add(writer)
              claimed = true
              session.claims++
            }
            const previous = read()
            if (previous.revision !== revision) throw new RevisionConflict()
            const next = input.validate(JSON.parse(JSON.stringify(update(structuredClone(previous)))) as unknown)
            if (next.revision !== revision + 1) throw new Error('Invalid revision increment')
            const values = load(session)
            const sizes = session.sizes ?? new Map([...values].map(([key, value]) => [key, Buffer.byteLength(JSON.stringify([key, value]))]))
            const valueBytes = session.valueBytes ?? 2 + Math.max(0, values.size - 1) + [...sizes.values()].reduce((sum, bytes) => sum + bytes, 0)
            const event: SessionEvent = {
              type: 'session/commit',
              seq: session.index.seq,
              time: Date.now(),
              key: input.key,
              revision: next.revision,
              operations: sessionOperations(values.get(input.key), next),
              metadata: input.metadata?.(next) ?? { revision: next.revision },
            }
            const existed = existsSync(session.path),
              start = session.torn ?? session.index.bytes
            const frame = Buffer.concat([...session.recovered.map(encode), encode(event)])
            let fd: number | undefined
            const staging = `${session.path}.${randomUUID()}.partial`
            // Contention is admission, not corruption: never freeze the winning writer's scope.
            session.release ??= await acquireSessionLease(dirname(session.path))
            await claimEncoding()
            // Cancellation and revoked authority reject before append, without freezing a healthy writer.
            guard()
            try {
              if (fingerprint(session.path) !== session.fingerprint) throw new Error('Session changed outside writer')
              if (existed) {
                fd = openSync(session.path, 'r+')
                if (session.torn !== undefined) ftruncateSync(fd, start)
                let written = 0
                while (written < frame.length) written += writeSync(fd, frame, written, frame.length - written, start + written)
                fsyncSync(fd)
              } else {
                writeFileSync(staging, Buffer.concat([encode(session.header), ...(session.seed?.map(encode) ?? []), frame]), { flag: 'wx', mode: 0o600, flush: true })
                await publishSessionFile(staging, session.path)
                syncSessionDirectory(dirname(dirname(session.path)))
                syncSessionDirectory(root)
              }
            } catch (error) {
              if (fd !== undefined) {
                try {
                  ftruncateSync(fd, start)
                  fsyncSync(fd)
                } catch {
                  /* Preserve original failure. */
                }
              }
              session.frozen = true
              freeze()
              throw new StorageRecoveryError(`本地日志保存失败：${error instanceof Error ? error.message : 'I/O failure'}`)
            } finally {
              if (fd !== undefined) closeSync(fd)
              if (existsSync(staging)) unlinkSync(staging)
            }
            session.torn = undefined
            session.recovered = []
            session.acknowledged = event.seq + 1
            session.fingerprint = fingerprint(session.path)
            delete input.initial
            delete session.seed
            const size = Buffer.byteLength(JSON.stringify([input.key, next]))
            session.valueBytes = valueBytes + size - (sizes.get(input.key) ?? 0) + (!sizes.has(input.key) && sizes.size ? 1 : 0)
            sizes.set(input.key, size)
            session.sizes = sizes
            values.set(input.key, structuredClone(next))
            session.values = values
            session.index = {
              bytes: statSync(session.path).size,
              seq: event.seq + 1,
              fingerprint: session.fingerprint,
              entries: [...session.index.entries.filter((entry) => entry.key !== input.key), { session: relative(root, dirname(session.path)), key: input.key, metadata: event.metadata }],
            }
            entriesByKey.set(input.key, session.index.entries.at(-1)!)
            touch(session, session.valueBytes)
            cache(session)
            for (const listener of listeners) {
              try {
                listener(session.header.id, structuredClone(event))
              } catch {
                // Observation cannot reject an already durable commit.
              }
            }
            return structuredClone(next)
          })
          session.queue = pending.then(
            (): void => {},
            (): void => {},
          )
          return pending
        },
        recover: async () => {
          await session.queue
          const acknowledged = session.acknowledged
          session.values = undefined
          session.sizes = undefined
          session.valueBytes = undefined
          session.torn = undefined
          load(session)
          if (session.index.seq < acknowledged) throw new StorageRecoveryError('本地日志回退，请恢复已确认的数据。')
          session.frozen = false
        },
        drain: async () => {
          await session.queue
          available()
        },
        close: async () => {
          if (closed) return
          await session.queue
          closed = true
          if (claimed) {
            writers.delete(writer)
            session.claims--
          }
          if (session.claims === 0) {
            session.release?.()
            session.release = undefined
          }
        },
      }
    },
  }
}
