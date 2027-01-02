/**
 * Module: kernel/contracts/profile
 * Responsibility: consumer-defined profile resource facets, scope ports and shared identity types.
 * Boundary: type-only imports from domains; no runtime behavior or Electron dependencies.
 */
import type { BrowserDownload, ImageAttachmentRef, ModelRoute, ModelSelection } from '@workspace/shared/capabilities'
import type { LocalInput, LocalOutput, LocalProject, LocalScopeInput, LocalSequence, LocalSnapshot, ReadingAnchor, UiPreferencesView } from '@workspace/shared/shell'
import type { SessionResourceLayout } from '@workspace/shared/resources'
import type { ScheduleHistoryState, ScheduleState } from '@workspace/shared/schedules'
import type { BlobRef, ExecutionSettingsState, TaskState } from '@workspace/shared/tasks'
import type { ChatFile, ChatImageSource, SessionEvent, SessionHeader } from '@workspace/shared/sessions'

import type { TrustedConfirmationRequest } from '../policy/shared.ts'
import type { JobHistoryStore } from '../../automation/jobs/job-history.ts'
import type { JobRegistry } from '../../automation/jobs/job-registry.ts'
import type { AutomationApi } from '../../automation/api/automation-api.ts'
import type { Schedules } from '../../automation/schedules/schedule-service.ts'
import type { WorkflowHistory } from '../../automation/workflows/workflow-history.ts'
import type { WorkflowHost } from '../../automation/workflows/workflow-host.ts'
import type { BrowserImport } from '../../capabilities/browser/browser-session.ts'
import type { Forge } from '../../capabilities/forge/forge-service.ts'
import type { McpCatalogStore } from '../../capabilities/mcp/mcp-catalog.ts'
import type { McpService } from '../../capabilities/mcp/mcp-service.ts'
import type { McpSettingsStore } from '../../capabilities/mcp/mcp-settings.ts'
import type { NativeService } from '../../capabilities/native/native-service.ts'
import type { WebProviders } from '../../capabilities/web/web-providers.ts'
import type { WebSettingsStore } from '../../capabilities/web/web-settings.ts'
import type { Worktrees } from '../../capabilities/worktrees/worktree-service.ts'
import type { PiLifecycle } from '../../execution/agent/pi-lifecycle.ts'
import type { TaskController } from '../../execution/control/task-controller.ts'
import type { ModelRegistry } from '../../execution/models/model-registry.ts'
import type { PtcHost } from '../../execution/ptc/ptc-host.ts'
import type { ProcessHost } from '../../platform/process/process-host.ts'
import type { PluginManager } from '../../extensions/plugins/plugin-manager.ts'
import type { SkillSettingsStore } from '../../extensions/skills/skill-settings.ts'
import type { ProcessTools } from '../../platform/process/process-tools.ts'
import type { ChatImageType, NormalizedImage } from '../../resources/attachments/chat-image.ts'
import type { ImageAttachments } from '../../resources/attachments/image-attachments.ts'
import type { WorkspaceChanges } from '../../resources/workspace/workspace-changes.ts'
import type { WorkspaceFiles } from '../../resources/workspace/workspace-tools.ts'
import type { buildChatContext } from '../../sessions/chat-service.ts'
import type { ConversationStore } from '../../sessions/conversation-store.ts'
import type { SessionJournal } from '../../sessions/session-journal.ts'
import type { TaskApi } from '../../sessions/task-checkpoints.ts'
import type { DurableStore } from '../../storage/durable-store.ts'
import type { DirectoryGrantTarget } from '../../storage/local-files.ts'
import type { ToolRegistry } from '../../execution/tools/tool-registry.ts'
import type { BuiltinRuntime } from '../../extensions/builtin/builtin-runtime.ts'
import type { TrustedSkills } from '../../extensions/skills/trusted-skills.ts'

