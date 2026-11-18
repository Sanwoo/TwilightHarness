import { imageAdmissionLimits } from '@workspace/shared/resources'
import { useResourceAccess } from '../../resources/resource-catalog.ts'
import { useEffect, useState, type ReactElement } from 'react'
import { RotateCcw, X } from 'lucide-react'
import { Button } from '@workspace/ui/components/button'
import { Badge } from '@workspace/ui/components/badge'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@workspace/ui/components/dialog'
import type { ChatAttachment, ChatReference, ChatScope, ResourceContent } from '@workspace/shared'
import { useDialogReturnFocus } from '../../../hooks/use-dialog-return-focus.ts'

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

/** Read a file through the existing resource API and keep an explicit retry for revocation or missing snapshots. */
export const ChatFilePreview = ({ scope, taskId = 'new', reference, onClose }: { scope: ChatScope; taskId?: string; reference: ChatReference | null; onClose: () => void }): ReactElement => {
  const focus = useDialogReturnFocus()
  const access = useResourceAccess(scope.projectId)
  const identity = JSON.stringify([scope, taskId, reference])
  const [page, setPage] = useState({ identity, offset: 0, attempt: 0, previous: [] as number[] })
  if (page.identity !== identity) setPage({ identity, offset: 0, attempt: 0, previous: [] })
  const [result, setResult] = useState<{ key: string; content: ResourceContent | null; error: string }>({ key: '', content: null, error: '' })
  const query = JSON.stringify([scope.scopeId, scope.generation, scope.projectId, scope.conversationId, taskId, reference, access, page])
  const current = result.key === query
  const content = current ? result.content : null
  const error = current ? result.error : ''
  const busy = reference?.kind === 'file' && !current
  useEffect((): (() => void) | undefined => {
    if (reference?.kind !== 'file') return
    let active = true
    if (reference.image) {
      void window
        .harness!.readChatImage({ ...scope, image: reference.image })
        .then((image): void => {
          if (active) setResult({ key: query, content: { kind: 'image', name: reference.label, ...image }, error: '' })
        })
        .catch((): void => {
          if (active) setResult({ key: query, content: null, error: '持久图片不可用，请核验项目文件授权或恢复本机图片对象后重试。' })
        })
      return (): void => {
        active = false
      }
    }
    void window
      .harness!.readResource({
        scopeId: scope.scopeId,
        generation: scope.generation,
        projectId: scope.projectId,
        conversationId: scope.conversationId,
        taskId,
        resource: { kind: 'file', id: reference.id, version: reference.version },
        offset: page.offset,
      })
      .then((content): void => {
        if (active) setResult({ key: query, content, error: '' })
      })
      .catch((): void => {
        if (active) setResult({ key: query, content: null, error: '文件预览不可用。请核验来源授权、版本或本机快照后重试。' })
      })
    return (): void => {
      active = false
    }
  }, [query]) // eslint-disable-line react-hooks/exhaustive-deps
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
        {busy ? <p role="status">正在读取…</p> : null}
        {error ? (
          <p role="alert">
            {error}
            <Button
              variant="outline"
              disabled={busy}
              onClick={(): void => {
                setPage({ ...page, attempt: page.attempt + 1 })
              }}
            >
              重试预览
            </Button>
          </p>
        ) : null}
        {content?.kind === 'image' ? <img className="max-h-[60vh] max-w-full object-contain" src={`data:${content.mediaType};base64,${content.data}`} alt={content.name} /> : null}
        {content?.kind === 'file' ? (
          <>
            <pre>{content.text}</pre>
            <p className="text-muted-foreground text-xs">
              {content.offset + 1}–{content.offset + content.text.length} / {content.total} 字符
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                disabled={busy || !page.previous.length}
                onClick={(): void => setPage({ ...page, offset: page.previous.at(-1) ?? 0, previous: page.previous.slice(0, -1), attempt: page.attempt + 1 })}
              >
                上一段
              </Button>
              <Button
                variant="outline"
                disabled={busy || content.next === null}
                onClick={(): void => {
                  if (content.next !== null) setPage({ ...page, offset: content.next, previous: [...page.previous, content.offset], attempt: page.attempt + 1 })
                }}
              >
                下一段
              </Button>
              <Button variant="ghost" disabled={busy || !page.offset} onClick={(): void => setPage({ ...page, offset: 0, previous: [], attempt: page.attempt + 1 })}>
                返回开头
              </Button>
            </div>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

/** Reuse the shared button for explicit native attachment selection. */
export const ChatAttachmentButton = ({ disabled, count, onAttach }: { count: number; disabled: boolean; onAttach: () => void }): ReactElement => (
  <Button
    type="button"
    variant="ghost"
    size="sm"
    aria-label={count >= imageAdmissionLimits.count ? '已达附件数量上限' : '添加附件'}
    title={count >= imageAdmissionLimits.count ? '已达附件数量上限' : '选择已有目录授权内的文本或图片'}
    disabled={disabled || count >= imageAdmissionLimits.count}
    onClick={onAttach}
  >
    添加附件
  </Button>
)
