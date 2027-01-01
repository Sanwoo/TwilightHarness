/**
 * Module: sessions/conversation-store-actions
 * Responsibility: guarded conversation store mutations and public API factory assembly.
 * Boundary: uses conversation store context queries/entities; commits remain in the session journal.
 */
import { canonicalJson, parseDto } from '@workspace/shared/common'
import { randomUUID } from 'node:crypto'
import type { ConversationState } from './conversation-schema.ts'
import { SavedChatDraftSchema } from './conversation-schema.ts'
import type { ConversationStore, ConversationWorktree } from './conversation-store-types.ts'
import { InputRecordSchema, IntentSchema } from './conversation-store-types.ts'
import {
  conversationDrafts,
  conversationIdentities,
  conversationInputs,
  conversationIntents,
  openConversationEntity,
  openEntity,
  runConversationChange,
  type ConversationStoreContext,
} from './conversation-store-core.ts'
import { validateConversation } from './conversation-validation.ts'

const findConversation = (ctx: ConversationStoreContext, taskId: string): ConversationState | undefined => {
  ctx.guard()
  const identity = conversationIdentities(ctx).find((row) => row.rootTaskId === taskId || row.taskIds.includes(taskId))
  return identity ? openConversationEntity(ctx, identity.id).read() : undefined
}

const commitConversationUpdate = (ctx: ConversationStoreContext, id: string, apply: (state: ConversationState) => ConversationState, beforeCommit?: () => void): Promise<ConversationState> => {
  const store = openConversationEntity(ctx, id)
  return store.commit(
    store.revision(),
    (): void => {
      ctx.guard()
      beforeCommit?.()
    },
    (saved) => {
      const next = apply(structuredClone(saved))
      if (next.id !== saved.id || next.projectId !== saved.projectId || next.ownerDeviceId !== saved.ownerDeviceId || next.rootTaskId !== saved.rootTaskId || next.firstTurnId !== saved.firstTurnId)
        throw new Error('Conversation owner changed')
      return { ...next, revision: saved.revision + 1 }
    },
  )
}

const conversationWorktree = (value: unknown): ConversationWorktree | undefined => {
  if (!value || typeof value !== 'object') return undefined
  const record = value as { path?: unknown; repositoryRoot?: unknown; branch?: unknown }
  return typeof record.path === 'string' && typeof record.repositoryRoot === 'string' && typeof record.branch === 'string'
    ? { path: record.path, repositoryRoot: record.repositoryRoot, branch: record.branch }
    : undefined
}

const readWorktreeBindings = (ctx: ConversationStoreContext): { id: string; worktree: ConversationWorktree }[] => {
  ctx.guard()
  return ctx.journal.entries('conversation:').flatMap((entry) => {
    const metadata = entry.metadata
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return []
    const record = metadata as { id?: unknown; worktree?: unknown }
    if (typeof record.id !== 'string') return []
    if (Object.hasOwn(record, 'worktree')) {
      const worktree = conversationWorktree(record.worktree)
      return worktree ? [{ id: record.id, worktree }] : []
    }
    // Legacy entries predate the lightweight metadata summary; read only the binding field and skip unreadable rows.
    try {
      const worktree = ctx.journal.read(entry, (value) => conversationWorktree(value && typeof value === 'object' && !Array.isArray(value) ? (value as { worktree?: unknown }).worktree : undefined))
      return worktree ? [{ id: record.id, worktree }] : []
    } catch {
      return []
    }
  })
}

const createConversationQueryApi = (
  ctx: ConversationStoreContext,
): Pick<ConversationStore, 'flush' | 'subscribe' | 'identities' | 'worktreeBindings' | 'chatDrafts' | 'chatInputs' | 'catalog' | 'find' | 'findById' | 'goalAt'> => ({
  flush: (id) => openConversationEntity(ctx, id).drain(),
  subscribe: (id, listener) =>
    ctx.journal.subscribe((_session, event): void => {
      if (event.key === `conversation:${id}`) listener()
    }),
  identities: () => conversationIdentities(ctx),
  worktreeBindings: () => readWorktreeBindings(ctx),
  chatDrafts: () => {
    ctx.guard()
    return conversationDrafts(ctx)
  },
  chatInputs: () => {
    ctx.guard()
    return conversationInputs(ctx)
  },
  catalog: () => {
    ctx.guard()
    return ctx.catalog.read()
  },
  find: (taskId) => findConversation(ctx, taskId),
  findById: (id) => {
    ctx.guard()
    return ctx.journal.entry(`conversation:${id}`) ? openConversationEntity(ctx, id).read() : undefined
  },
  goalAt: (id, boundary) => {
    ctx.guard()
    const entry = ctx.journal.entry(`conversation:${id}`)
    if (!entry) return undefined
    const record = ctx.journal.events(entry.session).findLast((event) => event.seq <= boundary && event.key === entry.key)
    return record ? ctx.journal.read(entry, validateConversation, record.revision).goal : undefined
  },
})

