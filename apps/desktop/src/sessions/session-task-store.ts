import { type ChildSessionRef, ChildSessionRefSchema } from '@workspace/shared/sessions'
import { type ChildState, type TaskState, TaskStateSchema, ChildStateSchema, parseTaskState } from '@workspace/shared/tasks'
import { type BlobRef, createSerialQueue, parseDto } from '@workspace/shared/common'
import { Type, type Static } from 'typebox'

import type { SessionJournal, JournalEntry } from './session-journal.ts'
import type { DurableStore, MutableState, ReadonlyState } from '../storage/durable-store.ts'
import { RevisionConflict } from '../kernel/errors/domain-error.ts'
import { snapshotTaskModelRoutes } from '../execution/models/model-route-snapshot.ts'

export const PersistedTaskSchema = Type.Object(
  {
    ...TaskStateSchema.properties,
    children: Type.Array(Type.Union([ChildSessionRefSchema, Type.Pick(ChildStateSchema, ['id', 'phase', 'version', 'attempt'])])),
    actorOrder: Type.Object({ tools: Type.Array(Type.String()), reservations: Type.Array(Type.String()), runs: Type.Array(Type.String()) }),
  },
  { additionalProperties: false },
)
export const ActorCheckpointSchema = Type.Object(
  {
    projectId: Type.String(),
    revision: Type.Integer({ minimum: 0 }),
    actorId: Type.String(),
    phase: ChildStateSchema.properties.phase,
    version: ChildStateSchema.properties.version,
    attempt: ChildStateSchema.properties.attempt,
    work: Type.Omit(ChildStateSchema.properties.work, ['agent', 'messages']),
    agent: TaskStateSchema.properties.agent,
    messages: TaskStateSchema.properties.messages,
    tools: TaskStateSchema.properties.tools,
    reservations: TaskStateSchema.properties.reservations,
    runs: TaskStateSchema.properties.runs,
  },
  { additionalProperties: false },
)

type PersistedTask = Static<typeof PersistedTaskSchema>
type ActorCheckpoint = Static<typeof ActorCheckpointSchema>
type ActorStore = DurableStore<ActorCheckpoint>
type TaskChildRef = ChildSessionRef | Pick<ChildState, 'id' | 'phase' | 'version' | 'attempt'>
interface SessionTaskStoreOptions {
  session: string
  key: string
  initial?: TaskState
  entry?: JournalEntry
  validate: (value: unknown, verified?: Map<string, BlobRef>) => TaskState
  metadata: (value: TaskState) => unknown
}
interface SessionTaskStoreContext {
  journal: SessionJournal
  options: SessionTaskStoreOptions
  raw: DurableStore<PersistedTask>
  children: Map<string, ActorStore>
  registry: { stores: Map<string, ActorStore>; owners: number }
  queue: ReturnType<typeof createSerialQueue>
  state: { pendingMetadata: unknown; materialized: boolean; verified: Map<string, BlobRef>; validatedRevision: number | undefined; closed: boolean }
}

const validateActor = (value: unknown): ActorCheckpoint => parseDto(ActorCheckpointSchema, value)

/** Hydrate a committed parent revision using only its published child revisions. */
const hydrateSessionTask = (journal: SessionJournal, value: PersistedTask, validate: (value: unknown) => TaskState): TaskState => {
  const { actorOrder, ...base } = value
  const actors = value.children
    .filter((ref): ref is ChildSessionRef => 'session' in ref)
    .map((ref) => {
      const entry = journal.entry(`actor:${ref.id}`)
      if (!entry || entry.session !== ref.session) throw new Error('Child session unavailable')
      return journal.read(entry, validateActor, ref.revision)
    })
  const actorById = new Map(actors.map((actor) => [actor.actorId, actor]))
  return validate({
    ...base,
    children: value.children.map((ref): ChildState => {
      if (!('session' in ref)) return ref
      const actor = actorById.get(ref.id)!
      return { id: actor.actorId, phase: actor.phase, version: actor.version, attempt: actor.attempt, work: { ...actor.work, agent: actor.agent!, messages: actor.messages } }
    }),
    tools: ordered([...value.tools, ...actors.flatMap((actor) => actor.tools)], actorOrder.tools, (row) => row.id),
    reservations: value.reservations ? ordered([...value.reservations, ...actors.flatMap((actor) => actor.reservations ?? [])], actorOrder.reservations, (row) => row.requestId) : undefined,
    runs: value.runs ? ordered([...value.runs, ...actors.flatMap((actor) => actor.runs ?? [])], actorOrder.runs, (row) => row.runId) : undefined,
  })
}

