import { Button } from '@workspace/ui/components/button'
import type { ReactElement } from 'react'
import { DraftConflict } from '../app/draft-conflict.tsx'

export interface SettingsFeedback {
  message: string
  error: boolean
}

const SettingsFormMessages = ({ error, feedback }: { error: string; feedback: SettingsFeedback | null }): ReactElement => (
  <>
    {error ? (
      <p role="alert" className="settings-status-line is-error">
        {error}
      </p>
    ) : null}
    {feedback ? (
      <p role={feedback.error ? 'alert' : 'status'} className={feedback.error ? 'settings-status-line is-error' : 'settings-status-line'}>
        {feedback.message}
      </p>
    ) : null}
  </>
)

/** Shared save, draft-conflict and reload controls for built-in plugin settings forms. */
export const SettingsFormActions = ({
  label,
  canSave,
  saving,
  loading,
  conflict,
  reload,
  rebase,
  save,
  feedback,
  setFeedback,
  error,
}: {
  label: string
  canSave: boolean
  saving: boolean
  loading: boolean
  conflict: boolean
  reload: () => void
  rebase: () => void
  save: () => void
  feedback: SettingsFeedback | null
  setFeedback: (value: SettingsFeedback | null) => void
  error: string
}): ReactElement => (
  <>
    {conflict ? (
      <div className="settings-notice">
        <DraftConflict disabled={saving || loading} reload={reload} rebase={rebase} />
      </div>
    ) : null}
    <div className="settings-form-actions">
      <Button
        type="button"
        disabled={!canSave || saving || loading || conflict}
        onClick={(): void => {
          save()
        }}
      >
        {label}
      </Button>
      <Button
        type="button"
        variant="ghost"
        className="settings-quiet-action"
        disabled={saving || loading}
        onClick={(): void => {
          setFeedback(null)
          reload()
        }}
      >
        {loading ? '正在读取…' : '重新读取设置'}
      </Button>
    </div>
    <SettingsFormMessages error={error} feedback={feedback} />
  </>
)
