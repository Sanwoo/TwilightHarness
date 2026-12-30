/**
 * Module: renderer/settings/ptc-settings-parts
 * Responsibility: PTC program-mode select, conditional persistence switch and save actions.
 * Boundary: presentational controls bound to the PTC settings controller state.
 */
import type { ReactElement } from 'react'
import type { PtcUserSettings } from '@workspace/shared/capabilities'
import { FieldError } from '@workspace/ui/components/field'
import { SelectControl } from '@workspace/ui/composites/select-control'
import { SettingsFormActions } from './settings-form-actions.tsx'
import { SettingsSwitchRow } from './settings-feedback.tsx'
import type { PtcSettingsController } from './ptc-settings-state.ts'

const modeOptions = [
  { value: 'per-call', label: '单次函数' },
  { value: 'persistent-in-memory', label: '会话 REPL' },
  { value: 'vm-script', label: '脚本语句' },
] satisfies { value: PtcUserSettings['executionMode']; label: string }[]

interface PtcModeFieldProps {
  config: PtcUserSettings
  errors: Map<keyof PtcUserSettings, string>
  disabled: boolean
  setConfig: (update: PtcUserSettings | ((config: PtcUserSettings) => PtcUserSettings)) => void
}

/** Program mode select, conditional Script persistence toggle and mode validation feedback. */
export const PtcModeField = ({ config, errors, disabled, setConfig }: PtcModeFieldProps): ReactElement => {
  const persistenceInvalid = errors.has('scriptPersistence')
  const applyMode = (mode: PtcUserSettings['executionMode']): void => {
    setConfig((current) => ({ ...current, executionMode: mode, scriptPersistence: mode === 'vm-script' && current.scriptPersistence }))
  }
  return (
    <>
      <div className="settings-item-row">
        <span className="settings-item-copy">
          <label className="settings-row-name" htmlFor="ptc-mode">
            调用模式
          </label>
        </span>
        <SelectControl
          id="ptc-mode"
          ariaLabel="调用模式"
          ariaInvalid={persistenceInvalid}
          ariaDescribedBy={persistenceInvalid ? 'ptc-mode-error' : undefined}
          triggerClassName="settings-row-select"
          value={config.executionMode}
          disabled={disabled}
          options={modeOptions}
          onValueChange={(value): void => {
            const option = modeOptions.find((entry) => entry.value === value)
            if (option) applyMode(option.value)
          }}
        />
      </div>
      {persistenceInvalid ? (
        <FieldError id="ptc-mode-error" className="settings-row-error">
          {errors.get('scriptPersistence')}
        </FieldError>
      ) : null}
      {config.executionMode === 'vm-script' ? (
        <SettingsSwitchRow
          id="ptc-persistence"
          label="保留 Script JSON 状态"
          checked={config.scriptPersistence}
          disabled={disabled}
          onChange={(checked): void => setConfig((current) => ({ ...current, scriptPersistence: checked }))}
        />
      ) : null}
    </>
  )
}

/** Save, conflict resolution, reload and feedback controls for the PTC settings form. */
export const PtcSettingsActions = ({ controller }: { controller: PtcSettingsController }): ReactElement => {
  const { draft, state, saving, reading, conflict, valid, reload, rebase, save } = controller
  return (
    <SettingsFormActions
      label="保存"
      showReload={Boolean(reading.error) && !conflict}
      canSave={!!state && valid && draft.edited}
      saving={saving}
      loading={reading.loading}
      conflict={conflict}
      reload={reload}
      rebase={rebase}
      save={(): void => {
        void save()
      }}
      error={reading.error}
    />
  )
}
