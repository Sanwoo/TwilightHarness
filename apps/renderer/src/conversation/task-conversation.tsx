import { WorkflowsPanel } from '../workflows/workflows-panel.tsx'
import { GoalControls } from '../execution/goal-controls.tsx'
import { SchedulesButton } from '../schedules/schedules-dialog.tsx'
import { CompactionStatus } from '../execution/compaction-status.tsx'
import { ModelPicker } from '../settings/model-picker.tsx'
import { JobsPanel } from '../jobs/jobs-panel.tsx'
import { useRef, type ReactElement } from 'react'
import { ArrowDown, Play } from 'lucide-react'
import { type LocalScopeInput, type TaskView, isCompactCommand } from '@workspace/contracts'

import { Button } from '@workspace/ui/components/button'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { ConversationHistoryViewport } from './conversation-history-viewport.tsx'
import { HistoryRequestContext, HistoryExpansionContext } from './conversation-history-context.ts'
import { useConversationHistory } from './use-conversation-history.ts'
import { useTaskSubmission } from '../execution/use-task-submission.ts'
import { ConversationComposer } from './conversation-composer.tsx'
import { ExecutionInspector } from '../execution/execution-inspector.tsx'
import { ConversationQueue } from './conversation-queue.tsx'
import { ForkSessionButton } from '../sessions/session-fork.tsx'
import { useWorkbench, selectWorkbench } from '../app/workbench-state.ts'
import { phaseLabel, taskDisplayState } from '../sessions/task-label.ts'
import { ParameterAnswer } from '../execution/task-forms.tsx'
import { OperationApprovalPanel } from '../execution/operation-approvals.tsx'
import { ExecutionActivity } from '../execution/execution-activity.tsx'
import { conversationEntries, conversationTurns, deliveryLabels } from '../execution/task-presentation.ts'
import { ConversationTurn } from './conversation-turn.tsx'

