import type { ProfileResources } from '../../app/profile-services.ts'

/** Required execution primitives plus independently optional Host modules. */
export type PiResources = Pick<
  ProfileResources,
  | 'registry'
  | 'trustedSkills'
  | 'scope'
  | 'readTask'
  | 'updateTask'
  | 'writeArtifact'
  | 'readArtifact'
  | 'readText'
  | 'projectSnapshot'
  | 'runtimeKey'
  | 'conversations'
  | 'executionSettings'
  | 'revision'
  | 'readTaskVersion'
  | 'findTask'
  | 'readImageAttachment'
  | 'requestImageAttachment'
> & {
  verifyChatInput?: ProfileResources['verifyChatInput']
  buildChatContext?: ProfileResources['buildChatContext']
  models?: ProfileResources['models']
  web?: ProfileResources['web']
  mcp?: ProfileResources['mcp']
  importChatImages?: ProfileResources['importChatImages']
  taskControl?: ProfileResources['taskControl']
  lifecycle?: ProfileResources['lifecycle']
  readBrowserUpload?: ProfileResources['readBrowserUpload']
  readChatImage?: ProfileResources['readChatImage']
  imageExecutionPath?: ProfileResources['imageExecutionPath']
  worktrees?: ProfileResources['worktrees']
  workspace?: ProfileResources['workspace']
  processes?: ProfileResources['processes']
  native?: ProfileResources['native']
  plugins?: ProfileResources['plugins']
  ptc?: ProfileResources['ptc']
  jobs?: ProfileResources['jobs']
  workflow?: ProfileResources['workflow']
  workflowHistory?: ProfileResources['workflowHistory']
  schedules?: ProfileResources['schedules']
  sessionHeader?: ProfileResources['sessionHeader']
  skills?: ProfileResources['skills']
}
