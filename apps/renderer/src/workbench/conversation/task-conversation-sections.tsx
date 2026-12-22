/** Conversation action bar, turn navigation and header notices for the task conversation. */

import type { ReactElement } from 'react'
import type { TaskConversationController } from './task-conversation-state.ts'
import { Button } from '@workspace/ui/components/button'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import { CompactionStatus } from '../execution/compaction-status.tsx'
import { GoalControls } from '../execution/goal-controls.tsx'
import { JobsPanel } from '../../automation/jobs-panel.tsx'
import { SchedulesButton } from '../../automation/schedules-button.tsx'
import { ModelPicker } from '../../settings/model-picker.tsx'
import { ModelCatalogAlerts } from '../../settings/model-catalog-status.tsx'
import { WorkflowsPanel } from '../../automation/workflows-panel.tsx'
import { ForkSessionButton } from '../sessions/session-fork.tsx'
import { selectWorkbench } from '../workbench-state.ts'

/** Turn selector that lands a message after the menu closes. */
const ConversationTurnNavigation = ({ controller }: { controller: TaskConversationController }): ReactElement => {
  const { outline, reading, navigationTargetRef } = controller
  if (!outline) return <></>
  return (
    <nav aria-label="轮次导航" className="conversation-navigation">
      <Field orientation="horizontal" className="w-fit max-w-full flex-wrap">
        <FieldLabel htmlFor="history-turn">定位轮次</FieldLabel>
        <Select
          value=""
          disabled={reading.busy}
          onValueChange={(taskId): void => {
            navigationTargetRef.current = taskId
          }}
        >
          <SelectTrigger id="history-turn" className="max-w-[min(60vw,32rem)] min-w-0" size="sm">
            <SelectValue placeholder="选择轮次…" />
          </SelectTrigger>
          <SelectContent
            onCloseAutoFocus={(): void => {
              // Begin after menu closure so its trigger focus cannot overwrite the message landing.
              const target = navigationTargetRef.current
              navigationTargetRef.current = null
              if (target) reading.navigate(target)
            }}
          >
            <SelectGroup>
              {outline.map((turn): ReactElement => (
                <SelectItem key={turn.id} value={turn.taskId}>
                  第 {turn.order + 1} 轮 · {turn.preview || '用户输入'}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </Field>
    </nav>
  )
}

/** Session branching, goal controls, schedules and outline navigation above history. */
export const ConversationActionBar = ({ controller }: { controller: TaskConversationController }): ReactElement => {
  const { scope, task, groups, conversation, busy, session, connected, historyInput, message, error, send, outline, legacyFakeReadOnly } = controller
  const locked = busy || !!session?.archived || !connected || legacyFakeReadOnly
  return (
    <div className="conversation-actions">
      {!legacyFakeReadOnly && groups.length && task.conversation && !conversation?.unavailable ? (
        <ForkSessionButton scope={scope} projectId={task.project_id} conversationId={task.conversation.id} turn={groups.at(-1)!.turn} label="从最近完成轮次分支" />
      ) : null}
      <GoalControls scope={scope} sessionId={historyInput.conversationId} goal={task.conversation?.goal} disabled={locked} message={message} error={error} send={send} />
      {legacyFakeReadOnly ? null : <SchedulesButton scope={scope} sessionId={historyInput.conversationId} />}
      {outline && outline.length > 1 ? <ConversationTurnNavigation controller={controller} /> : null}
    </div>
  )
}

/** Workflow, job, model, compaction, archive and branch-source notices above the timeline. */
export const ConversationHeaderNotices = ({ controller }: { controller: TaskConversationController }): ReactElement => {
  const { scope, task, session, branchSource, modelMode, historyInput, legacyFakeReadOnly } = controller
  return (
    <>
      <WorkflowsPanel
        key={`workflow/${scope.scopeId}/${task.project_id}/${historyInput.conversationId}`}
        input={{ ...scope, projectId: task.project_id, conversationId: historyInput.conversationId }}
      />
      <JobsPanel
        key={`${scope.scopeId}/${task.project_id}/${historyInput.conversationId}`}
        input={{ ...scope, projectId: task.project_id, conversationId: historyInput.conversationId }}
        readOnly={legacyFakeReadOnly}
      />
      {modelMode === 'real' ? (
        <div className="conversation-model">
          <ModelPicker task={task} />
          <ModelCatalogAlerts />
        </div>
      ) : null}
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
    </>
  )
}
