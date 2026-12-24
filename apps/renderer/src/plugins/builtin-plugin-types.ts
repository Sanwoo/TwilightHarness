import type { BrowserObservation, PtcRunResult, PtcUserSettings, SkillSettings, SkillSummary, WebResultView } from '@workspace/shared/capabilities'
import type { JsonValue } from '@workspace/shared/common'
import type { TodoResult } from '@workspace/shared/tasks'
import type { WorkspaceToolResult } from '@workspace/shared/resources'

export interface BuiltinSettingResults {
  browser: { revision: number; value: boolean }
  ptc: { revision: number; value: PtcUserSettings }
  skills: SkillSettings
}
/** The statically installed general plugin owns these slots; third-party contexts stay open. */
export interface BuiltinPluginBridge {
  readResource: <Id extends keyof BuiltinResourceResults>(id: Id) => Promise<BuiltinResourceResults[Id]>
  readSetting: <Id extends keyof BuiltinSettingResults>(id: Id) => Promise<BuiltinSettingResults[Id]>
  writeSetting: <Id extends keyof BuiltinSettingResults>(id: Id, revision: number, value: JsonValue) => Promise<BuiltinSettingResults[Id]>
}

export interface BuiltinResultTypes {
  browser: BrowserObservation
  web: WebResultView
  json: JsonValue
  ptc: PtcRunResult & { code: string; description: string }
  skill: { summary: SkillSummary; file: string; text: string }
  workspace: WorkspaceToolResult
  todo: TodoResult
}
export interface BuiltinResourceResults {
  skills: BuiltinResultTypes['skill'][]
}
