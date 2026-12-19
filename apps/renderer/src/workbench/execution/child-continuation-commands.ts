/** Parent read and command payload builders for child continuation operations. */
import type { ResourceScope } from '@workspace/shared/resources'
import type { TaskInput, TaskViewRow } from '@workspace/shared/tasks'
import type { ContinuationChild, ContinuationChildRow } from './child-continuation-operations.ts'
import { createTaskCommand } from './task-submission.ts'
import { desktopClient } from '../../app/clients/sessions.ts'

/** Read the addressed parent task row used to bind expected state and project version. */
export const readParentTask = async (scope: ResourceScope, resource: ContinuationChild): Promise<TaskViewRow> => {
  const view = await desktopClient.getTaskView({ scopeId: scope.scopeId, generation: scope.generation, taskId: resource.taskId })
  const row = view.tasks.find((row) => row.task.task_id === resource.taskId)
  if (!row) throw new Error('Parent control metadata unavailable')
  return row
}

/** Build the revision-bound continue-child command for the addressed child attempt. */
export const continueInput = (
  scope: ResourceScope,
  resource: ContinuationChild,
  child: ContinuationChildRow,
  row: TaskViewRow,
  delivery: 'queue' | 'steer',
  text: string,
): TaskInput<'sendTaskCommand'> => ({
  scopeId: scope.scopeId,
  generation: scope.generation,
  command: createTaskCommand({
    task_id: resource.taskId,
    task_version: resource.taskVersion,
    expected_revision: child.capability.revision,
    expected_state: row.task.phase,
    action: {
      kind: 'continue_child',
      requestId: crypto.randomUUID(),
      delivery,
      childId: child.id,
      childAttempt: resource.attempt,
      parentAttempt: child.capability.parentAttempt,
      project_version: row.current_project_version,
      text,
    },
  }),
})

/** Build the revision-bound cancel-child command for the addressed child attempt. */
export const cancelInput = (scope: ResourceScope, resource: ContinuationChild, child: ContinuationChildRow, row: TaskViewRow): TaskInput<'sendTaskCommand'> => ({
  scopeId: scope.scopeId,
  generation: scope.generation,
  command: createTaskCommand({
    task_id: resource.taskId,
    task_version: resource.taskVersion,
    expected_revision: child.capability.revision,
    expected_state: row.task.phase,
    action: { kind: 'cancel_child', childId: child.id, childAttempt: resource.attempt, parentAttempt: child.capability.parentAttempt },
  }),
})
