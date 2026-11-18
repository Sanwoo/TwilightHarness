import { ConfirmAction } from '../app/confirm-action.tsx'
import type { LocalScopeInput, ScheduleDirectory, ScheduleRecord, ScheduleTask, ScheduleTiming, SessionEntry } from '@workspace/shared'
import { formatScheduleLocalDateTime, resolveScheduleTiming, scheduleSelector, type ScheduleTimingIntent } from '@workspace/shared/schedules'
import { Badge } from '@workspace/ui/components/badge'
import { Button } from '@workspace/ui/components/button'
import { Checkbox } from '@workspace/ui/components/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@workspace/ui/components/dialog'
import { Field, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import { Textarea } from '@workspace/ui/components/textarea'
import { useEffect, useMemo, useState, type ReactElement } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { ipcErrorMessage } from '../app/ipc-error.ts'
import { openWorkspaceSession } from '../workbench/workspace-shell.ts'
import { createSessionDraft } from '../app/session-draft.ts'
import { useVisiblePolling } from '../hooks/use-visible-polling.ts'
import { useReadingVisible } from '../hooks/reading-visibility.ts'
import { useDialogReturnFocus } from '../hooks/use-dialog-return-focus.ts'

import { useWorkbench } from '../workbench/workbench-state.ts'

const kinds = { after: '延时一次', at: '指定时间', every: '固定间隔', daily: '每天', weekly: '每周', cron: 'Cron' }
const timeText = (value: string, timeZone?: string): string =>
  new Date(value).toLocaleString(undefined, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short', timeZone })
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

interface ScheduleDraft {
  sessionId: string
  title: string
  prompt: string
  kind: ScheduleRecord['kind']
  seconds: number
  zone: string
  time: string
  at: string
  weekdays: number[]
  expression: string
}

const scheduleTiming = ({ kind, seconds, zone, time, at, weekdays, expression }: ScheduleDraft): ScheduleTiming => {
  const localTime = time.length === 5 ? `${time}:00` : time
  const localAt = at.split('T')
  switch (kind) {
    case 'after':
      return { kind, after_seconds: seconds }
    case 'at':
      return { kind, at: { date: localAt[0]!, time: localAt[1]?.length === 5 ? `${localAt[1]}:00` : (localAt[1] ?? ''), time_zone: zone } }
    case 'every':
      return { kind, every_seconds: seconds }
    case 'daily':
      return { kind, daily: { time: localTime, time_zone: zone } }
    case 'weekly':
      return { kind, weekly: { time: localTime, time_zone: zone, weekdays } }
    case 'cron':
      return { kind, cron: { expression, time_zone: zone } }
  }
}

const previewOccurrence = (intent: ScheduleTimingIntent, now: number): { at?: string; relative?: string; retained?: boolean; error?: string } => {
  try {
    const { timing, retained } = resolveScheduleTiming(intent, now)
    if (retained) return { at: timing.scheduledAt, retained }
    if (timing.kind === 'after') return { relative: `保存后 ${timing.afterSeconds} 秒执行。` }
    if (timing.kind === 'every') return { relative: `首次执行：保存后 ${timing.everySeconds} 秒；之后每 ${timing.everySeconds} 秒执行。` }
    return { at: timing.scheduledAt }
  } catch (error: unknown) {
    return { error: error instanceof Error ? error.message : '请补全有效的时间规则。' }
  }
}

/** Revalidate at submission time, including while the calendar preview clock is paused. */
const saveSchedule = async (input: LocalScopeInput & { projectId: string; sessionId: string }, intent: ScheduleTimingIntent, title: string, prompt: string): Promise<void> => {
  resolveScheduleTiming(intent, Date.now())
  if ('current' in intent) {
    const { current, change } = intent
    await window.harness!.updateSchedule({ ...input, request: { id: current.id, expected: current, title, prompt, ...(change ? { change } : {}) } })
  } else {
    const request = { title, prompt, ...scheduleSelector(intent.timing) }
    await window.harness!.createSchedule({ ...input, request })
  }
}

const scheduleDrafts = createSessionDraft<ScheduleDraft>()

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
  const [previewNow, setPreviewNow] = useState(Date.now)
  const visible = useReadingVisible()
  const [localZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone)
  const [initial] = useState((): ScheduleDraft => ({
    sessionId: task?.sessionId ?? selected ?? sessions[0]?.id ?? '',
    title: record?.title ?? '',
    prompt: record?.prompt ?? '',
    kind: record?.kind === 'after' ? 'at' : (record?.kind ?? 'after'),
    seconds: record?.kind === 'every' ? record.everySeconds : 60,
    zone: record && 'timeZone' in record ? record.timeZone : localZone,
    time: record && 'time' in record ? record.time : '09:00:00',
    at: formatScheduleLocalDateTime(record?.scheduledAt ?? new Date(previewNow + 3600000).toISOString(), record && 'timeZone' in record ? record.timeZone : localZone),
    weekdays: record?.kind === 'weekly' ? record.weekdays : [1],
    expression: record?.kind === 'cron' ? record.expression : '0 9 * * 1-5',
  }))
  const draft = scheduleDrafts.useDraft(scope, JSON.stringify([task?.sessionId ?? selected, task?.record.id ?? null]), initial)
  const { sessionId, title, prompt, kind, seconds, zone, time, at, weekdays, expression } = draft.value
  const timing = scheduleTiming(draft.value)
  const timingKey = JSON.stringify(timing)
  // An unchanged local clock reading may denote either instant during a DST overlap.
  const change = record && timing.kind !== 'after' && timingKey !== JSON.stringify(scheduleTiming(initial)) ? timing : undefined
  const intent: ScheduleTimingIntent = record ? { current: record, change } : { timing }
  const intentKey = JSON.stringify(intent)
  const preview = useMemo(() => previewOccurrence(intent, previewNow), [intentKey, previewNow]) // eslint-disable-line react-hooks/exhaustive-deps -- Only timing fields affect the preview.
  useEffect(() => {
    if (!visible || preview.retained || !preview.at) return
    const delay = Math.min(2147483647, Date.parse(preview.at) - Date.now() + 1)
    if (delay <= 0) {
      void Promise.resolve().then(() => setPreviewNow(Date.now()))
      return
    }
    const timer = setTimeout(() => setPreviewNow(Date.now()), delay)
    return () => clearTimeout(timer)
  }, [visible, preview.at, preview.retained, previewNow])
  const previewZone = kind === 'after' || kind === 'every' ? localZone : zone
  const updateDraft: typeof draft.change = (update) => {
    const change = typeof update === 'function' ? update(draft.value) : update
    if (JSON.stringify(scheduleTiming({ ...draft.value, ...change })) !== timingKey) setPreviewNow(Date.now())
    draft.change(change)
  }
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const session = sessions.find((entry) => entry.id === sessionId)
  const submit = async (): Promise<void> => {
    if (!session || busy) return
    setBusy(true)
    setError('')
    const input = { ...scope, projectId: session.projectId, sessionId }
    try {
      await saveSchedule(input, intent, title, prompt)
      draft.reset(draft.value)
      done()
    } catch (error: unknown) {
      setError(errorText(error))
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      className="flex min-w-0 flex-col gap-6"
      onSubmit={(event): void => {
        event.preventDefault()
        void submit()
      }}
    >
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="schedule-session">投递到会话</FieldLabel>
          <Select value={sessionId} onValueChange={(sessionId) => updateDraft({ sessionId })} disabled={!!task || busy}>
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
          <Input id="schedule-title" value={title} maxLength={120} onChange={(event): void => updateDraft({ title: event.target.value })} required disabled={busy} />
        </Field>
        <Field>
          <FieldLabel htmlFor="schedule-prompt">投递内容</FieldLabel>
          <Textarea id="schedule-prompt" value={prompt} maxLength={6000} onChange={(event): void => updateDraft({ prompt: event.target.value })} required disabled={busy} />
        </Field>
        <Field>
          <FieldLabel htmlFor="schedule-kind">定时规则</FieldLabel>
          <Select value={kind} onValueChange={(value): void => updateDraft({ kind: value as ScheduleRecord['kind'] })} disabled={busy}>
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
              onChange={(event): void => updateDraft({ seconds: event.target.valueAsNumber })}
              required
              disabled={busy}
            />
          </Field>
        ) : null}
        {kind === 'at' ? (
          <Field>
            <FieldLabel htmlFor="schedule-at">当地日期与时间</FieldLabel>
            <Input id="schedule-at" type="datetime-local" step="0.001" value={at} onChange={(event): void => updateDraft({ at: event.target.value })} required disabled={busy} />
          </Field>
        ) : null}
        {kind === 'daily' || kind === 'weekly' ? (
          <Field>
            <FieldLabel htmlFor="schedule-time">当地时间</FieldLabel>
            <Input id="schedule-time" type="time" step="0.001" value={time} onChange={(event): void => updateDraft({ time: event.target.value })} required disabled={busy} />
          </Field>
        ) : null}
        {kind === 'weekly' ? (
          <FieldSet>
            <FieldLegend>星期</FieldLegend>
            <div className="flex flex-wrap gap-x-4 gap-y-3">
              {['一', '二', '三', '四', '五', '六', '日'].map((label, index) => (
                <label key={label} className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={weekdays.includes(index + 1)}
                    disabled={busy}
                    onCheckedChange={(checked): void => updateDraft((state) => ({ weekdays: checked ? [...state.weekdays, index + 1].sort() : state.weekdays.filter((day) => day !== index + 1) }))}
                  />
                  周{label}
                </label>
              ))}
            </div>
          </FieldSet>
        ) : null}
        {kind === 'cron' ? (
          <Field>
            <FieldLabel htmlFor="schedule-cron">Cron（分钟 小时 日 月 星期）</FieldLabel>
            <Input id="schedule-cron" value={expression} maxLength={256} onChange={(event): void => updateDraft({ expression: event.target.value })} required disabled={busy} />
          </Field>
        ) : null}
        {kind !== 'after' && kind !== 'every' ? (
          <Field>
            <FieldLabel htmlFor="schedule-zone">时区（UTC 或 IANA 名称）</FieldLabel>
            <Input id="schedule-zone" value={zone} onChange={(event): void => updateDraft({ zone: event.target.value })} placeholder="Asia/Shanghai" required disabled={busy} />
          </Field>
        ) : null}
        <p role="status" className="text-muted-foreground text-xs">
          {preview.at ? (
            <>
              预计下次：<time dateTime={preview.at}>{timeText(preview.at, previewZone)}</time>（日程时区 {previewZone}）<br />
              本机时间：{timeText(preview.at)}
            </>
          ) : (
            (preview.relative ?? preview.error)
          )}
        </p>
        {error ? (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        ) : null}
      </FieldGroup>
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={() => {
            draft.reset()
            close()
          }}
        >
          取消
        </Button>
        <Button type="submit" disabled={busy || !session || !title.trim() || !prompt.trim() || !!preview.error}>
          {busy ? '保存中…' : '保存日程'}
        </Button>
      </DialogFooter>
    </form>
  )
}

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

/** Mount delivery history only after it is requested, retaining it across directory refreshes. */
const ScheduleDeliveries = ({ task, turns }: { task: ScheduleTask; turns: ReadonlyMap<string, { status: string }> }): ReactElement => {
  const [visited, setVisited] = useState(false)
  return (
    <details
      onToggle={(event): void => {
        if (event.currentTarget.open) setVisited(true)
      }}
    >
      <summary className="cursor-pointer">投递记录 · {task.deliveries.length}</summary>
      {visited ? (
        <>
          {task.earlierRecordsPruned ? <p className="text-muted-foreground mt-2">较早记录已裁剪（保留最近 30 天、最多 200 条）。</p> : null}
          {!task.deliveries.length ? (
            <p className="text-muted-foreground mt-2">暂无已确认回执；不能据此判断是否已入队。</p>
          ) : (
            [...task.deliveries].reverse().map((delivery) => {
              const turn = turns.get(delivery.messageId)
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
        </>
      ) : null}
    </details>
  )
}
