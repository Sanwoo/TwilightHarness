import { desktopClient } from '../../../app/clients/sessions.ts'
import { imageAdmissionLimits, type ResourceContent } from '@workspace/shared/resources'
import { useResourceAccess } from '../../resources/resource-catalog.ts'
import { useEffect, useEffectEvent, useState, type ReactElement } from 'react'
import { Paperclip, RotateCcw, X } from 'lucide-react'
import { Button } from '@workspace/ui/components/button'
import { Badge } from '@workspace/ui/components/badge'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@workspace/ui/components/dialog'
import { Skeleton } from '@workspace/ui/components/skeleton'
import type { ChatAttachment, ChatReference, ChatScope } from '@workspace/shared/sessions'
import { useDialogReturnFocus } from '../../../hooks/use-dialog-return-focus.ts'
import { PlainCodeBlock } from '../../markdown/code-block-view.tsx'

/** Show the same durable attachment facts in drafts and sent messages. */
export const ChatAttachmentList = ({
  items,
  remove,
  retry,
  open,
}: {
  items: ChatAttachment[]
  remove?: (id: string) => void
  retry?: (id: string) => void
  open: (reference: ChatReference) => void
}): ReactElement | null =>
  items.length ? (
    <div className="chat-attachments" aria-label="附件">
      {items.map((item): ReactElement => (
        <div key={item.id} className="chat-attachment" data-state={item.state}>
          <div className="min-w-0 flex-1">
            <Button
              type="button"
              variant="link"
              className="max-w-full justify-start truncate p-0"
              disabled={!item.file || item.state !== 'ready'}
              onClick={(): void => {
                if (item.file) open(item.file)
              }}
            >
              {item.name}
            </Button>
            <div>
              <Badge variant={item.state === 'failed' ? 'destructive' : 'secondary'}>{item.state === 'preparing' ? '准备中' : item.state === 'ready' ? '本机快照已准备' : '准备失败'}</Badge>
            </div>
            {item.error ? (
              <p className="text-muted-foreground text-xs" role="status">
                {item.error}
              </p>
            ) : null}
          </div>
          {retry && item.state === 'failed' ? (
            <Button type="button" size="icon" variant="ghost" aria-label={`重试附件 ${item.name}`} onClick={(): void => retry(item.id)}>
              <RotateCcw />
            </Button>
          ) : null}
          {remove ? (
            <Button type="button" size="icon" variant="ghost" aria-label={`移除附件 ${item.name}`} onClick={(): void => remove(item.id)}>
              <X />
            </Button>
          ) : null}
        </div>
      ))}
    </div>
  ) : null

const useChatPreviewResult = (scope: ChatScope, taskId: string, reference: ChatReference | null, access: string, page: { identity: string; offset: number; attempt: number; previous: number[] }) => {
  const query = JSON.stringify([scope.scopeId, scope.generation, scope.projectId, scope.conversationId, taskId, reference, access, page])
  const [result, setResult] = useState<{ key: string; content: ResourceContent | null; error: string }>({ key: '', content: null, error: '' })
  const current = result.key === query
  const loadPreview = useEffectEvent((isActive: () => boolean): void => {
    if (reference?.kind !== 'file') return
    if (reference.image) {
      void desktopClient
        .readChatImage({ ...scope, image: reference.image })
        .then((image): void => {
          if (isActive()) setResult({ key: query, content: { kind: 'image', name: reference.label, ...image }, error: '' })
        })
        .catch((): void => {
          if (isActive()) setResult({ key: query, content: null, error: '持久图片不可用，请核验项目文件授权或恢复本机图片对象后重试。' })
        })
      return
    }
    void desktopClient
      .readResource({
        scopeId: scope.scopeId,
        generation: scope.generation,
        projectId: scope.projectId,
        conversationId: scope.conversationId,
        taskId,
        resource: { kind: 'file', id: reference.id, version: reference.version },
        offset: page.offset,
      })
      .then((content): void => {
        if (isActive()) setResult({ key: query, content, error: '' })
      })
      .catch((): void => {
        if (isActive()) setResult({ key: query, content: null, error: '文件预览不可用。请核验来源授权、版本或本机快照后重试。' })
      })
  })
  useEffect((): (() => void) | undefined => {
    if (reference?.kind !== 'file') return
    let active = true
    loadPreview(() => active)
    return (): void => {
      active = false
    }
  }, [query, reference?.kind])
  return { busy: reference?.kind === 'file' && !current, content: current ? result.content : null, error: current ? result.error : '' }
}

