import { useShallow } from 'zustand/react/shallow'
import { ReadingVisibility } from '../../hooks/reading-visibility.ts'
import { chatText } from '@workspace/shared/sessions'
import { type LocalScopeInput } from '@workspace/shared/shell'
import { isCompactCommand, type TaskViewRow } from '@workspace/shared/tasks'
import { ArrowDown, Play } from 'lucide-react'
import { useState, useRef, type ReactElement } from 'react'
import { CompactionStatus } from '../execution/compaction-status.tsx'
import { GoalControls } from '../execution/goal-controls.tsx'
import { JobsPanel } from '../../automation/jobs-panel.tsx'
import { SchedulesButton } from '../../automation/schedules-button.tsx'
import { ModelCatalogAlerts, ModelPicker } from '../../settings/model-picker.tsx'
import { WorkflowsPanel } from '../../automation/workflows-panel.tsx'

import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { Button } from '@workspace/ui/components/button'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import { selectWorkbench, useWorkbench } from '../workbench-state.ts'
import { ExecutionActivity } from '../execution/execution-activity.tsx'
import { ExecutionInspector } from '../execution/execution-inspector.tsx'
import { OperationApprovalPanel } from '../execution/operation-approvals.tsx'
import { ParameterAnswer } from '../execution/task-forms.tsx'
import { conversationEntries, conversationTurns, deliveryLabels } from '../execution/task-presentation.ts'
import { ConfirmAction } from '../../app/confirm-action.tsx'
import { currentStructuredDraft } from './editor/structured-drafts.ts'
import { useTaskSubmission } from '../execution/use-task-submission.ts'
import { ForkSessionButton } from '../sessions/session-fork.tsx'
import { phaseLabel, taskDisplayState } from '../sessions/task-label.ts'
import { ConversationComposer } from './conversation-composer.tsx'
import { HistoryExpansionContext, HistoryRequestContext } from './conversation-history-context.ts'
import { ConversationHistoryViewport } from './conversation-history-viewport.tsx'
import { ConversationQueue } from './conversation-queue.tsx'
import { ConversationTurn } from './conversation-turn.tsx'
import { useConversationHistory } from './use-conversation-history.ts'
import { ConversationReadMarker } from './conversation-read-marker.tsx'
import { resourceSessionKey } from '../resources/resource-state.ts'

