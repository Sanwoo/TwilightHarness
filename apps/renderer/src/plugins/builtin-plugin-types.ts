import type { BrowserObservation, JsonValue, PtcRunResult, PtcSettings, SkillSettings, SkillSummary, TodoResult, WebResultView, WorkspaceToolResult } from '@workspace/shared'

export interface BuiltinSettingResults {
  browser: { revision: number; value: boolean }
  parallel: { revision: number; value: number }
  ptc: { revision: number; value: PtcSettings }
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
