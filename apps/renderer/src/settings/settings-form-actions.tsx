import { Button } from '@workspace/ui/components/button'
import type { ReactElement } from 'react'
import { DraftConflict } from '../app/draft-conflict.tsx'

export interface SettingsFeedback {
  message: string
  error: boolean
}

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
    <Button
      disabled={!canSave || saving || loading || conflict}
      onClick={(): void => {
        save()
      }}
    >
      {label}
    </Button>
    {conflict ? <DraftConflict disabled={saving || loading} reload={reload} rebase={rebase} /> : null}
    <Button
      variant="outline"
      disabled={saving || loading}
      onClick={(): void => {
        setFeedback(null)
        reload()
      }}
    >
      {loading ? '正在读取…' : '重新读取设置'}
    </Button>
    {error ? <p role="alert">{error}</p> : null}
    {feedback ? <p role={feedback.error ? 'alert' : 'status'}>{feedback.message}</p> : null}
  </>
)