const ChatPreviewFilePages = ({
  content,
  page,
  busy,
  onPage,
}: {
  content: Extract<ResourceContent, { kind: 'file' }>
  page: { identity: string; offset: number; attempt: number; previous: number[] }
  busy: boolean
  onPage: (next: { identity: string; offset: number; attempt: number; previous: number[] }) => void
}): ReactElement => (
  <>
    <PlainCodeBlock text={content.text} className="max-h-96 overflow-y-auto" />
    <p className="text-muted-foreground text-xs">
      {content.offset + 1}–{content.offset + content.text.length} / {content.total} 字符
    </p>
    <div className="flex flex-wrap gap-2">
      <Button
        variant="outline"
        disabled={busy || !page.previous.length}
        onClick={(): void => onPage({ ...page, offset: page.previous.at(-1) ?? 0, previous: page.previous.slice(0, -1), attempt: page.attempt + 1 })}
      >
        上一段
      </Button>
      <Button
        variant="outline"
        disabled={busy || content.next === null}
        onClick={(): void => {
          if (content.next !== null) onPage({ ...page, offset: content.next, previous: [...page.previous, content.offset], attempt: page.attempt + 1 })
        }}
      >
        下一段
      </Button>
      <Button variant="ghost" disabled={busy || !page.offset} onClick={(): void => onPage({ ...page, offset: 0, previous: [], attempt: page.attempt + 1 })}>
        返回开头
      </Button>
    </div>
  </>
)

const ChatPreviewBody = ({
  busy,
  error,
  content,
  page,
  onPage,
}: {
  busy: boolean
  error: string
  content: ResourceContent | null
  page: { identity: string; offset: number; attempt: number; previous: number[] }
  onPage: (next: { identity: string; offset: number; attempt: number; previous: number[] }) => void
}): ReactElement => (
  <>
    {busy ? (
      <div role="status" aria-label="正在读取文件预览…" aria-busy="true" className="flex flex-col gap-3">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="h-40 w-full" />
      </div>
    ) : null}
    {error ? (
      <p role="alert">
        {error}
        <Button variant="outline" disabled={busy} onClick={(): void => onPage({ ...page, attempt: page.attempt + 1 })}>
          重试预览
        </Button>
      </p>
    ) : null}
    {content?.kind === 'image' ? <img className="max-h-[60vh] max-w-full object-contain" src={`data:${content.mediaType};base64,${content.data}`} alt={content.name} /> : null}
    {content?.kind === 'file' ? <ChatPreviewFilePages content={content} page={page} busy={busy} onPage={onPage} /> : null}
  </>
)

/** Read a file through the existing resource API and keep an explicit retry for revocation or missing snapshots. */
export const ChatFilePreview = ({ scope, taskId: taskIdInput, reference, onClose }: { scope: ChatScope; taskId?: string; reference: ChatReference | null; onClose: () => void }): ReactElement => {
  const taskId = taskIdInput === undefined ? 'new' : taskIdInput
  const focus = useDialogReturnFocus()
  const access = useResourceAccess(scope.projectId)
  const identity = JSON.stringify([scope, taskId, reference])
  const [page, setPage] = useState({ identity, offset: 0, attempt: 0, previous: [] as number[] })
  if (page.identity !== identity) setPage({ identity, offset: 0, attempt: 0, previous: [] })
  const { busy, error, content } = useChatPreviewResult(scope, taskId, reference, access, page)
  return (
    <Dialog
      open={reference?.kind === 'file'}
      onOpenChange={(open): void => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="chat-preview" {...focus}>
        <DialogHeader>
          <DialogTitle>{reference?.label ?? '文件预览'}</DialogTitle>
          <DialogDescription>仅本机预览，不发送模型。</DialogDescription>
        </DialogHeader>
        <ChatPreviewBody busy={busy} error={error} content={content} page={page} onPage={setPage} />
      </DialogContent>
    </Dialog>
  )
}

/** Reuse the shared button for explicit native attachment selection. */
export const ChatAttachmentButton = ({ disabled, count, onAttach }: { count: number; disabled: boolean; onAttach: () => void }): ReactElement => {
  const full = count >= imageAdmissionLimits.count
  return (
    <Button type="button" variant="ghost" size="icon" aria-label={full ? '已达附件数量上限' : '添加附件'} disabled={disabled || full} onClick={onAttach}>
      <Paperclip aria-hidden="true" />
    </Button>
  )
}
