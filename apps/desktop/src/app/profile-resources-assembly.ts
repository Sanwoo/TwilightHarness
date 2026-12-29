/**
 * Module: app/profile-resources-assembly
 * Responsibility: assemble the complete ProfileResources composite from opened stores, accessors and workspace tools.
 * Boundary: composition happens only in app/; individual facets retain narrow domain contracts.
 */
import { canonicalJson } from '@workspace/shared/common'
import { resolvePtcSettings, validatePtcSettings } from '@workspace/shared/capabilities'
import type { LocalCommitInput, LocalInput, LocalProject, LocalSequence, LocalSnapshot } from '@workspace/shared/shell'
import type { createSerialQueue } from '@workspace/shared/common'
import type { DurableStore } from '../storage/durable-store.ts'
import { createUiPreferences } from '../storage/ui-preferences.ts'
import { createAutomationApi } from '../automation/api/automation-api.ts'
import { createAutomationApiScheduleManager } from './automation-api-schedules.ts'
import { createProjectOperations } from '../storage/project-state.ts'
import { createAttachmentOperations } from '../resources/attachments/attachment-operations.ts'
import { createBrowserImporter } from '../capabilities/browser/browser-import.ts'
import { buildChatContext, readChatSubmission, verifyChatInput } from '../sessions/chat-service.ts'
import { LocalOperationError } from '../storage/local-error.ts'
import { normalizeExecutionSettings } from '@workspace/shared/tasks'
import type { ProjectsState, ProjectState } from '../storage/profile-storage-schema.ts'
import type { PluginRuntime } from './plugin-runtime.ts'
import { createProfileWorkspaceBundle, type ProfileWorkspaceBundle } from './profile-resources-workspace.ts'
import { profileConfirmation } from './profile-confirmation.ts'
import type { ProfileImageAccess } from './profile-resources-access.ts'
import type { ProfileCapabilityStores, ProfileHistoryStores, ProfilePreferenceStores } from './profile-resources-stores.ts'
import type { ProfileResources, ProfileResourceHost, ProfileResourceScope, ProfileScopeGuard } from './profile-resources-types.ts'

/** All opened stores, accessors and factories needed to assemble a complete profile resource set. */
export interface BuildProfileResourcesInput {
  host: ProfileResourceHost
  directory: string
  artifacts: string
  scope: ProfileResourceScope
  guard: ProfileScopeGuard
  freeze: () => void
  projects: DurableStore<ProjectsState>
  preferences: ProfilePreferenceStores['preferences']
  execution: ProfilePreferenceStores['execution']
  capabilities: ProfileCapabilityStores
  history: ProfileHistoryStores
  project: (state: ProjectsState, id: string) => ProjectState
  readProject: (id: string) => ProjectState
  readProjectSnapshot: (id: string) => LocalProject | undefined
  snapshot: () => LocalSnapshot
  change: (input: LocalCommitInput, update: (state: ProjectsState) => void) => Promise<LocalSnapshot>
  revision: () => number
  checkSequence: (input: LocalInput<'checkLocalSequence'>) => LocalSequence
  imageAccess: ProfileImageAccess
  modelTransactions: ReturnType<typeof createSerialQueue>
}

type ProfileBaseFacet = PluginRuntime &
  Pick<
    ProfileResources,
    | 'deviceId'
    | 'scheduleStore'
    | 'scheduleHistoryStore'
    | 'sessionHeader'
    | 'sessionEvents'
    | 'subscribeSessionEvents'
    | 'jobHistory'
    | 'workflowHistory'
    | 'workspace'
    | 'lifecycle'
    | 'conversations'
    | 'journal'
    | 'models'
    | 'modelTransaction'
    | 'skills'
    | 'mcpCatalog'
    | 'mcpSettings'
    | 'webSettings'
    | 'web'
    | 'historyRoot'
  >

const createProfileBaseFacet = (input: Pick<BuildProfileResourcesInput, 'host' | 'capabilities' | 'history' | 'modelTransactions'>, bundle: ProfileWorkspaceBundle): ProfileBaseFacet => ({
  ...input.host.plugins,
  deviceId: input.host.identity.deviceId,
  scheduleStore: input.history.scheduleStore,
  scheduleHistoryStore: input.history.scheduleHistoryStore,
  sessionHeader: input.history.journal.header,
  sessionEvents: input.history.journal.events,
  subscribeSessionEvents: input.history.journal.subscribe,
  jobHistory: input.history.jobHistory,
  workflowHistory: input.history.workflowHistory,
  workspace: bundle.workspace,
  lifecycle: bundle.lifecycle,
  conversations: input.history.conversations,
  journal: input.history.journal,
  models: input.capabilities.models,
  modelTransaction: input.modelTransactions.run,
  skills: input.capabilities.skills,
  mcpCatalog: input.capabilities.mcpCatalog,
  mcpSettings: input.capabilities.mcpSettings,
  webSettings: input.capabilities.webSettings,
  web: input.capabilities.web,
  historyRoot: input.history.historyRoot,
})

