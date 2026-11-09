import { useVisiblePolling } from '../hooks/use-visible-polling.ts'
import {
  scheduleSelector,
  type LocalScopeInput,
  type ScheduleCreate,
  type ScheduleRecord,
  type ScheduleDirectory,
  type ScheduleTask,
  type ScheduleTiming,
  type SessionEntry,
} from '@workspace/contracts'
import { ipcErrorMessage } from '../app/ipc-error.ts'
import { useWorkspaceShell } from '../app/workspace-shell.ts'
import { useState, type ReactElement } from 'react'
import { useNavigate } from 'react-router'
import { CalendarClock } from 'lucide-react'
import { Button } from '@workspace/ui/components/button'
import { Input } from '@workspace/ui/components/input'
import { Textarea } from '@workspace/ui/components/textarea'
import { Badge } from '@workspace/ui/components/badge'
import { Checkbox } from '@workspace/ui/components/checkbox'
import { Field, FieldLabel, FieldGroup, FieldSet, FieldLegend } from '@workspace/ui/components/field'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@workspace/ui/components/dialog'

import { selectWorkbench, useWorkbench } from '../app/workbench-state.ts'

const kinds = { after: '延时一次', at: '指定时间', every: '固定间隔', daily: '每天', weekly: '每周', cron: 'Cron' }
const timeText = (value: string): string =>
  new Date(value).toLocaleString(undefined, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short' })
const errorText = (error: unknown): string => ipcErrorMessage(error, '保存未确认，请刷新后重试。')
const statuses: Record<string, string> = {
  waiting: '等待执行',
  claimed: '已领取',
  processing: '执行中',
  consumed: '已被请求使用',
  completed: '执行已完成',
  failed: '执行失败 / 需核验',
  stopped: '执行已停止',
  withdrawn: '已撤回',
}

const ScheduleEditor = ({
  scope,
  sessions,
  task,
  selected,
  done,
  close,
}: {
  scope: LocalScopeInput
  sessions: SessionEntry[]
  task?: ScheduleTask
  selected?: string
  done: () => void
  close: () => void
}): ReactElement => {
  const record = task?.record
  const [sessionId, setSessionId] = useState(task?.sessionId ?? selected ?? sessions[0]?.id ?? '')
  const [title, setTitle] = useState(record?.title ?? '')
  const [prompt, setPrompt] = useState(record?.prompt ?? '')
  const [kind, setKind] = useState<ScheduleRecord['kind']>(record?.kind === 'after' ? 'at' : (record?.kind ?? 'after'))
  const [seconds, setSeconds] = useState(record?.kind === 'every' ? record.everySeconds : 60)
  const [zone, setZone] = useState(record && 'timeZone' in record ? record.timeZone : 'UTC')
  const [time, setTime] = useState(record && 'time' in record ? record.time : '09:00:00')
  const [at, setAt] = useState((): string => (record?.scheduledAt ?? new Date(Date.now() + 3600000).toISOString()).slice(0, -1))
  const [weekdays, setWeekdays] = useState(record?.kind === 'weekly' ? record.weekdays : [1])
  const [expression, setExpression] = useState(record?.kind === 'cron' ? record.expression : '0 9 * * 1-5')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const session = sessions.find((entry) => entry.id === sessionId)
  const submit = async (): Promise<void> => {
    if (!session || busy) return
    setBusy(true)
    setError('')
    const localTime = time.length === 5 ? `${time}:00` : time
    const localAt = at.split('T')
    const timing: ScheduleTiming =
      kind === 'after'
        ? { kind: 'after', after_seconds: seconds }
        : kind === 'at'
          ? { kind: 'at', at: { date: localAt[0]!, time: localAt[1]?.length === 5 ? `${localAt[1]}:00` : (localAt[1] ?? ''), time_zone: zone } }
          : kind === 'every'
            ? { kind: 'every', every_seconds: seconds }
            : kind === 'daily'
              ? { kind: 'daily', daily: { time: localTime, time_zone: zone } }
              : kind === 'weekly'
                ? { kind: 'weekly', weekly: { time: localTime, time_zone: zone, weekdays } }
                : { kind: 'cron', cron: { expression, time_zone: zone } }
    const input = { ...scope, projectId: session.projectId, sessionId }
    try {
      if (task) {
        const change = timing.kind === 'after' ? undefined : timing
        await window.harness!.updateSchedule({ ...input, request: { id: task.record.id, expected: task.record, title, prompt, ...(change ? { change } : {}) } })
      } else {
        const request: ScheduleCreate = { title, prompt, ...scheduleSelector(timing) }
        await window.harness!.createSchedule({ ...input, request })
      }
      done()
    } catch (error: unknown) {
      setError(errorText(error))
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      onSubmit={(event): void => {
        event.preventDefault()
        void submit()
      }}
    >
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="schedule-session">投递到会话</FieldLabel>
          <Select value={sessionId} onValueChange={setSessionId} disabled={!!task || busy}>
            <SelectTrigger id="schedule-session" className="w-full">
              <SelectValue placeholder="请选择会话" />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {sessions.map((entry) => (
                  <SelectItem key={entry.id} value={entry.id}>
                    {entry.title}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
        <Field>
          <FieldLabel htmlFor="schedule-title">日程名称</FieldLabel>
          <Input id="schedule-title" value={title} maxLength={120} onChange={(event): void => setTitle(event.target.value)} required disabled={busy} />
        </Field>
        <Field>
          <FieldLabel htmlFor="schedule-prompt">投递内容</FieldLabel>
          <Textarea id="schedule-prompt" value={prompt} maxLength={6000} onChange={(event): void => setPrompt(event.target.value)} required disabled={busy} />
        </Field>
        <Field>
          <FieldLabel htmlFor="schedule-kind">定时规则</FieldLabel>
          <Select value={kind} onValueChange={(value): void => setKind(value as ScheduleRecord['kind'])} disabled={busy}>
            <SelectTrigger id="schedule-kind" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {(Object.keys(kinds) as ScheduleRecord['kind'][])
                  .filter((value) => !task || value !== 'after')
                  .map((value) => (
                    <SelectItem key={value} value={value}>
                      {kinds[value]}
                    </SelectItem>
                  ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
        {kind === 'after' || kind === 'every' ? (
          <Field>
            <FieldLabel htmlFor="schedule-seconds">{kind === 'after' ? '延时秒数' : '间隔秒数（至少 60）'}</FieldLabel>
            <Input
              id="schedule-seconds"
              type="number"
              min={kind === 'every' ? 60 : 1}
              step={1}
              value={seconds}
              onChange={(event): void => setSeconds(event.target.valueAsNumber)}
              required
              disabled={busy}
            />
          </Field>
        ) : null}
        {kind === 'at' ? (
          <Field>
            <FieldLabel htmlFor="schedule-at">当地日期与时间</FieldLabel>
            <Input id="schedule-at" type="datetime-local" step="0.001" value={at} onChange={(event): void => setAt(event.target.value)} required disabled={busy} />
          </Field>
        ) : null}
        {kind === 'daily' || kind === 'weekly' ? (
          <Field>
            <FieldLabel htmlFor="schedule-time">当地时间</FieldLabel>
            <Input id="schedule-time" type="time" step="0.001" value={time} onChange={(event): void => setTime(event.target.value)} required disabled={busy} />
          </Field>
        ) : null}
        {kind === 'weekly' ? (
          <FieldSet className="flex flex-wrap gap-3">
            <FieldLegend>星期</FieldLegend>
            {['一', '二', '三', '四', '五', '六', '日'].map((label, index) => (
              <label key={label} className="flex items-center gap-1 text-sm">
                <Checkbox
                  checked={weekdays.includes(index + 1)}
                  disabled={busy}
                  onCheckedChange={(checked): void => setWeekdays((saved) => (checked ? [...saved, index + 1].sort() : saved.filter((day) => day !== index + 1)))}
                />
                周{label}
              </label>
            ))}
          </FieldSet>
        ) : null}
        {kind === 'cron' ? (
          <Field>
            <FieldLabel htmlFor="schedule-cron">Cron（分钟 小时 日 月 星期）</FieldLabel>
            <Input id="schedule-cron" value={expression} maxLength={256} onChange={(event): void => setExpression(event.target.value)} required disabled={busy} />
          </Field>
        ) : null}
        {kind !== 'after' && kind !== 'every' ? (
          <Field>
            <FieldLabel htmlFor="schedule-zone">时区（UTC 或 IANA 名称）</FieldLabel>
            <Input id="schedule-zone" value={zone} onChange={(event): void => setZone(event.target.value)} placeholder="Asia/Shanghai" required disabled={busy} />
          </Field>
        ) : null}
        {error ? (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        ) : null}
      </FieldGroup>
      <DialogFooter>
        <Button type="button" variant="outline" disabled={busy} onClick={close}>
          取消
        </Button>
        <Button type="submit" disabled={busy || !session || !title.trim() || !prompt.trim()}>
          {busy ? '保存中…' : '保存日程'}
        </Button>
      </DialogFooter>
    </form>
  )
}

/** Receipt history and execution are independent facts, read through production main/preload. */
export const SchedulesButton = ({ scope, sessionId }: { scope: LocalScopeInput; sessionId?: string }): ReactElement => {
  const [open, setOpen] = useState(false)
  const [directory, setDirectory] = useState<ScheduleDirectory | null>(null)
  const [editor, setEditor] = useState<ScheduleTask | 'new' | null>(null)
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const snapshot = useWorkbench((state) => state.snapshot)
  const navigate = useNavigate()
  const { scopeId, generation } = scope
  useVisiblePolling(
    JSON.stringify([scopeId, generation, sessionId, revision]),
    1000,
    () => window.harness!.getSchedules({ scopeId, generation, ...(sessionId ? { sessionId } : {}) }),
    setDirectory,
    (error) => setError(errorText(error)),
    open,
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
      <Button
        variant="ghost"
        size="sm"
        onClick={(): void => {
          setError('')
          setOpen(true)
        }}
      >
        <CalendarClock data-icon="inline-start" />
        {sessionId ? '会话日程' : '定时日程'}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>定时日程</DialogTitle>
            <DialogDescription>退出或休眠期间不保证准点，也不会唤醒电脑。投递回执仅确认输入已保存，执行结果请查看会话；异常窗口可能重复投递。</DialogDescription>
          </DialogHeader>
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
          {error ? (
            <p role="alert" className="text-destructive text-sm">
              {error}
            </p>
          ) : null}
          {directory ? (
            directory.tasks.length ? (
              directory.tasks.map((task) => {
                const session = snapshot?.sessions.entries.find((entry) => entry.id === task.sessionId)
                return (
                  <article key={task.record.id} data-schedule-id={task.record.id} className="grid gap-2 rounded border p-3 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <strong>{task.record.title}</strong>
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
                      {task.status === 'active' ? '下次计划时间' : '最后计划时间'}：<time dateTime={task.record.scheduledAt}>{timeText(task.record.scheduledAt)}</time>
                    </p>
                    <p className="break-words whitespace-pre-wrap">{task.record.prompt}</p>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        variant="link"
                        disabled={!session}
                        onClick={(): void => {
                          if (session) {
                            selectWorkbench(session.projectId, session.taskId)
                            useWorkspaceShell.setState({ creating: false, sessionId: undefined, draft: '' })
                            setOpen(false)
                            void navigate('/')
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
                          void mutate(() => window.harness!.deleteSchedule({ ...scope, projectId: task.projectId, sessionId: task.sessionId, id: task.record.id }))
                        }}
                      >
                        删除日程
                      </Button>
                    </div>
                    <details>
                      <summary className="cursor-pointer">投递记录 · {task.deliveries.length}</summary>
                      {task.earlierRecordsPruned ? <p className="text-muted-foreground mt-2">较早记录已裁剪（保留最近 30 天、最多 200 条）。</p> : null}
                      {!task.deliveries.length ? (
                        <p className="text-muted-foreground mt-2">暂无已确认回执；不能据此判断是否已入队。</p>
                      ) : (
                        [...task.deliveries].reverse().map((delivery) => {
                          const turn = snapshot?.control?.tasks.flatMap((row) => row.task.conversation?.turns ?? []).find((row) => row.id === delivery.messageId)
                          return (
                            <div key={delivery.messageId} className="mt-2 border-t pt-2">
                              <p>投递已确认：{timeText(delivery.deliveredAt)}</p>
                              <p>对应计划时间：{timeText(delivery.scheduledAt)}</p>
                              <p>执行状态：{turn ? (statuses[turn.status] ?? turn.status) : '打开会话核验'}</p>
                              <p className="text-muted-foreground break-words">{delivery.prompt}</p>
                            </div>
                          )
                        })
                      )}
                    </details>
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
        </DialogContent>
      </Dialog>
      <Dialog
        open={editor !== null}
        onOpenChange={(value): void => {
          if (!value) setEditor(null)
        }}
      >
        <DialogContent className="max-h-[85vh] overflow-y-auto">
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
