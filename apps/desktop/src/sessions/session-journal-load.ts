/**
 * Module: sessions/session-journal-load
 * Responsibility: replay committed session frames, salvage torn final frames and rebuild session snapshots.
 * Boundary: reads journal files and mutates session state only through the provided load context.
 */
import { parseDto } from '@workspace/shared/common'
import { type SessionEvent, type SessionHeader, SessionEventSchema, SessionHeaderSchema } from '@workspace/shared/sessions'
import { closeSync, existsSync, lstatSync, openSync, readSync } from 'node:fs'
import { dirname } from 'node:path'
import { constants, zstdDecompressSync } from 'node:zlib'
import { StorageRecoveryError } from '../kernel/errors/domain-error.ts'
import { replaySessionOperations } from './session-events.ts'
import { entitySizeMap, entityValueBytes, fingerprint, frameEnd, frameLimit, sessionLocation } from './session-journal-format.ts'
import type { JournalEntry, Session } from './session-journal-types.ts'

/** Context state needed by the session replay/load pipeline. */
export interface SessionLoadContext {
  root: string
  compressed: boolean
  entriesByKey: Map<string, JournalEntry>
  touch: (session: Session, bytes?: number) => void
}

interface LoadState {
  session: Session
  root: string
  values: Map<string, unknown>
  entries: Map<string, JournalEntry>
  header: boolean
  seq: number
  stopped: boolean
  offset: number
  pending: Buffer
  recovered: SessionEvent[]
  events: SessionEvent[]
  eventBytes: number
  visitor?: ((key: string, value: unknown) => void) | undefined
  until?: { key: string; revision: number } | undefined
  observe?: ((event: SessionEvent) => void) | undefined
}

const applyJournalLine = (state: LoadState, line: string, salvage = false): void => {
  const value: unknown = JSON.parse(line)
  if (!state.header) {
    const actual: SessionHeader = parseDto(SessionHeaderSchema, value)
    if (actual.id !== state.session.header.id || actual.projectId !== state.session.header.projectId) throw new Error('Session header identity changed')
    state.session.header = actual
    state.header = true
    return
  }
  const event = parseDto(SessionEventSchema, value)
  if (event.seq !== state.seq++) throw new Error('Session sequence is not contiguous')
  const next = replaySessionOperations(state.values.get(event.key), event.operations)
  if (!next || typeof next !== 'object' || !('revision' in next) || next.revision !== event.revision) throw new Error('Invalid session revision')
  state.values.set(event.key, next)
  state.visitor?.(event.key, structuredClone(next))
  state.observe?.(structuredClone(event))
  // Immutable submitted inputs remain readable for attachment verification; inherited work never registers as live entities.
  if (event.seq >= (state.session.header.seedEventCount ?? 0) || event.key.startsWith('input:'))
    state.entries.set(event.key, { session: sessionLocation(state.root, dirname(state.session.path)), key: event.key, metadata: event.metadata })
  if (salvage) state.recovered.push(event)
  state.events.push(event)
  state.eventBytes += Buffer.byteLength(line)
  if (state.until?.key === event.key && state.until.revision === event.revision) state.stopped = true
}

const readJournalFile = (fd: number, state: LoadState, compressed: boolean): void => {
  const chunk = Buffer.alloc(65536)
  while (!state.stopped) {
    const length = readSync(fd, chunk)
    if (!length) break
    state.pending = Buffer.concat([state.pending, chunk.subarray(0, length)])
    while (!state.stopped) {
      const end = compressed ? frameEnd(state.pending) : state.pending.indexOf(10) < 0 ? undefined : state.pending.indexOf(10) + 1
      if (end === undefined) break
      const plain = compressed ? zstdDecompressSync(state.pending.subarray(0, end), { maxOutputLength: frameLimit }) : state.pending.subarray(0, end)
      const text = plain.toString('utf8')
      if (!text.endsWith('\n')) throw new Error('Incomplete committed session record')
      for (const line of text.trimEnd().split('\n')) {
        applyJournalLine(state, line)
        if (state.stopped) break
      }
      state.offset += end
      state.pending = state.pending.subarray(end)
    }
    if (state.pending.length > frameLimit) throw new Error('Session frame exceeds limit')
  }
}

