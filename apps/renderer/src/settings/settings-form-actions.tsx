import { Button } from '@workspace/ui/components/button'
import type { ReactElement } from 'react'
import { DraftConflict } from '../app/draft-conflict.tsx'
import { SettingsStatusLine, SettingsQuietButton } from './settings-feedback.tsx'

/** Shared conditional save, draft-conflict and read-recovery controls for built-in plugin settings forms. */
export const SettingsFormActions = ({
  label,
  showReload,
  canSave,
  saving,
  loading,
  conflict,
  reload,
  rebase,
  save,
  error,
}: {
  label: string
  showReload: boolean
  canSave: boolean
  saving: boolean
  loading: boolean
  conflict: boolean
  reload: () => void
  rebase: () => void
  save: () => void
  error: string
}): ReactElement => (
  <>
    {conflict ? (
      <div className="settings-notice">
        <DraftConflict disabled={saving || loading} reload={reload} rebase={rebase} />
      </div>
    ) : null}
    <div className="settings-form-actions is-end">
      {showReload ? (
        <SettingsQuietButton disabled={saving || loading} onClick={reload}>
          重新读取设置
        </SettingsQuietButton>
      ) : null}
      <Button type="button" disabled={!canSave || saving || loading || conflict} onClick={save}>
        {label}
      </Button>
    </div>
    {error ? <SettingsStatusLine error>{error}</SettingsStatusLine> : null}
  </>
)
