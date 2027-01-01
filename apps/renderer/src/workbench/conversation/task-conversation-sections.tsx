/** Compact conversation toolbar, turn navigation and nearby notices for the task conversation. */

import { useState, type ReactElement } from 'react'
import { ListTree } from 'lucide-react'
import type { TaskConversationController } from './task-conversation-state.ts'
import { Button } from '@workspace/ui/components/button'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { Popover, PopoverContent, PopoverTrigger } from '@workspace/ui/components/popover'
import { SelectControl } from '@workspace/ui/composites/select-control'
import { CompactionStatus } from '../execution/compaction-status.tsx'
import { GoalControls } from '../execution/goal-controls.tsx'
import { JobsPanel } from '../../automation/jobs-panel.tsx'
import { SchedulesButton } from '../../automation/schedules-button.tsx'
import { WorkflowsPanel } from '../../automation/workflows-panel.tsx'
import { ForkSessionButton } from '../sessions/session-fork.tsx'
import { selectWorkbench } from '../workbench-state.ts'

/** Turn selector opened on demand so navigation does not occupy the timeline permanently. */
const ConversationTurnNavigation = ({ controller }: { controller: TaskConversationController }): ReactElement => {
  const { outline, reading, navigationTargetRef } = controller
  const [open, setOpen] = useState(false)
  if (!outline) return <></>
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" aria-label="轮次导航" title="定位轮次">
          <ListTree data-icon="inline-start" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-auto max-w-[min(90vw,32rem)] p-3"
        onCloseAutoFocus={(event): void => {
          // Begin after the panel closes so its focus return cannot overwrite the message landing.
          const target = navigationTargetRef.current
          navigationTargetRef.current = null
          if (target) {
            event.preventDefault()
            reading.navigate(target)
          }
        }}
      >
        <nav aria-label="轮次导航" className="conversation-navigation">
          <Field orientation="horizontal" className="w-fit max-w-full flex-wrap">
            <FieldLabel htmlFor="history-turn">定位轮次</FieldLabel>
            <SelectControl
              id="history-turn"
              triggerClassName="max-w-[min(60vw,32rem)] min-w-0"
              triggerSize="sm"
              placeholder="选择轮次…"
              value=""
              disabled={reading.busy}
              onValueChange={(taskId): void => {
                navigationTargetRef.current = taskId
                setOpen(false)
              }}
              options={outline.map((turn) => ({ value: turn.taskId, label: `第 ${turn.order + 1} 轮 · ${turn.preview || '用户输入'}` }))}
            />
          </Field>
        </nav>
      </PopoverContent>
    </Popover>
  )
}

/** Single compact toolbar plus conditional notices above the timeline. */
export const ConversationHeader = ({ controller }: { controller: TaskConversationController }): ReactElement => {
  const { scope, task, session, groups, conversation, busy, connected, historyInput, message, error, send, outline, legacyFakeReadOnly, branchSource } = controller
  const locked = busy || !!session?.archived || !connected || legacyFakeReadOnly
  return (
    <header className="conversation-header">
      <div className="conversation-toolbar">
        {!legacyFakeReadOnly && groups.length && task.conversation && !conversation?.unavailable ? (
          <ForkSessionButton scope={scope} projectId={task.project_id} conversationId={task.conversation.id} turn={groups.at(-1)!.turn} label="从最近完成轮次分支" />
        ) : null}
        <GoalControls scope={scope} sessionId={historyInput.conversationId} goal={task.conversation?.goal} disabled={locked} message={message} error={error} send={send} />
        {legacyFakeReadOnly ? null : <SchedulesButton scope={scope} sessionId={historyInput.conversationId} />}
        {outline && outline.length > 1 ? <ConversationTurnNavigation controller={controller} /> : null}
      </div>
      <div className="conversation-notices">
        <WorkflowsPanel
          key={`workflow/${scope.scopeId}/${task.project_id}/${historyInput.conversationId}`}
          input={{ ...scope, projectId: task.project_id, conversationId: historyInput.conversationId }}
        />
        <JobsPanel
          key={`${scope.scopeId}/${task.project_id}/${historyInput.conversationId}`}
          input={{ ...scope, projectId: task.project_id, conversationId: historyInput.conversationId }}
          readOnly={legacyFakeReadOnly}
        />
        <CompactionStatus event={task.compaction} />
        {legacyFakeReadOnly ? (
          <p className="conversation-note" role="status">
            此会话仅保留历史记录，不能继续执行、重试或创建分支。
          </p>
        ) : null}
        {session?.archived ? (
          <p className="conversation-note" role="status">
            此会话已归档，历史仍保留。请在会话菜单取消归档后继续交流。
          </p>
        ) : null}
        {branchSource ? (
          <p className="conversation-note">
            分支来源：会话 {branchSource.conversationId.slice(0, 8)} · 轮次任务 {branchSource.taskId.slice(0, 8)} v{branchSource.version}
            <Button variant="link" size="sm" onClick={(): void => selectWorkbench(task.project_id, branchSource.taskId)}>
              查看来源会话
            </Button>
          </p>
        ) : null}
      </div>
    </header>
  )
}
