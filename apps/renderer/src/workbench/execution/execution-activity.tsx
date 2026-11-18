import { useReadingVisible } from '../../hooks/reading-visibility.ts'
import type { ConversationTurnDisplay, LocalScopeInput, TaskCommand, TaskTools, TaskViewRow } from '@workspace/shared'
import { Check, ChevronDown, Circle, CircleAlert, LoaderCircle } from 'lucide-react'
import { useEffect, useState, type ReactElement } from 'react'
import { ToolResultCard } from '../../plugins/plugin-runtime.tsx'
import { ProcessOutputView } from '../resources/process-output.tsx'
import { useResourceAccess } from '../resources/resource-catalog.ts'
import { ResourcePreview } from '../resources/resource-preview.tsx'
import { SubagentDirectory } from '../sessions/subagent-directory.tsx'

import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { Badge } from '@workspace/ui/components/badge'
import { Button } from '@workspace/ui/components/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@workspace/ui/components/collapsible'
import { Skeleton } from '@workspace/ui/components/skeleton'
import { useWorkbench } from '../workbench-state.ts'
import { ResourceOpenButton } from '../resources/resource-open-button.tsx'
import { phaseLabel, taskDisplayState } from '../sessions/task-label.ts'
import { ModelRetryStatus } from './model-retry-status.tsx'
import { childPhaseLabels, elapsedLabel, isCancelledToolError } from './task-presentation.ts'

const toolLabels: Record<string, string> = {
  search_text: '搜索资料',
  web_search: '搜索网页',
  web_fetch: '抓取网页',
  read_text: '读取文本',
  submit_text_draft: '保存回复',
  ask_user_question: '请求你的回答',
  review: '请求正文评审',
  todo_write: '更新执行清单',
  delegate_batch: '分派子任务',
  browser: '操作浏览器',
  read_skill: '加载技能',
  discover_tools: '查找工具',
  enable_tools: '启用工具',
  bash: 'Bash 命令',
  pwsh: 'PowerShell 命令',
  run_code: '运行 Node 程序',
  workflow: '执行 Workflow',
}
const toolStates: Record<TaskTools[number]['status'], string> = {
  pending: '结果未知',
  preparing: '准备中',
  running: '执行中',
  completed: '成功',
  error: '失败',
  unknown: '结果未知',
  not_started: '未开始',
}
const toolCancelled = (tool: TaskTools[number]): boolean => isCancelledToolError(tool.structured?.error?.code)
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

/** Render a semantic status icon; pending records do not imply an unacknowledged effect has completed. */
const StatusIcon = ({ status }: { status: string }): ReactElement =>
  status === 'completed' ? (
    <Check aria-hidden="true" />
  ) : status === 'running' || status === 'stopping' ? (
    <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" />
  ) : status === 'error' || status === 'requires_review' ? (
    <CircleAlert aria-hidden="true" />
  ) : (
    <Circle aria-hidden="true" />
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
  return (
    <div className="execution-activity" data-session-id={execution?.sessionId} data-turn-status={execution?.status} data-turn-outcome={execution?.outcome}>
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger asChild>
          <Button variant="ghost" className="execution-trigger" aria-label={current ? '查看执行过程' : `查看第 ${turn.order + 1} 轮执行过程`}>
            <StatusIcon status={status} />
            <span>
              {status === 'stopping' ? '正在收敛' : execution?.outcome ? outcomeLabels[execution.outcome] : current ? phaseLabel(row, connected) : (childPhaseLabels[turn.phase] ?? turn.phase)}
            </span>
            {execution?.stepCount ? <span className="execution-duration">{execution.stepCount} 个步骤</span> : null}
            {execution?.requestCount ? <span className="execution-duration">{execution.requestCount} 次模型请求</span> : null}
            {turn.toolCount ? (
              <span className="execution-duration">
                {turn.completedTools}/{turn.toolCount} 次调用
              </span>
            ) : null}
            <span className="execution-duration">{turn.elapsedMs === null ? '耗时未知' : elapsedLabel(turn.elapsedMs)}</span>
            <ChevronDown data-icon="inline-end" className={open ? 'rotate-180' : undefined} />
          </Button>
        </CollapsibleTrigger>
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
      <SubagentDirectory scope={scope} row={row} turn={turn} disabled={disabled} send={send} />
    </div>
  )
}

