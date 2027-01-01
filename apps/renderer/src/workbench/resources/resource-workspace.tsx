import { useLayoutEffect, type ReactElement } from 'react'
import { Skeleton } from '@workspace/ui/components/skeleton'
import { SessionWorktree } from '../sessions/session-worktree.tsx'
import { retainResourceViews, useResourceState, type ResourceSession } from './resource-state.ts'
import { ResourceWorkspaceContent, ResourceWorkspaceError, ResourceWorkspaceHeader } from './resource-workspace-parts.tsx'
import { useResourceWorkspaceModel } from './resource-workspace-state.ts'

/** Keep visited session resources mounted while only the selected session is exposed to focus and accessibility. */
export const ResourceWorkspaces = ({ selected, visible }: { selected: string; visible: boolean }): ReactElement => {
  const sessions = useResourceState((state) => state.sessions)
  const mounted = useResourceState((state) => state.mountedSessions)
  useLayoutEffect(() => retainResourceViews(selected), [selected, sessions])
  return (
    <>
      {Object.entries(sessions)
        .filter(([key]) => key === selected || mounted.includes(key))
        .map(([key, session]): ReactElement => (
          <ResourceWorkspace key={key} session={session} visible={visible && key === selected} />
        ))}
    </>
  )
}

/** Present retained resource bodies on at most two surfaces, using the shared resizer for all geometry changes. */
const ResourceWorkspace = ({ session, visible }: { session: ResourceSession; visible: boolean }): ReactElement => {
  const { model, groupRef, headingRef } = useResourceWorkspaceModel(session, visible)
  return (
    <section
      id={visible ? 'workspace-results' : undefined}
      aria-label="资源区"
      className="results-pane resource-workspace"
      hidden={!visible}
      onKeyDown={(event): void => {
        if (event.key === 'Escape' && !event.defaultPrevented) model.hide()
        if ((event.ctrlKey || event.metaKey) && event.key === 'w' && model.layout.active) {
          event.preventDefault()
          model.close(model.layout.active)
        }
      }}
    >
      <ResourceWorkspaceHeader model={model} headingRef={headingRef} />
      <SessionWorktree
        scope={{
          scopeId: model.scope.scopeId,
          generation: model.scope.generation,
          projectId: model.scope.projectId,
          conversationId: model.scope.conversationId,
          taskId: model.scope.taskId,
        }}
        visible={model.readingVisible}
      />
      <ResourceWorkspaceError model={model} />
      {model.ready ? (
        <ResourceWorkspaceContent model={model} groupRef={groupRef} />
      ) : (
        <div role="status" aria-label="正在恢复会话资源布局…" aria-busy="true" className="resource-tabs flex min-h-0 flex-1 flex-col">
          <div className="resource-tab-list flex items-center gap-2" aria-hidden="true">
            <Skeleton className="h-8 w-32 rounded-md" />
          </div>
          <Skeleton className="m-6 h-48 flex-1 rounded-lg" aria-hidden="true" />
        </div>
      )}
    </section>
  )
}
