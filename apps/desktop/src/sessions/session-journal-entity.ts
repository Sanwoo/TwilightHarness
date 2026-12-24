/**
 * Module: sessions/session-journal-entity
 * Responsibility: open durable entities, serialize guarded commits and recover/close journal-backed stores.
 * Boundary: appends only through verified session files and leases; replay belongs to load.
 */
import type { SessionEvent } from '@workspace/shared/sessions'
import { randomUUID } from 'node:crypto'
import { closeSync, existsSync, ftruncateSync, fsyncSync, openSync, statSync, unlinkSync, writeFileSync, writeSync } from 'node:fs'
import { dirname } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import type { DurableStore, MutableState, ReadonlyState } from '../storage/durable-store.ts'
import { RevisionConflict, StorageRecoveryError } from '../storage/local-error.ts'
import { sessionOperations } from './session-events.ts'
import { acquireSessionLease, publishSessionFile, syncSessionDirectory } from './session-filesystem.ts'
import { cacheSessionIndex, claimSessionEncoding, type SessionJournalContext } from './session-journal-context.ts'
import { entityRecordBytes, entitySizeMap, entityValueBytes, fingerprint, sessionLocation } from './session-journal-format.ts'
import type { EntityOptions, Session } from './session-journal-types.ts'

const writers = new Set<string>()

interface EntityState {
  writer: string
  closed: boolean
  claimed: boolean
}

const applyEntitySeed = <T>(session: Session, input: EntityOptions<T>): void => {
  const seed = input.seed
  if (!seed || existsSync(session.path) || session.seed) return
  if (seed.events.some((event, index) => event.seq !== index) || seed.inheritedEventCount < 1 || seed.inheritedEventCount > seed.events.length) throw new Error('Invalid fork seed')
  session.seed = structuredClone(seed.events)
  session.header = { ...session.header, inheritedEventCount: seed.inheritedEventCount, seedEventCount: seed.events.length }
}

const readEntity = <T extends { revision: number }>(ctx: SessionJournalContext, session: Session, input: EntityOptions<T>): T =>
  input.validate(structuredClone(ctx.load(session).get(input.key) ?? input.initial))

const assertEntityAvailable = (session: Session, state: EntityState): void => {
  if (state.closed || session.frozen) throw new StorageRecoveryError('本地日志不可写，请核对恢复。')
}

const claimWriter = (session: Session, state: EntityState): void => {
  if (state.claimed) return
  if (writers.has(state.writer)) throw new Error('Session entity already open')
  writers.add(state.writer)
  state.claimed = true
  session.claims++
}

const validateNextValue = <T extends { revision: number }>(input: EntityOptions<T>, previous: T, revision: number, update: (saved: T) => T): T => {
  const next = input.validate(JSON.parse(JSON.stringify(update(previous))) as unknown)
  if (next.revision !== revision + 1) throw new Error('Invalid revision increment')
  return next
}

const createCommitEvent = <T extends { revision: number }>(session: Session, input: EntityOptions<T>, next: T, values: Map<string, unknown>): SessionEvent => ({
  type: 'session/commit',
  seq: session.index.seq,
  time: Date.now(),
  key: input.key,
  revision: next.revision,
  operations: sessionOperations(values.get(input.key), next),
  metadata: input.metadata?.(next) ?? { revision: next.revision },
})

const writeExistingFrame = (session: Session, fd: number, frame: Buffer, start: number): void => {
  if (session.torn !== undefined) ftruncateSync(fd, start)
  let written = 0
  while (written < frame.length) written += writeSync(fd, frame, written, frame.length - written, start + written)
  fsyncSync(fd)
}

const writeNewSessionFile = async (ctx: SessionJournalContext, session: Session, staging: string, frame: Buffer): Promise<void> => {
  writeFileSync(staging, Buffer.concat([ctx.encode(session.header), ...(session.seed?.map(ctx.encode) ?? []), frame]), { flag: 'wx', mode: 0o600, flush: true })
  await publishSessionFile(staging, session.path)
  syncSessionDirectory(dirname(dirname(session.path)))
  syncSessionDirectory(ctx.root)
}

const writeCommitFrame = async (ctx: SessionJournalContext, session: Session, event: SessionEvent, existed: boolean, start: number, guard: () => void): Promise<void> => {
  const frame = Buffer.concat([...session.recovered.map(ctx.encode), ctx.encode(event)])
  let fd: number | undefined
  const staging = `${session.path}.${randomUUID()}.partial`
  // Contention is admission, not corruption: never freeze the winning writer's scope.
  session.release ??= await acquireSessionLease(dirname(session.path))
  await claimSessionEncoding(ctx.encodingPath, ctx.compressed)
  // Cancellation and revoked authority reject before append, without freezing a healthy writer.
  guard()
  try {
    if (fingerprint(session.path) !== session.fingerprint) throw new Error('Session changed outside writer')
    if (existed) {
      fd = openSync(session.path, 'r+')
      writeExistingFrame(session, fd, frame, start)
    } else {
      await writeNewSessionFile(ctx, session, staging, frame)
    }
  } catch (error: unknown) {
    if (fd !== undefined) {
      try {
        ftruncateSync(fd, start)
        fsyncSync(fd)
      } catch {
        /* Preserve original failure. */
      }
    }
    session.frozen = true
    ctx.freeze()
    throw new StorageRecoveryError(`本地日志保存失败：${error instanceof Error ? error.message : 'I/O failure'}`)
  } finally {
    if (fd !== undefined) closeSync(fd)
    if (existsSync(staging)) unlinkSync(staging)
  }
}

