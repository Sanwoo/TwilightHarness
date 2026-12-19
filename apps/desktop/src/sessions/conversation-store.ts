/**
 * Module: sessions/conversation-store
 * Responsibility: open the durable conversation mailbox store over a session journal and expose its API.
 * Boundary: composes conversation validation, context handles and action factories without direct I/O.
 */
import type { DurableStore } from '../storage/durable-store.ts'
import type { ConversationState } from './conversation-schema.ts'
import { buildConversationStoreApi } from './conversation-store-actions.ts'
import { createConversationStoreContext } from './conversation-store-core.ts'
import type { ConversationStore } from './conversation-store-types.ts'
import type { SessionJournal } from './session-journal.ts'

export type { ConversationState, SavedChatInput } from './conversation-schema.ts'
export type { ConversationIdentity, ConversationStore } from './conversation-store-types.ts'

/** Persist each mailbox in its own session log; metadata and drafts never aggregate full histories. */
export const openConversationStore = async (journal: SessionJournal, guard: () => void): Promise<ConversationStore & Pick<DurableStore<ConversationState>, 'close' | 'drain' | 'recover'>> => {
  const ctx = createConversationStoreContext(journal, guard)
  const api = buildConversationStoreApi(ctx)
  return {
    ...api,
    close: async () => {
      await ctx.queue.drain()
      for (const store of ctx.handles.values()) await store.close()
    },
    drain: async () => {
      await ctx.queue.drain()
      for (const store of ctx.handles.values()) await store.drain()
    },
    recover: async () => {
      await ctx.queue.drain()
      for (const store of ctx.handles.values()) await store.recover()
    },
  }
}