const actorWriters = new WeakMap<SessionJournal, { stores: Map<string, ActorStore>; owners: number }>()

const readSessionTask = (ctx: SessionTaskStoreContext): TaskState => {
  const value = ctx.raw.read()
  // An initializer is not durable; its children are materialized by the first commit.
  if (!ctx.state.materialized && ctx.options.initial) return structuredClone(ctx.options.initial)
  // Published revisions pin immutable actor/blob references; commits and actual blob reads still verify integrity.
  const validating = ctx.state.validatedRevision !== value.revision
  const checked = validating ? new Map(ctx.state.verified) : ctx.state.verified
  const task = hydrateSessionTask(ctx.journal, value, (candidate) => (validating ? ctx.options.validate(candidate, checked) : parseTaskState(candidate)))
  if (validating) ctx.state.verified = checked
  ctx.state.validatedRevision = value.revision
  return task
}

/** Validate the queued update and group actor-owned tools, reservations and runs. */
const prepareTaskCommit = (ctx: SessionTaskStoreContext, revision: number, guard: () => void, update: (state: TaskState) => TaskState) => {
  guard()
  const previous = readSessionTask(ctx)
  if (previous.revision !== revision) throw new RevisionConflict()
  const checked = new Map(ctx.state.verified)
  const next = snapshotTaskModelRoutes(ctx.options.validate(update(previous), checked))
  const ids = new Set(next.children.map((child) => child.id))
  return {
    next,
    checked,
    ids,
    tools: groupActors(next.tools, ids),
    reservations: next.reservations && groupActors(next.reservations, ids),
    runs: next.runs && groupActors(next.runs, ids),
  }
}
type TaskCommitPreparation = ReturnType<typeof prepareTaskCommit>

const childEntry = (journal: SessionJournal, id: string): JournalEntry | undefined => journal.entry(`actor:${id}`)

/** Commit each materialized child checkpoint before the parent publication pins its revision. */
const commitTaskChildren = async (ctx: SessionTaskStoreContext, next: TaskState, prepared: TaskCommitPreparation, guard: () => void): Promise<TaskChildRef[]> => {
  const refs: TaskChildRef[] = []
  for (const child of next.children) {
    if (!child.work) {
      refs.push(child)
      continue
    }
    const { agent, messages, ...work } = child.work
    const data = {
      projectId: next.projectId,
      actorId: child.id,
      phase: child.phase,
      version: child.version,
      attempt: child.attempt,
      work,
      agent,
      messages,
      tools: prepared.tools.get(child.id) ?? [],
      ...(prepared.reservations ? { reservations: prepared.reservations.get(child.id) ?? [] } : {}),
      ...(prepared.runs ? { runs: prepared.runs.get(child.id) ?? [] } : {}),
    }
    let store = ctx.children.get(child.id)
    if (!store) {
      const entry = childEntry(ctx.journal, child.id)
      store = ctx.journal.open({
        session: entry?.session ?? child.id,
        key: `actor:${child.id}`,
        projectId: next.projectId,
        parentSession: child.work.parentId === next.taskId ? ctx.journal.header(ctx.options.session).id : child.work.parentId,
        delegationDepth: child.work.depth,
        initial: { ...data, revision: 0 },
        validate: validateActor,
        metadata: (actor) => ({ id: actor.actorId, revision: actor.revision, phase: actor.phase, attempt: actor.attempt }),
      })
      ctx.children.set(child.id, store)
    }
    const old = store.read()
    const candidate = { ...data, revision: old.revision }
    const saved = old.revision && JSON.stringify(old) === JSON.stringify(candidate) ? old : await store.commit(old.revision, guard, () => ({ ...candidate, revision: old.revision + 1 }))
    const entry = childEntry(ctx.journal, child.id)!
    refs.push({ id: child.id, session: entry.session, revision: saved.revision, version: child.version, attempt: child.attempt })
  }
  return refs
}

/** Publish the parent revision and refresh validated read state only after the journal commit succeeds. */
const publishTaskCommit = async (ctx: SessionTaskStoreContext, prepared: TaskCommitPreparation, revision: number, guard: () => void, refs: TaskChildRef[]): Promise<TaskState> => {
  const { next, checked, tools, reservations, runs } = prepared
  ctx.state.pendingMetadata = ctx.options.metadata(next)
  try {
    await ctx.raw.commit(revision, guard, () => ({
      ...next,
      children: refs,
      actorOrder: {
        tools: next.tools.map((row) => row.id),
        reservations: next.reservations?.map((row) => row.requestId) ?? [],
        runs: next.runs?.map((row) => row.runId) ?? [],
      },
      tools: tools.get(undefined) ?? [],
      ...(reservations ? { reservations: reservations.get(undefined) ?? [] } : {}),
      ...(runs ? { runs: runs.get(undefined) ?? [] } : {}),
    }))
  } finally {
    ctx.state.pendingMetadata = undefined
  }
  ctx.state.verified = checked
  ctx.state.materialized = true
  ctx.state.validatedRevision = next.revision
  delete ctx.options.initial
  return readSessionTask(ctx)
}

