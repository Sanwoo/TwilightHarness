/** Child inspection, waiting, interruption, disposal and settlement publication for the subagent host. */
import type { SubagentResult, SubagentSettlement, TaskState } from '@workspace/shared/tasks'
import { StorageRecoveryError } from '../../kernel/errors/domain-error.ts'
import { SubagentError, type SubagentParent } from './managed-subagent-continuation.ts'
import { deliverSubagent } from './subagent-host-delivery.ts'
import { fail, finished, type SubagentHostContext } from './subagent-host-contract.ts'
import { readSubagentResult } from './subagent-settlements.ts'

/** List direct child members and their current activation status. */
export const inspectSubagents = (
  context: SubagentHostContext,
  parent: SubagentParent,
  childId?: string,
): { childId: string; attempt: number; phase: string; resident: boolean; mode: 'spawn' | 'fork'; title: string }[] => {
  const rows = context.members(parent)
  const children = childId ? [context.member(rows, childId)] : rows
  return children.map(({ task, child }) => ({
    childId: child.id,
    attempt: child.attempt,
    phase: child.phase,
    resident: context.actors.has(task, child.id),
    mode: child.work!.subagent!.mode,
    title: child.work!.goal,
  }))
}

/** Wait until requested direct children settle, are no longer resident, or the timeout expires. */
export const waitSubagents = async (context: SubagentHostContext, parent: SubagentParent, childIds: string[], signal?: AbortSignal, timeoutMs = 30000): Promise<SubagentResult[]> => {
  const until = Date.now() + timeoutMs
  const initial = context.members(parent)
  const targets = childIds.map((id) => ({ id, attempt: context.member(initial, id).child.attempt }))
  for (;;) {
    signal?.throwIfAborted()
    const rows = context.members(parent)
    const children = targets.map(({ id, attempt }) => {
      const value = context.member(rows, id)
      if (value.child.attempt !== attempt) fail('ACTIVATION_CHANGED', 'The awaited activation was replaced')
      return value
    })
    const settled = children.filter(
      ({ task, child }) => finished(child) && !context.actors.has(task, child.id) && (child.work!.activation!.delivery === 'caller' || !!child.work!.activation!.notification),
    )
    if (settled.length === children.length || Date.now() >= until) return settled.map(({ task, child }) => readSubagentResult(context.resources, task, child))
    await context.change(signal, Math.min(30000, until - Date.now()))
  }
}

/** Request interruption of one resident direct child activation. */
export const interruptSubagent = async (context: SubagentHostContext, parent: SubagentParent, childId: string): Promise<void> => {
  const { task } = context.member(context.members(parent), childId)
  await context.resources.updateTask(task.taskId, (saved) => context.actors.interrupt(saved, childId))
  context.actors.notify()
}

const collectDescendantIds = (task: TaskState, rootId: string): Set<string> => {
  const ids = new Set([rootId])
  for (const child of task.children.filter((row) => row.work?.parentId === rootId)) {
    ids.add(child.id)
    for (const nested of collectDescendantIds(task, child.id)) ids.add(nested)
  }
  return ids
}

/** Mark one child subtree disposed while preserving already finished phases. */
export const disposeSubagents = async (context: SubagentHostContext, parent: SubagentParent, childId: string): Promise<void> => {
  const { task } = context.member(context.members(parent), childId)
  const ids = collectDescendantIds(task, childId)
  await context.resources.updateTask(task.taskId, (saved) => ({
    ...saved,
    children: saved.children.map((child) => (ids.has(child.id) ? { ...child, phase: finished(child) ? child.phase : 'cancelled', work: { ...child.work!, disposed: true } } : child)),
  }))
  await context.actors.disposeChild(task, childId)
  context.actors.notify()
}

const pendingSettlement = (context: SubagentHostContext, task: TaskState) =>
  task.children.flatMap((child) => {
    const work = child.work
    if (!work?.subagent) return []
    return [
      ...work.attempts.flatMap((prior) => (prior.activation && !prior.activation.notification ? [{ child, activation: prior.activation, attempt: prior.attempt, phase: prior.phase }] : [])),
      ...(work.activation && !work.activation.notification && finished(child) && !context.actors.has(task, child.id)
        ? [{ child, activation: work.activation, attempt: child.attempt, phase: child.phase }]
        : []),
    ]
  })[0]

/** Publish at most one unacknowledged child settlement per call and mark its activation notified. */
export const settleSubagents = async (context: SubagentHostContext, task: TaskState): Promise<boolean> => {
  const pending = pendingSettlement(context, task)
  if (!pending) return false
  const { child, activation, attempt, phase } = pending
  let notification: 'delivered' | 'parent-unavailable' | 'failed' = 'delivered'
  if (activation.delivery === 'parent') {
    const settlement: SubagentSettlement = { taskId: task.taskId, taskVersion: task.version, childId: child.id, attempt, activationId: activation.id }
    try {
      await deliverSubagent(context, task, child, JSON.stringify({ event: 'subagent_settled', phase, settlement }), activation.id, settlement)
    } catch (error: unknown) {
      if (error instanceof StorageRecoveryError) throw error
      notification = error instanceof SubagentError && error.code === 'PARENT_UNAVAILABLE' ? 'parent-unavailable' : 'failed'
      console.warn(`Subagent ${child.id}/${activation.id} settlement notification ${notification}`, error)
    }
  }
  await context.resources.updateTask(task.taskId, (saved) => ({
    ...saved,
    children: saved.children.map((row) =>
      row.id === child.id && row.work
        ? {
            ...row,
            work: {
              ...row.work,
              ...(row.work.activation?.id === activation.id ? { activation: { ...row.work.activation, notification } } : {}),
              attempts: row.work.attempts.map((prior) => (prior.activation?.id === activation.id ? { ...prior, activation: { ...prior.activation, notification } } : prior)),
            },
          }
        : row,
    ),
  }))
  context.actors.notify()
  if (context.resources.plugins) {
    const cwd = child.work!.subagent?.cwd ?? context.resources.projectSnapshot(task.projectId)?.folder?.path ?? ''
    await context.resources.plugins
      .runHooks(
        'SubagentStop',
        {
          session_id: child.work!.agent?.sessionId ?? child.id,
          parent_session_id: child.work!.subagent?.parentSessionId ?? task.agent?.sessionId ?? '',
          cwd,
          child_id: child.id,
          attempt,
          phase,
        },
        { signal: AbortSignal.timeout(3000) },
      )
      .catch((): void => {})
  }
  return true
}
