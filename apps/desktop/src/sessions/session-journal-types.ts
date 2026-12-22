/**
 * Module: sessions/session-journal-types
 * Responsibility: public session journal contracts and internal journal/session state shapes.
 * Boundary: type declarations only; no filesystem or journal runtime.
 */
import { type SessionEvent, type SessionHeader } from '@workspace/shared/sessions'
import type { DurableStore } from '../storage/durable-store.ts'

/** Committed entity entry recorded in the journal index. */
export interface JournalEntry {
  session: string
  key: string
  metadata: unknown
}
/** Rebuildable index metadata for one journal session. */
export interface Index {
  bytes: number
  seq: number
  fingerprint?: string | undefined
  entries: JournalEntry[]
}
/** In-memory state and serialized write queue for one session log. */
export interface Session {
  header: SessionHeader
  fingerprint?: string | undefined
  acknowledged: number
  path: string
  index: Index
  values?: Map<string, unknown> | undefined
  sizes?: Map<string, number> | undefined
  valueBytes?: number | undefined
  torn?: number | undefined
  recovered: SessionEvent[]
  queue: Promise<void>
  frozen: boolean
  claims: number
  release?: (() => void) | undefined
  seed?: SessionEvent[] | undefined
  events?: SessionEvent[] | undefined
  eventsFingerprint?: string | undefined
  eventsBytes?: number | undefined
}
/** Seed events inherited by a forked session before its first commit. */
export interface SessionSeed {
  events: SessionEvent[]
  inheritedEventCount: number
}
/** Durable values owned by one removed session log, grouped by project for artifact cleanup. */
export interface SessionInspection {
  sessionId: string
  projectId: string
  values: unknown[]
}
/** Options for opening one durable entity into the session journal. */
export interface EntityOptions<T> {
  session: string
  key: string
  projectId?: string | undefined
  parentSession?: string | undefined
  delegationDepth?: number | undefined
  initial?: T | undefined
  validate: (value: unknown) => T
  metadata?: ((value: T) => unknown) | undefined
  seed?: SessionSeed | undefined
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
  visit: (visitor: (key: string, value: unknown, sessionId: string, projectId: string | undefined) => void) => void
  files: () => string[]
  sessionTreeIds: (rootIds: readonly string[]) => string[]
  removeSessions: (rootIds: readonly string[]) => Promise<{ sessionIds: string[]; removed: SessionInspection[]; entries: JournalEntry[] }>
  root: string
  header: (session: string) => SessionHeader
}
/** Options controlling the journal root location and frame compression. */
export interface JournalOptions {
  root?: string
  compression?: 'zstd' | 'none'
}
