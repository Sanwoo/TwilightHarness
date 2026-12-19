/** Per-scope membership lookup, address ownership and activation-change waits for the subagent host. */
import type { BlobRef } from '@workspace/shared/common'
import type { ChildState, TaskState } from '@workspace/shared/tasks'
import { defaultExecutionSettings } from '@workspace/shared/tasks'
import { actorActivations } from './actor-activations.ts'
import { fail, type ManagedChild, type SubagentHostContext, type SubagentHostResources } from './subagent-host-contract.ts'
import type { SubagentParent, SubagentReceipt } from './managed-subagent-continuation.ts'

/** Build the helpers bound to one Host resource scope; activation subscriptions stay owner-scoped. */
export const createSubagentHostContext = (resources: SubagentHostResources): SubagentHostContext => {
  const actors = actorActivations(resources.scope)
  const settings = (): ReturnType<typeof defaultExecutionSettings> => resources.executionSettings().settings
  const blob = (task: TaskState, text: string): BlobRef => resources.writeArtifact({ ...resources.scope, projectId: task.projectId }, Buffer.from(text))
  const owner = (parent: SubagentParent): TaskState => {
    const task = resources.readTask(parent.taskId)
    const child = task.children.find((child) => child.id === parent.id)
    const agent = parent.id === task.taskId ? task.agent : child?.work?.agent
    if (child?.work?.disposed || (resources.taskControl && !resources.taskControl.confirmed()) || agent?.sessionId !== parent.sessionId || !actors.parentAvailable(task, parent.id))
      fail('PARENT_UNAVAILABLE', 'The exact parent is no longer resident')
    return task
  }
  /** Root Turns share one Session catalog; child records stay in their original task journal. */
  const members = (parent: SubagentParent): ManagedChild[] => {
    const task = owner(parent)
    const session = parent.id === task.taskId ? resources.conversations.find(task.taskId) : undefined
    const ids = session ? [...new Set([task.taskId, session.rootTaskId, ...session.turns.flatMap((turn) => (turn.taskId ? [turn.taskId] : []))])] : [task.taskId]
    return ids.flatMap((id): ManagedChild[] => {
      const saved = id === task.taskId ? task : resources.findTask(id)
      if (!saved || saved.projectId !== task.projectId || saved.owner_device_id !== task.owner_device_id || (session && saved.conversation?.id !== parent.sessionId)) return []
      const address = parent.id === task.taskId ? { ...parent, taskId: saved.taskId, id: saved.taskId } : parent
      return saved.children
        .filter((child) => child.version === saved.version && child.work?.subagent?.parentSessionId === parent.sessionId && child.work.parentId === address.id)
        .map((child) => ({ task: saved, parent: address, child }))
    })
  }
  const member = (rows: ManagedChild[], childId: string): ManagedChild =>
    rows.find((row) => row.child.id === childId) ?? fail('CHILD_UNAVAILABLE', 'Child is not a direct member of this parent Session')
  const receipt = (child: ChildState): SubagentReceipt => ({ childId: child.id, attempt: child.attempt, activationId: child.work!.activation!.id })
  const change = (signal?: AbortSignal, timeoutMs = 30000): Promise<void> =>
    new Promise((resolve, reject) => {
      const cleanup = (): void => {
        clearTimeout(timer)
        unsubscribe()
        signal?.removeEventListener('abort', abort)
      }
      const finish = (): void => {
        cleanup()
        resolve()
      }
      const abort = (): void => {
        cleanup()
        reject(signal?.reason ?? new Error('Aborted'))
      }
      const unsubscribe = actors.subscribe(finish)
      const timer = setTimeout(finish, timeoutMs)
      signal?.addEventListener('abort', abort, { once: true })
      if (signal?.aborted) abort()
    })
  return { resources, actors, settings, blob, owner, members, member, receipt, change }
}
