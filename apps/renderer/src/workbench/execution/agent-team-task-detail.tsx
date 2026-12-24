import type { TeamAction, TeamAddress, TeamReceipt, TeamTaskView, TeamView } from '@workspace/shared/tasks'
import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { Disclosure } from '@workspace/ui/composites/disclosure'
import type { ReactElement } from 'react'
import { dependencyDrafts, ownerDrafts, taskDrafts } from './agent-team-shared.ts'
import { TeamTaskActions, TeamTaskDependencyForm, TeamTaskEditForm, TeamTaskFacts, TeamTaskOwnerEditor, type TeamTaskUpdate } from './agent-team-task-parts.tsx'

/** Revision-bound task details with inline owner, content and dependency editors. */
export const TeamTaskDetail = ({
  address,
  task,
  view,
  disabled,
  act,
}: {
  address: TeamAddress
  task: TeamTaskView
  view: TeamView
  disabled: boolean
  act: (action: TeamAction) => Promise<TeamReceipt | null>
}): ReactElement => {
  const identity = JSON.stringify([address.projectId, address.conversationId, task.id])
  const draft = taskDrafts.useDraft(address, identity, { revision: task.revision, subject: task.subject, description: task.description, scopes: task.writeScopes.join('\n') })
  const dependencies = dependencyDrafts.useDraft(address, identity, { revision: task.revision, dependencies: task.blockedBy.join(', ') })
  const ownership = ownerDrafts.useDraft(address, identity, { revision: task.revision, owner: task.ownerName ?? '__unassigned__' })
  const applyUpdate = (fields: TeamTaskUpdate): void => {
    void act({ kind: 'update', taskId: task.id, expectedRevision: task.revision, ...fields })
  }
  return (
    <section aria-label="团队任务详情" className="flex min-w-0 flex-col gap-4 rounded-xl border p-4">
      <h4 className="font-medium wrap-anywhere">
        {task.id} · {task.subject}
      </h4>
      <TeamTaskFacts task={task} />
      <p className="text-sm break-words whitespace-pre-wrap">{task.description}</p>
      <p className="text-sm break-words">写入范围：{task.writeScopes.join('、') || '未声明'}</p>
      {task.writeScopeWarnings.map((warning) => (
        <Alert key={warning}>
          <AlertDescription>{warning}</AlertDescription>
        </Alert>
      ))}
      {task.status !== 'deleted' ? (
        <>
          <TeamTaskActions task={task} disabled={disabled} update={applyUpdate} />
          <TeamTaskOwnerEditor task={task} view={view} disabled={disabled} ownership={ownership} act={act} />
          <Disclosure summary="编辑任务与依赖" triggerClassName="cursor-pointer text-sm">
            <TeamTaskEditForm task={task} disabled={disabled} act={act} draft={draft} />
            <TeamTaskDependencyForm task={task} disabled={disabled} act={act} dependencies={dependencies} />
          </Disclosure>
        </>
      ) : null}
    </section>
  )
}
