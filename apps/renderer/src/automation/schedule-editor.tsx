import type { LocalScopeInput } from '@workspace/shared/shell'
import type { ScheduleTask } from '@workspace/shared/schedules'
import type { SessionEntry } from '@workspace/shared/sessions'
import { Button } from '@workspace/ui/components/button'
import { DialogFooter } from '@workspace/ui/components/dialog'
import { FieldGroup } from '@workspace/ui/components/field'
import type { ReactElement } from 'react'
import { ScheduleDeliveryFields, SchedulePreviewStatus, ScheduleRuleFields } from './schedule-editor-fields.tsx'
import { useScheduleEditorState, useScheduleSubmission } from './schedule-editor-state.ts'

/** Create or update one schedule from its retained draft and revalidated timing intent. */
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
  task?: ScheduleTask | undefined
  selected?: string | undefined
  done: () => void
  close: () => void
}): ReactElement => {
  const state = useScheduleEditorState({ scope, sessions, task, selected })
  const { draft, sessionId, title, prompt, kind, seconds, zone, time, at, weekdays, expression, preview, previewZone, intent, updateDraft } = state
  const session = sessions.find((entry) => entry.id === sessionId)
  const { busy, error, submit } = useScheduleSubmission({ scope, session, sessionId, intent, title, prompt, draft, done })
  return (
    <form
      className="flex min-w-0 flex-col gap-6"
      onSubmit={(event): void => {
        event.preventDefault()
        void submit()
      }}
    >
      <FieldGroup>
        <ScheduleDeliveryFields sessions={sessions} sessionId={sessionId} title={title} prompt={prompt} locked={!!task} busy={busy} updateDraft={updateDraft} />
        <ScheduleRuleFields kind={kind} seconds={seconds} at={at} time={time} weekdays={weekdays} expression={expression} zone={zone} locked={!!task} busy={busy} updateDraft={updateDraft} />
        <SchedulePreviewStatus preview={preview} zone={previewZone} />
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
