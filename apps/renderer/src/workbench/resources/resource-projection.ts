import { type LocalProject, projectFileAccessFields } from '@workspace/shared/shell'
import type { WorkbenchSnapshot } from '@workspace/shared/resources'

/** Identify changes to one project's readable files and grants, excluding unrelated project settings. */
export const projectResourceKey = (project: LocalProject | undefined): string => JSON.stringify(projectFileAccessFields(project))

/** Index one snapshot while preserving the original local-task ordering and first control match. */
export const resourceCatalogRevisions = (snapshot: WorkbenchSnapshot): Record<string, string> => {
  const controls = new Map<string, NonNullable<WorkbenchSnapshot['control']>['tasks'][number]>()
  snapshot.control?.tasks.forEach((row): void => {
    if (!controls.has(row.task.task_id)) controls.set(row.task.task_id, row)
  })
  const locals = new Map<string, { task: WorkbenchSnapshot['localTasks'][number]; index: number }[]>()
  snapshot.localTasks.forEach((task, index): void => {
    const rows = locals.get(task.taskId) ?? []
    rows.push({ task, index })
    locals.set(task.taskId, rows)
  })
  return Object.fromEntries(
    snapshot.localTasks.map((task) => {
      const conversation = controls.get(task.taskId)?.task.conversation
      const ids = new Set([task.taskId, ...(conversation ? [conversation.rootTaskId, ...conversation.turns.flatMap((turn): string[] => (turn.taskId ? [turn.taskId] : []))] : [])])
      const tasks = [...ids]
        .flatMap((id) => locals.get(id) ?? [])
        .filter((row) => row.task.projectId === task.projectId)
        .sort((a, b) => a.index - b.index)
        .map(({ task }): [string, number, number] => [task.taskId, task.version, task.revision])
      return [task.taskId, JSON.stringify([[...ids], tasks])]
    }),
  )
}