/** Refresh expanded tool rows in place, preserving expansion, focus and previous results during a new revision. */
export const ToolOutcomes = ({
  scope,
  projectId,
  taskId,
  taskVersion,
  conversationId,
  revision,
  child,
}: {
  scope: LocalScopeInput
  projectId: string
  taskId: string
  taskVersion?: number
  conversationId?: string
  revision: number | undefined
  child?: import('@workspace/shared').ChildAddress
}): ReactElement => {
  const visible = useReadingVisible()
  const [tools, setTools] = useState<TaskTools | null>(null)
  const access = useResourceAccess(projectId)
  const [loadedAccess, setLoadedAccess] = useState('')
  const [error, setError] = useState(false)
  const [retry, setRetry] = useState(0)
  const [showAll, setShowAll] = useState(false)
  const childId = child?.id,
    childAttempt = child?.attempt
  useEffect((): (() => void) | undefined => {
    if (!visible) return
    let active = true
    void window
      .harness!.getTaskTools({
        scopeId: scope.scopeId,
        generation: scope.generation,
        projectId,
        taskId,
        ...(conversationId ? { conversationId } : {}),
        ...(taskVersion === undefined ? {} : { taskVersion }),
        ...(childId !== undefined && childAttempt !== undefined ? { child: { id: childId, attempt: childAttempt } } : {}),
      })
      .then((rows): void => {
        if (active) {
          setTools(rows)
          setLoadedAccess(access)
          setError(false)
        }
      })
      .catch((): void => {
        if (active) {
          setError(true)
          if (childId) setTools(null)
        }
      })
    return (): void => {
      active = false
    }
  }, [scope.scopeId, scope.generation, projectId, taskId, taskVersion, conversationId, revision, retry, childId, childAttempt, access, visible])
  return (
    <div>
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>
            工具明细读取失败，先前结果已保留。
            <Button variant="link" onClick={(): void => setRetry((value): number => value + 1)}>
              重试读取
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {!tools && !error ? (
        <div role="status" aria-label="正在读取工具明细" className="flex flex-col gap-3 p-4">
          <Skeleton className="h-5 w-3/4" />
          <Skeleton className="h-5 w-1/2" />
        </div>
      ) : null}
      {tools?.length === 0 ? <p className="execution-note">尚无已保存的工具调用。</p> : null}
      <ol className="execution-steps" aria-label="工具调用记录">
        {(showAll ? tools : tools?.slice(-5))?.map((tool): ReactElement => (
          <li key={tool.id} data-tool-id={tool.id}>
            <StatusIcon status={toolCancelled(tool) ? 'cancelled' : tool.status} />
            <Collapsible className="execution-step-body">
              <CollapsibleTrigger asChild>
                <Button variant="ghost" size="sm" className="tool-trigger">
                  <span>{toolLabels[tool.name] ?? tool.name}</span>
                  <Badge variant={tool.status === 'error' && !toolCancelled(tool) ? 'destructive' : 'secondary'}>
                    {toolCancelled(tool) ? (tool.structured?.error?.code === 'ABORTED_BEFORE_DISPATCH' ? '派发前取消' : '已取消') : toolStates[tool.status]}
                  </Badge>
                  {tool.elapsedMs !== null ? <small>{elapsedLabel(tool.elapsedMs)}</small> : null}
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent>
                <code>{tool.name}</code>
                <p>参数：{tool.parameters ?? '旧记录未提供可展示参数。'}</p>
                {tool.status === 'running' && (tool.name === 'bash' || tool.name === 'pwsh') && taskVersion !== undefined && loadedAccess === access ? (
                  <ProcessOutputView key={`${tool.id}:${access}`} input={{ ...scope, projectId, taskId, taskVersion, toolId: tool.id }} />
                ) : tool.structured && loadedAccess === access ? (
                  <ToolResultCard result={tool.structured} />
                ) : (
                  <p>{tool.result}</p>
                )}
                {!child && conversationId && taskVersion !== undefined && loadedAccess === access && tool.structured && !tool.structured.error && ['write', 'edit'].includes(tool.name) ? (
                  <ResourceOpenButton scope={{ ...scope, projectId, taskId, conversationId }} resource={{ kind: 'file-change', taskId, taskVersion, id: tool.id }}>
                    打开文件变更回执
                  </ResourceOpenButton>
                ) : null}
                {conversationId && loadedAccess === access
                  ? tool.structured?.content.map((part, index) =>
                      part.type !== 'text' && part.ref.kind !== 'handle' ? (
                        <ResourcePreview
                          key={index}
                          scope={{ ...scope, projectId, taskId, conversationId }}
                          visible={visible}
                          resource={{ kind: 'file', id: part.ref.fileId, version: part.ref.version }}
                        />
                      ) : null,
                    )
                  : null}
              </CollapsibleContent>
            </Collapsible>
          </li>
        ))}
      </ol>
      {tools && tools.length > 5 ? (
        <Button variant="ghost" size="sm" onClick={(): void => setShowAll((value): boolean => !value)}>
          {showAll ? '只显示最近 5 次' : `显示全部 ${tools.length} 次调用`}
        </Button>
      ) : null}
    </div>
  )
}
