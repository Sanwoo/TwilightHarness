/**
 * Module: sessions/session-journal-context
 * Responsibility: resolve journal root/encoding, maintain cached session snapshots and restore existing session indexes.
 * Boundary: owns in-memory journal context setup; frame writes and entity commits stay in dedicated modules.
 */
import { parseDto } from '@workspace/shared/common'
import type { SessionEvent } from '@workspace/shared/sessions'
import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { Type } from 'typebox'
import { publishSessionFile } from './session-filesystem.ts'
import { encodeJournalFrame, fingerprint, segment, sessionLocation } from './session-journal-format.ts'
import { loadSession, type SessionLoadContext } from './session-journal-load.ts'
import type { JournalEntry, JournalOptions, Session } from './session-journal-types.ts'

const snapshotCacheLimit = 8 * 1024 * 1024

/** Shared in-memory journal state, codecs and lookup helpers for one journal root. */
export interface SessionJournalContext extends SessionLoadContext {
  freeze: () => void
  filename: string
  encodingPath: string
  listeners: Set<(session: string, event: SessionEvent) => void>
  sessions: Map<string, Session>
  sessionIds: Map<string, Session>
  encode: (value: unknown) => Buffer
  load: (session: Session, visitor?: (key: string, value: unknown) => void, until?: { key: string; revision: number }, observe?: (event: SessionEvent) => void) => Map<string, unknown>
  get: (id: string, projectId?: string, parentSession?: string, delegationDepth?: number) => Session
}

const resolveJournalRoot = (directory: string, options: JournalOptions): string => {
  const requestedRoot = options.root ?? join(directory, 'sessions-v2')
  let ancestor = resolve(requestedRoot)
  while (!existsSync(ancestor)) ancestor = dirname(ancestor)
  if (ancestor === resolve(requestedRoot) && lstatSync(ancestor).isSymbolicLink()) throw new Error('Invalid session directory')
  return join(realpathSync.native(ancestor), relative(ancestor, resolve(requestedRoot)))
}

const assertSessionEncoding = (encodingPath: string, compressed: boolean): void => {
  if (!existsSync(encodingPath)) return
  if (lstatSync(encodingPath).isSymbolicLink() || statSync(encodingPath).size > 1024) throw new Error('Invalid session root configuration')
  const config = parseDto(
    Type.Object({ version: Type.Literal(2), compression: Type.Enum(['zstd', 'none']) }, { additionalProperties: false }),
    JSON.parse(readFileSync(encodingPath, 'utf8')) as unknown,
  )
  if (config.compression !== (compressed ? 'zstd' : 'none')) throw new Error('Session root has a different encoding')
}

/** Claim the root encoding configuration exactly once, rejecting conflicting existing roots. */
export const claimSessionEncoding = async (encodingPath: string, compressed: boolean): Promise<void> => {
  if (existsSync(encodingPath)) {
    assertSessionEncoding(encodingPath, compressed)
    return
  }
  const staging = `${encodingPath}.${randomUUID()}.partial`
  writeFileSync(staging, JSON.stringify({ version: 2, compression: compressed ? 'zstd' : 'none' }), { flag: 'wx', mode: 0o600, flush: true })
  try {
    await publishSessionFile(staging, encodingPath)
  } catch (error: unknown) {
    if (!existsSync(encodingPath)) throw error
  } finally {
    if (existsSync(staging)) unlinkSync(staging)
  }
  assertSessionEncoding(encodingPath, compressed)
}

/** Write the rebuildable session index cache; failures are ignored because indexes never acknowledge persistence. */
export const cacheSessionIndex = (session: Session): void => {
  const path = `${session.path}.index.json`
  try {
    writeFileSync(`${path}.tmp`, JSON.stringify(session.index), { mode: 0o600 })
    renameSync(`${path}.tmp`, path)
  } catch {
    /* Rebuildable indexes never acknowledge persistence. */
  }
}

const createSessionCache = (): ((session: Session, bytes?: number) => void) => {
  const recent = new Map<Session, number>()
  let recentBytes = 0
  return (session: Session, bytes = recent.get(session) ?? 0): void => {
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
      first.events = undefined
      first.eventsFingerprint = undefined
      first.eventsBytes = undefined
    }
  }
}