const applyCommitSuccess = <T extends { revision: number }>(
  ctx: SessionJournalContext,
  session: Session,
  input: EntityOptions<T>,
  event: SessionEvent,
  next: T,
  values: Map<string, unknown>,
  sizes: Map<string, number>,
  valueBytes: number,
): T => {
  session.torn = undefined
  session.recovered = []
  session.acknowledged = event.seq + 1
  session.fingerprint = fingerprint(session.path)
  if (session.events !== undefined) {
    session.events.push(event)
    session.eventsBytes = (session.eventsBytes ?? 0) + Buffer.byteLength(JSON.stringify(event))
  }
  delete input.initial
  delete session.seed
  const size = entityRecordBytes(input.key, next)
  session.valueBytes = valueBytes + size - (sizes.get(input.key) ?? 0) + (!sizes.has(input.key) && sizes.size ? 1 : 0)
  sizes.set(input.key, size)
  session.sizes = sizes
  values.set(input.key, next)
  session.values = values
  session.index = {
    bytes: statSync(session.path).size,
    seq: event.seq + 1,
    fingerprint: session.fingerprint,
    entries: [...session.index.entries.filter((entry) => entry.key !== input.key), { session: sessionLocation(ctx.root, dirname(session.path)), key: input.key, metadata: event.metadata }],
  }
  ctx.entriesByKey.set(input.key, session.index.entries.at(-1)!)
  ctx.touch(session, session.valueBytes + (session.eventsBytes ?? 0))
  cacheSessionIndex(session)
  for (const listener of ctx.listeners) {
    try {
      listener(session.header.id, structuredClone(event))
    } catch {
      // Observation cannot reject an already durable commit.
    }
  }
  return structuredClone(next)
}

const performCommit = async <T extends { revision: number }>(
  ctx: SessionJournalContext,
  session: Session,
  input: EntityOptions<T>,
  state: EntityState,
  revision: number,
  guard: () => void,
  update: (saved: T) => T,
): Promise<T> => {
  // Warm commits otherwise chain only microtasks and can starve main's control heartbeat.
  await setImmediate()
  assertEntityAvailable(session, state)
  guard()
  claimWriter(session, state)
  const previous = readEntity(ctx, session, input)
  if (previous.revision !== revision) throw new RevisionConflict()
  const next = validateNextValue(input, previous, revision, update)
  const values = ctx.load(session)
  const sizes = session.sizes ?? entitySizeMap(values)
  const valueBytes = session.valueBytes ?? entityValueBytes(values, sizes)
  const event = createCommitEvent(session, input, next, values)
  const existed = existsSync(session.path),
    start = session.torn ?? session.index.bytes
  await writeCommitFrame(ctx, session, event, existed, start, guard)
  return applyCommitSuccess(ctx, session, input, event, next, values, sizes, valueBytes)
}

const recoverEntity = async (ctx: SessionJournalContext, session: Session): Promise<void> => {
  await session.queue
  const acknowledged = session.acknowledged
  session.values = undefined
  session.sizes = undefined
  session.valueBytes = undefined
  session.events = undefined
  session.eventsFingerprint = undefined
  session.eventsBytes = undefined
  session.torn = undefined
  ctx.load(session)
  if (session.index.seq < acknowledged) throw new StorageRecoveryError('本地日志回退，请恢复已确认的数据。')
  session.frozen = false
}

const drainEntity = async (session: Session, state: EntityState): Promise<void> => {
  await session.queue
  assertEntityAvailable(session, state)
}

const closeEntity = async (session: Session, state: EntityState): Promise<void> => {
  if (state.closed) return
  await session.queue
  state.closed = true
  if (state.claimed) {
    writers.delete(state.writer)
    session.claims--
  }
  if (session.claims === 0) {
    session.release?.()
    session.release = undefined
  }
}

/** Open one durable entity bound to a session key inside the journal context. */
export const openJournalEntity = <T extends { revision: number }>(ctx: SessionJournalContext, provided: EntityOptions<T>): DurableStore<T> => {
  const input = { ...provided }
  const session = ctx.get(input.session, input.projectId, input.parentSession, input.delegationDepth)
  applyEntitySeed(session, input)
  const state: EntityState = { writer: `${session.path}:${input.key}`, closed: false, claimed: false }
  return {
    read: () => readEntity(ctx, session, input),
    revision: () => (ctx.load(session).get(input.key) as T | undefined)?.revision ?? input.initial!.revision,
    select: (project) => structuredClone(project(readEntity(ctx, session, input) as ReadonlyState<T>)) as MutableState<ReturnType<typeof project>>,
    commit: (revision, guard, update) => {
      const pending = session.queue.then(() => performCommit(ctx, session, input, state, revision, guard, update))
      session.queue = pending.then(
        (): void => {},
        (): void => {},
      )
      return pending
    },
    recover: () => recoverEntity(ctx, session),
    drain: () => drainEntity(session, state),
    close: () => closeEntity(session, state),
  }
}
