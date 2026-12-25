import type { ConversationHistoryRequest, ResourceScope, TaskConversationView } from '@workspace/shared/resources'
import { useMemo, type ReactElement } from 'react'
import { useChildContinuation } from '../execution/child-continuation.ts'
import { useWorkbench } from '../workbench-state.ts'
import { conversationEntries, conversationTurns } from '../execution/task-presentation.ts'
import { resourceViewKey, saveResourceView, useResourceState } from '../resources/resource-state.ts'
import { HistoryExpansionContext, HistoryRequestContext } from './conversation-history-context.ts'
import { ConversationHistoryViewport } from './conversation-history-viewport.tsx'
import { useConversationHistory } from './use-conversation-history.ts'
import { SubagentDock, SubagentHeader, SubagentStatusLine, SubagentTurns, type SubagentResource } from './subagent-conversation-parts.tsx'

const useReadingRetention = (viewKey: string): { load: () => import('@workspace/shared/shell').ReadingAnchor | null; save: (anchor: import('@workspace/shared/shell').ReadingAnchor) => void } =>
  useMemo(
    () => ({ load: () => useResourceState.getState().views[viewKey]?.anchor ?? null, save: (anchor: import('@workspace/shared/shell').ReadingAnchor) => saveResourceView(viewKey, { anchor }) }),
    [viewKey],
  )

const useSubagentHistoryInput = (scope: ResourceScope, resource: SubagentResource): ConversationHistoryRequest =>
  useMemo(
    () => ({
      scopeId: scope.scopeId,
      generation: scope.generation,
      projectId: scope.projectId,
      conversationId: scope.conversationId,
      taskId: resource.taskId,
      taskVersion: resource.taskVersion,
      child: { id: resource.id, attempt: resource.attempt },
    }),
    [scope.scopeId, scope.generation, scope.projectId, scope.conversationId, resource.taskId, resource.taskVersion, resource.id, resource.attempt],
  )

const useConversationGroups = (conversation: TaskConversationView | undefined): ReturnType<typeof conversationTurns> =>
  useMemo(() => (conversation ? conversationTurns(conversation, conversationEntries(conversation, []), conversation.turns![0]!) : []), [conversation])

/** Host an addressed actor using the same history, messages, process and stream readers as the parent. */
export const SubagentConversation = ({ scope, resource, visible = true }: { scope: ResourceScope; resource: SubagentResource; visible?: boolean }): ReactElement => {
  const input = useSubagentHistoryInput(scope, resource)
  const { child, current, directoryError, text, delivery, pending, editable, canSend, canStop, notice, editText, editDelivery, send, stop, refresh } = useChildContinuation(scope, resource, visible)
  const connected = useWorkbench((state) => state.snapshot?.connected ?? false)
  const access = useWorkbench((state) => state.snapshot?.projectAccess[scope.projectId] ?? '')
  const revision = useWorkbench((state) => state.snapshot?.localTasks.find((row): boolean => row.taskId === resource.taskId)?.revision)
  const retention = useReadingRetention(resourceViewKey(scope, resource))
  const canRead = !!child?.capability.history
  const { viewport: viewportRef, ...reading } = useConversationHistory({ input, access, enabled: canRead, revision, retention, visible })
  const conversation = reading.conversation
  const groups = useConversationGroups(conversation)
  return (
    <div className="task-chat subagent-chat" data-subagent-id={resource.id} data-child-attempt={resource.attempt}>
      <SubagentHeader resource={resource} scope={scope} child={child} current={current} canStop={canStop} refresh={refresh} stop={stop} />
      <SubagentStatusLine child={child} current={current} directoryError={directoryError} refresh={refresh} />
      <HistoryRequestContext value={input}>
        <HistoryExpansionContext value={reading.expansion}>
          <ConversationHistoryViewport groups={groups} reading={reading} viewportRef={viewportRef}>
            {canRead ? (
              <SubagentTurns
                scope={scope}
                resource={resource}
                input={input}
                groups={groups}
                access={access}
                current={current}
                visible={visible}
                child={child}
                connected={connected}
                forkable={!!conversation && !conversation.unavailable}
                revision={revision}
                canStop={canStop}
                stop={stop}
              />
            ) : null}
          </ConversationHistoryViewport>
        </HistoryExpansionContext>
      </HistoryRequestContext>
      <SubagentDock
        resource={resource}
        text={text}
        delivery={delivery}
        pending={pending}
        editable={editable}
        canSend={canSend}
        notice={notice}
        following={reading.following}
        canRead={canRead}
        onLatest={reading.latest}
        onText={editText}
        onDelivery={editDelivery}
        onSend={(): void => {
          void send()
        }}
      />
    </div>
  )
}
