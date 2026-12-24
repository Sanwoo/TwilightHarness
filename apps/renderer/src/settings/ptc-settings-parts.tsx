/**
 * Module: renderer/settings/ptc-settings-parts
 * Responsibility: PTC program-mode choices and persistence guidance with save/reload actions.
 * Boundary: presentational controls bound to the PTC settings controller state.
 */
import type { ReactElement } from 'react'
import { ptcMode, type PtcUserSettings } from '@workspace/shared/capabilities'
import { FieldError } from '@workspace/ui/components/field'
import { RadioGroup, RadioGroupItem } from '@workspace/ui/components/radio-group'
import { SettingsFormActions } from './settings-form-actions.tsx'
import { SettingsSwitchRow } from './settings-feedback.tsx'
import type { PtcSettingsController } from './ptc-settings-state.ts'

const modeOptions = [
  {
    value: 'per-call',
    label: '每次独立',
    description: 'async 函数体，使用 return 返回结果；每次调用使用全新环境，不保留变量或 JSON 状态。',
  },
  {
    value: 'persistent-in-memory',
    label: '保留 JSON 状态',
    description: 'REPL 语句，最后表达式即结果；store/load 的 JSON 状态在当前代理内保留。',
  },
  {
    value: 'vm-script',
    label: 'Script',
    description: 'Script 语句，最后表达式即结果；可额外选择跨次调用保留 JSON 状态。',
  },
] satisfies { value: PtcUserSettings['executionMode']; label: string; description: string }[]

interface PtcModeFieldProps {
  config: PtcUserSettings
  errors: Map<keyof PtcUserSettings, string>
  disabled: boolean
  setConfig: (update: PtcUserSettings | ((config: PtcUserSettings) => PtcUserSettings)) => void
}

const PtcModeOptions = ({ config, disabled, invalid, setConfig }: Pick<PtcModeFieldProps, 'config' | 'disabled' | 'setConfig'> & { invalid: boolean }): ReactElement => {
  const applyMode = (mode: PtcUserSettings['executionMode']): void => {
    setConfig((current) => ({ ...current, executionMode: mode, scriptPersistence: mode === 'vm-script' && current.scriptPersistence }))
  }
  return (
    <RadioGroup
      className="settings-option-list"
      aria-label="调用模式"
      aria-invalid={invalid}
      aria-describedby={invalid ? 'ptc-mode-error' : undefined}
      value={config.executionMode}
      disabled={disabled}
      onValueChange={(value): void => {
        const option = modeOptions.find((entry) => entry.value === value)
        if (option) applyMode(option.value)
      }}
    >
      {modeOptions.map((option) => {
        const checked = config.executionMode === option.value
        return (
          <div
            key={option.value}
            className="settings-option-row"
            data-state={checked ? 'checked' : 'unchecked'}
            onClick={(): void => {
              if (!disabled && !checked) applyMode(option.value)
            }}
          >
            <span className="settings-option-copy">
              <span className="settings-option-title">{option.label}</span>
              <span className="settings-option-desc">{option.description}</span>
            </span>
            <RadioGroupItem
              value={option.value}
              aria-label={option.label}
              className="settings-option-indicator"
              aria-invalid={invalid}
              aria-describedby={invalid ? 'ptc-mode-error' : undefined}
              onClick={(event): void => event.stopPropagation()}
            />
          </div>
        )
      })}
    </RadioGroup>
  )
}

/** Program mode options, Script persistence toggle and syntax guidance. */
export const PtcModeField = ({ config, errors, disabled, setConfig }: PtcModeFieldProps): ReactElement => {
  const persistenceInvalid = errors.has('scriptPersistence')
  return (
    <>
      <PtcModeOptions config={config} disabled={disabled} invalid={persistenceInvalid} setConfig={setConfig} />
      {persistenceInvalid ? (
        <FieldError id="ptc-mode-error" className="settings-row-error">
          {errors.get('scriptPersistence')}
        </FieldError>
      ) : null}
      {config.executionMode === 'vm-script' ? (
        <SettingsSwitchRow
          id="ptc-persistence"
          label="保留 Script JSON 状态"
          description="状态仅属于当前代理；取消、重启、恢复或权限变化后清空。"
          descriptionId="ptc-persistence-description"
          checked={config.scriptPersistence}
          disabled={disabled}
          onChange={(checked): void => setConfig((current) => ({ ...current, scriptPersistence: checked }))}
        />
      ) : null}
      <p className="settings-status-line">
        {ptcMode(config).retainsState ? 'store/load 的 JSON 状态仅属于当前代理；取消、重启、恢复或权限变化后清空。' : '每次调用使用全新环境，不保留变量或 JSON 状态。'}{' '}
        执行时限、输出与资源限额由当前部署统一配置。
      </p>
    </>
  )
}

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
