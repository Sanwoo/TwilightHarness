import type { LocalScopeInput, ScheduleRecord, ScheduleTask, SessionEntry } from '@workspace/shared'
import { formatScheduleLocalDateTime, resolveScheduleTiming, scheduleSelector, type ScheduleTimingIntent } from '@workspace/shared/schedules'
import { Button } from '@workspace/ui/components/button'
import { Checkbox } from '@workspace/ui/components/checkbox'
import { DialogFooter } from '@workspace/ui/components/dialog'
import { Field, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import { Textarea } from '@workspace/ui/components/textarea'
import { useEffect, useMemo, useState, type ReactElement } from 'react'
import { createSessionDraft } from '../app/session-draft.ts'
import { useReadingVisible } from '../hooks/reading-visibility.ts'
import { kinds, previewOccurrence, scheduleTiming, timeText, errorText, type ScheduleDraft } from './schedule-utils.ts'

const scheduleDrafts = createSessionDraft<ScheduleDraft>()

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

export const ScheduleEditor = ({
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
