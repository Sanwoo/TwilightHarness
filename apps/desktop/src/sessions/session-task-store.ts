import type { ChildSessionRef, ChildState, TaskState, BlobRef } from '@workspace/shared'
import { createSerialQueue, parseDto } from '@workspace/shared/common'
import { TaskStateSchema, ChildStateSchema } from '@workspace/shared/tasks'
import { ChildSessionRefSchema } from '@workspace/shared/sessions'
import { Type, type Static } from 'typebox'

import type { SessionJournal, JournalEntry } from './session-journal.ts'
import type { DurableStore, MutableState, ReadonlyState } from '../storage/durable-store.ts'
import { RevisionConflict } from '../storage/local-error.ts'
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

/** Hydrate a committed parent revision using only its published child revisions. */
const hydrateSessionTask = (journal: SessionJournal, value: Static<typeof PersistedTaskSchema>, validate: (value: unknown) => TaskState): TaskState => {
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

const actorWriters = new WeakMap<SessionJournal, { stores: Map<string, DurableStore<ReturnType<typeof validateActor>>>; owners: number }>()

/** Parent publication pins exact child revisions; orphan writes never become visible task state. */
export const openSessionTaskStore = (
  journal: SessionJournal,
  provided: {
    session: string
    key: string
    initial?: TaskState
    entry?: JournalEntry
    validate: (value: unknown, verified?: Map<string, BlobRef>) => TaskState
    metadata: (value: TaskState) => unknown
  },
): DurableStore<TaskState> => {
  const options = { ...provided }
  const registry = actorWriters.get(journal) ?? { stores: new Map<string, DurableStore<ReturnType<typeof validateActor>>>(), owners: 0 }
  actorWriters.set(journal, registry)
  const children = registry.stores
  let pendingMetadata: unknown
  const raw = journal.open({
    session: options.session,
    key: options.key,
    projectId: options.initial?.projectId,
    initial: options.initial ? { ...options.initial, children: [], actorOrder: { tools: [], reservations: [], runs: [] } } : undefined,
    validate: (value) => parseDto(PersistedTaskSchema, value),
    metadata: (value) => pendingMetadata ?? options.metadata({ ...value, children: [] }),
  })
  registry.owners++
  let closed = false
  const queue = createSerialQueue()
  let materialized = !!options.entry
  let verified = new Map<string, BlobRef>()
  let validatedRevision: number | undefined
  const childEntry = (id: string): JournalEntry | undefined => journal.entry(`actor:${id}`)
  const read = (): TaskState => {
    const value = raw.read()
    // An initializer is not durable; its children are materialized by the first commit.
    if (!materialized && options.initial) return structuredClone(options.initial)
    // Published revisions pin immutable actor/blob references; commits and actual blob reads still verify integrity.
    const checked = new Map(verified)
    const task = hydrateSessionTask(journal, value, (candidate) => (validatedRevision === value.revision ? parseDto(TaskStateSchema, candidate) : options.validate(candidate, checked)))
    verified = checked
    validatedRevision = value.revision
    return task
  }
  return {
    read,
    revision: raw.revision,
    select: (select) => structuredClone(select(read() as ReadonlyState<TaskState>)) as MutableState<ReturnType<typeof select>>,
    commit: (revision, guard, update) => {
      return queue.run(async (): Promise<TaskState> => {
        guard()
        const previous = read()
        if (previous.revision !== revision) throw new RevisionConflict()
        const checked = new Map(verified)
        const next = snapshotTaskModelRoutes(options.validate(update(previous), checked))
        const ids = new Set(next.children.map((child) => child.id))
        const tools = groupActors(next.tools, ids)
        const reservations = next.reservations && groupActors(next.reservations, ids)
        const runs = next.runs && groupActors(next.runs, ids)
        const refs: (ChildSessionRef | Pick<ChildState, 'id' | 'phase' | 'version' | 'attempt'>)[] = []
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
            tools: tools.get(child.id) ?? [],
            reservations: reservations ? (reservations.get(child.id) ?? []) : undefined,
            runs: runs ? (runs.get(child.id) ?? []) : undefined,
          }
          let store = children.get(child.id)
          if (!store) {
            const entry = childEntry(child.id)
            store = journal.open({
              session: entry?.session ?? child.id,
              key: `actor:${child.id}`,
              projectId: next.projectId,
              parentSession: child.work.parentId === next.taskId ? journal.header(options.session).id : child.work.parentId,
              delegationDepth: child.work.depth,
              initial: { ...data, revision: 0 },
              validate: validateActor,
              metadata: (actor) => ({ id: actor.actorId, revision: actor.revision, phase: actor.phase, attempt: actor.attempt }),
            })
            children.set(child.id, store)
          }
          const old = store.read()
          const candidate = { ...data, revision: old.revision }
          const saved = old.revision && JSON.stringify(old) === JSON.stringify(candidate) ? old : await store.commit(old.revision, guard, () => ({ ...candidate, revision: old.revision + 1 }))
          const entry = childEntry(child.id)!
          refs.push({ id: child.id, session: entry.session, revision: saved.revision, version: child.version, attempt: child.attempt })
        }
        pendingMetadata = options.metadata(next)
        try {
          await raw.commit(revision, guard, () => ({
            ...next,
            children: refs,
            actorOrder: {
              tools: next.tools.map((row) => row.id),
              reservations: next.reservations?.map((row) => row.requestId) ?? [],
              runs: next.runs?.map((row) => row.runId) ?? [],
            },
            tools: tools.get(undefined) ?? [],
            reservations: reservations ? (reservations.get(undefined) ?? []) : undefined,
            runs: runs ? (runs.get(undefined) ?? []) : undefined,
          }))
        } finally {
          pendingMetadata = undefined
        }
        verified = checked
        materialized = true
        validatedRevision = next.revision
        delete options.initial
        return read()
      })
    },
    drain: async () => {
      await queue.drain()
      await raw.drain()
      for (const child of children.values()) await child.drain()
    },
    recover: async () => {
      await queue.drain()
      validatedRevision = undefined
      verified.clear()
      for (const child of children.values()) await child.recover()
      await raw.recover()
    },
    close: async () => {
      if (closed) return
      closed = true
      await queue.drain()
      await raw.close()
      verified.clear()
      if (--registry.owners === 0) {
        for (const child of children.values()) await child.close()
        children.clear()
      }
    },
  }
}

const validateActor = (value: unknown) => parseDto(ActorCheckpointSchema, value)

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
