/** Toolbar, schedule cards, directory list and editor dialog for the schedules view. */
import type { LocalScopeInput } from '@workspace/shared/shell'
import type { ScheduleDirectory, ScheduleTask } from '@workspace/shared/schedules'
import type { SessionEntry } from '@workspace/shared/sessions'
import { Badge } from '@workspace/ui/components/badge'
import { Button } from '@workspace/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@workspace/ui/components/dialog'
import type { ReactElement } from 'react'
import type { useDialogReturnFocus } from '../hooks/use-dialog-return-focus.ts'
import { ConfirmAction } from '../app/confirm-action.tsx'
import { ScheduleDeliveries } from './schedule-deliveries.tsx'
import { ScheduleEditor } from './schedule-editor.tsx'
import { kinds, timeText } from './schedule-utils.ts'

const summaryText = (record: ScheduleTask['record']): string => {
  const zone = 'timeZone' in record ? ` · ${record.timeZone}` : ''
  const rule = record.kind === 'every' ? ` · ${record.everySeconds} 秒` : record.kind === 'cron' ? ` · ${record.expression}` : record.kind === 'weekly' ? ` · 周 ${record.weekdays.join('、')}` : ''
  return `${kinds[record.kind]}${zone}${rule}`
}

/** Create, refresh and session-stop actions for the schedule directory. */
export const SchedulesToolbar = ({
  canCreate,
  canStopSession,
  busy,
  onNew,
  onRefresh,
  onStopSession,
}: {
  canCreate: boolean
  canStopSession: boolean
  busy: boolean
  onNew: () => void
  onRefresh: () => void
  onStopSession: () => void
}): ReactElement => (
  <div className="flex flex-wrap gap-2">
    <Button size="sm" disabled={!canCreate} onClick={onNew}>
      新建日程
    </Button>
    <Button variant="outline" size="sm" onClick={onRefresh}>
      刷新日程
    </Button>
    {canStopSession ? (
      <Button variant="outline" size="sm" disabled={busy} onClick={onStopSession}>
        停止会话日程
      </Button>
    ) : null}
  </div>
)

/** One schedule task with metadata, actions and lazily mounted delivery history. */
export const ScheduleTaskCard = ({
  task,
  session,
  turns,
  busy,
  onOpen,
  onEdit,
  onRemove,
}: {
  task: ScheduleTask
  session?: SessionEntry | undefined
  turns: ReadonlyMap<string, { status: string }>
  busy: boolean
  onOpen: () => void
  onEdit: () => void
  onRemove: () => void
}): ReactElement => (
  <article data-schedule-id={task.record.id} className="grid min-w-0 gap-3 rounded-xl border p-4 text-sm wrap-anywhere">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-medium">{task.record.title}</h3>
      <Badge variant="secondary">{task.status === 'active' ? '已启用' : '已结束'}</Badge>
    </div>
    <p>{summaryText(task.record)}</p>
    <p>
      {task.status === 'active' ? '下次计划时间（本机）' : '最后计划时间（本机）'}：<time dateTime={task.record.scheduledAt}>{timeText(task.record.scheduledAt)}</time>
    </p>
    <p className="break-words whitespace-pre-wrap">{task.record.prompt}</p>
    <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="link" className="h-auto max-w-full justify-start py-2 text-left wrap-anywhere whitespace-normal" disabled={!session} onClick={onOpen}>
        打开会话 · {session?.title ?? task.sessionId.slice(0, 8)}
      </Button>
      <Button size="sm" variant="outline" disabled={busy || task.status === 'inactive'} onClick={onEdit}>
        编辑日程
      </Button>
      <Button size="sm" variant="outline" disabled={busy} onClick={onRemove}>
        删除日程
      </Button>
    </div>
    <ScheduleDeliveries task={task} turns={turns} />
  </article>
)

/** Loading, empty and populated directory states for the current schedule scope. */
export const SchedulesDirectoryList = ({
  directory,
  sessionsById,
  turnsById,
  busy,
  onOpen,
  onEdit,
  onRemove,
}: {
  directory: ScheduleDirectory | null
  sessionsById: ReadonlyMap<string, SessionEntry>
  turnsById: ReadonlyMap<string, { status: string }>
  busy: boolean
  onOpen: (task: ScheduleTask) => void
  onEdit: (task: ScheduleTask) => void
  onRemove: (task: ScheduleTask) => void
}): ReactElement => {
  if (!directory) return <p role="status">正在读取日程…</p>
  if (!directory.tasks.length) return <p className="text-muted-foreground text-sm">暂无日程</p>
  return (
    <>
      {directory.tasks.map((task) => (
        <ScheduleTaskCard
          key={task.record.id}
          task={task}
          session={sessionsById.get(task.sessionId)}
          turns={turnsById}
          busy={busy}
          onOpen={(): void => onOpen(task)}
          onEdit={(): void => onEdit(task)}
          onRemove={(): void => onRemove(task)}
        />
      ))}
    </>
  )
}

/** Confirmation prompt for deleting one schedule task from the directory. */
export const ScheduleRemoveConfirm = ({ task, onCancel, onConfirm }: { task: ScheduleTask; onCancel: () => void; onConfirm: () => void }): ReactElement => (
  <ConfirmAction title={`删除日程“${task.record.title}”？`} confirm="删除日程" onCancel={onCancel} onConfirm={onConfirm} />
)

/** Retained-focus dialog hosting the schedule editor for create and edit modes. */
export const ScheduleEditorDialog = ({
  scope,
  sessions,
  sessionId,
  editor,
  focus,
  close,
  done,
}: {
  scope: LocalScopeInput
  sessions: SessionEntry[]
  sessionId?: string | undefined
  editor: ScheduleTask | 'new' | null
  focus: ReturnType<typeof useDialogReturnFocus>
  close: () => void
  done: () => void
}): ReactElement => (
  <Dialog
    open={editor !== null}
    onOpenChange={(value): void => {
      if (!value) close()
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
          close={close}
          done={done}
        />
      ) : null}
    </DialogContent>
  </Dialog>
)
