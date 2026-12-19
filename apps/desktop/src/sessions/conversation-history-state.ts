/**
 * Module: sessions/conversation-history-state
 * Responsibility: own the bounded per-reader metadata cache, signed-cursor secret and subscription lifecycle state.
 * Boundary: in-memory history reader state only; disposal and scope checks are applied by callers.
 */
import { LRUCache } from 'lru-cache'
import { randomBytes } from 'node:crypto'
import type { Index, Resources } from './conversation-history-index.ts'

/** Mutable state owned by one conversation history reader instance. */
export interface ConversationHistoryState {
  secret: Buffer
  indexes: Map<string, Index>
  contents: LRUCache<string, Buffer>
  owner?: Resources | undefined
  generation: string
  unsubscribe?: (() => void) | undefined
  disposed: boolean
}

/** Create a fresh history reader state with bounded metadata and content caches. */
export const createConversationHistoryState = (): ConversationHistoryState => ({
  secret: randomBytes(32),
  indexes: new Map<string, Index>(),
  contents: new LRUCache<string, Buffer>({ max: 4, maxSize: 32 * 1024 * 1024, sizeCalculation: (bytes) => bytes.length, ttl: 60000, ttlAutopurge: true }),
  generation: '',
  disposed: false,
})
