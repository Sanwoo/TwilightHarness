import type {
  CapabilityResources,
  ConfirmationResources,
  ConversationResources,
  ExecutionPolicyResources,
  ExecutionResources,
  ModelChatResources,
  PluginRuntime,
  ProfileScopeResources,
  TaskApi,
  WorkspaceResources,
} from '../../kernel/contracts/profile.ts'

/** Required execution primitives plus independently optional Host modules. */
export type PiResources = Pick<PluginRuntime, 'registry' | 'trustedSkills'> &
  Pick<ProfileScopeResources, 'scope' | 'projectSnapshot' | 'revision'> &
  Pick<ExecutionPolicyResources, 'executionPolicy'> &
  Pick<TaskApi, 'readTask' | 'updateTask' | 'readTaskVersion' | 'findTask'> &
  Pick<WorkspaceResources, 'writeArtifact' | 'readArtifact' | 'readText' | 'readImageAttachment' | 'requestImageAttachment'> &
  Pick<ConversationResources, 'conversations'> &
  Pick<ModelChatResources, 'runtimeKey'> &
  Pick<ExecutionResources, 'executionSettings'> &
  Partial<
    Pick<ConfirmationResources, 'confirmation'> &
      Pick<ModelChatResources, 'verifyChatInput' | 'buildChatContext' | 'models'> &
      Pick<CapabilityResources, 'web' | 'mcp' | 'worktrees' | 'processes' | 'native' | 'plugins' | 'ptc' | 'jobs' | 'workflow' | 'workflowHistory' | 'schedules' | 'skills'> &
      Pick<WorkspaceResources, 'importChatImages' | 'readBrowserUpload' | 'readChatImage' | 'imageExecutionPath' | 'workspace'> &
      Pick<ExecutionResources, 'taskControl' | 'lifecycle'> &
      Pick<ConversationResources, 'sessionHeader'>
  >