/** Present committed conversation and execution facts while preserving revision-bound command consent. */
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
  const task = row.task
  const connected = useWorkbench((state) => state.snapshot?.connected ?? false)
  const access = useWorkbench((state) => state.snapshot?.projectAccess[task.project_id] ?? '')
  const session = useWorkbench((state) => state.snapshot?.sessions.entries.find((entry) => entry.id === task.conversation?.id))
  const details = useWorkbench((state) => (state.details?.taskId === row.task.task_id ? state.details : null))
  const historyInput = { ...scope, projectId: row.task.project_id, taskId: row.task.task_id, taskVersion: row.task.task_version, conversationId: row.task.conversation?.id ?? row.task.task_id }
  const { viewport: viewportRef, ...reading } = useConversationHistory({ input: historyInput, access, details: details?.conversation, enabled: true, visible })
  const conversation = reading.conversation
  const outline = conversation?.turns ?? details?.conversation?.turns
  const navigationTarget = useRef<string | null>(null)
  const branchSource = session?.source
  const pi = details?.pi.find((item): boolean => item.taskId === task.task_id)
  const modelMode = pi?.mode ?? task.mode ?? 'fake'
  const submission = useTaskSubmission(scope, row, modelMode)
  const { busy, message, error, commandId, acknowledgeInput, send } = submission
  const [replacement, setReplacement] = useState<(() => void) | null>(null)
  const restore = (text: string, id?: string): void => {
    const original = currentStructuredDraft(submission.chatScope)
    if (!submission.draftReady || !original) return
    if (!original.attachments.length && !chatText(original)) {
      void submission.restore(text, id)
      return
    }
    setReplacement(() => () => {
      if (currentStructuredDraft(submission.chatScope) === original) void submission.restore(text, id)
      setReplacement(null)
    })
  }
  const conversationTaskIds = new Set([task.task_id, task.conversation?.rootTaskId, ...(task.conversation?.turns.flatMap((turn): string[] => (turn.taskId ? [turn.taskId] : [])) ?? [])])
  const receipts = useWorkbench(useShallow((state) => state.snapshot?.control?.commands.filter((item): boolean => conversationTaskIds.has(item.command.task_id)) ?? []))
  const firstReceipt = receipts[0]
  const seenCommands = new Set<string>()
  const failedSubmissions = [...(details?.failedSubmissions ?? []), ...receipts.filter((receipt): boolean => receipt.result.status === 'rejected').map((receipt) => receipt.command)].filter(
    (command): boolean => {
      if (seenCommands.has(command.command_id)) return false
      seenCommands.add(command.command_id)
      return command.action.kind === 'submit_turn' || command.action.kind === 'edit_turn'
    },
  )
  const entries = conversationEntries(conversation, receipts, task.conversation)
  const status = taskDisplayState(row, connected)
  const disabled = busy || !!session?.archived || !connected
  const groups = conversationTurns(conversation, entries, {
    id: task.conversation?.turns.find((turn): boolean => turn.taskId === task.task_id)?.id ?? task.conversation?.firstTurnId ?? task.task_id,
    taskId: task.task_id,
    taskVersion: task.task_version,
    attempt: 0,
    revision: task.revision,
    order: 0,
    phase: task.phase,
    elapsedMs: pi?.metrics?.elapsedMs ?? 0,
    toolCount: pi?.toolCount ?? 0,
    completedTools: pi?.completedTools ?? 0,
  })
  return (
    <ReadingVisibility value={visible && !detailsOpen}>
      {replacement ? <ConfirmAction title="替换当前草稿及其附件？" confirm="替换当前草稿" cancel="保留当前草稿" onCancel={() => setReplacement(null)} onConfirm={replacement} /> : null}
      <HistoryRequestContext.Provider value={historyInput}>
        <HistoryExpansionContext.Provider value={reading.expansion}>
          <div className="task-chat" data-conversation-key={resourceSessionKey(historyInput)}>
            <div className="conversation-actions">
              {groups.length && task.conversation && !conversation?.unavailable ? (
                <ForkSessionButton scope={scope} projectId={task.project_id} conversationId={task.conversation.id} turn={groups.at(-1)!.turn} label="从最近完成轮次分支" />
              ) : null}
              <GoalControls
                scope={scope}
                sessionId={historyInput.conversationId}
                goal={task.conversation?.goal}
                disabled={busy || !!session?.archived || !connected}
                message={message}
                error={error}
                send={send}
              />
              <SchedulesButton scope={scope} sessionId={historyInput.conversationId} />
              {outline && outline.length > 1 ? (
                <nav aria-label="轮次导航" className="conversation-navigation">
                  <Field orientation="horizontal" className="w-fit max-w-full flex-wrap">
                    <FieldLabel htmlFor="history-turn">定位轮次</FieldLabel>
                    <Select
                      value=""
                      disabled={reading.busy}
                      onValueChange={(taskId): void => {
                        navigationTarget.current = taskId
                      }}
                    >
                      <SelectTrigger id="history-turn" className="max-w-[min(60vw,32rem)] min-w-0" size="sm">
                        <SelectValue placeholder="选择轮次…" />
                      </SelectTrigger>
                      <SelectContent
                        onCloseAutoFocus={(): void => {
                          // Begin after menu closure so its trigger focus cannot overwrite the message landing.
                          const target = navigationTarget.current
                          navigationTarget.current = null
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
              ) : null}
            </div>
            <WorkflowsPanel
              key={`workflow/${scope.scopeId}/${task.project_id}/${historyInput.conversationId}`}
              input={{ ...scope, projectId: task.project_id, conversationId: historyInput.conversationId }}
            />
            <JobsPanel key={`${scope.scopeId}/${task.project_id}/${historyInput.conversationId}`} input={{ ...scope, projectId: task.project_id, conversationId: historyInput.conversationId }} />
            {modelMode === 'real' ? (
              <div className="conversation-model">
                <ModelPicker task={task} />
                <ModelCatalogAlerts />
              </div>
            ) : null}
            <CompactionStatus event={task.compaction} />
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
            <ConversationHistoryViewport groups={groups} reading={reading} viewportRef={viewportRef}>
              {groups
                .filter((group): boolean => !!group.messages.length || (group.turn.taskId === task.task_id && !conversation?.page?.hasLater))
                .map((group): ReactElement => (
                  <ConversationTurn
                    key={group.turn.id}
                    group={group}
                    scope={scope}
                    projectId={task.project_id}
                    access={access}
                    active={group.turn.taskId === task.task_id}
                    streaming={visible && connected && !conversation?.page?.hasLater}
                    forkable={!!conversation && !conversation.unavailable}
                    process={
                      <section aria-label={group.turn.taskId === task.task_id ? '任务详情' : `第 ${group.turn.order + 1} 轮详情`} className="task-state">
                        <ExecutionActivity scope={scope} row={row} connected={connected} disabled={disabled} send={send} turn={group.turn} />
                        <p role="status" className="sr-only">
                          {group.turn.taskId === task.task_id ? phaseLabel(row, connected) : ''}
                        </p>
                        {group.turn.taskId === task.task_id && pi?.notice ? <p className="execution-note">{pi.notice}</p> : null}
                      </section>
                    }
                  >
                    {group.turn.forkBoundary !== undefined && task.conversation && !conversation?.unavailable ? (
                      <ForkSessionButton scope={scope} projectId={task.project_id} conversationId={task.conversation.id} turn={group.turn} atSeq={group.turn.forkBoundary} />
                    ) : null}
                    {group.turn.taskId === task.task_id ? (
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
                        conversation?.turns?.some(
                          (turn) => turn.taskId === task.task_id && turn.taskVersion === task.task_version && turn.attempt === (task.attempt ?? 0) && turn.phase === 'completed',
                        ) ? (
                          <ConversationReadMarker scope={scope} conversationId={historyInput.conversationId} turn={group.turn} viewport={viewportRef} />
                        ) : null}
                      </>
                    ) : null}
                  </ConversationTurn>
                ))}
              <OperationApprovalPanel
                scope={scope}
                projectId={task.project_id}
                conversationId={task.conversation?.id ?? task.task_id}
                approvals={details?.operationApprovals ?? []}
                policies={details?.approvalPolicies ?? []}
                disabled={busy || !!session?.archived || !connected}
              />
            </ConversationHistoryViewport>
            <div className="conversation-dock">
              {!reading.following ? (
                <Button className="jump-to-latest" variant="outline" size="sm" onClick={reading.latest}>
                  <ArrowDown data-icon="inline-start" />
                  回到最新
                </Button>
              ) : null}
              <div className="conversation-dock-content">
                {message && (busy || error || !acknowledgeInput || !receipts.some((receipt): boolean => receipt.command.command_id === commandId)) ? (
                  <p className="command-feedback" role={error ? 'alert' : 'status'}>
                    {message}
                  </p>
                ) : null}
                {firstReceipt ? (
                  <p key={firstReceipt.command.command_id} className="command-feedback" role="status">
                    {firstReceipt.command.action.kind === 'submit_turn' && firstReceipt.result.status === 'applied'
                      ? isCompactCommand(firstReceipt.command.action.text)
                        ? '上下文维护请求已接收'
                        : '输入已接收并保存'
                      : `${firstReceipt.command.action.kind === 'stop' ? '停止' : '任务请求'}：${deliveryLabels[firstReceipt.result.status]}`}
                    {firstReceipt.result.reason ? `（${firstReceipt.result.reason}）` : ''}
                  </p>
                ) : null}
                {failedSubmissions.map((command): ReactElement => (
                  <div key={command.command_id} className="command-feedback" role="status">
                    提交失败，草稿已保留：{'text' in command.action ? command.action.text : ''}
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={!submission.draftReady}
                      onClick={(): void => {
                        if ('text' in command.action) restore(command.action.text, command.action.kind === 'submit_turn' ? command.action.chatInputId : undefined)
                      }}
                    >
                      恢复失败草稿
                    </Button>
                  </div>
                ))}
                <ConversationQueue
                  scope={historyInput}
                  conversation={task.conversation}
                  running={task.phase === 'running'}
                  canResume={task.task_id === task.conversation?.latestTaskId && ['completed', 'cancelled'].includes(task.phase)}
                  receipts={receipts}
                  disabled={disabled}
                  projectVersion={row.current_project_version}
                  send={send}
                  restore={(value, id): void => {
                    void restore(value, id)
                  }}
                />
                <ConversationComposer row={row} archived={!!session?.archived} disabled={disabled} modelMode={modelMode} status={status} submission={submission} />
              </div>
            </div>
            <ExecutionInspector scope={scope} row={row} open={detailsOpen} onOpenChange={onDetailsOpenChange} />
          </div>
        </HistoryExpansionContext.Provider>
      </HistoryRequestContext.Provider>
    </ReadingVisibility>
  )
}
