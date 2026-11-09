import type { JsonValue, PtcSettings, SkillSettings } from '@workspace/contracts'
import type { ClientPluginContext } from './plugin-runtime.tsx'

export interface BuiltinSettingResults {
  browser: { revision: number; value: boolean }
  parallel: { revision: number; value: number }
  ptc: { revision: number; value: PtcSettings }
  skills: SkillSettings
}
/** The statically installed general plugin owns these slots; third-party contexts stay open. */
export interface BuiltinPluginBridge extends Pick<ClientPluginContext['bridge'], 'readResource'> {
  readSetting: <Id extends keyof BuiltinSettingResults>(id: Id) => Promise<BuiltinSettingResults[Id]>
  writeSetting: <Id extends keyof BuiltinSettingResults>(id: Id, revision: number, value: JsonValue) => Promise<BuiltinSettingResults[Id]>
}
