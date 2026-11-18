import { ipcErrorMessage } from '../../app/ipc-error.ts'
import { useRef, useState, type ReactElement } from 'react'
import { MoreHorizontal } from 'lucide-react'
import type { SessionAction, SessionEntry } from '@workspace/shared'
import { Button } from '@workspace/ui/components/button'
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator } from '@workspace/ui/components/dropdown-menu'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@workspace/ui/components/dialog'
import { Input } from '@workspace/ui/components/input'
import { Field, FieldLabel } from '@workspace/ui/components/field'

/** Provide keyboard-accessible management actions, retaining the dialog and input on a rejected commit. */
export const SessionActions = ({ entry, act }: { entry: SessionEntry; act: (action: SessionAction) => Promise<void> }): ReactElement => {
  const [dialog, setDialog] = useState<'rename' | 'archive' | null>(null)
  const [title, setTitle] = useState(entry.title)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const trigger = useRef<HTMLButtonElement>(null)
  const composing = useRef(false)
  /** Submit a real main mutation and report rejection without changing local visibility. */
  const submit = async (action: SessionAction): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      await act(action)
      setDialog(null)
    } catch (error: unknown) {
      setError(ipcErrorMessage(error, '操作未确认，请刷新后重试。'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button ref={trigger} variant="ghost" size="icon" className="session-menu-trigger" aria-label={`管理会话 ${entry.title}`} disabled={busy}>
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuGroup>
            <DropdownMenuItem
              onSelect={(): void => {
                setTitle(entry.title)
                setError('')
                setDialog('rename')
              }}
            >
              重命名
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={(): void => {
                void submit({ kind: 'pin', id: entry.id, value: !entry.pinned })
              }}
            >
              {entry.pinned ? '取消置顶' : '置顶'}
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={(): void => {
                void submit({ kind: 'move', id: entry.id, direction: 'up' })
              }}
            >
              上移 · 手动排序
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={(): void => {
                void submit({ kind: 'move', id: entry.id, direction: 'down' })
              }}
            >
              下移 · 手动排序
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={(): void => {
                setError('')
                if (entry.archived) void submit({ kind: 'archive', id: entry.id, value: false })
                else setDialog('archive')
              }}
            >
              {entry.archived ? '取消归档' : '归档'}
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog
        open={!!dialog}
        onOpenChange={(open): void => {
          if (!open && !busy) {
            setDialog(null)
            setError('')
          }
        }}
      >
        <DialogContent
          onCloseAutoFocus={(event): void => {
            event.preventDefault()
            trigger.current?.focus()
          }}
        >
          <DialogHeader>
            <DialogTitle>{dialog === 'rename' ? '重命名会话' : '归档会话'}</DialogTitle>
            <DialogDescription>
              {dialog === 'rename' ? '名称保存在此电脑，后续交流不会覆盖手动名称。' : '历史会保留，可随时取消归档。归档不会停止任务；活动任务和待执行队列必须先处理。'}
            </DialogDescription>
          </DialogHeader>
          <form
            className="flex min-w-0 flex-col gap-6"
            onSubmit={(event): void => {
              event.preventDefault()
              if (composing.current || busy) return
              void submit(dialog === 'rename' ? { kind: 'rename', id: entry.id, title } : { kind: 'archive', id: entry.id, value: true })
            }}
          >
            {dialog === 'rename' ? (
              <Field>
                <FieldLabel htmlFor={`rename-${entry.id}`}>会话名称</FieldLabel>
                <Input
                  id={`rename-${entry.id}`}
                  value={title}
                  maxLength={80}
                  disabled={busy}
                  onCompositionStart={(): void => {
                    composing.current = true
                  }}
                  onCompositionEnd={(): void => {
                    composing.current = false
                  }}
                  onKeyDown={(event): void => {
                    if (event.key === 'Enter' && (event.nativeEvent.isComposing || composing.current)) event.preventDefault()
                  }}
                  onChange={(event): void => setTitle(event.target.value)}
                />
              </Field>
            ) : (
              <p>
                {entry.title} · {entry.status}
              </p>
            )}
            {error ? (
              <p role="alert" className="text-destructive text-sm">
                {error}
              </p>
            ) : null}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={(): void => {
                  setDialog(null)
                  setError('')
                }}
              >
                取消
              </Button>
              <Button type="submit" disabled={busy || (dialog === 'rename' && !title.trim())}>
                {busy ? '保存中…' : dialog === 'rename' ? '保存名称' : '确认归档'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {error && !dialog ? (
        <p role="alert" className="sidebar-hint">
          {error}
        </p>
      ) : null}
    </>
  )
}
