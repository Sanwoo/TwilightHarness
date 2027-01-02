/**
 * Module: sessions/conversation-store-core
 * Responsibility: conversation store context, journal entity handles and mailbox record projections.
 * Boundary: owns journal handles and serial change queue; entity-specific commits stay in actions.
 */
import { type SessionCatalog, SessionCatalogSchema } from '@workspace/shared/sessions'
import { createSerialQueue, parseDto } from '@workspace/shared/common'
import type { DurableStore } from '../storage/durable-store.ts'
import type { SessionJournal, SessionSeed } from './session-journal.ts'
import type { ConversationState, SavedChatDraft, SavedChatInput } from './conversation-schema.ts'
import type { ConversationIdentity, ConversationWorktree, Intent } from './conversation-store-types.ts'
import { validateConversation } from './conversation-validation.ts'

type StoreHandle = Pick<DurableStore<ConversationState>, 'close' | 'drain' | 'recover'>

/** Shared journal handles and guarded serial queue for one conversation store instance. */
export interface ConversationStoreBase {
  journal: SessionJournal
  guard: () => void
  handles: Map<string, StoreHandle>
  queue: ReturnType<typeof createSerialQueue>
}
/** Conversation store context including the shared session catalog entity. */
export interface ConversationStoreContext extends ConversationStoreBase {
  catalog: DurableStore<SessionCatalog>
}

/** Open or reuse one journal-owned entity handle keyed by its durable entity key. */
export const openEntity = <T extends { revision: number }>(
  base: ConversationStoreBase,
  session: string,
  key: string,
  initial: T,
  validate: (value: unknown) => T,
  metadata: (value: T) => unknown = (value) => value,
  projectId = 'projectId' in initial && typeof initial.projectId === 'string' ? initial.projectId : undefined,
  seed?: SessionSeed,
): DurableStore<T> => {
  const old = base.handles.get(key)
  if (old) return old as DurableStore<T>
  const entry = base.journal.entry(key)
  const store = base.journal.open({
    session: entry?.session ?? session,
    key,
    initial,
    validate,
    metadata,
    projectId,
    seed,
  })
  base.handles.set(key, store)
  return store
}

/** Build a store context and open the shared session catalog entity. */
export const createConversationStoreContext = (journal: SessionJournal, guard: () => void): ConversationStoreContext => {
  const base: ConversationStoreBase = { journal, guard, handles: new Map(), queue: createSerialQueue() }
  const catalog = openEntity<SessionCatalog>(
    base,
    'catalog',
    'catalog',
    { revision: 0, sort: 'recent', projectSorts: {}, entries: [] } satisfies SessionCatalog,
    (value) => parseDto(SessionCatalogSchema, value),
    (value) => ({ revision: value.revision }),
  )
  return { ...base, catalog }
}

/** Run a store mutation under the serial queue while rechecking the scope guard. */
export const runConversationChange = <T>(ctx: ConversationStoreBase, action: () => Promise<T>): Promise<T> => {
  return ctx.queue.run(async (): Promise<T> => {
    ctx.guard()
    return action()
  })
}

/** Open or reuse the durable conversation entity for one conversation id. */
export const openConversationEntity = (ctx: ConversationStoreBase, id: string, initial?: ConversationState, seed?: SessionSeed): DurableStore<ConversationState> =>
  openEntity(
    ctx,
    id,
    `conversation:${id}`,
    initial ?? { id, projectId: '', ownerDeviceId: '', rootTaskId: '', firstTurnId: '', latestTaskId: '', revision: 0, held: false, turns: [], receipts: [] },
    validateConversation,
    (value) => ({
      id: value.id,
      projectId: value.projectId,
      rootTaskId: value.rootTaskId,
      latestTaskId: value.latestTaskId,
      taskIds: value.turns.flatMap((turn) => (turn.taskId ? [turn.taskId] : [])),
      revision: value.revision,
      pending: value.turns.some((turn) => ['waiting', 'claimed', 'processing'].includes(turn.status)),
      lastFailed: value.turns.at(-1)?.status === 'failed',
      worktree: value.worktree ? { path: value.worktree.path, repositoryRoot: value.worktree.repositoryRoot, branch: value.worktree.branch } : null,
    }),
    initial?.projectId,
    seed,
  )

/** Project conversation identities from committed journal entry metadata without exposing internal worktree summaries. */
export const conversationIdentities = (ctx: ConversationStoreBase): ConversationIdentity[] =>
  ctx.journal.entries('conversation:').flatMap((entry) => {
    if (!entry.metadata || typeof entry.metadata !== 'object' || Array.isArray(entry.metadata)) return []
    const { worktree: _worktree, ...identity } = entry.metadata as ConversationIdentity & { worktree?: ConversationWorktree | null }
    return [identity]
  })
/** Project saved chat drafts from committed journal entry metadata. */
export const conversationDrafts = (ctx: ConversationStoreBase): SavedChatDraft[] => ctx.journal.entries('draft:').map((entry) => entry.metadata as SavedChatDraft)
/** Project saved chat inputs from committed journal entry metadata. */
export const conversationInputs = (ctx: ConversationStoreBase): SavedChatInput[] => ctx.journal.entries('input:').map((entry) => (entry.metadata as { input: SavedChatInput }).input)
/** Project persisted intent records from committed journal entry metadata. */
export const conversationIntents = (ctx: ConversationStoreBase): Intent[] => ctx.journal.entries('intent:').map((entry) => entry.metadata as Intent)
