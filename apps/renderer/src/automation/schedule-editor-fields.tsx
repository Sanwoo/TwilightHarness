/** Controlled fields and preview status for the schedule editor form. */
import { type ScheduleRecord } from '@workspace/shared/schedules'
import type { SessionEntry } from '@workspace/shared/sessions'
import { Checkbox } from '@workspace/ui/components/checkbox'
import { Field, FieldLabel, FieldLegend, FieldSet } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import { Textarea } from '@workspace/ui/components/textarea'
import type { ReactElement } from 'react'
import type { Draft } from '../app/session-draft.ts'
import { type previewOccurrence, kinds, timeText, type ScheduleDraft } from './schedule-utils.ts'

type DraftChange = Draft<ScheduleDraft>['change']
type SchedulePreview = ReturnType<typeof previewOccurrence>

/** Session destination, title and prompt inputs shared by create and edit modes. */
export const ScheduleDeliveryFields = ({
  sessions,
  sessionId,
  title,
  prompt,
  locked,
  busy,
  updateDraft,
}: {
  sessions: SessionEntry[]
  sessionId: string
  title: string
  prompt: string
  locked: boolean
  busy: boolean
  updateDraft: DraftChange
}): ReactElement => (
  <>
    <Field>
      <FieldLabel htmlFor="schedule-session">投递到会话</FieldLabel>
      <Select value={sessionId} onValueChange={(sessionId) => updateDraft({ sessionId })} disabled={locked || busy}>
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
  </>
)

const ScheduleKindField = ({ kind, locked, busy, updateDraft }: { kind: ScheduleRecord['kind']; locked: boolean; busy: boolean; updateDraft: DraftChange }): ReactElement => (
  <Field>
    <FieldLabel htmlFor="schedule-kind">定时规则</FieldLabel>
    <Select value={kind} onValueChange={(value): void => updateDraft({ kind: value as ScheduleRecord['kind'] })} disabled={busy}>
      <SelectTrigger id="schedule-kind" className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {(Object.keys(kinds) as ScheduleRecord['kind'][])
            .filter((value) => !locked || value !== 'after')
            .map((value) => (
              <SelectItem key={value} value={value}>
                {kinds[value]}
              </SelectItem>
            ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  </Field>
)

const ScheduleSecondsField = ({ kind, seconds, busy, updateDraft }: { kind: ScheduleRecord['kind']; seconds: number; busy: boolean; updateDraft: DraftChange }): ReactElement => (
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
)

const ScheduleAtField = ({ at, busy, updateDraft }: { at: string; busy: boolean; updateDraft: DraftChange }): ReactElement => (
  <Field>
    <FieldLabel htmlFor="schedule-at">当地日期与时间</FieldLabel>
    <Input id="schedule-at" type="datetime-local" step="0.001" value={at} onChange={(event): void => updateDraft({ at: event.target.value })} required disabled={busy} />
  </Field>
)

const ScheduleTimeField = ({ time, busy, updateDraft }: { time: string; busy: boolean; updateDraft: DraftChange }): ReactElement => (
  <Field>
    <FieldLabel htmlFor="schedule-time">当地时间</FieldLabel>
    <Input id="schedule-time" type="time" step="0.001" value={time} onChange={(event): void => updateDraft({ time: event.target.value })} required disabled={busy} />
  </Field>
)

const ScheduleWeekdayField = ({ weekdays, busy, updateDraft }: { weekdays: number[]; busy: boolean; updateDraft: DraftChange }): ReactElement => (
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
)

const ScheduleCronField = ({ expression, busy, updateDraft }: { expression: string; busy: boolean; updateDraft: DraftChange }): ReactElement => (
  <Field>
    <FieldLabel htmlFor="schedule-cron">Cron（分钟 小时 日 月 星期）</FieldLabel>
    <Input id="schedule-cron" value={expression} maxLength={256} onChange={(event): void => updateDraft({ expression: event.target.value })} required disabled={busy} />
  </Field>
)

const ScheduleZoneField = ({ zone, busy, updateDraft }: { zone: string; busy: boolean; updateDraft: DraftChange }): ReactElement => (
  <Field>
    <FieldLabel htmlFor="schedule-zone">时区（UTC 或 IANA 名称）</FieldLabel>
    <Input id="schedule-zone" value={zone} onChange={(event): void => updateDraft({ zone: event.target.value })} placeholder="Asia/Shanghai" required disabled={busy} />
  </Field>
)

/** Kind selector plus every rule-specific field in the same order as the form. */
export const ScheduleRuleFields = ({
  kind,
  seconds,
  at,
  time,
  weekdays,
  expression,
  zone,
  locked,
  busy,
  updateDraft,
}: {
  kind: ScheduleRecord['kind']
  seconds: number
  at: string
  time: string
  weekdays: number[]
  expression: string
  zone: string
  locked: boolean
  busy: boolean
  updateDraft: DraftChange
}): ReactElement => (
  <>
    <ScheduleKindField kind={kind} locked={locked} busy={busy} updateDraft={updateDraft} />
    {kind === 'after' || kind === 'every' ? <ScheduleSecondsField kind={kind} seconds={seconds} busy={busy} updateDraft={updateDraft} /> : null}
    {kind === 'at' ? <ScheduleAtField at={at} busy={busy} updateDraft={updateDraft} /> : null}
    {kind === 'daily' || kind === 'weekly' ? <ScheduleTimeField time={time} busy={busy} updateDraft={updateDraft} /> : null}
    {kind === 'weekly' ? <ScheduleWeekdayField weekdays={weekdays} busy={busy} updateDraft={updateDraft} /> : null}
    {kind === 'cron' ? <ScheduleCronField expression={expression} busy={busy} updateDraft={updateDraft} /> : null}
    {kind !== 'after' && kind !== 'every' ? <ScheduleZoneField zone={zone} busy={busy} updateDraft={updateDraft} /> : null}
  </>
)

/** Next-run preview with both schedule-zone and local timezone renderings. */
export const SchedulePreviewStatus = ({ preview, zone }: { preview: SchedulePreview; zone: string }): ReactElement => (
  <p role="status" className="text-muted-foreground text-xs">
    {preview.at ? (
      <>
        预计下次：<time dateTime={preview.at}>{timeText(preview.at, zone)}</time>（日程时区 {zone}）<br />
        本机时间：{timeText(preview.at)}
      </>
    ) : (
      (preview.relative ?? preview.error)
    )}
  </p>
)
