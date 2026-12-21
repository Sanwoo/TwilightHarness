import type { TaskState } from '@workspace/shared/tasks'

interface TaskLookupResources {
  findTask?: ((id: string) => Pick<TaskState, 'agent'> | undefined) | undefined
}

interface SessionIdentity {
  rootTaskId: string
  latestTaskId?: string | undefined
}

/** Legacy fake tasks are read-only unless the separately assembled test harness enables fake execution. */
export const isReadOnlyFakeTask = (resources: TaskLookupResources, taskId: string, allowFakeModel?: boolean | undefined): boolean =>
  allowFakeModel !== true && resources.findTask?.(taskId)?.agent?.mode === 'fake'

/** A session is read-only in product composition when either its root or latest task is a legacy fake task. */
export const isReadOnlyFakeSession = (resources: TaskLookupResources, session: SessionIdentity, allowFakeModel?: boolean | undefined): boolean =>
  isReadOnlyFakeTask(resources, session.rootTaskId, allowFakeModel) || (!!session.latestTaskId && isReadOnlyFakeTask(resources, session.latestTaskId, allowFakeModel))
