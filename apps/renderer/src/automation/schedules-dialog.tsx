import { ConfirmAction } from '../app/confirm-action.tsx'
import type { LocalScopeInput, ScheduleDirectory, ScheduleTask } from '@workspace/shared'
import { Badge } from '@workspace/ui/components/badge'
import { Button } from '@workspace/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@workspace/ui/components/dialog'
import { useMemo, useState, type ReactElement } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { openWorkspaceSession } from '../workbench/workspace-shell.ts'
import { useVisiblePolling } from '../hooks/use-visible-polling.ts'
import { useDialogReturnFocus } from '../hooks/use-dialog-return-focus.ts'
import { useWorkbench } from '../workbench/workbench-state.ts'
import { ScheduleDeliveries } from './schedule-deliveries.tsx'
import { ScheduleEditor } from './schedule-editor.tsx'
import { errorText, kinds, timeText } from './schedule-utils.ts'

/** Receipt history and execution are independent facts, read through production main/preload. */
export const SchedulesContent = ({ scope, sessionId, close }: { scope: LocalScopeInput; sessionId?: string; close: () => void }): ReactElement => {
  const focus = useDialogReturnFocus()
  const [directory, setDirectory] = useState<ScheduleDirectory | null>(null)
  const [readError, setReadError] = useState('')
  const [removing, setRemoving] = useState<ScheduleTask | null>(null)
  const [editor, setEditor] = useState<ScheduleTask | 'new' | null>(null)
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const snapshot = useWorkbench((state) => state.snapshot)
  const sessionsById = useMemo(() => new Map(snapshot?.sessions.entries.map((entry) => [entry.id, entry])), [snapshot?.sessions.entries])
  const turnsById = useMemo(() => new Map(snapshot?.control?.tasks.flatMap((row) => row.task.conversation?.turns.map((turn) => [turn.id, turn] as const) ?? [])), [snapshot?.control?.tasks])
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const { scopeId, generation } = scope
  useVisiblePolling(
    JSON.stringify([scopeId, generation, sessionId, revision]),
    1000,
    () => window.harness!.getSchedules({ scopeId, generation, ...(sessionId ? { sessionId } : {}) }),
    (value): void => {
      setDirectory(value)
      setReadError('')
    },
    (error) => setReadError(errorText(error)),
    true,
  )
  const mutate = async (operation: () => Promise<unknown>): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      await operation()
      setRevision((saved) => saved + 1)
    } catch (error: unknown) {
      setError(errorText(error))
    } finally {
      setBusy(false)
    }
  }
  const sessions = snapshot?.sessions.entries.filter((entry) => !entry.archived && (!sessionId || entry.id === sessionId)) ?? []
  return (
    <>
      {removing ? (
        <ConfirmAction
          title={`删除日程“${removing.record.title}”？`}
          confirm="删除日程"
          onCancel={() => setRemoving(null)}
          onConfirm={() => {
            void mutate(() => window.harness!.deleteSchedule({ ...scope, projectId: removing.projectId, sessionId: removing.sessionId, id: removing.record.id }))
            setRemoving(null)
          }}
        />
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={!sessions.length} onClick={(): void => setEditor('new')}>
          新建日程
        </Button>
        <Button variant="outline" size="sm" onClick={(): void => setRevision((saved) => saved + 1)}>
          刷新日程
        </Button>
        {sessionId && directory?.tasks.some((task) => task.status === 'active') ? (
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={(): void => {
              const session = sessions.find((entry) => entry.id === sessionId)
              if (session) void mutate(() => window.harness!.stopSessionSchedules({ ...scope, projectId: session.projectId, sessionId }))
            }}
          >
            停止会话日程
          </Button>
        ) : null}
      </div>
      {error || readError ? (
        <p role="alert" className="text-destructive text-sm">
          {error || readError}
        </p>
      ) : null}
      {directory ? (
        directory.tasks.length ? (
          directory.tasks.map((task) => {
            const session = sessionsById.get(task.sessionId)
            return (
              <article key={task.record.id} data-schedule-id={task.record.id} className="grid min-w-0 gap-3 rounded-xl border p-4 text-sm wrap-anywhere">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-medium">{task.record.title}</h3>
                  <Badge variant="secondary">{task.status === 'active' ? '已启用' : '已结束'}</Badge>
                </div>
                <p>
                  {kinds[task.record.kind]}
                  {'timeZone' in task.record ? ` · ${task.record.timeZone}` : ''}
                  {task.record.kind === 'every'
                    ? ` · ${task.record.everySeconds} 秒`
                    : task.record.kind === 'cron'
                      ? ` · ${task.record.expression}`
                      : task.record.kind === 'weekly'
                        ? ` · 周 ${task.record.weekdays.join('、')}`
                        : ''}
                </p>
                <p>
                  {task.status === 'active' ? '下次计划时间（本机）' : '最后计划时间（本机）'}：<time dateTime={task.record.scheduledAt}>{timeText(task.record.scheduledAt)}</time>
                </p>
                <p className="break-words whitespace-pre-wrap">{task.record.prompt}</p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="link"
                    className="h-auto max-w-full justify-start py-2 text-left wrap-anywhere whitespace-normal"
                    disabled={!session}
                    onClick={(): void => {
                      if (session) {
                        openWorkspaceSession(session)
                        close()
                        void navigate('/', { viewTransition: pathname !== '/' })
                      }
                    }}
                  >
                    打开会话 · {session?.title ?? task.sessionId.slice(0, 8)}
                  </Button>
                  <Button size="sm" variant="outline" disabled={busy || task.status === 'inactive'} onClick={(): void => setEditor(task)}>
                    编辑日程
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={(): void => {
                      setRemoving(task)
                    }}
                  >
                    删除日程
                  </Button>
                </div>
                <ScheduleDeliveries task={task} turns={turnsById} />
              </article>
            )
          })
        ) : (
          <p className="text-muted-foreground text-sm">暂无日程</p>
        )
      ) : (
        <p role="status">正在读取日程…</p>
      )}
      <p className="text-muted-foreground text-xs">删除或停止日程不会撤回已受理输入；普通 Stop 保留日程。</p>
      <Dialog
        open={editor !== null}
        onOpenChange={(value): void => {
          if (!value) setEditor(null)
        }}
      >
        <DialogContent className="max-h-[85vh] overflow-y-auto" {...focus}>
          <DialogHeader>
            <DialogTitle>{editor === 'new' ? '新建日程' : '编辑日程'}</DialogTitle>
            <DialogDescription>定时输入将投递到原会话，沿用该会话的执行配置和权限。</DialogDescription>
          </DialogHeader>
          {editor ? (
            <ScheduleEditor
              key={editor === 'new' ? 'new' : editor.record.id}
              scope={scope}
              sessions={sessions}
              task={editor === 'new' ? undefined : editor}
              selected={sessionId}
              close={(): void => setEditor(null)}
              done={(): void => {
                setEditor(null)
                setError('')
                setRevision((saved) => saved + 1)
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  )
}
