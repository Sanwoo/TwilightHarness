/**
 * Module: sessions/session-journal
 * Responsibility: open the session journal and expose event, entry, header, read and entity commit APIs.
 * Boundary: delegates root/context setup, replay and entity commit modules; keeps the public journal contract.
 */
import { type SessionEvent } from '@workspace/shared/sessions'
import { existsSync } from 'node:fs'
import type { DurableStore } from '../storage/durable-store.ts'
import { openJournalEntity } from './session-journal-entity.ts'
import { fingerprint } from './session-journal-format.ts'
import type { Session } from './session-journal-types.ts'
import { createSessionJournalContext, type SessionJournalContext } from './session-journal-context.ts'
import type { EntityOptions, JournalOptions, SessionJournal } from './session-journal-types.ts'
import { removeSessionTree, sessionTreeIds } from './session-journal-delete.ts'

export type { JournalEntry, SessionJournal, SessionSeed } from './session-journal-types.ts'

const cachedEvents = (session: Session, after: number): SessionEvent[] | undefined => {
  if (session.events === undefined || session.eventsFingerprint === undefined || session.eventsFingerprint !== fingerprint(session.path)) return undefined
  return session.events.filter((event) => event.seq > after).map((event) => structuredClone(event))
}

const createSessionJournalApi = (ctx: SessionJournalContext): SessionJournal => ({
  root: ctx.root,
  events: (id, after = -1) => {
    const session = ctx.get(id)
    const cached = cachedEvents(session, after)
    if (cached !== undefined) return cached
    const events: SessionEvent[] = []
    ctx.load(session, undefined, undefined, (event) => {
      if (event.seq > after) events.push(event)
    })
    return events
  },
  subscribe: (listener) => {
    ctx.listeners.add(listener)
    return (): void => {
      ctx.listeners.delete(listener)
    }
  },
  header: (id) => {
    const session = ctx.get(id)
    // Cached indexes omit header routing; load the durable header before checking actor ownership.
    ctx.load(session)
    return structuredClone(session.header)
  },
  entry: (key) => {
    const entry = ctx.entriesByKey.get(key)
    return entry ? structuredClone(entry) : undefined
  },
  entries: (prefix) => [...ctx.sessions.values()].flatMap((session) => session.index.entries.filter((entry) => entry.key.startsWith(prefix))).map((entry) => structuredClone(entry)),
  visit: (visitor) => {
    for (const session of ctx.sessions.values())
      ctx.load(session, (key, value): void => visitor(key, value, session.header.id, session.header.projectId === '_host' ? undefined : session.header.projectId))
  },
  files: () => [...ctx.sessions.values()].filter((session) => existsSync(session.path)).map((session) => session.path),
  sessionTreeIds: (rootIds) => sessionTreeIds(ctx, rootIds),
  removeSessions: (rootIds) => removeSessionTree(ctx, rootIds),
  read: (entry, validate, revision) => {
    const session = ctx.get(entry.session)
    const latest = ctx.load(session).get(entry.key)
    return validate(
      structuredClone(
        revision === undefined || (latest as { revision?: number } | undefined)?.revision === revision ? latest : ctx.load(session, undefined, { key: entry.key, revision }).get(entry.key),
      ),
    )
  },
  open: <T extends { revision: number }>(provided: EntityOptions<T>): DurableStore<T> => openJournalEntity(ctx, provided),
})

/** Session-owned logs; readers never acquire write leases or publish indexes. */
export const openSessionJournal = (directory: string, freeze: () => void = (): void => {}, options: JournalOptions = {}): SessionJournal =>
  createSessionJournalApi(createSessionJournalContext(directory, freeze, options))