/** Built-in tool registry, plugin host and trusted skills owned by the application or a test. */
export interface PluginRuntime {
  registry: ToolRegistry
  builtin: BuiltinRuntime
  trustedSkills: TrustedSkills
}

/** Host-selected Profile and its local device identity; renderer never supplies either. */
export interface LocalIdentity {
  profileId: string
  deviceId: string
}

/** Minimum scope authority every guarded profile transition may rely on. */
export type ProfileScopePort = Pick<ProfileScopeResources, 'scope' | 'assertScope' | 'revision'>

/** Scope identity, committed snapshots and profile-local preferences. */
export interface ProfileScopeResources {
  deviceId: string
  scope: LocalScopeInput
  historyRoot: string
  assertScope: (input: LocalScopeInput) => void
  revision: () => number
  snapshot: () => LocalSnapshot
  checkSequence: (input: LocalInput<'checkLocalSequence'>) => LocalSequence
  projectSnapshot: (id: string) => LocalProject | undefined
  loadPreferences: (input: LocalScopeInput) => UiPreferencesView
  savePreferences: (input: LocalInput<'saveUiPreferences'>, anchor?: ReadingAnchor, workspace?: SessionResourceLayout) => Promise<UiPreferencesView>
  removeSessionPreferences: (input: LocalScopeInput, projectId: string, conversationId: string) => Promise<UiPreferencesView>
}

/** Project records, directory grants and permissions. */
export interface ProjectResources {
  openProjectFolder: (input: LocalInput<'openProjectFolder'>, choose: () => Promise<string | undefined>, expected?: DirectoryGrantTarget) => Promise<LocalOutput<'openProjectFolder'>>
  /** Artifact ids currently referenced by durable project files. */
  artifactIds: (projectId: string) => string[]
  chooseDirectory: (input: LocalInput<'chooseDirectory'>, choose: () => Promise<string | undefined>, expected?: DirectoryGrantTarget) => Promise<LocalSnapshot>
  revokeDirectory: (input: LocalInput<'revokeDirectory'>) => Promise<LocalSnapshot>
  permissions: (input: LocalInput<'setLocalPermissions'>) => Promise<LocalSnapshot>
  setProjectNetworkAllowlist: (input: LocalInput<'setProjectNetworkAllowlist'>) => Promise<LocalSnapshot>
  /** Remove only the profile-local immutable artifact directory for one project. */
  removeProjectArtifacts: (projectId: string) => void
  /** Remove the project metadata row after all dependent data has been cleaned. */
  removeProject: (input: LocalInput<'removeProject'>) => Promise<LocalSnapshot>
}

/** Workspace files, immutable artifacts, attachments and browser imports. */
export interface WorkspaceResources {
  workspace: WorkspaceFiles
  workspaceChanges?: WorkspaceChanges
  readText: (projectId: string, fileId: string) => string
  readArtifact: (projectId: string, ref: BlobRef) => string
  writeArtifact: (input: LocalScopeInput & { projectId: string }, bytes: Buffer) => BlobRef
  removeArtifact: (projectId: string, id: string) => boolean
  readChatImage: (projectId: string, id: string) => { data: string; mediaType: ChatImageType; width: number; height: number }
  readImageAttachment: (projectId: string, ref: ImageAttachmentRef) => NormalizedImage
  readImageSourceBytes: (projectId: string, ref: ImageAttachmentRef, source: ChatImageSource) => number
  readImageSourceLabel: (projectId: string, ref: ImageAttachmentRef, source: ChatImageSource) => string
  requestImageAttachment: (projectId: string, ref: ImageAttachmentRef, route: ModelRoute, signal?: AbortSignal) => Promise<NormalizedImage>
  imageExecutionPath: (projectId: string, ref: ImageAttachmentRef) => string
  importChatImages: (input: LocalScopeInput & { projectId: string }, images: Parameters<ImageAttachments['save']>[1]) => Promise<ChatFile[]>
  importChatPaths: (input: LocalScopeInput & { projectId: string }, paths: string[]) => Promise<ChatFile[]>
  acceptBrowserImport: (task: TaskState, input: BrowserImport, childId: string | undefined, signal: AbortSignal) => Promise<BrowserDownload>
  readBrowserUpload: (projectId: string, fileId: string) => { name: string; bytes: Buffer }
}

