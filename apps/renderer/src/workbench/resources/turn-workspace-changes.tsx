import type { LocalScopeInput } from '@workspace/shared/shell'
import type { ResourceContent, ResourceScope, WorkspaceChangesIndex, WorkspaceChangesSummary, WorkspaceFileDiff } from '@workspace/shared/resources'
import { Button } from '@workspace/ui/components/button'
import { Skeleton } from '@workspace/ui/components/skeleton'
import { useContext, type ReactElement } from 'react'
import { HistoryRequestContext } from '../conversation/conversation-history-context.ts'
import { useResourceAccess } from './resource-catalog.ts'
import { ResourceOpenButton } from './resource-open-button.tsx'
import { resourceFailureMessage } from './resource-state.ts'
import { localQueryKey, useLocalQuery } from '../../app/query-client.ts'
import { useWorkbench } from '../workbench-state.ts'
import { useReadingVisible } from '../../hooks/reading-visibility.ts'
import { desktopClient } from '../../app/clients/resources.ts'
import { DiffCodeBlock } from '../markdown/code-block-view.tsx'

const TurnChangesError = ({ message, onRetry }: { message: string; onRetry: () => void }): ReactElement => (
  <div className="conversation-note" role="status">
    <p>本轮工作区变化：{message}</p>
    <Button size="sm" variant="ghost" onClick={onRetry}>
      重试读取变化
    </Button>
  </div>
)

const turnChangesScope = (
  scopeId: string,
  generation: string,
  projectId: string,
  taskId: string,
  conversationId: string | undefined,
  childId: string | undefined,
  sessionId: string | undefined,
  turnId: string | undefined,
): ResourceScope | null => (conversationId && !childId && sessionId && turnId ? { scopeId, generation, projectId, taskId, conversationId } : null)

/** The answer slot resolves only the durable index; it never stores Host comparisons in Renderer persistence. */
export const TurnWorkspaceChanges = ({
  scope,
  projectId,
  taskId,
  index,
}: {
  scope: LocalScopeInput
  projectId: string
  taskId: string
  index?: WorkspaceChangesIndex | undefined
}): ReactElement | null => {
  const visible = useReadingVisible()
  const history = useContext(HistoryRequestContext)
  const conversationId = history?.conversationId
  const childId = history?.child?.id
  const sessionId = index?.sessionId
  const turnId = index?.turnId
  const openingScope: ResourceScope | null = turnChangesScope(scope.scopeId, scope.generation, projectId, taskId, conversationId, childId, sessionId, turnId)
  const access = useResourceAccess(projectId)
  const revision = useWorkbench((state) => state.catalogRevisions[taskId] ?? '')
  const key = JSON.stringify([openingScope, index, access])
  const result = useLocalQuery<ResourceContent>({
    queryKey: localQueryKey('turn-changes', scope, key, revision),
    enabled: !!openingScope && !!sessionId && !!turnId && visible,
    staleTime: Infinity,
    gcTime: 5 * 60_000,
    read: () => desktopClient.readResource({ ...openingScope!, resource: { kind: 'turn-changes', sessionId: sessionId!, id: turnId! } }),
    placeholderData: (previous, query) => (query?.queryKey[3] === key ? previous : undefined),
  })
  if (!openingScope) return null
  if (!result.data && !result.isError)
    return (
      <div role="status" aria-label="正在读取本轮工作区变化…" aria-busy="true" className="my-3 grid min-w-0 gap-2 rounded-lg border p-3">
        <div className="flex items-center justify-between gap-2" aria-hidden="true">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-4 w-20" />
        </div>
        <Skeleton className="h-3 w-2/3" aria-hidden="true" />
        <div className="grid gap-2 border-t pt-2" aria-hidden="true">
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-4 w-2/3" />
        </div>
      </div>
    )
  if (result.isError)
    return (
      <TurnChangesError
        message={resourceFailureMessage(result.error)}
        onRetry={(): void => {
          void result.refetch()
        }}
      />
    )
  if (result.data?.kind === 'turn-changes-unavailable')
    return (
      <p role="status" className="conversation-note">
        本轮工作区变化：{result.data.reason}
      </p>
    )
  return result.data?.kind === 'turn-changes' ? <WorkspaceChangesView scope={openingScope} summary={result.data.summary} /> : null
}

export const WorkspaceChangesView = ({ scope, summary }: { scope: ResourceScope; summary: WorkspaceChangesSummary }): ReactElement => (
  <section aria-label="本轮工作区变化" className="my-3 grid min-w-0 gap-2 rounded-lg border p-3">
    <p className="text-sm font-medium">
      工作区变化 · {summary.total} 个文件{' '}
      <span className="text-muted-foreground">
        +{summary.added} −{summary.deleted}
      </span>
    </p>
    <p className="text-muted-foreground text-xs">区间观察，可能包含人工及其他进程修改。Fork 不还原文件。</p>
    {summary.reason ? (
      <p role="status" className="text-muted-foreground text-xs break-words">
        {summary.reason}
      </p>
    ) : null}
    {!summary.total ? <p className="text-sm">{summary.coverage === 'git' ? '本轮捕获范围内未观察到文件变化。' : '文件工具未记录到变化；其他执行方式的变化无法确认。'}</p> : null}
    <ul className="grid gap-2">
      {summary.files.map((file, index): ReactElement => (
        <li key={file.path} className="grid gap-1 border-t pt-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="min-w-0 text-sm break-all">
              <span className="text-muted-foreground">{file.change === 'added' ? '新增' : file.change === 'deleted' ? '删除' : '修改'} · </span>
              {file.path}
            </p>
            <ResourceOpenButton scope={scope} resource={{ kind: 'turn-changes', sessionId: summary.sessionId, id: summary.turnId, file: index }}>
              查看 Diff
            </ResourceOpenButton>
          </div>
          <p className="text-muted-foreground text-xs">
            +{file.added} −{file.deleted} · {file.beforeBytes ?? '未知 / 不存在'} → {file.afterBytes ?? '未知 / 不存在'} 字节
          </p>
          {file.reason ? <p className="text-muted-foreground text-xs break-words">{file.reason}</p> : null}
        </li>
      ))}
    </ul>
    {summary.total > summary.files.length ? (
      <p role="status" className="text-xs">
        仅列出前 {summary.files.length} 个文件，共 {summary.total} 个。
      </p>
    ) : null}
  </section>
)

export const WorkspaceDiffView = ({ comparison }: { comparison: WorkspaceFileDiff }): ReactElement => (
  <section aria-label={`文件 Diff：${comparison.file.path}`} className="grid min-w-0 gap-2">
    <p className="text-sm font-medium break-all">{comparison.file.path}</p>
    {comparison.reason ? (
      <p role="status" className="text-muted-foreground text-xs break-words">
        {comparison.reason}
      </p>
    ) : null}
    {comparison.kind === 'text' ? <DiffCodeBlock text={comparison.diff || '内容未变化（仅文件元数据改变）'} ariaLabel="轮前与轮后 Diff" className="max-h-96 overflow-y-auto" /> : null}
  </section>
)
