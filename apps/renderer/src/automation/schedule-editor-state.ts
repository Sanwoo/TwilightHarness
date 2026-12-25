/** Schedule editor draft, preview clock and save controller hooks. */
import type { LocalScopeInput } from '@workspace/shared/shell'
import { type ScheduleTask, formatScheduleLocalDateTime, resolveScheduleTiming, scheduleSelector, type ScheduleTimingIntent } from '@workspace/shared/schedules'
import type { SessionEntry } from '@workspace/shared/sessions'
import { useEffect, useMemo, useState } from 'react'
import { createSessionDraft, type Draft } from '../app/session-draft.ts'
import { useReadingVisible } from '../hooks/reading-visibility.ts'
import { previewOccurrence, scheduleTiming, errorText, type ScheduleDraft } from './schedule-utils.ts'
import { desktopClient } from '../app/clients/automation.ts'

const scheduleDrafts = createSessionDraft<ScheduleDraft>()

/** Revalidate at submission time, including while the calendar preview clock is paused. */
const saveSchedule = async (input: LocalScopeInput & { projectId: string; sessionId: string }, intent: ScheduleTimingIntent, title: string, prompt: string): Promise<void> => {
  resolveScheduleTiming(intent, Date.now())
  if ('current' in intent) {
    const { current, change } = intent
    await desktopClient.updateSchedule({ ...input, request: { id: current.id, expected: current, title, prompt, ...(change ? { change } : {}) } })
  } else {
    const request = { title, prompt, ...scheduleSelector(intent.timing) }
    await desktopClient.createSchedule({ ...input, request })
  }
}

const useSchedulePreviewClock = (visible: boolean, preview: ReturnType<typeof previewOccurrence>, previewNow: number, setPreviewNow: (now: number) => void): void => {
  useEffect(() => {
    if (!visible || preview.retained || !preview.at) return
    const delay = Math.min(2147483647, Date.parse(preview.at) - Date.now() + 1)
    if (delay <= 0) {
      void Promise.resolve().then(() => setPreviewNow(Date.now()))
      return
    }
    const timer = setTimeout(() => setPreviewNow(Date.now()), delay)
    return () => clearTimeout(timer)
  }, [visible, preview.at, preview.retained, previewNow, setPreviewNow])
}

/** Own draft retention, derived timing intent and preview clock for one schedule editor. */
export const useScheduleEditorState = ({ scope, sessions, task, selected }: { scope: LocalScopeInput; sessions: SessionEntry[]; task?: ScheduleTask | undefined; selected?: string | undefined }) => {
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
  const initialTimingKey = useMemo(() => JSON.stringify(scheduleTiming(initial)), [initial])
  const draft = scheduleDrafts.useDraft(scope, JSON.stringify([task?.sessionId ?? selected, task?.record.id ?? null]), initial)
  const { sessionId, title, prompt, kind, seconds, zone, time, at, weekdays, expression } = draft.value
  const timing = scheduleTiming(draft.value)
  const timingKey = JSON.stringify(timing)
  // An unchanged local clock reading may denote either instant during a DST overlap.
  const change = record && timing.kind !== 'after' && timingKey !== initialTimingKey ? timing : undefined
  const intent: ScheduleTimingIntent = record ? { current: record, ...(change ? { change } : {}) } : { timing }
  const preview = previewOccurrence(intent, previewNow)
  useSchedulePreviewClock(visible, preview, previewNow, setPreviewNow)
  const previewZone = kind === 'after' || kind === 'every' ? localZone : zone
  const updateDraft: typeof draft.change = (update) => {
    const change = typeof update === 'function' ? update(draft.value) : update
    if (JSON.stringify(scheduleTiming({ ...draft.value, ...change })) !== timingKey) setPreviewNow(Date.now())
    draft.change(change)
  }
  return { draft, record, sessionId, title, prompt, kind, seconds, zone, time, at, weekdays, expression, preview, previewZone, intent, updateDraft }
}

/** Track the busy/error state and submit the current schedule intent. */
export const useScheduleSubmission = ({
  scope,
  session,
  sessionId,
  intent,
  title,
  prompt,
  draft,
  done,
}: {
  scope: LocalScopeInput
  session?: SessionEntry | undefined
  sessionId: string
  intent: ScheduleTimingIntent
  title: string
  prompt: string
  draft: Draft<ScheduleDraft>
  done: () => void
}) => {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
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
  return { busy, error, submit }
}