/** Conversation records and journal event subscriptions. */
export interface ConversationResources {
  conversations: ConversationStore
  journal: SessionJournal
  sessionHeader: (id: string) => SessionHeader
  sessionEvents: (id: string) => SessionEvent[]
  subscribeSessionEvents: (listener: (session: string, event: SessionEvent) => void) => () => void
}

/** Model registry, route-bound chat input and credential resolution. */
export interface ModelChatResources {
  models: ModelRegistry
  /** Serialize provider route changes with the task/default model switch transaction. */
  modelTransaction?: <T>(operation: () => T | Promise<T>) => Promise<T>
  verifyChatInput: (projectId: string, id: string) => void
  buildChatContext: (projectId: string, id: string, mode: 'fake' | 'real', selection?: ModelSelection) => ReturnType<typeof buildChatContext>
  runtimeKey: (input: LocalScopeInput, projectId: string, selection?: ModelSelection) => Promise<string>
}

/** Composition-root execution policy fixed for the lifetime of one profile. */
export interface ExecutionPolicyResources {
  /** Test-only opt-in for fake-model tasks; absent in packaged production composition. */
  executionPolicy: {
    readonly allowFakeModel: boolean
  }
}

/** Execution settings, task control and the Pi lifecycle hooks. */
export interface ExecutionResources {
  executionSettings: () => ExecutionSettingsState
  saveExecutionSettings: (input: LocalInput<'saveExecutionSettings'>) => Promise<ExecutionSettingsState>
  taskControl?: TaskController | undefined
  lifecycle: PiLifecycle
}

/** Main-owned native confirmation surface bound to the live Profile window. */
export interface ProfileConfirmation {
  /** Ask the user for trusted confirmation; resolves false when unavailable, stale or cancelled. */
  confirm: (request: TrustedConfirmationRequest, options?: { signal?: AbortSignal }) => Promise<boolean>
  available: () => boolean
}

/** Profile-level trusted confirmation channel for main-owned operations such as Agent tools. */
export interface ConfirmationResources {
  confirmation?: ProfileConfirmation | undefined
}

/** Profile-wide loopback automation HTTP API service and durable settings facade. */
export interface AutomationApiResources {
  automationApi: AutomationApi
}

/** Optional platform/tool services attached by the profile assembly. */
export interface CapabilityResources {
  native?: NativeService | undefined
  plugins?: PluginManager | undefined
  schedules?: Schedules | undefined
  scheduleStore: DurableStore<ScheduleState>
  scheduleHistoryStore: DurableStore<ScheduleHistoryState>
  jobs?: JobRegistry
  workflow?: WorkflowHost
  workflowHistory: WorkflowHistory
  jobHistory: JobHistoryStore
  worktrees?: Worktrees
  processHost?: ProcessHost | undefined
  forge?: Forge
  processes?: ProcessTools
  ptc?: PtcHost
  skills: SkillSettingsStore
  mcpCatalog: McpCatalogStore
  mcpSettings: McpSettingsStore
  mcp?: McpService
  webSettings: WebSettingsStore
  web: WebProviders
}

/** Composed profile resource facets; domains must depend only on the narrow facet they need. */
export interface ProfileResourceSet
  extends
    PluginRuntime,
    TaskApi,
    ProfileScopeResources,
    ProjectResources,
    WorkspaceResources,
    ConversationResources,
    ModelChatResources,
    ExecutionResources,
    ExecutionPolicyResources,
    ConfirmationResources,
    AutomationApiResources,
    CapabilityResources {}

export type { TaskApi } from '../../sessions/task-checkpoints.ts'
