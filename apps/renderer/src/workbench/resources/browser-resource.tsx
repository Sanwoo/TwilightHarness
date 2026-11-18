import type { BrowserControl, BrowserImage, BrowserView, ResourceScope } from '@workspace/shared'
import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { Button } from '@workspace/ui/components/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@workspace/ui/components/empty'
import { Skeleton } from '@workspace/ui/components/skeleton'
import { useRef, useState, type ReactElement } from 'react'
import { useVisiblePolling } from '../../hooks/use-visible-polling.ts'
import { useResourceAccess } from './resource-catalog.ts'
import { openResource, resourceFailureMessage } from './resource-state.ts'

interface BrowserResourceProps {
  scope: ResourceScope
  visible: boolean
  owner?: string
}
export const BrowserResource = (props: BrowserResourceProps): ReactElement => {
  const access = useResourceAccess(props.scope.projectId)
  const { scopeId, generation, projectId, conversationId, taskId } = props.scope
  const identity = JSON.stringify([scopeId, generation, projectId, conversationId, taskId, props.owner, access])
  return <BrowserPanel key={identity} {...props} identity={identity} />
}
const BrowserPanel = ({ scope, visible, owner, identity }: BrowserResourceProps & { identity: string }): ReactElement => {
  const { scopeId, generation, projectId, conversationId, taskId } = scope
  const [preview, setPreview] = useState<{ id: string; key: string; image: BrowserImage } | null>(null)
  const [snapshot, setSnapshot] = useState<{ key: string; view: BrowserView } | null>(null)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null)
  const [operationFailure, setOperationFailure] = useState<{ key: string; message: string } | null>(null)
  const [refresh, setRefresh] = useState(0)
  const key = JSON.stringify([identity, refresh])
  const view = snapshot?.key === key ? snapshot.view : null
  const readError = failure?.key === key ? failure.message : ''
  const error = operationFailure?.key === identity && operationFailure.message ? operationFailure.message : readError
  const setError = (message: string): void => setFailure({ key, message })
  const setOperationError = (message: string): void => setOperationFailure({ key: identity, message })
  const setView = (view: BrowserView): void => {
    setSnapshot({ key, view })
    setError('')
  }
  const version = useRef(0)
  useVisiblePolling(
    key,
    1500,
    async () => {
      const started = version.current
      try {
        const next = await window.harness!.getBrowserView({ scopeId, generation, projectId, conversationId, taskId, ...(owner ? { owner } : {}) })
        return { started, next }
      } catch (error) {
        return { started, error: resourceFailureMessage(error) }
      }
    },
    (result) => {
      if (result.started !== version.current) return
      if (result.next) setView(result.next)
      else setError(result.error)
    },
    (failure) => setError(resourceFailureMessage(failure)),
    visible,
  )
  const control = async (action: BrowserControl['action']): Promise<void> => {
    setBusy(true)
    setOperationError('')
    try {
      const next = await window.harness!.controlBrowser({ ...scope, ...(owner ? { owner } : {}), action })
      version.current++
      setView(next)
    } catch (failure: unknown) {
      setOperationError(resourceFailureMessage(failure))
    } finally {
      setBusy(false)
    }
  }
  const showImage = async (id: string): Promise<void> => {
    setBusy(true)
    setOperationError('')
    try {
      setPreview({ id, key, image: await window.harness!.getBrowserImage({ ...scope, ...(owner ? { owner } : {}), id }) })
    } catch (failure: unknown) {
      setOperationError(resourceFailureMessage(failure))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section aria-label="浏览器资源" className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={busy || !view?.available || view.paused}
          onClick={(): void => {
            void control('takeover')
          }}
        >
          暂停并接管
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={busy || !view?.available || !view.paused || view.busy || view.reason === 'session_lost' || view.actionState === 'unknown'}
          onClick={(): void => {
            void control('resume')
          }}
        >
          交还控制
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={busy || !view?.available || view.paused || view.busy}
          onClick={(): void => {
            void control('screenshot')
          }}
        >
          截图
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={busy || !view?.available}
          onClick={(): void => {
            void control('close')
          }}
        >
          关闭浏览器
        </Button>
        <Button variant="ghost" size="sm" disabled={busy} onClick={(): void => setRefresh((value) => value + 1)}>
          刷新
        </Button>
      </div>
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {!view && !error ? <Skeleton className="h-20 w-full" /> : null}
      {view?.paused && view.available ? (
        <Alert>
          <AlertDescription>
            {view.busy
              ? '正在等待在途动作结束，暂不可操作浏览器。'
              : view.actionState === 'unknown'
                ? '动作结果未知，请本机核验后结束此浏览器。'
                : '自动操作已暂停。请在本机 Chromium 完成处理后交还控制。'}
          </AlertDescription>
        </Alert>
      ) : null}
      {view && !view.available ? (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>浏览器未连接</EmptyTitle>
            <EmptyDescription>开启设置并授权项目后，可由会话打开浏览器。重启不会恢复页面或登录状态。</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : null}
      {view?.tabs.length ? (
        <ul aria-label="浏览器标签页" className="flex flex-col gap-2">
          {view.tabs.map((tab) => (
            <li key={tab.page} className="min-w-0 rounded-lg border p-4">
              <p className="font-medium wrap-anywhere">
                {tab.active ? '当前 · ' : ''}
                {tab.title || '页面'}
              </p>
              <p className="text-muted-foreground text-xs break-all">{tab.url || tab.page}</p>
            </li>
          ))}
        </ul>
      ) : null}
      {view?.screenshots.length ? (
        <div className="flex flex-col gap-2">
          <p className="font-medium">截图</p>
          {view.screenshots.map((image, index) => (
            <Button
              key={`${image.fileId}:${index}`}
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={(): void => {
                void showImage(image.fileId)
              }}
            >
              查看截图 {index + 1}
            </Button>
          ))}
        </div>
      ) : null}
      {preview && preview.key === key && view?.screenshots.some((image) => image.fileId === preview.id) ? (
        <img alt="浏览器截图预览" className="max-w-full rounded border" src={`data:${preview.image.mediaType};base64,${preview.image.data}`} />
      ) : null}
      {view?.downloads.length ? (
        <div className="flex flex-col gap-2">
          <p className="font-medium">已完成下载</p>
          {view.downloads.map((file) => (
            <div key={file.id} className="flex min-w-0 flex-col gap-1">
              <Button
                variant="outline"
                size="sm"
                className="h-auto min-h-8 justify-start py-2 text-left wrap-anywhere whitespace-normal"
                onClick={(): void => openResource(scope, { kind: 'workspace-file', id: file.id })}
              >
                {file.name} · {file.bytes} 字节
              </Button>
              <p className="text-muted-foreground text-xs break-all">{file.path}</p>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  )
}
