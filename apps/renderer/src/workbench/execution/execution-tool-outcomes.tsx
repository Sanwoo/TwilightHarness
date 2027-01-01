/** Expandable tool outcome list with retained results and bounded detail reads. */
import { desktopClient } from '../../app/clients/sessions.ts'
import { useReadingVisible } from '../../hooks/reading-visibility.ts'
import type { TaskTools } from '@workspace/shared/resources'
import type { LocalScopeInput } from '@workspace/shared/shell'
import type { ChildAddress } from '@workspace/shared/tasks'
import { useEffect, useState, type ReactElement } from 'react'
import { Button } from '@workspace/ui/components/button'
import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@workspace/ui/components/collapsible'
import { Skeleton } from '@workspace/ui/components/skeleton'
import { Trace, TraceIcon, TraceLine, TraceStatus, TraceTitle, type TraceStatusKind } from '@workspace/ui/components/trace'
import { ToolResultCard } from '../../plugins/plugin-runtime.tsx'
import { ProcessOutputView } from '../resources/process-output.tsx'
import { useResourceAccess } from '../resources/resource-catalog.ts'
import { ResourcePreview } from '../resources/resource-preview.tsx'
import { ResourceOpenButton } from '../resources/resource-open-button.tsx'
import { PlainCodeBlock } from '../markdown/code-block-view.tsx'
import { elapsedLabel } from './task-presentation.ts'
import { toolCancelled, toolLabels, toolStates } from './execution-status.ts'

interface ToolOutcomesProps {
  scope: LocalScopeInput
  projectId: string
  taskId: string
  taskVersion?: number | undefined
  conversationId?: string | undefined
  revision: number | undefined
  child?: ChildAddress | undefined
}

const toolTraceStatus = (tool: TaskTools[number]): TraceStatusKind => {
  const cancelled = toolCancelled(tool)
  if (cancelled) return 'cancelled'
  if (tool.status === 'completed') return 'success'
  if (tool.status === 'running' || tool.status === 'preparing') return 'running'
  if (tool.status === 'error') return 'error'
  return 'pending'
}