const recoverTornPending = (state: LoadState, compressed: boolean): void => {
  if (!state.stopped && state.pending.length) {
    state.session.torn = state.offset
    if (compressed && state.header && state.pending.length >= 5) {
      const plain = zstdDecompressSync(state.pending, { maxOutputLength: frameLimit, finishFlush: constants.ZSTD_e_continue }).toString('utf8')
      for (const line of plain
        .slice(0, plain.lastIndexOf('\n') + 1)
        .split('\n')
        .filter(Boolean))
        applyJournalLine(state, line, true)
    }
  }
}

const readExistingSession = (state: LoadState, compressed: boolean): void => {
  const session = state.session
  if (!existsSync(session.path)) return
  if (lstatSync(session.path).isSymbolicLink()) throw new Error('Invalid session file')
  const fd = openSync(session.path, 'r')
  try {
    readJournalFile(fd, state, compressed)
  } finally {
    closeSync(fd)
  }
  recoverTornPending(state, compressed)
  if (!state.header) throw new StorageRecoveryError(session.acknowledged ? '本地日志回退，请重新加载本机数据。' : '本地会话日志不完整，请重新加载本机数据。')
}

const loadSessionSeed = (state: LoadState): void => {
  const session = state.session
  if (existsSync(session.path) || !session.seed) return
  applyJournalLine(state, JSON.stringify(session.header))
  for (const event of session.seed) applyJournalLine(state, JSON.stringify(event))
}

const assertSeedIntegrity = (session: Session, seq: number): void => {
  if (session.header.seedEventCount !== undefined && (seq < session.header.seedEventCount || (session.header.inheritedEventCount ?? 0) > session.header.seedEventCount))
    throw new StorageRecoveryError('分支历史不完整，请重新加载本机数据。')
}

const finalizeSessionLoad = (ctx: SessionLoadContext, session: Session, state: LoadState): void => {
  session.recovered = state.recovered
  session.acknowledged = Math.max(session.acknowledged, state.seq)
  session.fingerprint = fingerprint(session.path)
  session.index = { bytes: state.offset + state.pending.length, seq: state.seq, fingerprint: session.fingerprint, entries: [...state.entries.values()] }
  session.index.entries.forEach((entry) => ctx.entriesByKey.set(entry.key, entry))
  session.values = state.values
  session.sizes = entitySizeMap(state.values)
  session.valueBytes = entityValueBytes(state.values, session.sizes)
  session.events = state.events
  session.eventsFingerprint = session.fingerprint
  session.eventsBytes = state.eventBytes
  ctx.touch(session, session.valueBytes + state.eventBytes)
}

/** Replay a session log into an in-memory snapshot or a pinned revision, reusing clean cached values. */
export const loadSession = (
  ctx: SessionLoadContext,
  session: Session,
  visitor?: (key: string, value: unknown) => void,
  until?: { key: string; revision: number },
  observe?: (event: SessionEvent) => void,
): Map<string, unknown> => {
  if (session.values && !visitor && !until && !observe) {
    ctx.touch(session)
    return session.values
  }
  const state: LoadState = {
    session,
    root: ctx.root,
    values: new Map(),
    entries: new Map(),
    header: false,
    seq: 0,
    stopped: false,
    offset: 0,
    pending: Buffer.alloc(0),
    recovered: [],
    events: [],
    eventBytes: 0,
    visitor,
    until,
    observe,
  }
  readExistingSession(state, ctx.compressed)
  loadSessionSeed(state)
  assertSeedIntegrity(session, state.seq)
  if (until) {
    if (!state.stopped) throw new Error('Pinned session revision unavailable')
    return state.values
  }
  finalizeSessionLoad(ctx, session, state)
  return state.values
}
