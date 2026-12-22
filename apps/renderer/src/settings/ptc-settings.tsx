import type { ReactElement } from 'react'
import type { BuiltinPluginBridge } from '../plugins/builtin-plugin-types.ts'
import { usePtcSettingsController } from './ptc-settings-state.ts'
import { PtcLimitsFields, PtcModeField, PtcSettingsActions } from './ptc-settings-parts.tsx'

/** Editable PTC syntax, persistence and resource limit settings backed by the builtin plugin bridge. */
export const PtcSettingsPanel = ({ bridge }: { bridge: BuiltinPluginBridge }): ReactElement => {
  const controller = usePtcSettingsController(bridge)
  const { state, config, setConfig, saving, limitsOpen, setLimitsOpen, errors } = controller
  const disabled = !state || saving
  return (
    <>
      <section aria-label="调用模式" className="settings-section">
        <h3 className="settings-section-title">调用模式</h3>
        <div className="settings-fields">
          <PtcModeField config={config} errors={errors} disabled={disabled} setConfig={setConfig} />
        </div>
      </section>
      <PtcLimitsFields config={config} errors={errors} disabled={disabled} limitsOpen={limitsOpen} setLimitsOpen={setLimitsOpen} setConfig={setConfig} />
      <PtcSettingsActions controller={controller} />
    </>
  )
}
