/**
 * Module: renderer/workbench/sessions/session-actions-parts
 * Responsibility: present the session management dropdown and rename/archive dialog fields.
 * Boundary: main mutations stay behind parent callbacks; dialog and input state survive rejected commits.
 */
import { MoreHorizontal } from 'lucide-react'
import type { ReactElement } from 'react'
import type { SessionAction, SessionEntry } from '@workspace/shared/sessions'
import { Button } from '@workspace/ui/components/button'
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator } from '@workspace/ui/components/dropdown-menu'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@workspace/ui/components/dialog'
import { Input } from '@workspace/ui/components/input'
import { Field, FieldLabel } from '@workspace/ui/components/field'

/** Render the management menu entries and forward every chosen action to the parent. */
export const SessionActionsMenu = ({
  entry,
  busy,
  trigger,
  submit,
  onRename,
  onArchive,
  onDelete,
}: {
  entry: SessionEntry
  busy: boolean
  trigger: { current: HTMLButtonElement | null }
  submit: (action: SessionAction) => Promise<void>
  onRename: () => void
  onArchive: () => void
  onDelete: () => void
}): ReactElement => (
  <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button ref={trigger} variant="ghost" size="icon" className="session-menu-trigger" aria-label={`管理会话 ${entry.title}`} disabled={busy}>
        <MoreHorizontal />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="start">
      <DropdownMenuGroup>
        <DropdownMenuItem onSelect={onRename}>重命名</DropdownMenuItem>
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
        <DropdownMenuItem onSelect={onArchive}>{entry.archived ? '取消归档' : '归档'}</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={onDelete}>
          删除会话
        </DropdownMenuItem>
      </DropdownMenuGroup>
    </DropdownMenuContent>
  </DropdownMenu>
)

const SessionRenameField = ({
  entryId,
  title,
  busy,
  composingRef,
  onTitleChange,
}: {
  entryId: string
  title: string
  busy: boolean
  composingRef: { current: boolean }
  onTitleChange: (title: string) => void
}): ReactElement => (
  <Field>
    <FieldLabel htmlFor={`rename-${entryId}`}>会话名称</FieldLabel>
    <Input
      id={`rename-${entryId}`}
      value={title}
      maxLength={80}
      disabled={busy}
      onCompositionStart={(): void => {
        composingRef.current = true
      }}
      onCompositionEnd={(): void => {
        composingRef.current = false
      }}
      onKeyDown={(event): void => {
        if (event.key === 'Enter' && (event.nativeEvent.isComposing || composingRef.current)) event.preventDefault()
      }}
      onChange={(event): void => onTitleChange(event.target.value)}
    />
  </Field>
)

const SessionDialogFooter = ({ dialog, busy, canSubmit, onClose }: { dialog: 'rename' | 'archive' | 'delete'; busy: boolean; canSubmit: boolean; onClose: () => void }): ReactElement => (
  <DialogFooter>
    <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
      取消
    </Button>
    <Button type="submit" variant={dialog === 'delete' ? 'destructive' : 'default'} disabled={busy || !canSubmit}>
      {busy ? '保存中…' : dialog === 'rename' ? '保存名称' : dialog === 'delete' ? '确认删除' : '确认归档'}
    </Button>
  </DialogFooter>
)

interface SessionActionDialogProps {
  entry: SessionEntry
  dialog: 'rename' | 'archive' | 'delete' | null
  title: string
  busy: boolean
  error: string
  trigger: { current: HTMLButtonElement | null }
  composingRef: { current: boolean }
  submit: (action: SessionAction) => Promise<void>
  onDelete: () => void
  onClose: () => void
  onTitleChange: (title: string) => void
}

/** Render rename/archive dialog content while keeping composition guards and rejected-commit errors visible. */
export const SessionActionDialog = (props: SessionActionDialogProps): ReactElement => (
  <Dialog
    open={!!props.dialog}
    onOpenChange={(open): void => {
      if (!open && !props.busy) props.onClose()
    }}
  >
    <DialogContent
      onCloseAutoFocus={(event): void => {
        event.preventDefault()
        props.trigger.current?.focus()
      }}
    >
      <DialogHeader>
        <DialogTitle>{props.dialog === 'rename' ? '重命名会话' : props.dialog === 'delete' ? '删除会话' : '归档会话'}</DialogTitle>
        <DialogDescription>
          {props.dialog === 'rename'
            ? '名称保存在此电脑，后续交流不会覆盖手动名称。'
            : props.dialog === 'delete'
              ? '会话历史和关联任务、附件会被永久删除；8 秒内可撤销，之后不可恢复。活动任务、队列和日程必须先处理。'
              : '历史会保留，可随时取消归档。归档不会停止任务；活动任务和待执行队列必须先处理。'}
        </DialogDescription>
      </DialogHeader>
      <form
        className="flex min-w-0 flex-col gap-6"
        onSubmit={(event): void => {
          event.preventDefault()
          if (props.composingRef.current || props.busy) return
          if (props.dialog === 'delete') {
            props.onDelete()
            return
          }
          void props.submit(props.dialog === 'rename' ? { kind: 'rename', id: props.entry.id, title: props.title } : { kind: 'archive', id: props.entry.id, value: true })
        }}
      >
        {props.dialog === 'rename' ? (
          <SessionRenameField entryId={props.entry.id} title={props.title} busy={props.busy} composingRef={props.composingRef} onTitleChange={props.onTitleChange} />
        ) : (
          <p>
            {props.entry.title} · {props.entry.status}
          </p>
        )}
        {props.error ? (
          <p role="alert" className="text-destructive text-sm">
            {props.error}
          </p>
        ) : null}
        <SessionDialogFooter dialog={props.dialog ?? 'archive'} busy={props.busy} canSubmit={props.dialog !== 'rename' || !!props.title.trim()} onClose={props.onClose} />
      </form>
    </DialogContent>
  </Dialog>
)