const createProfileScopeFacet = (
  input: Pick<BuildProfileResourcesInput, 'scope' | 'guard' | 'preferences' | 'projects' | 'readProjectSnapshot' | 'snapshot' | 'revision' | 'checkSequence'>,
): Pick<ProfileResources, 'scope' | 'snapshot' | 'projectSnapshot' | 'revision' | 'assertScope' | 'loadPreferences' | 'savePreferences' | 'removeSessionPreferences' | 'checkSequence'> => {
  const { loadPreferences, savePreferences, removeSessionPreferences } = createUiPreferences({ scope: input.scope, store: input.preferences, guard: input.guard })
  return {
    scope: input.scope,
    snapshot: input.snapshot,
    projectSnapshot: input.readProjectSnapshot,
    revision: input.revision,
    assertScope: input.guard,
    loadPreferences,
    savePreferences,
    removeSessionPreferences,
    checkSequence: input.checkSequence,
  }
}

const createProfileSettingsFacet = (
  input: BuildProfileResourcesInput,
  getResources: () => ProfileResources,
): Pick<ProfileResources, 'executionSettings' | 'saveExecutionSettings' | 'verifyChatInput' | 'buildChatContext' | 'runtimeKey'> => ({
  executionSettings: () => {
    input.guard(input.scope)
    return input.execution.read()
  },
  saveExecutionSettings: async (settingsInput) => {
    if (settingsInput.settings.ptc) validatePtcSettings(resolvePtcSettings(settingsInput.settings.ptc))
    const nextSettings = normalizeExecutionSettings(settingsInput.settings)
    const previous = resolvePtcSettings(input.execution.read().settings.ptc)
    const saved = await input.execution.commit(
      settingsInput.expectedRevision,
      () => input.guard(settingsInput),
      (state) => ({ revision: state.revision + 1, settings: nextSettings }),
    )
    if (canonicalJson(previous) !== canonicalJson(resolvePtcSettings(saved.settings.ptc))) await getResources().ptc?.invalidate()
    return saved
  },
  verifyChatInput: (projectId, id): void => verifyChatInput(getResources(), projectId, id),
  buildChatContext: (projectId, id, mode, selection): ReturnType<typeof buildChatContext> => buildChatContext(getResources(), readChatSubmission(getResources(), projectId, id), mode, selection),
  runtimeKey: async (scopeInput, projectId, selection): Promise<string> => {
    input.guard(scopeInput)
    if (!input.readProject(projectId).permissions.modelSend) throw new Error('Model send is not authorized')
    const key = await input.capabilities.models.readKey(selection)
    input.guard(scopeInput)
    if (!input.readProject(projectId).permissions.modelSend) throw new Error('Model send is not authorized')
    if (!key) throw new LocalOperationError('所选模型尚未配置 Key。')
    return key
  },
})

const createProfileProjectOperations = (input: BuildProfileResourcesInput, owner: () => ProfileResources): ReturnType<typeof createProjectOperations> =>
  createProjectOperations({
    artifacts: input.artifacts,
    guard: input.guard,
    readProject: input.readProject,
    project: input.project,
    change: input.change,
    snapshot: input.snapshot,
    owner,
  })

const createProfileAttachmentOperations = (input: BuildProfileResourcesInput, owner: () => ProfileResources): ReturnType<typeof createAttachmentOperations> =>
  createAttachmentOperations({
    scope: input.scope,
    artifacts: input.artifacts,
    guard: input.guard,
    readProject: input.readProject,
    project: input.project,
    change: input.change,
    images: input.imageAccess.images,
    imagePaths: input.imageAccess.imagePaths,
    authorizeImage: input.imageAccess.authorizeImage,
    projects: input.projects,
    freeze: input.freeze,
    owner,
  })

const createProfileBrowserImport = (input: BuildProfileResourcesInput, workspace: ProfileResources['workspace']): ReturnType<typeof createBrowserImporter> =>
  createBrowserImporter({
    verify: () => input.guard(input.scope),
    readTask: input.history.checkpoints.api.readTask,
    readProject: input.readProject,
    workspace,
    conversations: input.history.conversations,
  })

/** Assemble base, scope/settings facets and project/attachment/browser operations in one resource composite. */
export const buildProfileResources = (input: BuildProfileResourcesInput): ProfileResources => {
  const holder: { current?: ProfileResources } = {}
  const owner = (): ProfileResources => holder.current!
  const workspaceBundle = createProfileWorkspaceBundle({
    directory: input.directory,
    scope: input.scope,
    guard: input.guard,
    readProject: input.readProject,
    conversations: input.history.conversations,
    journal: input.history.journal,
    models: input.capabilities.models,
    skills: input.capabilities.skills,
    imagePaths: input.imageAccess.imagePaths,
    resources: owner,
  })
  const base = createProfileBaseFacet(input, workspaceBundle)
  const settings = createProfileSettingsFacet(input, owner)
  const scope = createProfileScopeFacet(input)
  const projectOperations = createProfileProjectOperations(input, owner)
  const attachmentOperations = createProfileAttachmentOperations(input, owner)
  const browserImport = createProfileBrowserImport(input, workspaceBundle.workspace)
  const automationApiScheduleManager = createAutomationApiScheduleManager(owner)
  const automationApi = createAutomationApi({
    storage: input.capabilities.automationApiStorage,
    guard: (scope) => input.guard(scope),
    schedules: () => owner().schedules,
    manage: () => automationApiScheduleManager,
  })
  const resources: ProfileResources = {
    ...base,
    ...settings,
    ...scope,
    ...projectOperations,
    ...attachmentOperations,
    automationApi,
    acceptBrowserImport: browserImport,
    ...input.history.checkpoints.api,
  }
  holder.current = resources
  resources.confirmation = profileConfirmation(resources)
  return resources
}
