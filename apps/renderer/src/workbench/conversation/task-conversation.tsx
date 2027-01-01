/** Present committed conversation and execution facts while preserving revision-bound command consent. */

import type { ReactElement } from 'react'
import type { LocalScopeInput } from '@workspace/shared/shell'
import type { TaskViewRow } from '@workspace/shared/tasks'
import { ReadingVisibility } from '../../hooks/reading-visibility.ts'
import { ConfirmAction } from '../../app/confirm-action.tsx'
import { ExecutionInspector } from '../execution/execution-inspector.tsx'
import { ConversationDock } from './task-conversation-dock.tsx'
import { HistoryExpansionContext, HistoryRequestContext } from './conversation-history-context.ts'
import { ConversationHeader } from './task-conversation-sections.tsx'
import { TaskModelModeContext, useTaskConversationController } from './task-conversation-state.ts'
import { ConversationTimeline } from './task-conversation-turns.tsx'
import { resourceSessionKey } from '../resources/resource-state.ts'

/** Coordinate conversation history, submission bindings and dock sections for one task. */
export const TaskConversation = ({
  scope,
  row,
  visible,
  detailsOpen,
  onDetailsOpenChange,
}: {
  scope: LocalScopeInput
  row: TaskViewRow
  visible: boolean
  detailsOpen: boolean
  onDetailsOpenChange: (open: boolean) => void
}): ReactElement => {
  const controller = useTaskConversationController({ scope, row, visible })
  const { historyInput, reading, replacement, setReplacement } = controller
  return (
    <ReadingVisibility value={visible && !detailsOpen}>
      {replacement ? <ConfirmAction title="替换当前草稿及其附件？" confirm="替换当前草稿" cancel="保留当前草稿" onCancel={() => setReplacement(null)} onConfirm={replacement} /> : null}
      <HistoryRequestContext.Provider value={historyInput}>
        <HistoryExpansionContext.Provider value={reading.expansion}>
          <TaskModelModeContext.Provider value={controller.modelMode}>
            <div className="task-chat" data-conversation-key={resourceSessionKey(historyInput)}>
              <ConversationHeader controller={controller} />
              <ConversationTimeline controller={controller} />
              <ConversationDock controller={controller} />
              <ExecutionInspector scope={scope} row={row} open={detailsOpen} onOpenChange={onDetailsOpenChange} />
            </div>
          </TaskModelModeContext.Provider>
        </HistoryExpansionContext.Provider>
      </HistoryRequestContext.Provider>
    </ReadingVisibility>
  )
}
