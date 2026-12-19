import type { ReactElement } from 'react'
import type { BuiltinPluginBridge } from '../plugins/builtin-plugin-types.ts'
import { FieldGroup } from '@workspace/ui/components/field'
import { usePtcSettingsController } from './ptc-settings-state.ts'
import { PtcLimitsFields, PtcModeField, PtcSettingsActions } from './ptc-settings-parts.tsx'

/** Editable PTC syntax, persistence and resource limit settings backed by the builtin plugin bridge. */
export const PtcSettingsPanel = ({ bridge }: { bridge: BuiltinPluginBridge }): ReactElement => {
  const controller = usePtcSettingsController(bridge)
  const { state, config, setConfig, saving, limitsOpen, setLimitsOpen, errors } = controller
  const disabled = !state || saving
  return (
    <section aria-label="Node 程序调用设置" className="@container/ptc-settings flex min-w-0 flex-col gap-4">
      <h3 className="font-medium">Node 程序调用</h3>
      <FieldGroup>
        <PtcModeField config={config} errors={errors} disabled={disabled} setConfig={setConfig} />
        <PtcLimitsFields config={config} errors={errors} disabled={disabled} limitsOpen={limitsOpen} setLimitsOpen={setLimitsOpen} setConfig={setConfig} />
        <PtcSettingsActions controller={controller} />
      </FieldGroup>
    </section>
  )
}