const commitSessionTask = async (ctx: SessionTaskStoreContext, revision: number, guard: () => void, update: (state: TaskState) => TaskState): Promise<TaskState> => {
  const prepared = prepareTaskCommit(ctx, revision, guard, update)
  const refs = await commitTaskChildren(ctx, prepared.next, prepared, guard)
  return publishTaskCommit(ctx, prepared, revision, guard, refs)
}

const drainTaskStore = async (ctx: SessionTaskStoreContext): Promise<void> => {
  await ctx.queue.drain()
  await ctx.raw.drain()
  for (const child of ctx.children.values()) await child.drain()
}

const recoverTaskStore = async (ctx: SessionTaskStoreContext): Promise<void> => {
  await ctx.queue.drain()
  ctx.state.validatedRevision = undefined
  ctx.state.verified.clear()
  for (const child of ctx.children.values()) await child.recover()
  await ctx.raw.recover()
}

const closeTaskStore = async (ctx: SessionTaskStoreContext): Promise<void> => {
  if (ctx.state.closed) return
  await ctx.queue.drain()
  await ctx.raw.close()
  ctx.state.closed = true
  ctx.state.verified.clear()
  if (--ctx.registry.owners === 0) {
    for (const child of ctx.children.values()) await child.close()
    ctx.children.clear()
  }
}

/** Close every actor store bound to deleted tasks before their journal files disappear. */
export const closeSessionTaskActors = async (journal: SessionJournal, actorIds: readonly string[]): Promise<void> => {
  const registry = actorWriters.get(journal)
  if (!registry) return
  for (const id of actorIds) {
    const store = registry.stores.get(id)
    if (!store) continue
    await store.close()
    registry.stores.delete(id)
  }
}

/** Parent publication pins exact child revisions; orphan writes never become visible task state. */
export const openSessionTaskStore = (journal: SessionJournal, provided: SessionTaskStoreOptions): DurableStore<TaskState> => {
  const options = { ...provided }
  const registry = actorWriters.get(journal) ?? { stores: new Map<string, ActorStore>(), owners: 0 }
  actorWriters.set(journal, registry)
  const state: SessionTaskStoreContext['state'] = {
    pendingMetadata: undefined,
    materialized: !!options.entry,
    verified: new Map<string, BlobRef>(),
    validatedRevision: undefined,
    closed: false,
  }
  const raw = journal.open({
    session: options.session,
    key: options.key,
    projectId: options.initial?.projectId,
    initial: options.initial ? { ...options.initial, children: [], actorOrder: { tools: [], reservations: [], runs: [] } } : undefined,
    validate: (value) => parseDto(PersistedTaskSchema, value),
    metadata: (value) => state.pendingMetadata ?? options.metadata({ ...value, children: [] }),
  })
  registry.owners++
  const ctx: SessionTaskStoreContext = { journal, options, raw, children: registry.stores, registry, queue: createSerialQueue(), state }
  return {
    read: () => readSessionTask(ctx),
    revision: raw.revision,
    select: (select) => structuredClone(select(readSessionTask(ctx) as ReadonlyState<TaskState>)) as MutableState<ReturnType<typeof select>>,
    commit: (revision, guard, update) => ctx.queue.run(() => commitSessionTask(ctx, revision, guard, update)),
    drain: () => drainTaskStore(ctx),
    recover: () => recoverTaskStore(ctx),
    close: () => closeTaskStore(ctx),
  }
}

const ordered = <T>(rows: T[], keys: string[], identity: (row: T) => string): T[] => {
  const records = new Map(rows.map((row) => [identity(row), row]))
  return keys.map((key) => {
    const row = records.get(key)
    if (!row) throw new Error('Session fact unavailable')
    return row
  })
}

const groupActors = <T extends { actorId?: string }>(rows: T[], children: Set<string>): Map<string | undefined, T[]> => {
  const groups = new Map<string | undefined, T[]>()
  rows.forEach((row) => {
    const key = row.actorId && children.has(row.actorId) ? row.actorId : undefined
    const group = groups.get(key)
    if (group) group.push(row)
    else groups.set(key, [row])
  })
  return groups
}
