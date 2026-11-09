import { useContext, useEffect, useMemo, useState, type ReactElement } from 'react'
import { resourceKey, type LocalScopeInput, type Resource, type ResourceList, type ResourceScope } from '@workspace/contracts'
import { Button } from '@workspace/ui/components/button'
import { HistoryRequestContext } from '../conversation/conversation-history-context.ts'
import { loadResourceSession, openResource, resourceFailureMessage } from './resource-state.ts'
import { useResourceAccess } from './resource-catalog.ts'
import { useWorkbench } from '../app/workbench-state.ts'

/** Opening always goes through main; copying a registered path grants no filesystem access. */
export const PresentedFileActions = ({ scope, resource, path, preview = false }: { scope: ResourceScope; resource: Resource; path: string; preview?: boolean }): ReactElement => {
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const act = async (action: 'preview' | 'copy' | 'open'): Promise<void> => {
    setBusy(true)
    setNotice('')
    try {
      if (action === 'copy') {
        await window.harness!.copyMessage({ text: path })
        setNotice('路径已复制')
      } else if (action === 'open') {
        await window.harness!.openSourceFile({ ...scope, resource })
        setNotice('已用系统应用打开')
      } else {
        await loadResourceSession(scope)
        openResource(scope, resource)
      }
    } catch (error: unknown) {
      setNotice(resourceFailureMessage(error))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      {preview ? (
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={(): void => {
            void act('preview')
          }}
        >
          预览
        </Button>
      ) : null}
      <Button
        size="sm"
        variant="ghost"
        disabled={busy}
        onClick={(): void => {
          void act('copy')
        }}
      >
        复制路径
      </Button>
      <Button
        size="sm"
        variant="ghost"
        disabled={busy}
        onClick={(): void => {
          void act('open')
        }}
      >
        用系统应用打开
      </Button>
      {notice ? (
        <span role="status" className="text-muted-foreground text-xs">
          {notice}
        </span>
      ) : null}
    </div>
  )
}

/** Cards are a projection of successful declarations owned by this exact Session and Turn. */
export const PresentedFiles = ({ scope, projectId, taskId, turnId }: { scope: LocalScopeInput; projectId: string; taskId: string; turnId: string }): ReactElement | null => {
  const history = useContext(HistoryRequestContext)
  const conversationId = history?.conversationId
  const childId = history?.child?.id
  const childAttempt = history?.child?.attempt
  const taskVersion = history?.taskVersion
  const input = useMemo(
    () =>
      conversationId
        ? {
            scopeId: scope.scopeId,
            generation: scope.generation,
            projectId,
            conversationId,
            taskId,
            turnId,
            ...(childId !== undefined && childAttempt !== undefined ? { child: { id: childId, attempt: childAttempt }, taskVersion } : {}),
          }
        : null,
    [scope.scopeId, scope.generation, projectId, conversationId, childId, childAttempt, taskVersion, taskId, turnId],
  )
  const access = useResourceAccess(projectId)
  const revision = useWorkbench((state) => (input ? (state.catalogRevisions[input.taskId] ?? '') : ''))
  const key = JSON.stringify([input, access])
  const [result, setResult] = useState<{ key: string; items: ResourceList; error: string }>({ key: '', items: [], error: '' })
  const [retry, setRetry] = useState(0)
  useEffect((): (() => void) | undefined => {
    if (!input) return
    let active = true
    void window
      .harness!.listPresentedFiles(input)
      .then((items): void => {
        if (active) setResult({ key, items, error: '' })
      })
      .catch((error: unknown): void => {
        if (active) setResult({ key, items: [], error: resourceFailureMessage(error) })
      })
    return (): void => {
      active = false
    }
  }, [input, key, revision, retry])
  if (!input || result.key !== key) return null
  if (result.error)
    return (
      <p role="status">
        文件登记读取失败。
        <Button size="sm" variant="ghost" onClick={(): void => setRetry(retry + 1)}>
          重试
        </Button>
      </p>
    )
  if (!result.items.length) return null
  const openingScope: ResourceScope = { ...scope, projectId, conversationId: input.conversationId, taskId }
  return (
    <div className="my-3 grid gap-2" aria-label="会话文件">
      {result.items.map((item): ReactElement => (
        <article key={resourceKey(item.resource)} className="rounded-lg border p-3" aria-label={`登记文件：${item.title}`}>
          <p className="text-sm font-medium">{item.title}</p>
          {item.presented?.description ? <p className="my-1 text-sm">{item.presented.description}</p> : null}
          <p className="text-muted-foreground my-2 text-xs break-all" title={item.presented?.path}>
            {item.presented?.path}
          </p>
          <PresentedFileActions scope={openingScope} resource={item.resource} path={item.presented!.path} preview />
        </article>
      ))}
    </div>
  )
}