type TaskRow = TaskView['tasks'][number]
/** Present committed conversation and execution facts while preserving revision-bound command consent. */
export const TaskConversation = ({
  scope,
  row,

  detailsOpen,
  onDetailsOpenChange,
}: {
  scope: LocalScopeInput
  row: TaskRow

  detailsOpen: boolean
  onDetailsOpenChange: (open: boolean) => void
}): ReactElement => {
  const view = useWorkbench((state) => state.snapshot)
  const details = useWorkbench((state) => (state.details?.taskId === row.task.task_id ? state.details : null))
  const historyInput = { ...scope, projectId: row.task.project_id, taskId: row.task.task_id, taskVersion: row.task.task_version, conversationId: row.task.conversation?.id ?? row.task.task_id }
  const { viewport: viewportRef, ...reading } = useConversationHistory(historyInput, view?.projectAccess[row.task.project_id] ?? '', details?.conversation)
  const conversation = reading.conversation
  const outline = conversation?.turns ?? details?.conversation?.turns
  const navigationTarget = useRef<string | null>(null)
  const task = row.task
  const session = view?.sessions.entries.find((entry) => entry.id === task.conversation?.id)
  const branchSource = session?.source
  const pi = details?.pi.find((item): boolean => item.taskId === task.task_id)
  const modelMode = pi?.mode ?? task.mode ?? 'fake'
  const submission = useTaskSubmission(scope, row, modelMode)
  const { draft, busy, message, error, commandId, acknowledgeInput, send, restore } = submission
  const conversationTaskIds = new Set([task.task_id, task.conversation?.rootTaskId, ...(task.conversation?.turns.flatMap((turn): string[] => (turn.taskId ? [turn.taskId] : [])) ?? [])])
  const receipts = view?.control?.commands.filter((item): boolean => conversationTaskIds.has(item.command.task_id)) ?? []
  const failedSubmissions = [...(details?.failedSubmissions ?? []), ...receipts.filter((receipt): boolean => receipt.result.status === 'rejected').map((receipt) => receipt.command)].filter(
    (command, index, all): boolean =>
      (command.action.kind === 'submit_turn' || command.action.kind === 'edit_turn') && all.findIndex((other): boolean => other.command_id === command.command_id) === index,
  )
  const entries = conversationEntries(conversation, receipts, task.conversation)
  const status = taskDisplayState(row, view?.connected ?? false)
  const disabled = busy || !draft.ready || !!session?.archived || !view?.connected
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
    <HistoryRequestContext.Provider value={historyInput}>
      <HistoryExpansionContext.Provider value={reading.expansion}>
        <div className="task-chat">
          <div className="flex shrink-0 flex-wrap gap-2">
            {groups.length && task.conversation && !conversation?.unavailable ? (
              <ForkSessionButton scope={scope} projectId={task.project_id} conversationId={task.conversation.id} turn={groups.at(-1)!.turn} label="从最近完成轮次分支" />
            ) : null}
            <GoalControls goal={task.conversation?.goal} disabled={busy || !!session?.archived || !view?.connected} message={message} error={error} send={send} />
            <SchedulesButton scope={scope} sessionId={historyInput.conversationId} />
          </div>
          <WorkflowsPanel
            key={`workflow/${scope.scopeId}/${task.project_id}/${historyInput.conversationId}`}
            input={{ ...scope, projectId: task.project_id, conversationId: historyInput.conversationId }}
          />
          <JobsPanel key={`${scope.scopeId}/${task.project_id}/${historyInput.conversationId}`} input={{ ...scope, projectId: task.project_id, conversationId: historyInput.conversationId }} />
          {modelMode === 'real' ? <ModelPicker task={task} /> : null}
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
          {outline?.length ? (
            <nav aria-label="轮次导航" className="conversation-navigation">
              <Field orientation="horizontal">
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
          <ConversationHistoryViewport reading={reading} viewportRef={viewportRef}>
            {groups
              .filter((group): boolean => !!group.messages.length || (group.turn.taskId === task.task_id && !conversation?.page?.hasLater))
              .map((group): ReactElement => (
                <ConversationTurn
                  key={group.turn.id}
                  group={group}
                  scope={scope}
                  projectId={task.project_id}
                  access={view?.projectAccess[task.project_id] ?? ''}
                  active={group.turn.taskId === task.task_id}

                  streaming={!!view?.connected && !conversation?.page?.hasLater}
                  forkable={!!conversation && !conversation.unavailable}
                  process={
                    <section aria-label={group.turn.taskId === task.task_id ? '任务详情' : `第 ${group.turn.order + 1} 轮详情`} className="task-state">
                      <ExecutionActivity scope={scope} row={row} connected={view?.connected ?? false} disabled={disabled} send={send} turn={group.turn} />
                      <p role="status" className="sr-only">
                        {group.turn.taskId === task.task_id ? phaseLabel(row, view?.connected ?? false) : ''}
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
                      {status === 'completed' ? <p className="completion-text">已完成，回复已保存在上方。</p> : null}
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
              disabled={busy || !!session?.archived || !view?.connected}
            />
          </ConversationHistoryViewport>
          <div className="conversation-dock">
            {!reading.following ? (
              <Button className="jump-to-latest" variant="outline" size="sm" onClick={reading.latest}>
                <ArrowDown data-icon="inline-start" />
                回到最新
              </Button>
            ) : null}
            {message && (busy || error || !acknowledgeInput || !receipts.some((receipt): boolean => receipt.command.command_id === commandId)) ? (
              <p className="command-feedback" role={error ? 'alert' : 'status'}>
                {message}
              </p>
            ) : null}
            {receipts.slice(0, 1).map((receipt): ReactElement => (
              <p key={receipt.command.command_id} className="command-feedback" role="status">
                {receipt.command.action.kind === 'submit_turn' && receipt.result.status === 'applied'
                  ? isCompactCommand(receipt.command.action.text)
                    ? '上下文维护请求已接收'
                    : '输入已接收并保存'
                  : `${receipt.command.action.kind === 'stop' ? '停止' : '任务请求'}：${deliveryLabels[receipt.result.status]}`}
                {receipt.result.reason ? `（${receipt.result.reason}）` : ''}
              </p>
            ))}
            {failedSubmissions.map((command): ReactElement => (
              <div key={command.command_id} className="command-feedback" role="status">
                提交失败，草稿已保留：{'text' in command.action ? command.action.text : ''}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={(): void => {
                    if ('text' in command.action) void restore(command.action.text, command.action.kind === 'submit_turn' ? command.action.chatInputId : undefined)
                  }}
                >
                  恢复失败草稿
                </Button>
              </div>
            ))}
            <ConversationQueue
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
          <ExecutionInspector scope={scope} row={row} open={detailsOpen} onOpenChange={onDetailsOpenChange} />
        </div>
      </HistoryExpansionContext.Provider>
    </HistoryRequestContext.Provider>
  )
}
