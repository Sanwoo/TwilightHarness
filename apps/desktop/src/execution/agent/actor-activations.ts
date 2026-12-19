import { type LifecycleEvent, type TaskState, subagentAttemptFinished, projectTurnExecution } from '@workspace/shared/tasks'
import type { LocalScopeInput } from '@workspace/shared/shell'
import { createChangeNotifier } from '@workspace/shared/common'
import { randomUUID } from 'node:crypto'

interface Activation {
  id: string
  parentId: string
  attempt: number
  taskId: string
  version: number
  done: boolean
  closing?: boolean
  work?: Promise<void> | undefined
  abort?: AbortController | undefined
  cleanup?: (() => Promise<void>) | undefined
}

type ReserveActivation = (id: string, parentId: string, attempt: number, capacity: number) => boolean

/** Ephemeral capacity follows live actor ancestry; persisted history never consumes a slot. */
class ActorActivations {
  private readonly roots = new Map<string, { live: boolean; cleanup?: () => void }>()
  private readonly pools = new WeakMap<object, Map<string, Activation>>()
  private readonly changes = createChangeNotifier()

  attach = (task: TaskState, cleanup?: () => void): void => {
    this.pool(task)
    const root = this.roots.get(task.conversation?.id ?? task.taskId)!
    root.live = true
    if (cleanup) root.cleanup = cleanup
  }
  parentAvailable = (task: TaskState, parentId: string): boolean => {
    const identity = this.roots.get(task.conversation?.id ?? task.taskId)
    const parent = identity && this.pools.get(identity)?.get(parentId)
    return !!identity && (parentId === task.taskId ? identity.live : !!parent && !parent.closing)
  }
  detach = (): void => {
    this.roots.clear()
  }

  private pool = (task: TaskState): Map<string, Activation> => {
    const id = task.conversation?.id ?? task.taskId
    let identity = this.roots.get(id)
    if (!identity) {
      identity = { live: false }
      this.roots.set(id, identity)
    }
    let pool = this.pools.get(identity)
    if (!pool) {
      pool = new Map()
      this.pools.set(identity, pool)
    }
    return pool
  }

  /** Commit before publishing admission; only reservations created by this operation can roll back. */
  admit = async <State extends TaskState>(task: TaskState, commit: (reserve: ReserveActivation) => Promise<{ state: State; accepted: readonly string[] }>): Promise<State> => {
    const pool = this.pool(task)
    const reserved = new Set<string>()
    const reserve: ReserveActivation = (id, parentId, attempt, capacity) => {
      const resident = pool.get(id)
      if (resident) return !resident.closing && resident.attempt === attempt && resident.taskId === task.taskId && resident.version === task.version
      if (pool.size >= capacity) return false
      pool.set(id, { id, parentId, attempt, taskId: task.taskId, version: task.version, done: false })
      reserved.add(id)
      return true
    }
    let result: Awaited<ReturnType<typeof commit>>
    try {
      result = await commit(reserve)
    } catch (error: unknown) {
      reserved.forEach((id) => this.release(task, id))
      throw error
    }
    result.accepted.forEach((id) => {
      const entry = pool.get(id)
      if (entry) {
        entry.attempt = result.state.children.find((child) => child.id === id)!.attempt
        entry.done = false
      }
    })
    reserved.forEach((id) => {
      if (!result.accepted.includes(id)) this.release(task, id)
    })
    if (result.accepted.length) this.notify()
    return result.state
  }

  has = (task: TaskState, id: string): boolean => this.pool(task).has(id)
  isClosing = (task: TaskState, id: string): boolean => !!this.pool(task).get(id)?.closing
  count = (task: TaskState): number => this.pool(task).size
  owned = (task: TaskState, parentId: string): string[] => [...this.pool(task).values()].filter((entry) => entry.parentId === parentId).map((entry) => entry.id)
  awaitingChildren = (task: TaskState, parentId: string): boolean =>
    this.owned(task, parentId).length > 0 ||
    task.children.some(
      (child) =>
        child.work?.parentId === parentId &&
        [child.work.activation, ...child.work.attempts.map((prior) => prior.activation)].some((activation) => activation?.delivery === 'parent' && !activation.notification),
    )
  taskIds = (): Set<string> => new Set([...this.roots.values()].flatMap((root) => [...(this.pools.get(root)?.values() ?? [])].map((entry) => entry.taskId)))

  bind = (task: TaskState, id: string, abort: AbortController): void => {
    const entry = this.pool(task).get(id)
    if (!entry || entry.closing) throw new Error('Actor activation was not reserved or is closing')
    if (entry.abort) throw new Error('Actor already running')
    entry.abort = abort
  }

  track = (task: TaskState, id: string, work: Promise<void>): void => {
    const entry = this.pool(task).get(id)
    if (entry) entry.work = work
  }

  drain = async (task: TaskState, id: string): Promise<void> => {
    await this.pool(task).get(id)?.work
  }

