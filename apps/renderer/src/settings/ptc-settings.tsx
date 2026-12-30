import type { ReactElement } from 'react'
import type { BuiltinPluginBridge } from '../plugins/builtin-plugin-types.ts'
import { usePtcSettingsController } from './ptc-settings-state.ts'
import { PtcModeField, PtcSettingsActions } from './ptc-settings-parts.tsx'

/** User-editable PTC syntax and persistence backed by the builtin plugin bridge; runtime limits stay deployment-owned. */
export const PtcSettingsPanel = ({ bridge }: { bridge: BuiltinPluginBridge }): ReactElement => {
  const controller = usePtcSettingsController(bridge)
  const { state, config, setConfig, saving, errors, conflict, reading } = controller
  const disabled = !state || saving || reading.loading || conflict
  return (
    <>
      <section aria-label="调用设置" className="settings-section">
        <div className="settings-fields">
          <PtcModeField config={config} errors={errors} disabled={disabled} setConfig={setConfig} />
        </div>
      </section>
      <PtcSettingsActions controller={controller} />
    </>
  )
}
