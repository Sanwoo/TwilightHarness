/** Presentational general preference rows backed by the active profile's persisted settings. */

import type { Preferences } from '@workspace/shared/shell'
import type { ReactElement } from 'react'
import { Checkbox } from '@workspace/ui/components/checkbox'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import { getDesktopBridge } from '../app/clients/settings.ts'

interface PreferencesProps {
  preferences: Preferences
  hydrated: boolean
  saving: boolean
  preferenceError: string | null
  updatePreferences: (next: Preferences) => Promise<void>
}

/** Horizontal preference row with its control aligned to the trailing edge. */
const PreferenceRow = ({ id, label, description, control }: { id: string; label: string; description: string; control: ReactElement }): ReactElement => (
  <div className="settings-item-row">
    <span className="settings-item-copy">
      <span className="settings-row-name" id={`${id}-label`}>
        {label}
      </span>
      <span className="settings-item-desc">{description}</span>
    </span>
    {control}
  </div>
)

const ThemePreferenceRow = ({ preferences, disabled, updatePreferences }: Pick<PreferencesProps, 'preferences' | 'updatePreferences'> & { disabled: boolean }): ReactElement => (
  <PreferenceRow
    id="theme-preference"
    label="外观"
    description="跟随系统或固定使用日间 / 夜间"
    control={
      <Select
        value={preferences.theme ?? 'system'}
        disabled={disabled}
        onValueChange={(theme): void => {
          if (theme === 'light' || theme === 'dark' || theme === 'system') void updatePreferences({ ...preferences, theme })
        }}
      >
        <SelectTrigger id="theme-preference" aria-label="主题" className="settings-compact-select">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            <SelectItem value="light">日间</SelectItem>
            <SelectItem value="dark">夜间</SelectItem>
            <SelectItem value="system">跟随系统</SelectItem>
          </SelectGroup>
        </SelectContent>
      </Select>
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
}): ReactElement => (
  <PreferenceRow
    id={id}
    label={label}
    description={description}
    control={<Checkbox id={id} aria-label={label} className="settings-switch" checked={checked} disabled={disabled} onCheckedChange={(value): void => onCheckedChange(value === true)} />}
  />
)

/** Interface preference controls and save feedback. */
export const GeneralSettingsSections = ({ preferences, hydrated, saving, preferenceError, updatePreferences }: PreferencesProps): ReactElement => {
  const disabled = !getDesktopBridge() || !hydrated || saving
  return (
    <section aria-label="界面偏好" data-hydrated={hydrated} data-saving={saving} className="settings-section">
      <h2 className="settings-section-title">界面偏好</h2>
      <div className="settings-fields">
        <ThemePreferenceRow preferences={preferences} disabled={disabled} updatePreferences={updatePreferences} />
        <TogglePreferenceRow
          id="compact-preference"
          label="紧凑布局"
          description="减少列表与侧栏间距"
          checked={preferences.density === 'compact'}
          disabled={disabled}
          onCheckedChange={(checked): void => void updatePreferences({ ...preferences, density: checked ? 'compact' : 'comfortable' })}
        />
        <TogglePreferenceRow
          id="details-preference"
          label="显示运行环境"
          description="在状态里显示 Runtime 版本信息"
          checked={preferences.showRuntimeDetails}
          disabled={disabled}
          onCheckedChange={(checked): void => void updatePreferences({ ...preferences, showRuntimeDetails: checked })}
        />
      </div>
      {saving ? (
        <p role="status" className="settings-status-line">
          正在保存…
        </p>
      ) : null}
      {preferenceError ? (
        <p role="alert" className="settings-status-line is-error">
          {preferenceError}
        </p>
      ) : null}
    </section>
  )
}