const useTaskTools = ({ scope, projectId, taskId, taskVersion, conversationId, revision, child }: ToolOutcomesProps) => {
  const visible = useReadingVisible()
  const [tools, setTools] = useState<TaskTools | null>(null)
  const access = useResourceAccess(projectId)
  const [loadedAccess, setLoadedAccess] = useState('')
  const [error, setError] = useState(false)
  const [retry, setRetry] = useState(0)
  const [showAll, setShowAll] = useState(false)
  const childId = child?.id
  const childAttempt = child?.attempt
  useEffect((): (() => void) | undefined => {
    if (!visible) return
    let active = true
    void desktopClient
      .getTaskTools({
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
  return { visible, tools, access, loadedAccess, error, setRetry, showAll, setShowAll }
}

interface ToolItemProps extends Omit<ToolOutcomesProps, 'revision'> {
  tool: TaskTools[number]
  visible: boolean
  loadedAccess: string
  access: string
}

const ToolOutcomeResult = ({
  tool,
  scope,
  projectId,
  taskId,
  taskVersion,
  loadedAccess,
  access,
}: Pick<ToolItemProps, 'tool' | 'scope' | 'projectId' | 'taskId' | 'taskVersion' | 'loadedAccess' | 'access'>): ReactElement =>
  tool.status === 'running' && (tool.name === 'bash' || tool.name === 'pwsh') && taskVersion !== undefined && loadedAccess === access ? (
    <ProcessOutputView key={`${tool.id}:${access}`} input={{ ...scope, projectId, taskId, taskVersion, toolId: tool.id }} />
  ) : tool.structured && loadedAccess === access ? (
    <ToolResultCard result={tool.structured} />
  ) : (
    <PlainCodeBlock ariaLabel="工具输出文本" text={tool.result ?? ''} />
  )

const ToolOutcomePreviews = ({
  tool,
  scope,
  projectId,
  taskId,
  taskVersion,
  conversationId,
  child,
  visible,
  loadedAccess,
  access,
}: Pick<ToolItemProps, 'tool' | 'scope' | 'projectId' | 'taskId' | 'taskVersion' | 'conversationId' | 'child' | 'visible' | 'loadedAccess' | 'access'>): ReactElement => (
  <>
    {!child && conversationId && taskVersion !== undefined && loadedAccess === access && tool.structured && !tool.structured.error && ['write', 'edit'].includes(tool.name) ? (
      <ResourceOpenButton scope={{ ...scope, projectId, taskId, conversationId }} resource={{ kind: 'file-change', taskId, taskVersion, id: tool.id }}>
        打开文件变更回执
      </ResourceOpenButton>
    ) : null}
    {conversationId && loadedAccess === access
      ? tool.structured?.content.map((part, index) =>
          part.type !== 'text' && part.ref.kind !== 'handle' ? (
            <ResourcePreview key={index} scope={{ ...scope, projectId, taskId, conversationId }} visible={visible} resource={{ kind: 'file', id: part.ref.fileId, version: part.ref.version }} />
          ) : null,
        )
      : null}
  </>
)

const ToolOutcomeDetails = (props: ToolItemProps): ReactElement => (
  <CollapsibleContent>
    <code>{props.tool.name}</code>
    <p>参数：{props.tool.parameters ?? '旧记录未提供可展示参数。'}</p>
    <ToolOutcomeResult {...props} />
    <ToolOutcomePreviews {...props} />
  </CollapsibleContent>
)

const ToolOutcomeItem = (props: ToolItemProps): ReactElement => {
  const { tool } = props
  const cancelled = toolCancelled(tool)
  const status = toolTraceStatus(tool)
  return (
    <TraceLine data-tool-id={tool.id} status={status}>
      <TraceIcon status={status} />
      <div className="execution-step-body min-w-0 flex-1">
        <Collapsible>
          <CollapsibleTrigger asChild>
            <Button variant="ghost" size="sm" className="tool-trigger">
              <TraceTitle className="font-normal">{toolLabels[tool.name] ?? tool.name}</TraceTitle>
              <TraceStatus status={status}>{cancelled ? (tool.structured?.error?.code === 'ABORTED_BEFORE_DISPATCH' ? '派发前取消' : '已取消') : toolStates[tool.status]}</TraceStatus>
              {tool.elapsedMs !== null ? <small>{elapsedLabel(tool.elapsedMs)}</small> : null}
            </Button>
          </CollapsibleTrigger>
          <ToolOutcomeDetails {...props} />
        </Collapsible>
      </div>
    </TraceLine>
  )
}

/** Refresh expanded tool rows in place, preserving expansion, focus and previous results during a new revision. */
export const ToolOutcomes = ({ scope, projectId, taskId, taskVersion, conversationId, revision, child }: ToolOutcomesProps): ReactElement => {
  const { visible, tools, access, loadedAccess, error, setRetry, showAll, setShowAll } = useTaskTools({ scope, projectId, taskId, taskVersion, conversationId, revision, child })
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
      <Trace className="execution-steps" aria-label="工具调用记录">
        {(showAll ? tools : tools?.slice(-5))?.map((tool): ReactElement => (
          <ToolOutcomeItem
            key={tool.id}
            tool={tool}
            scope={scope}
            projectId={projectId}
            taskId={taskId}
            taskVersion={taskVersion}
            conversationId={conversationId}
            child={child}
            visible={visible}
            loadedAccess={loadedAccess}
            access={access}
          />
        ))}
      </Trace>
      {tools && tools.length > 5 ? (
        <Button variant="ghost" size="sm" onClick={(): void => setShowAll((value): boolean => !value)}>
          {showAll ? '只显示最近 5 次' : `显示全部 ${tools.length} 次调用`}
        </Button>
      ) : null}
    </div>
  )
}
