/**
 * Module: sessions/session-journal-delete
 * Responsibility: resolve descendant session logs and remove one complete session tree from disk and memory.
 * Boundary: journal persistence only; callers must close entity handles, guard active work and clear related domain stores first.
 */
import { existsSync, lstatSync, rmSync } from 'node:fs'
import { dirname, isAbsolute } from 'node:path'
import type { JournalEntry, Session, SessionInspection } from './session-journal-types.ts'
import type { SessionJournalContext } from './session-journal-context.ts'
import { sessionLocation } from './session-journal-format.ts'

/** Resolve root session ids plus every session whose parentSession chain descends from them. */
export const sessionTreeIds = (ctx: SessionJournalContext, rootIds: readonly string[]): string[] => {
  const parents = new Map<string, string | undefined>()
  for (const session of ctx.sessions.values()) {
    if (!existsSync(session.path)) continue
    ctx.load(session)
    parents.set(session.header.id, session.header.parentSession)
  }
  const roots = new Set(rootIds)
  const result = new Set<string>()
  let changed = true
  while (changed) {
    changed = false
    for (const [id, parent] of parents) {
      if (result.has(id)) continue
      if (roots.has(id) || (parent !== undefined && (roots.has(parent) || result.has(parent)))) {
        result.add(id)
        changed = true
      }
    }
  }
  return [...result]
}

/** Remove the selected session tree after verifying no live writer still owns a log. */
export const removeSessionTree = async (ctx: SessionJournalContext, rootIds: readonly string[]): Promise<{ sessionIds: string[]; removed: SessionInspection[]; entries: JournalEntry[] }> => {
  const ids = sessionTreeIds(ctx, rootIds)
  const selected = new Set(ids)
  const sessions = [...ctx.sessions.values()].filter((session): boolean => selected.has(session.header.id) && existsSync(session.path))
  const removed: SessionInspection[] = []
  const entries: JournalEntry[] = []
  for (const session of sessions) {
    await session.queue
    if (session.claims > 0) throw new Error('会话仍有打开的存储句柄，无法删除。')
    session.release?.()
    session.release = undefined
    const directory = dirname(session.path)
    const name = sessionLocation(ctx.root, directory)
    if (!name || name.startsWith('..') || isAbsolute(name)) throw new Error('Invalid session directory')
    if (!existsSync(directory)) continue
    if (lstatSync(directory).isSymbolicLink()) throw new Error('Invalid session directory')
    const values = [...ctx.load(session).values()].map((value) => structuredClone(value))
    rmSync(directory, { recursive: true, force: true })
    removed.push({ sessionId: session.header.id, projectId: session.header.projectId, values })
    detachSessionIndex(ctx, session, name, entries)
  }
  return { sessionIds: ids, removed, entries }
}

const detachSessionIndex = (ctx: SessionJournalContext, session: Session, name: string, entries: JournalEntry[]): void => {
  for (const entry of session.index.entries) {
    entries.push(entry)
    if (ctx.entriesByKey.get(entry.key)?.session === name) ctx.entriesByKey.delete(entry.key)
  }
  for (const [key, value] of ctx.entriesByKey) {
    if (value.session === name) {
      ctx.entriesByKey.delete(key)
      entries.push(value)
    }
  }
  for (const [location, value] of ctx.sessions) if (value === session) ctx.sessions.delete(location)
  for (const [id, value] of ctx.sessionIds) if (value === session) ctx.sessionIds.delete(id)
}
