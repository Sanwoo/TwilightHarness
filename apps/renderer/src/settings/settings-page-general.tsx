/** Presentational general preferences and runtime diagnostics sections for the settings page. */

import type { Preferences, RuntimeStatus } from '@workspace/shared/shell'
import type { ReactElement } from 'react'
import { Button } from '@workspace/ui/components/button'
import { Checkbox } from '@workspace/ui/components/checkbox'
import { Field, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import { getDesktopBridge } from '../app/clients/settings.ts'

const phaseLabels = { starting: '正在启动', ready: '已就绪', failed: '发生错误', stopping: '正在退出' } as const

interface PreferencesProps {
  preferences: Preferences
  hydrated: boolean
  saving: boolean
  status: RuntimeStatus | null
  preferenceError: string | null
  updatePreferences: (next: Preferences) => Promise<void>
}

/** Theme selector bound to the persisted preference set. */
const ThemePreferenceField = ({ preferences, disabled, onTheme }: { preferences: Preferences; disabled: boolean; onTheme: (theme: string) => void }): ReactElement => (
  <Field>
    <FieldLabel htmlFor="theme-preference">外观</FieldLabel>
    <Select value={preferences.theme ?? 'system'} disabled={disabled} onValueChange={onTheme}>
      <SelectTrigger id="theme-preference" aria-label="主题">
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
  </Field>
)

/** Horizontal checkbox preference row. */
const PreferenceToggle = ({
  id,
  label,
  checked,
  disabled,
  onCheckedChange,
}: {
  id: string
  label: string
  checked: boolean
  disabled: boolean
  onCheckedChange: (checked: boolean) => void
}): ReactElement => (
  <Field orientation="horizontal">
    <Checkbox id={id} checked={checked} disabled={disabled} onCheckedChange={(checked): void => onCheckedChange(checked === true)} />
    <FieldLabel htmlFor={id}>{label}</FieldLabel>
  </Field>
)

/** Interface preference controls, version summary and save status. */
const PreferencesSection = ({ preferences, hydrated, saving, status, preferenceError, updatePreferences }: PreferencesProps): ReactElement => {
  const disabled = !getDesktopBridge() || !hydrated || saving
  return (
    <section aria-label="界面偏好" data-hydrated={hydrated} data-saving={saving} className="settings-section">
      <h2 className="text-lg font-medium">界面偏好</h2>
      <FieldGroup className="settings-preferences gap-4">
        <ThemePreferenceField
          preferences={preferences}
          disabled={disabled}
          onTheme={(theme): void => {
            if (theme === 'light' || theme === 'dark' || theme === 'system') void updatePreferences({ ...preferences, theme })
          }}
        />
        <PreferenceToggle
          id="compact-preference"
          label="紧凑布局"
          checked={preferences.density === 'compact'}
          disabled={disabled}
          onCheckedChange={(checked) => void updatePreferences({ ...preferences, density: checked ? 'compact' : 'comfortable' })}
        />
        <PreferenceToggle
          id="details-preference"
          label="显示运行环境"
          checked={preferences.showRuntimeDetails}
          disabled={disabled}
          onCheckedChange={(checked) => void updatePreferences({ ...preferences, showRuntimeDetails: checked })}
        />
      </FieldGroup>
      {preferences.showRuntimeDetails && status?.versions ? (
        <p className="text-muted-foreground text-xs">
          Electron {status.versions.electron} · Node {status.versions.node} · Pi {status.versions.pi}
        </p>
      ) : null}
      <p role="status" className="text-muted-foreground text-sm">
        {!getDesktopBridge() ? '偏好设置在桌面应用中可用' : !hydrated ? '读取本地工作区后可编辑偏好' : saving ? '正在保存…' : '偏好已载入，修改后自动保存'}
      </p>
      {preferenceError ? (
        <p role="alert" className="text-destructive text-sm">
          {preferenceError}
        </p>
      ) : null}
    </section>
  )
}

/** Runtime phase, probe metrics and probe error panel. */
const RuntimeDiagnosticsSection = ({
  status,
  error,
  readError,
  startProbe,
}: {
  status: RuntimeStatus | null
  error: string | null
  readError: string | null
  startProbe: () => Promise<void>
}): ReactElement => (
  <details className="settings-section">
    <summary className="cursor-pointer font-medium">Runtime 探针与诊断</summary>
    <section aria-label="Runtime 状态" className="settings-section">
      <div className="flex items-center justify-between gap-4">
        <h2 className="text-lg font-medium">Runtime</h2>
        <span role="status" className="text-muted-foreground text-sm">
          {status ? phaseLabels[status.phase] : getDesktopBridge() ? '正在连接' : '浏览器预览'}
        </span>
      </div>
      <dl className="settings-metrics">
        <div>
          <dt className="text-muted-foreground">本地探针完成次数</dt>
          <dd className="mt-1 text-xl">{status?.completedProbes ?? '—'}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">当前任务</dt>
          <dd className="mt-1">{status?.probeRunning ? '探针运行中' : '空闲'}</dd>
        </div>
      </dl>
      <Button onClick={() => void startProbe()} disabled={status?.phase !== 'ready' || status.probeRunning}>
        {status?.probeRunning ? '正在保存检查点…' : '运行离线探针'}
      </Button>
      <p className="text-muted-foreground text-sm">探针约需 2 秒，可在运行时最小化或关闭窗口。通过托盘或 Dock 可重新打开；选择“退出”才会停止 Runtime。</p>
      {error || readError || status?.error ? (
        <p role="alert" className="text-destructive text-sm">
          {error ?? readError ?? status?.error}
        </p>
      ) : null}
    </section>
  </details>
)

/** Combined general-tab sections inside one content boundary. */
export const GeneralSettingsSections = (props: PreferencesProps & { error: string | null; readError: string | null; startProbe: () => Promise<void> }): ReactElement => (
  <>
    <PreferencesSection
      preferences={props.preferences}
      hydrated={props.hydrated}
      saving={props.saving}
      status={props.status}
      preferenceError={props.preferenceError}
      updatePreferences={props.updatePreferences}
    />
    <RuntimeDiagnosticsSection status={props.status} error={props.error} readError={props.readError} startProbe={props.startProbe} />
  </>
)