const getSession = (
  sessions: Map<string, Session>,
  sessionIds: Map<string, Session>,
  root: string,
  filename: string,
  id: string,
  projectId?: string,
  parentSession?: string,
  delegationDepth?: number,
): Session => {
  const owner = projectId ?? '_host'
  if (projectId === undefined) {
    const indexed = sessionIds.get(id)
    if (indexed) return indexed
  }
  const existing = sessions.get(id)
  if (existing) return existing
  const location = `${segment(owner)}/${segment(id)}`
  const located = sessions.get(location)
  if (located) return located
  const path = join(root, location, filename)
  const session: Session = {
    header: { type: 'session', version: 2, id, projectId: owner, createdAt: Date.now(), ...(parentSession ? { parentSession, origin: 'subagent', delegationDepth: delegationDepth ?? 1 } : {}) },
    path,
    acknowledged: 0,
    index: { bytes: 0, seq: 0, entries: [] },
    recovered: [],
    queue: Promise.resolve(),
    frozen: false,
    claims: 0,
  }
  sessions.set(location, session)
  const indexed = sessionIds.get(id)
  if (indexed === undefined || (indexed.header.projectId === '_host' && owner !== '_host')) sessionIds.set(id, session)
  return session
}

const restoreSessionIndex = (ctx: SessionJournalContext, session: Session, folder: string): boolean => {
  const path = `${session.path}.index.json`
  if (!existsSync(path)) return false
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
    if (value.fingerprint !== fingerprint(session.path) || value.bytes !== statSync(session.path).size || value.entries.some((entry) => entry.session !== sessionLocation(ctx.root, folder)))
      throw new Error('Stale session index')
    session.index = value
    value.entries.forEach((entry) => ctx.entriesByKey.set(entry.key, entry))
    session.fingerprint = value.fingerprint
    session.acknowledged = value.seq
    return true
  } catch {
    return false
  }
}

const scanExistingSessions = (ctx: SessionJournalContext): void => {
  for (const project of (existsSync(ctx.root) ? readdirSync(ctx.root, { withFileTypes: true }) : []).filter((row) => row.isDirectory() && !row.isSymbolicLink())) {
    for (const dir of readdirSync(join(ctx.root, project.name), { withFileTypes: true }).filter((row) => row.isDirectory() && !row.isSymbolicLink())) {
      const folder = join(ctx.root, project.name, dir.name)
      const logs = readdirSync(folder).filter((name) => /^session(?:\.v\d+)?\.jsonl(?:\.zstd)?$/.test(name))
      if (!logs.length) continue
      if (logs.some((name) => name !== ctx.filename)) throw new Error(`Unsupported session generation or mixed encoding: ${folder}`)
      const session = ctx.get(decodeURIComponent(dir.name), decodeURIComponent(project.name))
      if (!restoreSessionIndex(ctx, session, folder)) ctx.load(session)
    }
  }
}

/** Resolve the journal root, validate its encoding and restore existing session snapshots/indexes. */
export const createSessionJournalContext = (directory: string, freeze: () => void, options: JournalOptions = {}): SessionJournalContext => {
  const root = resolveJournalRoot(directory, options)
  const compressed = options.compression !== 'none'
  const filename = `session.v2.jsonl${compressed ? '.zstd' : ''}`
  const encodingPath = join(root, 'storage.json')
  assertSessionEncoding(encodingPath, compressed)
  const listeners = new Set<(session: string, event: SessionEvent) => void>()
  const sessions = new Map<string, Session>()
  const sessionIds = new Map<string, Session>()
  const entriesByKey = new Map<string, JournalEntry>()
  const touch = createSessionCache()
  const encode = (value: unknown): Buffer => encodeJournalFrame(compressed, value)
  const ctx: SessionJournalContext = {
    root,
    compressed,
    freeze,
    filename,
    encodingPath,
    listeners,
    sessions,
    sessionIds,
    entriesByKey,
    touch,
    encode,
    load: (session, visitor, until, observe) => loadSession(ctx, session, visitor, until, observe),
    get: (id, projectId, parentSession, delegationDepth) => getSession(sessions, sessionIds, root, filename, id, projectId, parentSession, delegationDepth),
  }
  scanExistingSessions(ctx)
  return ctx
}
