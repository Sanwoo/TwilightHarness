import type { ConversationTurnDisplay } from '@workspace/shared/resources'
import type { LocalScopeInput } from '@workspace/shared/shell'
import type { TaskCommand, TaskViewRow, TurnExecution, TurnOutcome } from '@workspace/shared/tasks'
import { ChevronDown } from 'lucide-react'
import { useState, type ReactElement } from 'react'
import { Button } from '@workspace/ui/components/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@workspace/ui/components/collapsible'
import { Trace, TraceIcon, TraceLine, TraceTitle, type TraceStatusKind } from '@workspace/ui/components/trace'
import { useWorkbench } from '../workbench-state.ts'
import { SubagentDirectoryContent } from '../sessions/subagent-directory-parts.tsx'
import { phaseLabel, taskDisplayState } from '../sessions/task-label.ts'
import { ModelRetryStatus } from './model-retry-status.tsx'
import { ToolOutcomes } from './execution-tool-outcomes.tsx'
export { ToolOutcomes }
import { childPhaseLabels, elapsedLabel } from './task-presentation.ts'

const outcomeLabels = {
  completed: '已回复',
  tool_completed: '已完成工作',
  error: '执行失败',
  cancelled: '已停止',
  aborted: '本轮已取消',
  length: '达到输出上限',
  empty: '未产生回复',
  blocked: '执行已暂停',
  interrupted: '执行已中断',
  forked: '于分支截点结束',
}

const outcomeTraceStatuses: Record<TurnOutcome, TraceStatusKind> = {
  completed: 'success',
  tool_completed: 'success',
  error: 'error',
  length: 'error',
  empty: 'error',
  cancelled: 'cancelled',
  aborted: 'cancelled',
  interrupted: 'cancelled',
  blocked: 'pending',
  forked: 'pending',
}

const traceStatusFor = (status: string, outcome: TurnOutcome | undefined): TraceStatusKind => {
  if (status === 'requires_review') return 'error'
  if (outcome) return outcomeTraceStatuses[outcome]
  if (status === 'completed') return 'success'
  if (status === 'running' || status === 'stopping') return 'running'
  if (status === 'error') return 'error'
  if (status === 'cancelled') return 'cancelled'
  return 'pending'
}

const ExecutionHeader = ({
  current,
  row,
  connected,
  turn,
  status,
  execution,
  open,
  traceStatus,
}: {
  current: boolean
  row: TaskViewRow
  connected: boolean
  turn: ConversationTurnDisplay
  status: string
  execution: TurnExecution | undefined
  open: boolean
  traceStatus: TraceStatusKind
}): ReactElement => (
  <CollapsibleTrigger asChild>
    <Button variant="ghost" className="execution-trigger" aria-label={current ? '查看执行过程' : `查看第 ${turn.order + 1} 轮执行过程`}>
      <TraceIcon status={traceStatus} className="mt-0" />
      <TraceTitle className="font-normal">
        {status === 'stopping' ? '正在收敛' : execution?.outcome ? outcomeLabels[execution.outcome] : current ? phaseLabel(row, connected) : (childPhaseLabels[turn.phase] ?? turn.phase)}
      </TraceTitle>
      {execution?.stepCount ? <span className="execution-duration">{execution.stepCount} 个步骤</span> : null}
      {execution?.requestCount ? <span className="execution-duration">{execution.requestCount} 次模型请求</span> : null}
      {turn.toolCount ? (
        <span className="execution-duration">
          {turn.completedTools}/{turn.toolCount} 次调用
        </span>
      ) : null}
      <span className="execution-duration">{turn.elapsedMs === null ? '耗时未知' : elapsedLabel(turn.elapsedMs)}</span>
      <ChevronDown data-icon="inline-end" className={open ? 'execution-chevron rotate-180' : 'execution-chevron'} />
    </Button>
  </CollapsibleTrigger>
)

/** Keep a compact process summary in the conversation and fetch bounded tool details only when expanded. */
export const ExecutionActivity = ({
  scope,
  row,
  connected,
  disabled,
  send,
  turn,
}: {
  scope: LocalScopeInput
  row: TaskViewRow
  connected: boolean
  disabled: boolean
  send: (action: TaskCommand['action']) => Promise<boolean>
  turn: ConversationTurnDisplay
}): ReactElement => {
  const [open, setOpen] = useState(false)
  const current = turn.taskId === row.task.task_id
  const revision = useWorkbench((state) => state.snapshot?.localTasks.find((item): boolean => item.taskId === turn.taskId)?.revision)
  const status = current ? taskDisplayState(row, connected) : turn.execution?.status === 'stopping' ? 'stopping' : turn.phase
  const execution = current ? (row.task.execution ?? turn.execution) : turn.execution
  const traceStatus = traceStatusFor(status, execution?.outcome)
  return (
    <div className="execution-activity" data-session-id={execution?.sessionId} data-turn-status={execution?.status} data-turn-outcome={execution?.outcome}>
      <Trace className="execution-process">
        <TraceLine status={traceStatus}>
          <div className="min-w-0 flex-1">
            <Collapsible open={open} onOpenChange={setOpen}>
              <ExecutionHeader current={current} row={row} connected={connected} turn={turn} status={status} execution={execution} open={open} traceStatus={traceStatus} />
              <CollapsibleContent>
                <ToolOutcomes
                  key={`${turn.taskId}/${turn.taskVersion}`}
                  scope={scope}
                  projectId={row.task.project_id}
                  taskId={turn.taskId}
                  taskVersion={turn.taskVersion}
                  conversationId={row.task.conversation?.id}
                  revision={current ? revision : turn.revision}
                />
              </CollapsibleContent>
            </Collapsible>
          </div>
        </TraceLine>
      </Trace>
      <ModelRetryStatus
        execution={execution}
        disabled={disabled || !connected}
        stop={
          current
            ? (): void => {
                void send({ kind: 'stop' })
              }
            : undefined
        }
      />
      <SubagentDirectoryContent scope={scope} row={row} turn={turn} disabled={disabled} send={send} visible={current || open} />
    </div>
  )
}