const createConversationChatApi = (ctx: ConversationStoreContext): Pick<ConversationStore, 'saveChatDraft' | 'saveChatInput'> => ({
  saveChatDraft: (draft, expectedRevision) =>
    runConversationChange(ctx, async () => {
      const store = openEntity(ctx, `${draft.projectId}:${draft.conversationId}`, `draft:${draft.projectId}:${draft.conversationId}`, { ...draft, revision: 0 }, (value) =>
        parseDto(SavedChatDraftSchema, value),
      )
      return store.commit(expectedRevision, ctx.guard, () => ({ ...draft, revision: expectedRevision + 1 }))
    }),
  saveChatInput: (input) =>
    runConversationChange(ctx, async () => {
      const old = (ctx.journal.entry(`input:${input.id}`)?.metadata as { input: typeof input } | undefined)?.input
      if (old) {
        if (old.projectId !== input.projectId || old.conversationId !== input.conversationId || old.blob.hash !== input.blob.hash) throw new Error('Submission identity changed')
        return old
      }
      const store = openEntity(
        ctx,
        input.conversationId === 'new' ? input.taskId : input.conversationId,
        `input:${input.id}`,
        { revision: 0, input },
        (value) => parseDto(InputRecordSchema, value),
        undefined,
        input.projectId,
      )
      await store.commit(0, ctx.guard, (value) => ({ ...value, revision: 1 }))
      return input
    }),
})

const createConversationCatalogApi = (ctx: ConversationStoreContext): Pick<ConversationStore, 'editCatalog' | 'create'> => ({
  editCatalog: (apply) => runConversationChange(ctx, async () => ctx.catalog.commit(ctx.catalog.revision(), ctx.guard, (saved) => ({ ...apply(saved), revision: saved.revision + 1 }))),
  create: (entry, ownerDeviceId, seed, workspace, goal) =>
    runConversationChange(ctx, async () => {
      const old = ctx.catalog.read().entries.find((row) => row.id === entry.id || (!!entry.source && row.source?.requestId === entry.source.requestId))
      if (old) {
        if (canonicalJson(old.source) !== canonicalJson(entry.source) || old.projectId !== entry.projectId) throw new Error('Fork request identity changed')
        return old
      }
      const store = openConversationEntity(
        ctx,
        entry.id,
        {
          id: entry.id,
          ...(goal ? { goal } : {}),
          projectId: entry.projectId,
          ownerDeviceId,
          rootTaskId: entry.rootTaskId,
          firstTurnId: randomUUID(),
          latestTaskId: entry.rootTaskId,
          revision: 0,
          held: true,
          turns: [],
          receipts: [],
          ...workspace,
        },
        seed,
      )
      if (!conversationIdentities(ctx).some((row) => row.id === entry.id)) await store.commit(0, ctx.guard, (saved) => ({ ...saved, revision: 1 }))
      await ctx.catalog.commit(ctx.catalog.revision(), ctx.guard, (saved) => ({ ...saved, revision: saved.revision + 1, entries: [...saved.entries, entry] }))
      return entry
    }),
})

