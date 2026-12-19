import type { SubagentDirectoryRequest, WorkbenchSnapshot } from '@workspace/shared/resources'

/** Invalidate only for this parent's committed facts, current control conditions, and profile authority. */
export const subagentDirectoryKey = (input: SubagentDirectoryRequest, snapshot: WorkbenchSnapshot | null): string => {
  if (snapshot?.scopeId !== input.scopeId || snapshot.generation !== input.generation) return ''
  const session = snapshot.sessions.entries.find((entry): boolean => entry.id === input.conversationId)
  return JSON.stringify([
    input.scopeId,
    input.generation,
    input.projectId,
    input.conversationId,
    input.taskId,
    input.taskVersion,
    snapshot.projectAccess[input.projectId],
    snapshot.connected,
    session?.archived,
    session?.taskId,
  ])
}

/** Track the addressed parent's changes without making ordinary revisions discard readable child history. */
export const subagentDirectoryRevision = (input: SubagentDirectoryRequest, snapshot: WorkbenchSnapshot | null): string => {
  const local = snapshot?.localTasks.find((row): boolean => row.taskId === input.taskId)
  const remote = snapshot?.control?.tasks.find((row): boolean => row.task.task_id === input.taskId)
  return JSON.stringify([local?.version, local?.revision, remote])
}
