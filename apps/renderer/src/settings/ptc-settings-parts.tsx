/**
 * Module: renderer/settings/ptc-settings-parts
 * Responsibility: PTC syntax and persistence controls with save/reload actions.
 * Boundary: presentational controls bound to the PTC settings controller state.
 */
import type { ReactElement } from 'react'
import { ptcMode, type PtcUserSettings } from '@workspace/shared/capabilities'
import { Checkbox } from '@workspace/ui/components/checkbox'
import { Field, FieldDescription, FieldError, FieldLabel } from '@workspace/ui/components/field'
import { SelectControl } from '@workspace/ui/components/select'
import { SettingsFormActions } from './settings-form-actions.tsx'
import type { PtcSettingsController } from './ptc-settings-state.ts'

/** Program syntax selector, Script persistence toggle and syntax guidance. */
export const PtcModeField = ({
  config,
  errors,
  disabled,
  setConfig,
}: {
  config: PtcUserSettings
  errors: Map<keyof PtcUserSettings, string>
  disabled: boolean
  setConfig: (update: PtcUserSettings | ((config: PtcUserSettings) => PtcUserSettings)) => void
}): ReactElement => (
  <Field className="settings-field">
    <FieldLabel htmlFor="ptc-mode">程序语法</FieldLabel>
    <SelectControl
      id="ptc-mode"
      value={config.executionMode}
      disabled={disabled}
      ariaInvalid={errors.has('scriptPersistence')}
      ariaDescribedBy={errors.has('scriptPersistence') ? 'ptc-mode-error' : undefined}
      options={[
        { value: 'per-call', label: 'async 函数体 · 每次独立' },
        { value: 'persistent-in-memory', label: 'REPL · 保留 JSON 状态' },
        { value: 'vm-script', label: 'Script · 最后表达式' },
      ]}
      onValueChange={(mode): void => {
        if (mode === 'per-call' || mode === 'persistent-in-memory' || mode === 'vm-script')
          setConfig((current) => ({ ...current, executionMode: mode, scriptPersistence: mode === 'vm-script' && current.scriptPersistence }))
      }}
    />
    {errors.has('scriptPersistence') ? <FieldError id="ptc-mode-error">{errors.get('scriptPersistence')}</FieldError> : null}
    <FieldDescription>
      {config.executionMode === 'per-call' ? '隔离 QuickJS；支持顶层 await 和 return，结果需显式 return。' : '隔离 QuickJS；支持顶层 await，最后表达式作为结果，不支持顶层 return。'} 无
      require、模块加载或宿主进程访问。
    </FieldDescription>
    {config.executionMode === 'vm-script' ? (
      <div className="settings-checkline">
        <Checkbox
          id="ptc-persistence"
          aria-label="保留 Script JSON 状态"
          checked={config.scriptPersistence}
          disabled={disabled}
          onCheckedChange={(checked): void => setConfig((current) => ({ ...current, scriptPersistence: checked === true }))}
        />
        <label htmlFor="ptc-persistence">保留 Script JSON 状态</label>
      </div>
    ) : null}
    <p className="settings-status-line">
      {ptcMode(config).retainsState ? 'store/load 的 JSON 状态仅属于当前代理；取消、重启、恢复或权限变化后清空。' : '每次调用使用全新环境，不保留变量或 JSON 状态。'}{' '}
      执行时限、输出与资源限额由当前部署统一配置。
    </p>
  </Field>
)

/** Save, conflict resolution, reload and feedback controls for the PTC settings form. */
export const PtcSettingsActions = ({ controller }: { controller: PtcSettingsController }): ReactElement => {
  const { draft, state, saving, reading, conflict, valid, feedback, setFeedback, save } = controller
  const revision = state?.revision
  return (
    <SettingsFormActions
      label="保存 Node 程序设置"
      canSave={!!state && valid}
      saving={saving}
      loading={reading.loading}
      conflict={conflict}
      reload={reading.reload}
      rebase={(): void => {
        if (revision !== undefined) draft.change({ revision })
      }}
      save={(): void => {
        void save()
      }}
      feedback={feedback}
      setFeedback={setFeedback}
      error={reading.error}
    />
  )
}