const createConversationLifecycleApi = (ctx: ConversationStoreContext): Pick<ConversationStore, 'ensure' | 'update' | 'closeSessionHandles'> => ({
  closeSessionHandles: (id, projectId, taskIds, sessionIds) =>
    runConversationChange(ctx, async () => {
      const targets = new Set(sessionIds)
      const owned = (entry: { session: string }): boolean => {
        const folder = entry.session.split('/').at(-1)
        return folder !== undefined && targets.has(decodeURIComponent(folder))
      }
      const keys = new Set<string>([`conversation:${id}`, `draft:${projectId}:${id}`])
      for (const entry of ctx.journal.entries('input:')) {
        const saved = (entry.metadata as { input?: { conversationId?: string; taskId?: string } }).input
        if (owned(entry) && (saved?.conversationId === id || (saved?.taskId !== undefined && taskIds.includes(saved.taskId)))) keys.add(entry.key)
      }
      for (const entry of ctx.journal.entries('intent:')) {
        const command = (entry.metadata as { command?: { task_id?: string } }).command
        if (owned(entry) && command?.task_id !== undefined && taskIds.includes(command.task_id)) keys.add(entry.key)
      }
      for (const entry of ctx.journal.entries('job:')) {
        const history = entry.metadata as { job?: { source?: { conversationId?: string } } }
        if (owned(entry) && history.job?.source?.conversationId === id) keys.add(entry.key)
      }
      for (const key of keys) {
        const handle = ctx.handles.get(key)
        if (!handle) continue
        await handle.close()
        ctx.handles.delete(key)
      }
    }),
  ensure: (task) =>
    runConversationChange(ctx, async () => {
      const old = findConversation(ctx, task.taskId)
      if (old) return old
      const id = task.conversation?.id ?? task.taskId
      const store = openConversationEntity(ctx, id, {
        id,
        projectId: task.projectId,
        ownerDeviceId: task.owner_device_id!,
        rootTaskId: task.taskId,
        firstTurnId: randomUUID(),
        latestTaskId: task.taskId,
        revision: 0,
        held: false,
        turns: [],
        receipts: [],
      })
      return store.commit(0, ctx.guard, (saved) => ({ ...saved, revision: 1 }))
    }),
  update: (id, apply, beforeCommit) => runConversationChange(ctx, async () => commitConversationUpdate(ctx, id, apply, beforeCommit)),
})

const createConversationIntentApi = (ctx: ConversationStoreContext): Pick<ConversationStore, 'remember' | 'forget' | 'drafts' | 'outgoing'> => ({
  remember: (command) =>
    runConversationChange(ctx, async () => {
      const old = conversationIntents(ctx).find((row) => {
        if (row.status !== 'pending') return false
        if (row.command.command_id === command.command_id) {
          if (canonicalJson(row.command.action) !== canonicalJson(command.action) || row.command.task_id !== command.task_id) throw new Error('Command id reused')
          return true
        }
        if (row.command.action.kind === 'submit_turn' || command.action.kind === 'submit_turn') return false
        return row.command.task_id === command.task_id && canonicalJson(row.command.action) === canonicalJson(command.action)
      })
      if (old) return old.command
      const store = openEntity(ctx, findConversation(ctx, command.task_id)?.id ?? command.task_id, `intent:${command.command_id}`, { revision: 0, command, status: 'pending' }, (value) =>
        parseDto(IntentSchema, value),
      )
      await store.commit(store.revision(), ctx.guard, (saved) => ({ ...saved, revision: saved.revision + 1 }))
      return command
    }),
  forget: (id, rejected = false) =>
    runConversationChange(ctx, async () => {
      const entry = conversationIntents(ctx).find((row) => row.command.command_id === id)
      if (!entry) return
      const store = openEntity(ctx, findConversation(ctx, entry.command.task_id)?.id ?? entry.command.task_id, `intent:${id}`, entry, (value) => parseDto(IntentSchema, value))
      await store.commit(store.revision(), ctx.guard, (saved) => ({ ...saved, revision: saved.revision + 1, status: rejected ? 'rejected' : 'confirmed' }))
    }),
  drafts: () => {
    ctx.guard()
    return conversationIntents(ctx)
      .filter((row) => row.status === 'rejected')
      .map((row) => row.command)
  },
  outgoing: () => {
    ctx.guard()
    return conversationIntents(ctx)
      .filter((row) => row.status === 'pending')
      .map((row) => row.command)
  },
})

/** Assemble the public conversation store API from grouped guarded method factories. */
export const buildConversationStoreApi = (ctx: ConversationStoreContext): ConversationStore => ({
  ...createConversationQueryApi(ctx),
  ...createConversationChatApi(ctx),
  ...createConversationCatalogApi(ctx),
  ...createConversationLifecycleApi(ctx),
  ...createConversationIntentApi(ctx),
})
