import type { BrowserControl, BrowserView } from '@workspace/shared/capabilities'
import type { ResourceScope } from '@workspace/shared/resources'
import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { Button } from '@workspace/ui/components/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@workspace/ui/components/empty'
import { Skeleton } from '@workspace/ui/components/skeleton'
import type { ReactElement } from 'react'
import { useResourceAccess } from './resource-catalog.ts'
import { openResource } from './resource-state.ts'
import { useBrowserPanel } from './browser-resource-state.ts'

interface BrowserResourceProps {
  scope: ResourceScope
  visible: boolean
  owner?: string | undefined
}

/** Bind browser resource state to its live authorization identity. */
export const BrowserResource = (props: BrowserResourceProps): ReactElement => {
  const access = useResourceAccess(props.scope.projectId)
  const { scopeId, generation, projectId, conversationId, taskId } = props.scope
  const identity = JSON.stringify([scopeId, generation, projectId, conversationId, taskId, props.owner, access])
  return <BrowserPanel key={identity} {...props} identity={identity} />
}

const BrowserControls = ({
  view,
  busy,
  onControl,
  onRefresh,
}: {
  view: BrowserView | null
  busy: boolean
  onControl: (action: BrowserControl['action']) => void
  onRefresh: () => void
}): ReactElement => (
  <div className="flex flex-wrap gap-2">
    <Button variant="outline" size="sm" disabled={busy || !view?.available || view.paused} onClick={(): void => onControl('takeover')}>
      暂停并接管
    </Button>
    <Button
      variant="outline"
      size="sm"
      disabled={busy || !view?.available || !view.paused || view.busy || view.reason === 'session_lost' || view.actionState === 'unknown'}
      onClick={(): void => onControl('resume')}
    >
      交还控制
    </Button>
    <Button variant="outline" size="sm" disabled={busy || !view?.available || view.paused || view.busy} onClick={(): void => onControl('screenshot')}>
      截图
    </Button>
    <Button variant="ghost" size="sm" disabled={busy || !view?.available} onClick={(): void => onControl('close')}>
      关闭浏览器
    </Button>
    <Button variant="ghost" size="sm" disabled={busy} onClick={onRefresh}>
      刷新
    </Button>
  </div>
)

const BrowserNotices = ({ view, error }: { view: BrowserView | null; error: string }): ReactElement => (
  <>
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
          <EmptyDescription>开启“浏览器操作”设置后，可由会话打开浏览器。重启不会恢复页面或登录状态。</EmptyDescription>
        </EmptyHeader>
      </Empty>
    ) : null}
  </>
)

const BrowserTabs = ({ tabs }: { tabs: BrowserView['tabs'] | undefined }): ReactElement | null =>
  tabs?.length ? (
    <ul aria-label="浏览器标签页" className="flex flex-col gap-2">
      {tabs.map((tab) => (
        <li key={tab.page} className="min-w-0 rounded-lg border p-4">
          <p className="font-medium wrap-anywhere">
            {tab.active ? '当前 · ' : ''}
            {tab.title || '页面'}
          </p>
          <p className="text-muted-foreground text-xs break-all">{tab.url || tab.page}</p>
        </li>
      ))}
    </ul>
  ) : null

const BrowserScreenshots = ({ screenshots, busy, onShowImage }: { screenshots: BrowserView['screenshots'] | undefined; busy: boolean; onShowImage: (id: string) => void }): ReactElement | null =>
  screenshots?.length ? (
    <div className="flex flex-col gap-2">
      <p className="font-medium">截图</p>
      {screenshots.map((image, index) => (
        <Button key={`${image.fileId}:${index}`} variant="outline" size="sm" disabled={busy} onClick={(): void => onShowImage(image.fileId)}>
          查看截图 {index + 1}
        </Button>
      ))}
    </div>
  ) : null

const BrowserDownloads = ({ scope, downloads }: { scope: ResourceScope; downloads: BrowserView['downloads'] | undefined }): ReactElement | null =>
  downloads?.length ? (
    <div className="flex flex-col gap-2">
      <p className="font-medium">已完成下载</p>
      {downloads.map((file) => (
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
  ) : null

const BrowserPanel = ({ scope, visible, owner, identity }: BrowserResourceProps & { identity: string }): ReactElement => {
  const { view, error, busy, preview, key, control, showImage, refresh } = useBrowserPanel(scope, owner, visible, identity)
  return (
    <section aria-label="浏览器资源" className="flex min-w-0 flex-col gap-4">
      <BrowserControls view={view} busy={busy} onControl={(action): void => void control(action)} onRefresh={refresh} />
      <BrowserNotices view={view} error={error} />
      <BrowserTabs tabs={view?.tabs} />
      <BrowserScreenshots screenshots={view?.screenshots} busy={busy} onShowImage={(id): void => void showImage(id)} />
      {preview && preview.key === key && view?.screenshots.some((image) => image.fileId === preview.id) ? (
        <img alt="浏览器截图预览" className="max-w-full rounded border" src={`data:${preview.image.mediaType};base64,${preview.image.data}`} />
      ) : null}
      <BrowserDownloads scope={scope} downloads={view?.downloads} />
    </section>
  )
}
