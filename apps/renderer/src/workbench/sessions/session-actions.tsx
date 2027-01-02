import { ipcErrorMessage } from '../../app/ipc-error.ts'
import { settleAsync } from '../../app/async-result.ts'
import { type ReactElement, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { SessionAction, SessionEntry } from '@workspace/shared/sessions'
import { SessionActionDialog, SessionActionsMenu } from './session-actions-parts.tsx'

interface SessionActionHandlers {
  dialog: 'rename' | 'archive' | 'delete' | null
  title: string
  busy: boolean
  trigger: { current: HTMLButtonElement | null }
  composingRef: { current: boolean }
  submit: (action: SessionAction) => Promise<void>
  setTitle: (title: string) => void
  openRename: () => void
  openArchive: () => void
  openDelete: () => void
  confirmDelete: () => void
  closeDialog: () => void
}

const sessionActionLabels: Record<SessionAction['kind'], string> = {
  rename: '重命名会话',
  pin: '更新会话置顶',
  archive: '更新会话归档',
  delete: '删除会话',
  move: '移动会话',
  seen: '更新会话已读状态',
  sort: '保存项目排序',
}

const useSessionActionHandlers = (entry: SessionEntry, act: (action: SessionAction) => Promise<void>, onDelete: () => void): SessionActionHandlers => {
  const [dialog, setDialog] = useState<'rename' | 'archive' | 'delete' | null>(null)
  const [title, setTitle] = useState(entry.title)
  const [busy, setBusy] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const composingRef = useRef(false)
  const submit = async (action: SessionAction): Promise<void> => {
    setBusy(true)
    const outcome = await settleAsync(() => act(action))
    if (outcome.ok) setDialog(null)
    else toast.error(ipcErrorMessage(outcome.error, `${sessionActionLabels[action.kind]}失败，请刷新后重试。`), { id: `session-action:${entry.id}` })
    setBusy(false)
  }
  const closeDialog = (): void => {
    setDialog(null)
  }
  const openRename = (): void => {
    setTitle(entry.title)
    setDialog('rename')
  }
  const openArchive = (): void => {
    if (entry.archived) void submit({ kind: 'archive', id: entry.id, value: false })
    else setDialog('archive')
  }
  const openDelete = (): void => {
    setDialog('delete')
  }
  const confirmDelete = (): void => {
    if (busy) return
    setDialog(null)
    onDelete()
  }
  return { dialog, title, busy, trigger, composingRef, submit, setTitle, openRename, openArchive, openDelete, confirmDelete, closeDialog }
}

/** Provide keyboard-accessible management actions, retaining the dialog and input on a rejected commit. */
export const SessionActions = ({ entry, act, onDelete }: { entry: SessionEntry; act: (action: SessionAction) => Promise<void>; onDelete: () => void }): ReactElement => {
  const state = useSessionActionHandlers(entry, act, onDelete)
  return (
    <>
      <SessionActionsMenu entry={entry} busy={state.busy} trigger={state.trigger} submit={state.submit} onRename={state.openRename} onArchive={state.openArchive} onDelete={state.openDelete} />
      <SessionActionDialog
        entry={entry}
        dialog={state.dialog}
        title={state.title}
        busy={state.busy}
        trigger={state.trigger}
        composingRef={state.composingRef}
        submit={state.submit}
        onDelete={state.confirmDelete}
        onClose={state.closeDialog}
        onTitleChange={state.setTitle}
      />
    </>
  )
}
