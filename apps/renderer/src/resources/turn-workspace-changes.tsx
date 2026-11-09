import { useContext, useEffect, useMemo, useState, type ReactElement } from 'react'
import type { LocalScopeInput, Resource, ResourceContent, ResourceScope, WorkspaceChangesIndex, WorkspaceChangesSummary, WorkspaceFileDiff } from '@workspace/contracts'
import { Button } from '@workspace/ui/components/button'
import { HistoryRequestContext } from '../conversation/conversation-history-context.ts'
import { loadResourceSession, openResource, resourceFailureMessage } from './resource-state.ts'
import { useResourceAccess } from './resource-catalog.ts'

export const ResourceOpenButton = ({ scope, resource, children }: { scope: ResourceScope; resource: Resource; children: string }): ReactElement => {
  const [error, setError] = useState('')
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        onClick={(): void => {
          setError('')
          void loadResourceSession(scope)
            .then((): void => openResource(scope, resource))
            .catch((error: unknown): void => setError(resourceFailureMessage(error)))
        }}
      >
        {children}
      </Button>
      {error ? (
        <p role="status" className="text-sm">
          {error}
        </p>
      ) : null}
    </>
  )
}

/** The answer slot resolves only the durable index; it never stores Host comparisons in Renderer persistence. */
export const TurnWorkspaceChanges = ({ scope, projectId, taskId, index }: { scope: LocalScopeInput; projectId: string; taskId: string; index?: WorkspaceChangesIndex }): ReactElement | null => {
  const history = useContext(HistoryRequestContext)
  const conversationId = history?.conversationId
  const childId = history?.child?.id
  const sessionId = index?.sessionId
  const turnId = index?.turnId
  const openingScope = useMemo(
    (): ResourceScope | null =>
      conversationId && !childId && sessionId && turnId
        ? {
            scopeId: scope.scopeId,
            generation: scope.generation,
            projectId,
            taskId,
            conversationId,
          }
        : null,
    [scope.scopeId, scope.generation, projectId, taskId, conversationId, childId, sessionId, turnId],
  )
  const access = useResourceAccess(projectId)
  const [result, setResult] = useState<{ key: string; content?: ResourceContent; error?: string }>({ key: '' })
  const [retry, setRetry] = useState(0)
  const query = JSON.stringify([openingScope, index, access, retry])
  useEffect((): (() => void) | undefined => {
    if (!openingScope || !sessionId || !turnId) return
    let active = true
    void window
      .harness!.readResource({ ...openingScope, resource: { kind: 'turn-changes', sessionId, id: turnId } })
      .then((content): void => {
        if (active) setResult({ key: query, content })
      })
      .catch((error: unknown): void => {
        if (active) setResult({ key: query, error: resourceFailureMessage(error) })
      })
    return (): void => {
      active = false
    }
  }, [openingScope, sessionId, turnId, query])
  if (!openingScope) return null
  if (result.key !== query)
    return (
      <p role="status" className="conversation-note">
        正在读取本轮工作区变化…
      </p>
    )
  if (result.error)
    return (
      <div className="conversation-note" role="status">
        <p>本轮工作区变化：{result.error}</p>
        <Button size="sm" variant="ghost" onClick={(): void => setRetry(retry + 1)}>
          重试读取变化
        </Button>
      </div>
    )
  if (result.content?.kind === 'turn-changes-unavailable')
    return (
      <p role="status" className="conversation-note">
        本轮工作区变化：{result.content.reason}
      </p>
    )
  return result.content?.kind === 'turn-changes' ? <WorkspaceChangesView scope={openingScope} summary={result.content.summary} /> : null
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
    {comparison.kind === 'text' ? (
      <pre className="overflow-auto text-xs" aria-label="轮前与轮后 Diff">
        {comparison.diff || '内容未变化（仅文件元数据改变）'}
      </pre>
    ) : null}
  </section>
)
