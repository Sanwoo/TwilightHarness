import type { SessionCatalog, SessionMetadata, TaskCommand, TaskState } from '@workspace/shared'
import { canonicalJson, createSerialQueue, parseDto } from '@workspace/shared/common'
import { SessionCatalogSchema } from '@workspace/shared/sessions'
import { TaskCommandSchema, validateTeamGraph } from '@workspace/shared/tasks'
import { randomUUID } from 'node:crypto'
import { Type } from 'typebox'
import type { DurableStore } from '../storage/durable-store.ts'
import type { SessionJournal, SessionSeed } from './session-journal.ts'

import { ConversationStateSchema, SavedChatDraftSchema, SavedChatInputSchema, type ConversationState, type SavedChatDraft, type SavedChatInput } from './conversation-schema.ts'
export type { ConversationState } from './conversation-schema.ts'

export type { SavedChatDraft, SavedChatInput } from './conversation-schema.ts'
export interface ConversationIdentity {
  id: string
  projectId: string
  rootTaskId: string
  latestTaskId: string
  taskIds: string[]
  pending: boolean
  lastFailed: boolean
  revision: number
}
const InputRecordSchema = Type.Object({ revision: Type.Integer(), input: SavedChatInputSchema }, { additionalProperties: false })
const IntentSchema = Type.Object({ revision: Type.Integer(), command: TaskCommandSchema, status: Type.Enum(['pending', 'rejected', 'confirmed']) }, { additionalProperties: false })
export interface ConversationStore {
  flush: (id: string) => Promise<void>
  subscribe: (id: string, listener: () => void) => () => void
  identities: () => ConversationIdentity[]
  chatDrafts: () => SavedChatDraft[]
  chatInputs: () => SavedChatInput[]
  saveChatDraft: (draft: SavedChatDraft, expectedRevision: number) => Promise<SavedChatDraft>
  saveChatInput: (input: SavedChatInput) => Promise<SavedChatInput>
  catalog: () => SessionCatalog
  editCatalog: (update: (catalog: SessionCatalog) => SessionCatalog) => Promise<SessionCatalog>
  goalAt: (id: string, boundary: number) => import('@workspace/shared').GoalState | undefined
  create: (
    entry: SessionMetadata,
    ownerDeviceId: string,
    seed: SessionSeed | undefined,
    workspace: Pick<ConversationState, 'cwd' | 'worktree'>,
    goal?: import('@workspace/shared').GoalState,
  ) => Promise<SessionMetadata>
  find: (taskId: string) => ConversationState | undefined
  findById: (id: string) => ConversationState | undefined
  ensure: (task: TaskState) => Promise<ConversationState>
  /** Recheck call-specific authority at the durable commit boundary, together with the store's scope guard. */
  update: (id: string, update: (state: ConversationState) => ConversationState, beforeCommit?: () => void) => Promise<ConversationState>
  remember: (command: TaskCommand) => Promise<TaskCommand>
  forget: (id: string, rejected?: boolean) => Promise<void>
  drafts: () => TaskCommand[]
  outgoing: () => TaskCommand[]
}

/** Validate mailbox identity and dedupe independently of any task's terminal checkpoint. */
export const validateConversation = (value: unknown): ConversationState => {
  const state = parseDto(ConversationStateSchema, value)
  if (state.team) {
    const team = state.team
    if (
      team.id !== state.id ||
      new Set(team.members.map((row) => row.id)).size !== team.members.length ||
      new Set(team.members.map((row) => row.name)).size !== team.members.length ||
      team.members.some((row) => row.id === team.id || row.name === 'lead' || row.revision < 1) ||
      new Set(team.tasks.map((row) => row.id)).size !== team.tasks.length ||
      team.tasks.some(
        (row) =>
          row.revision < 1 ||
          (row.status === 'pending' && !!row.ownerId) ||
          (['in_progress', 'completed'].includes(row.status) && !row.ownerId) ||
          (row.ownerId && row.ownerId !== team.id && !team.members.some((member) => member.id === row.ownerId)),
      )
    )
      throw new Error('Invalid Team ownership record')
    validateTeamGraph(team.tasks)
  }
  if (state.goal && ((state.goal.phase === 'blocked') !== !!state.goal.blockedReason || state.goal.roundsStarted > state.goal.maxGoalRounds)) throw new Error('Invalid Goal state')
  const taskIds = state.turns.flatMap((turn): string[] => (turn.taskId ? [turn.taskId] : []))
  const tasks = new Set(taskIds)
  if (tasks.size !== taskIds.length) throw new Error('Conversation identity conflict')
  if (new Set(state.turns.map((input) => input.requestId)).size !== state.turns.length) throw new Error('Duplicate Inbox request')
  for (const turn of state.turns) {
    if (turn.step && turn.step.taskId !== state.rootTaskId && !tasks.has(turn.step.taskId)) throw new Error('Invalid Inbox claim target')
    if (turn.status === 'consumed' && (!turn.included.length || turn.consumedAt === undefined)) throw new Error('Inbox consumption has no request')
    if (turn.status !== 'waiting' && turn.status !== 'withdrawn' && !turn.step && !turn.taskId) throw new Error('Inbox claim has no Turn')
  }
  if (state.latestTaskId !== state.rootTaskId && !tasks.has(state.latestTaskId)) throw new Error('Conversation head missing')
  if (new Set(state.turns.map((turn): string => turn.id)).size !== state.turns.length || new Set(state.receipts.map((receipt): string => receipt.command.command_id)).size !== state.receipts.length)
    throw new Error('Duplicate conversation operation')
  if (state.turns.filter((turn): boolean => !!turn.taskId && (turn.status === 'claimed' || turn.status === 'processing')).length > 1) throw new Error('Concurrent conversation execution')
  return state
}

