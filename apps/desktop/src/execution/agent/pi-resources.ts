import type { ProfileResources } from '../../app/profile-resources.ts'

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
> &
  Partial<
    Pick<
      ProfileResources,
      | 'verifyChatInput'
      | 'buildChatContext'
      | 'models'
      | 'web'
      | 'mcp'
      | 'importChatImages'
      | 'taskControl'
      | 'lifecycle'
      | 'readBrowserUpload'
      | 'readChatImage'
      | 'imageExecutionPath'
      | 'worktrees'
      | 'workspace'
      | 'processes'
      | 'native'
      | 'plugins'
      | 'ptc'
      | 'jobs'
      | 'workflow'
      | 'workflowHistory'
      | 'schedules'
      | 'sessionHeader'
      | 'skills'
    >
  >