  retainCleanup = (task: TaskState, id: string, cleanup: () => Promise<void>): void => {
    const entry = this.pool(task).get(id)
    if (entry) entry.cleanup = cleanup
  }

  park = (task: TaskState, id: string, cleanup?: () => Promise<void>): void => {
    const entry = this.pool(task).get(id)
    if (entry) {
      entry.abort = undefined
      entry.cleanup = cleanup
    }
  }

  /** Claim final cleanup inside the task commit, after pending input and child settlement are checked. */
  claimClose = (task: TaskState, id: string, attempt: number): boolean => {
    const entry = this.pool(task).get(id)
    if (!entry || entry.closing || entry.abort || entry.attempt !== attempt || entry.taskId !== task.taskId || entry.version !== task.version) return false
    entry.closing = true
    return true
  }

  finishClose = async (task: TaskState, id: string, attempt: number): Promise<void> => {
    const entry = this.pool(task).get(id)
    if (!entry?.closing || entry.attempt !== attempt) return
    const work = (async (): Promise<void> => {
      await entry.cleanup?.()
      entry.cleanup = undefined
      this.release(task, id)
    })()
    entry.work = work
    await work
  }

  /** Retain a settled parent's slot until its owned descendants have drained. */
  release = (task: TaskState, id: string): void => {
    const pool = this.pool(task)
    const entry = pool.get(id)
    if (!entry) return
    entry.done = true
    entry.abort = undefined
    if ([...pool.values()].some((child) => child.parentId === id)) return
    pool.delete(id)
    const parent = pool.get(entry.parentId)
    if (parent?.done) this.release(task, parent.id)
    this.notify()
  }

  cancel = (task: TaskState, id: string): void => {
    this.pool(task).get(id)?.abort?.abort({ kind: 'user' })
    this.notify()
  }

  /** An interrupted Turn does not end a managed activation that still owns descendants. */
  interrupt = (task: TaskState, id: string): TaskState => {
    const running = !!this.pool(task).get(id)?.abort
    this.cancel(task, id)
    return {
      ...task,
      children: task.children.map((child) => {
        if (child.id !== id || !child.work?.subagent || child.work.disposed || subagentAttemptFinished(child.phase)) return child
        const waiting = this.awaitingChildren(task, id)
        const execution = child.work.agent.execution
        const event: LifecycleEvent | undefined =
          execution && !execution.outcome
            ? {
                namespace: 'harness.lifecycle',
                id: randomUUID(),
                sessionId: execution.sessionId,
                turnId: execution.turnId,
                ...(running ? { type: 'turn/status', status: 'stopping' } : { type: 'turn/end', outcome: 'aborted' }),
              }
            : undefined
        return {
          ...child,
          phase: waiting ? 'running' : 'cancelled',
          work: {
            ...child.work,
            agent: { ...child.work.agent, ...(waiting ? { status: 'waiting_children' as const } : {}), ...(event ? { lifecycle: event, execution: projectTurnExecution(execution, event) } : {}) },
          },
        }
      }),
    }
  }

  /** Interrupt is target-only; explicit disposal drains the selected live subtree. */
  disposeChild = async (task: TaskState, id: string): Promise<void> => {
    const pool = this.pool(task)
    const ids = new Set([id])
    const collect = (parentId: string): void => {
      for (const entry of pool.values())
        if (entry.parentId === parentId) {
          ids.add(entry.id)
          collect(entry.id)
        }
    }
    collect(id)
    const entries = [...pool.values()].filter((entry) => ids.has(entry.id))
    for (const entry of entries) {
      entry.closing = true
      entry.abort?.abort({ kind: 'disposed' })
    }
    await Promise.all(entries.map((entry) => entry.work))
    await Promise.all(entries.map((entry) => entry.cleanup?.()))
    for (const entry of entries) {
      entry.cleanup = undefined
      this.release(task, entry.id)
    }
  }

  /** Only the lifecycle owner tears down retained resources, after running actors drain. */
  dispose = async (task?: TaskState): Promise<void> => {
    const entries = [...this.roots.values()].flatMap((root) => [...(this.pools.get(root)?.values() ?? [])]).filter((entry) => !task || entry.taskId === task.taskId)
    for (const entry of entries) {
      entry.closing = true
      entry.abort?.abort({ kind: 'disposed' })
    }
    await Promise.all(entries.map((entry) => entry.work))
    await Promise.all(entries.flatMap((entry) => (entry.cleanup ? [entry.cleanup()] : [])))
    for (const entry of entries) {
      entry.cleanup = undefined
      if (task) this.release(task, entry.id)
    }
    if (!task) for (const root of this.roots.values()) root.cleanup?.()
  }

  notify = this.changes.notify
  subscribe = this.changes.subscribe
}

const scopes = new WeakMap<LocalScopeInput, ActorActivations>()
export const actorActivations = (scope: LocalScopeInput): ActorActivations => {
  const old = scopes.get(scope)
  if (old) return old
  const actors = new ActorActivations()
  scopes.set(scope, actors)
  return actors
}
