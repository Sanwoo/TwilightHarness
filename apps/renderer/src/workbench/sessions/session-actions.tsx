import { ipcErrorMessage } from '../../app/ipc-error.ts'
import { settleAsync } from '../../app/async-result.ts'
import { type ReactElement, useRef, useState } from 'react'
import type { SessionAction, SessionEntry } from '@workspace/shared/sessions'
import { SessionActionDialog, SessionActionsMenu } from './session-actions-parts.tsx'

interface SessionActionHandlers {
  dialog: 'rename' | 'archive' | 'delete' | null
  title: string
  busy: boolean
  error: string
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

const useSessionActionHandlers = (entry: SessionEntry, act: (action: SessionAction) => Promise<void>, onDelete: () => void): SessionActionHandlers => {
  const [dialog, setDialog] = useState<'rename' | 'archive' | 'delete' | null>(null)
  const [title, setTitle] = useState(entry.title)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const trigger = useRef<HTMLButtonElement>(null)
  const composingRef = useRef(false)
  const submit = async (action: SessionAction): Promise<void> => {
    setBusy(true)
    setError('')
    const outcome = await settleAsync(() => act(action))
    if (outcome.ok) setDialog(null)
    else setError(ipcErrorMessage(outcome.error, '操作未确认，请刷新后重试。'))
    setBusy(false)
  }
  const closeDialog = (): void => {
    setDialog(null)
    setError('')
  }
  const openRename = (): void => {
    setTitle(entry.title)
    setError('')
    setDialog('rename')
  }
  const openArchive = (): void => {
    setError('')
    if (entry.archived) void submit({ kind: 'archive', id: entry.id, value: false })
    else setDialog('archive')
  }
  const openDelete = (): void => {
    setError('')
    setDialog('delete')
  }
  const confirmDelete = (): void => {
    if (busy) return
    setDialog(null)
    setError('')
    onDelete()
  }
  return { dialog, title, busy, error, trigger, composingRef, submit, setTitle, openRename, openArchive, openDelete, confirmDelete, closeDialog }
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
        error={state.error}
        trigger={state.trigger}
        composingRef={state.composingRef}
        submit={state.submit}
        onDelete={state.confirmDelete}
        onClose={state.closeDialog}
        onTitleChange={state.setTitle}
      />
      {state.error && !state.dialog ? (
        <p role="alert" className="sidebar-hint">
          {state.error}
        </p>
      ) : null}
    </>
  )
}
