/**
 * Module: sessions/conversation-history-cursor
 * Responsibility: sign, verify and bind opaque history cursors and immutable entry-prefix fingerprints.
 * Boundary: HMAC/hash framing over cursor payloads and entry arrays; module-level prefix WeakMap is invalidated when entries are reordered or replaced.
 */
import { createHmac } from 'node:crypto'
import type { TaskState } from '@workspace/shared/tasks'
import { type Entry, hash, versions } from './conversation-history-index.ts'

/** Signed cursor payload bound to one history scope, task version prefix and entry position. */
export interface HistoryCursor {
  binding: string
  history: string
  turns: number
  position: number
  prefix: string
  direction: 'older' | 'newer' | 'content'
  message?: string
  offset?: number
}

/** Sign and encode an opaque history cursor issued by this main process. */
export const encodeHistoryCursor = (secret: Buffer, value: HistoryCursor): string => {
  const payload = Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${payload}.${createHmac('sha256', secret).update(payload).digest('base64url')}`
}

/** Validate the signature before decoding a cursor and recheck its scope and task versions. */
export const decodeHistoryCursor = (secret: Buffer, token: string, binding: string, tasks: TaskState[]): HistoryCursor => {
  const parts = token.split('.')
  const [payload, signature] = parts
  if (parts.length !== 2 || !payload || signature !== createHmac('sha256', secret).update(payload).digest('base64url')) throw new Error('Invalid history cursor')
  const value = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as HistoryCursor
  if (value.binding !== binding) throw new Error('History cursor scope changed')
  if (value.turns > tasks.length || value.history !== versions(tasks.slice(0, value.turns))) throw new Error('History cursor task versions changed')
  return value
}

const prefixCache = new WeakMap<Entry[], Map<number, string>>()

/** Drop cached prefix hashes after entries are reordered or replaced in place. */
export const invalidateHistoryPrefix = (entries: Entry[]): void => {
  prefixCache.delete(entries)
}

/** Fingerprint the immutable entry prefix so later appends cannot move existing seats. */
export const historyPrefix = (entries: Entry[], position: number): string => {
  let cache = prefixCache.get(entries)
  if (cache === undefined) {
    cache = new Map()
    prefixCache.set(entries, cache)
  }
  const cached = cache.get(position)
  if (cached !== undefined) return cached
  const prefix = hash(entries.slice(0, position).map((entry) => [entry.message.taskId, entry.version, entry.attempt, entry.message.id, entry.hash, entry.source]))
  cache.set(position, prefix)
  return prefix
}

/** Build a signed positional page cursor for either chronological direction. */
export const historyPositionToken = (secret: Buffer, binding: string, tasks: TaskState[], entries: Entry[], position: number, direction: 'older' | 'newer'): string =>
  encodeHistoryCursor(secret, { binding, history: versions(tasks), turns: tasks.length, position, direction, prefix: historyPrefix(entries, position) })