/** Persist each mailbox in its own session log; metadata and drafts never aggregate full histories. */
export const openConversationStore = async (journal: SessionJournal, guard: () => void): Promise<ConversationStore & Pick<DurableStore<ConversationState>, 'close' | 'drain' | 'recover'>> => {
  const handles = new Map<string, Pick<DurableStore<ConversationState>, 'close' | 'drain' | 'recover'>>()
  const queue = createSerialQueue()
  const entity = <T extends { revision: number }>(
    session: string,
    key: string,
    initial: T,
    validate: (value: unknown) => T,
    metadata: (value: T) => unknown = (value) => value,
    projectId = 'projectId' in initial && typeof initial.projectId === 'string' ? initial.projectId : undefined,
    seed?: SessionSeed,
  ): DurableStore<T> => {
    const old = handles.get(key)
    if (old) return old as DurableStore<T>
    const entry = journal.entry(key)
    const store = journal.open({
      session: entry?.session ?? session,
      key,
      initial,
      validate,
      metadata,
      projectId,
      seed,
    })
    handles.set(key, store)
    return store
  }
  const change = <T>(action: () => Promise<T>): Promise<T> => {
    return queue.run(async (): Promise<T> => {
      guard()
      return action()
    })
  }
  const catalog = entity(
    'catalog',
    'catalog',
    { revision: 0, sort: 'recent', entries: [] } as SessionCatalog,
    (value) => parseDto(SessionCatalogSchema, value),
    (value) => ({ revision: value.revision }),
  )
  const conversation = (id: string, initial?: ConversationState, seed?: SessionSeed): DurableStore<ConversationState> =>
    entity(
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
      }),
      initial?.projectId,
      seed,
    )
  const identities = (): ConversationIdentity[] => journal.entries('conversation:').map((entry) => entry.metadata as ConversationIdentity)
  const update: ConversationStore['update'] = (id, apply, beforeCommit) =>
    change(async () => {
      const store = conversation(id)
      return store.commit(
        store.revision(),
        (): void => {
          guard()
          beforeCommit?.()
        },
        (saved) => {
          const next = apply(structuredClone(saved))
          if (
            next.id !== saved.id ||
            next.projectId !== saved.projectId ||
            next.ownerDeviceId !== saved.ownerDeviceId ||
            next.rootTaskId !== saved.rootTaskId ||
            next.firstTurnId !== saved.firstTurnId
          )
            throw new Error('Conversation owner changed')
          return { ...next, revision: saved.revision + 1 }
        },
      )
    })
  const drafts = (): SavedChatDraft[] => journal.entries('draft:').map((entry) => entry.metadata as SavedChatDraft)
  const inputs = (): SavedChatInput[] => journal.entries('input:').map((entry) => (entry.metadata as { input: SavedChatInput }).input)
  type Intent = { revision: number; command: TaskCommand; status: 'pending' | 'rejected' | 'confirmed' }
  const intents = (): Intent[] => journal.entries('intent:').map((entry) => entry.metadata as Intent)
  const api: ConversationStore = {
    flush: (id) => conversation(id).drain(),
    subscribe: (id, listener) =>
      journal.subscribe((_session, event): void => {
        if (event.key === `conversation:${id}`) listener()
      }),
    identities,
    chatDrafts: () => {
      guard()
      return drafts()
    },
    chatInputs: () => {
      guard()
      return inputs()
    },
    saveChatDraft: (draft, expectedRevision) =>
      change(async () => {
        const store = entity(`${draft.projectId}:${draft.conversationId}`, `draft:${draft.projectId}:${draft.conversationId}`, { ...draft, revision: 0 }, (value) =>
          parseDto(SavedChatDraftSchema, value),
        )
        return store.commit(expectedRevision, guard, () => ({ ...draft, revision: expectedRevision + 1 }))
      }),
    saveChatInput: (input) =>
      change(async () => {
        const old = (journal.entry(`input:${input.id}`)?.metadata as { input: SavedChatInput } | undefined)?.input
        if (old) {
          if (old.projectId !== input.projectId || old.conversationId !== input.conversationId || old.blob.hash !== input.blob.hash) throw new Error('Submission identity changed')
          return old
        }
        const store = entity(
          input.conversationId === 'new' ? input.taskId : input.conversationId,
          `input:${input.id}`,
          { revision: 0, input },
          (value) => parseDto(InputRecordSchema, value),
          undefined,
          input.projectId,
        )
        await store.commit(0, guard, (value) => ({ ...value, revision: 1 }))
        return input
      }),
    catalog: () => {
      guard()
      return catalog.read()
    },
    editCatalog: (apply) => change(async () => catalog.commit(catalog.revision(), guard, (saved) => ({ ...apply(saved), revision: saved.revision + 1 }))),
    goalAt: (id, boundary) => {
      guard()
      const entry = journal.entry(`conversation:${id}`)
      if (!entry) return undefined
      const record = journal.events(entry.session).findLast((event) => event.seq <= boundary && event.key === entry.key)
      return record ? journal.read(entry, validateConversation, record.revision).goal : undefined
    },
    create: (entry, ownerDeviceId, seed, workspace, goal) =>
      change(async () => {
        const old = catalog.read().entries.find((row) => row.id === entry.id || (!!entry.source && row.source?.requestId === entry.source.requestId))
        if (old) {
          if (canonicalJson(old.source) !== canonicalJson(entry.source) || old.projectId !== entry.projectId) throw new Error('Fork request identity changed')
          return old
        }
        const store = conversation(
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
        if (!identities().some((row) => row.id === entry.id)) await store.commit(0, guard, (saved) => ({ ...saved, revision: 1 }))
        await catalog.commit(catalog.revision(), guard, (saved) => ({ ...saved, revision: saved.revision + 1, entries: [...saved.entries, entry] }))
        return entry
      }),
    find: (taskId) => {
      guard()
      const identity = identities().find((row) => row.rootTaskId === taskId || row.taskIds.includes(taskId))
      return identity ? conversation(identity.id).read() : undefined
    },
    findById: (id) => {
      guard()
      return journal.entry(`conversation:${id}`) ? conversation(id).read() : undefined
    },
    ensure: (task) =>
      change(async () => {
        const old = api.find(task.taskId)
        if (old) return old
        const id = task.conversation?.id ?? task.taskId
        const store = conversation(id, {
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
        return store.commit(0, guard, (saved) => ({ ...saved, revision: 1 }))
      }),
    update,
    remember: (command) =>
      change(async () => {
        const old = intents().find((row) => {
          if (row.status !== 'pending') return false
          if (row.command.command_id === command.command_id) {
            if (canonicalJson(row.command.action) !== canonicalJson(command.action) || row.command.task_id !== command.task_id) throw new Error('Command id reused')
            return true
          }
          if (row.command.action.kind === 'submit_turn' || command.action.kind === 'submit_turn') return false
          return row.command.task_id === command.task_id && canonicalJson(row.command.action) === canonicalJson(command.action)
        })
        if (old) return old.command
        const store = entity(api.find(command.task_id)?.id ?? command.task_id, `intent:${command.command_id}`, { revision: 0, command, status: 'pending' } as Intent, (value) =>
          parseDto(IntentSchema, value),
        )
        await store.commit(store.revision(), guard, (saved) => ({ ...saved, revision: saved.revision + 1 }))
        return command
      }),
    forget: (id, rejected = false) =>
      change(async () => {
        const entry = intents().find((row) => row.command.command_id === id)
        if (!entry) return
        const store = entity(api.find(entry.command.task_id)?.id ?? entry.command.task_id, `intent:${id}`, entry, (value) => parseDto(IntentSchema, value))
        await store.commit(store.revision(), guard, (saved) => ({ ...saved, revision: saved.revision + 1, status: rejected ? 'rejected' : 'confirmed' }))
      }),
    drafts: () => {
      guard()
      return intents()
        .filter((row) => row.status === 'rejected')
        .map((row) => row.command)
    },
    outgoing: () => {
      guard()
      return intents()
        .filter((row) => row.status === 'pending')
        .map((row) => row.command)
    },
  }
  return {
    ...api,
    close: async () => {
      await queue.drain()
      for (const store of handles.values()) await store.close()
    },
    drain: async () => {
      await queue.drain()
      for (const store of handles.values()) await store.drain()
    },
    recover: async () => {
      await queue.drain()
      for (const store of handles.values()) await store.recover()
    },
  }
}
