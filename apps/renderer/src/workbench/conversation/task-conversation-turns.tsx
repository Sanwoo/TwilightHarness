/** Authorized timeline, per-turn process and active-turn controls for the task conversation. */

import type { ReactElement } from 'react'
import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { Button } from '@workspace/ui/components/button'
import { Play } from 'lucide-react'
import type { TaskConversationController } from './task-conversation-state.ts'
import { ConversationHistoryViewport } from './conversation-history-viewport.tsx'
import { ConversationReadMarker } from './conversation-read-marker.tsx'
import { ConversationTurn } from './conversation-turn.tsx'
import { ExecutionActivity } from '../execution/execution-activity.tsx'
import { OperationApprovalPanel } from '../execution/operation-approvals.tsx'
import { ParameterAnswer } from '../execution/task-forms.tsx'
import { ForkSessionButton } from '../sessions/session-fork.tsx'
import { phaseLabel } from '../sessions/task-label.ts'

/** Process panel rendered beside each turn's messages. */
const ConversationTurnProcess = ({ controller, group }: { controller: TaskConversationController; group: TaskConversationController['groups'][number] }): ReactElement => {
  const { scope, row, task, connected, disabled, send, pi } = controller
  const active = group.turn.taskId === task.task_id
  return (
    <section aria-label={active ? '任务详情' : `第 ${group.turn.order + 1} 轮详情`} className="task-state">
      <ExecutionActivity scope={scope} row={row} connected={connected} disabled={disabled} send={send} turn={group.turn} />
      <p role="status" className="sr-only">
        {active ? phaseLabel(row, connected) : ''}
      </p>
      {active && pi?.notice ? <p className="execution-note">{pi.notice}</p> : null}
    </section>
  )
}

/** Questions, consent, human-wait and read-marker controls for the active turn. */
const ConversationActiveTurnContent = ({ controller, group }: { controller: TaskConversationController; group: TaskConversationController['groups'][number] }): ReactElement => {
  const { scope, row, task, disabled, send, status, reading, conversation, historyInput, viewportRef } = controller
  return (
    <>
      {task.conversation?.questions?.map((question) => (
        <ParameterAnswer key={question.questionId} question={question} disabled={disabled} send={send} />
      ))}
      {status === 'ready' || status === 'paused' ? (
        <div className="execution-consent">
          <p>确认工作区版本 v{row.current_project_version} 后在此电脑继续。</p>
          <Button
            disabled={disabled}
            onClick={(): void => {
              void send({ kind: 'continue', project_version: row.current_project_version })
            }}
          >
            <Play data-icon="inline-start" />
            确认版本并继续
          </Button>
        </div>
      ) : null}
      {status === 'waiting_human' ? (
        <Alert>
          <AlertDescription>请在执行电脑完成浏览器接管或人工核验，随后从应用菜单交还控制。</AlertDescription>
        </Alert>
      ) : null}
      {!reading.busy &&
      !conversation?.unavailable &&
      !conversation?.page?.hasLater &&
      conversation?.turns?.some((turn) => turn.taskId === task.task_id && turn.taskVersion === task.task_version && turn.attempt === (task.attempt ?? 0) && turn.phase === 'completed') ? (
        <ConversationReadMarker scope={scope} conversationId={historyInput.conversationId} turn={group.turn} viewport={viewportRef} />
      ) : null}
    </>
  )
}

/** Fork-boundary button and active-turn controls attached below one turn. */
const ConversationTurnExtras = ({ controller, group, active }: { controller: TaskConversationController; group: TaskConversationController['groups'][number]; active: boolean }): ReactElement => {
  const { scope, task, conversation, legacyFakeReadOnly } = controller
  return (
    <>
      {!legacyFakeReadOnly && group.turn.forkBoundary !== undefined && task.conversation && !conversation?.unavailable ? (
        <ForkSessionButton scope={scope} projectId={task.project_id} conversationId={task.conversation.id} turn={group.turn} atSeq={group.turn.forkBoundary} />
      ) : null}
      {active ? <ConversationActiveTurnContent controller={controller} group={group} /> : null}
    </>
  )
}

/** One display turn wired to the shared history viewport and controller actions. */
const ConversationTurnItem = ({ controller, group }: { controller: TaskConversationController; group: TaskConversationController['groups'][number] }): ReactElement => {
  const { scope, task, access, connected, conversation, visible, legacyFakeReadOnly } = controller
  const active = group.turn.taskId === task.task_id
  return (
    <ConversationTurn
      group={group}
      scope={scope}
      projectId={task.project_id}
      access={access}
      active={active}
      streaming={visible && connected && !conversation?.page?.hasLater}
      forkable={!!conversation && !conversation.unavailable && !legacyFakeReadOnly}
      process={<ConversationTurnProcess controller={controller} group={group} />}
    >
      <ConversationTurnExtras controller={controller} group={group} active={active} />
    </ConversationTurn>
  )
}

/** History viewport with filtered turn items and operation approvals. */
export const ConversationTimeline = ({ controller }: { controller: TaskConversationController }): ReactElement => {
  const { task, groups, reading, viewportRef, conversation, details, disabled } = controller
  return (
    <ConversationHistoryViewport groups={groups} reading={reading} viewportRef={viewportRef}>
      {groups
        .filter((group): boolean => !!group.messages.length || (group.turn.taskId === task.task_id && !conversation?.page?.hasLater))
        .map((group): ReactElement => (
          <ConversationTurnItem key={group.turn.id} controller={controller} group={group} />
        ))}
      <OperationApprovalPanel
        scope={controller.scope}
        projectId={task.project_id}
        conversationId={task.conversation?.id ?? task.task_id}
        approvals={details?.operationApprovals ?? []}
        policies={details?.approvalPolicies ?? []}
        disabled={disabled}
      />
    </ConversationHistoryViewport>
  )
}
