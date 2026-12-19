import { ipcErrorMessage } from '../../app/ipc-error.ts'
import { useRef, useState, type ReactElement } from 'react'
import type { SessionAction, SessionEntry } from '@workspace/shared/sessions'
import { SessionActionDialog, SessionActionsMenu } from './session-actions-parts.tsx'

/** Provide keyboard-accessible management actions, retaining the dialog and input on a rejected commit. */
export const SessionActions = ({ entry, act }: { entry: SessionEntry; act: (action: SessionAction) => Promise<void> }): ReactElement => {
  const [dialog, setDialog] = useState<'rename' | 'archive' | null>(null)
  const [title, setTitle] = useState(entry.title)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const trigger = useRef<HTMLButtonElement>(null)
  const composingRef = useRef(false)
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
  return (
    <>
      <SessionActionsMenu entry={entry} busy={busy} trigger={trigger} submit={submit} onRename={openRename} onArchive={openArchive} />
      <SessionActionDialog
        entry={entry}
        dialog={dialog}
        title={title}
        busy={busy}
        error={error}
        trigger={trigger}
        composingRef={composingRef}
        submit={submit}
        onClose={closeDialog}
        onTitleChange={setTitle}
      />
      {error && !dialog ? (
        <p role="alert" className="sidebar-hint">
          {error}
        </p>
      ) : null}
    </>
  )
}
