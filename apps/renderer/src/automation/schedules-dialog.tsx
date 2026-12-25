import type { LocalScopeInput } from '@workspace/shared/shell'
import type { ScheduleTask } from '@workspace/shared/schedules'
import { useMemo, useState, type ReactElement } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { openWorkspaceSession } from '../workbench/workspace-shell.ts'
import { useDialogReturnFocus } from '../hooks/use-dialog-return-focus.ts'
import { useWorkbench } from '../workbench/workbench-state.ts'
import { SchedulesDirectoryList, ScheduleEditorDialog, ScheduleRemoveConfirm, SchedulesToolbar } from './schedules-dialog-parts.tsx'
import { useScheduleMutations, useSchedulesDirectory } from './schedules-dialog-state.ts'
import { desktopClient } from '../app/clients/automation.ts'

const useScheduleDialogLookups = (sessionId: string | undefined) => {
  const snapshot = useWorkbench((state) => state.snapshot)
  const sessions = useMemo(() => (snapshot?.sessions.entries ?? []).filter((entry) => !entry.archived && (!sessionId || entry.id === sessionId)), [snapshot?.sessions.entries, sessionId])
  const sessionsById = useMemo(() => new Map(sessions.map((entry) => [entry.id, entry])), [sessions])
  const turnsById = useMemo(() => new Map(snapshot?.control?.tasks.flatMap((row) => row.task.conversation?.turns.map((turn) => [turn.id, turn] as const) ?? [])), [snapshot?.control?.tasks])
  return { sessions, sessionsById, turnsById }
}

/** Receipt history and execution are independent facts, read through production main/preload. */
export const SchedulesContent = ({ scope, sessionId, close }: { scope: LocalScopeInput; sessionId?: string | undefined; close: () => void }): ReactElement => {
  const focus = useDialogReturnFocus()
  const [removing, setRemoving] = useState<ScheduleTask | null>(null)
  const [editor, setEditor] = useState<ScheduleTask | 'new' | null>(null)
  const { revision, busy, error, setError, mutate, refresh } = useScheduleMutations()
  const { directory, readError } = useSchedulesDirectory(scope, sessionId, revision)
  const { sessions, sessionsById, turnsById } = useScheduleDialogLookups(sessionId)
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const canStopSession = !!sessionId && !!directory?.tasks.some((task) => task.status === 'active')
  const openTask = (task: ScheduleTask): void => {
    const session = sessionsById.get(task.sessionId)
    if (!session) return
    openWorkspaceSession(session)
    close()
    void navigate('/', { viewTransition: pathname !== '/' })
  }
  const stopSession = (): void => {
    const session = sessions.find((entry) => entry.id === sessionId)
    if (session) void mutate(() => desktopClient.stopSessionSchedules({ ...scope, projectId: session.projectId, sessionId: session.id }))
  }
  return (
    <>
      {removing ? (
        <ScheduleRemoveConfirm
          task={removing}
          onCancel={() => setRemoving(null)}
          onConfirm={() => {
            void mutate(() => desktopClient.deleteSchedule({ ...scope, projectId: removing.projectId, sessionId: removing.sessionId, id: removing.record.id }))
            setRemoving(null)
          }}
        />
      ) : null}
      <SchedulesToolbar canCreate={sessions.length > 0} canStopSession={canStopSession} busy={busy} onNew={() => setEditor('new')} onRefresh={refresh} onStopSession={stopSession} />
      {error || readError ? (
        <p role="alert" className="text-destructive text-sm">
          {error || readError}
        </p>
      ) : null}
      <SchedulesDirectoryList directory={directory} sessionsById={sessionsById} turnsById={turnsById} busy={busy} onOpen={openTask} onEdit={setEditor} onRemove={setRemoving} />
      <p className="text-muted-foreground text-xs">删除或停止日程不会撤回已受理输入；普通 Stop 保留日程。</p>
      <ScheduleEditorDialog
        scope={scope}
        sessions={sessions}
        sessionId={sessionId}
        editor={editor}
        focus={focus}
        close={(): void => setEditor(null)}
        done={(): void => {
          setEditor(null)
          setError('')
          refresh()
        }}
      />
    </>
  )
}
