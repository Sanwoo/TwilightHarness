/** Presentational general preference rows backed by the active profile's persisted settings. */

import type { Preferences } from '@workspace/shared/shell'
import type { ReactElement } from 'react'
import { Switch } from '@workspace/ui/components/switch'
import { SelectControl } from '@workspace/ui/composites/select-control'
import { getDesktopBridge } from '../app/clients/settings.ts'
import type { PreferencesUpdater } from './preferences.ts'
import { SettingsPageHeader } from './settings-page-header.tsx'

interface PreferencesProps {
  preferences: Preferences
  hydrated: boolean
  saving: boolean
  updatePreferences: (update: PreferencesUpdater) => Promise<void>
}

const themeOptions = [
  { value: 'light', label: '日间' },
  { value: 'dark', label: '夜间' },
  { value: 'system', label: '跟随系统' },
]

/** Horizontal preference row with its control aligned to the trailing edge. */
const PreferenceRow = ({ label, description, control }: { label: string; description: string; control: ReactElement }): ReactElement => (
  <div className="settings-item-row">
    <span className="settings-item-copy">
      <span className="settings-row-name">{label}</span>
      <span className="settings-item-desc">{description}</span>
    </span>
    {control}
  </div>
)

const ThemePreferenceRow = ({ preferences, disabled, updatePreferences }: Pick<PreferencesProps, 'preferences' | 'updatePreferences'> & { disabled: boolean }): ReactElement => (
  <PreferenceRow
    label="外观"
    description="跟随系统或固定使用日间 / 夜间"
    control={
      <SelectControl
        id="theme-preference"
        ariaLabel="主题"
        triggerClassName="settings-compact-select"
        value={preferences.theme ?? 'system'}
        disabled={disabled}
        options={themeOptions}
        onValueChange={(theme): void => {
          if (theme === 'light' || theme === 'dark' || theme === 'system') void updatePreferences((current) => ({ ...current, theme }))
        }}
      />
    }
  />
)

const TogglePreferenceRow = ({
  id,
  label,
  description,
  checked,
  disabled,
  onCheckedChange,
}: {
  id: string
  label: string
  description: string
  checked: boolean
  disabled: boolean
  onCheckedChange: (checked: boolean) => void
}): ReactElement => <PreferenceRow label={label} description={description} control={<Switch id={id} aria-label={label} checked={checked} disabled={disabled} onCheckedChange={onCheckedChange} />} />

/** Interface preference controls with automatic persistence. */
export const GeneralSettingsSections = ({ preferences, hydrated, saving, updatePreferences }: PreferencesProps): ReactElement => {
  const disabled = !getDesktopBridge() || !hydrated
  return (
    <section aria-label="通用偏好" aria-busy={saving} data-hydrated={hydrated} data-saving={saving} className="settings-view">
      <SettingsPageHeader title="通用偏好" />
      <div className="settings-fields">
        <ThemePreferenceRow preferences={preferences} disabled={disabled} updatePreferences={updatePreferences} />
        <TogglePreferenceRow
          id="details-preference"
          label="显示运行环境"
          description="在状态里显示 Runtime 版本信息"
          checked={preferences.showRuntimeDetails}
          disabled={disabled}
          onCheckedChange={(checked): void => void updatePreferences((current) => ({ ...current, showRuntimeDetails: checked }))}
        />
      </div>
    </section>
  )
}
