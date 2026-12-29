/**
 * Module: app/profile-resources-stores
 * Responsibility: open profile-local durable stores, history stores and validate stored artifact/execution ownership.
 * Boundary: owns only store opening order and validation; write-failure admission flags live in shared state.
 */
import { defaultPreferences } from '@workspace/shared/shell'
import { defaultExecutionSettings, ExecutionSettingsStateSchema, normalizeExecutionSettings } from '@workspace/shared/tasks'
import { parseDto } from '@workspace/shared/common'
import { readdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { openDurableStore, type DurableStore } from '../storage/durable-store.ts'
import { importLimits, readBlob } from '../storage/local-files.ts'
import { normalizePreferencesState, ProjectsStateSchema, type PreferencesState, type ProjectState, type ProjectsState } from '../storage/profile-storage-schema.ts'
import { openModelRegistry } from '../execution/models/model-registry.ts'
import { openMcpCatalog } from '../capabilities/mcp/mcp-catalog.ts'
import { openMcpSettings } from '../capabilities/mcp/mcp-settings.ts'
import { openWebSettings } from '../capabilities/web/web-settings.ts'
import { createHttpFetchProvider } from '../capabilities/web/web-http.ts'
import { createWebSearchProvider } from '../capabilities/web/web-search.ts'
import { openSkillSettings } from '../extensions/skills/skill-settings.ts'
import { hasProtectedStorage } from '../storage/credential-storage.ts'
import { openScheduleStorage } from '../automation/schedules/schedule-storage.ts'
import { openScheduleHistoryStorage } from '../automation/schedules/schedule-history-storage.ts'
import { openAutomationApiStorage, type AutomationApiStorage } from '../automation/api/automation-api-storage.ts'
import { openSessionJournal, type SessionJournal } from '../sessions/session-journal.ts'
import { openJobHistory, type JobHistoryStore } from '../automation/jobs/job-history.ts'
import { openWorkflowHistory, type WorkflowHistory } from '../automation/workflows/workflow-history.ts'
import { openTaskCheckpoints } from '../sessions/task-checkpoints.ts'
import { openConversationStore } from '../sessions/conversation-store.ts'
import type { ConversationState } from '../sessions/conversation-schema.ts'
import type { TaskState } from '@workspace/shared/tasks'
import type { ProfileResourceHost, ProfileResourceScope, ProfileResourceState, ProfileScopeGuard, ProfileStoreHandle } from './profile-resources-types.ts'

/** Core preference/execution durable stores opened for each profile. */
export interface ProfilePreferenceStores {
  preferences: DurableStore<PreferencesState>
  execution: DurableStore<{ revision: number; settings: ReturnType<typeof defaultExecutionSettings> }>
}

/** Capability stores, web providers and protected-storage capability for one scope. */
export interface ProfileCapabilityStores {
  models: Awaited<ReturnType<typeof openModelRegistry>>
  mcpCatalog: Awaited<ReturnType<typeof openMcpCatalog>>
  mcpSettings: Awaited<ReturnType<typeof openMcpSettings>>
  webSettings: Awaited<ReturnType<typeof openWebSettings>>
  skills: Awaited<ReturnType<typeof openSkillSettings>>
  web: { search: ReturnType<typeof createWebSearchProvider>; fetch: ReturnType<typeof createHttpFetchProvider> }
  automationApiStorage: AutomationApiStorage
  protectedStorage: boolean
}

/** Journal-backed schedule and history stores opened for one profile resource scope. */
export interface ProfileHistoryStores {
  historyRoot: string
  scheduleStore: Awaited<ReturnType<typeof openScheduleStorage>>
  scheduleHistoryStore: Awaited<ReturnType<typeof openScheduleHistoryStorage>>
  journal: SessionJournal
  jobHistory: JobHistoryStore
  workflowHistory: WorkflowHistory
  checkpoints: Awaited<ReturnType<typeof openTaskCheckpoints>>
  conversations: Awaited<ReturnType<typeof openConversationStore>>
}

/** Create the write-failure freeze callback that revokes admission immediately. */
export const createProfileWriteFreeze = (state: ProfileResourceState): (() => void) => {
  return (): void => {
    state.recoveryRequired = true
    state.active = false
  }
}

/** Open and validate the project store and its stored artifact quotas before opening later stores. */
export const openProfileProjectStore = async (directory: string, artifacts: string, freeze: () => void, handles: ProfileStoreHandle[]): Promise<DurableStore<ProjectsState>> => {
  const projects = await openDurableStore({
    onWriteFailure: freeze,
    directory,
    name: 'projects',
    version: 2,
    limit: 1024 * 1024,
    initial: { revision: 0, sequence: 0, projects: [] } as ProjectsState,
    validate: (value: unknown): ProjectsState => parseDto(ProjectsStateSchema, value),
  })
  handles.push(projects)
  for (const row of projects.read().projects) {
    if (row.files.reduce((sum: number, file): number => sum + file.bytes, 0) > importLimits.total) throw new Error('Stored import exceeds quota')
    if (row.draft) readBlob(join(artifacts, row.id), row.draft)
    const activeGrants = new Set(row.grants.filter((grant) => grant.active).map((grant) => grant.id))
    for (const file of row.files) if (row.permissions.fileAccess && file.readable && activeGrants.has(file.grantId)) readBlob(join(artifacts, row.id), file.blob)
  }
  return projects
}

/** Open UI preferences and execution settings stores under the shared freeze callback. */
export const openProfilePreferenceStores = async (directory: string, freeze: () => void, handles: ProfileStoreHandle[]): Promise<ProfilePreferenceStores> => {
  const preferences = await openDurableStore({
    onWriteFailure: freeze,
    directory,
    name: 'ui-preferences',
    limit: 512 * 1024,
    initial: { revision: 0, preferences: defaultPreferences() },
    validate: normalizePreferencesState,
  })
  handles.push(preferences)
  const execution = await openDurableStore({
    directory,
    name: 'execution-settings',
    limit: 16384,
    initial: { revision: 0, settings: defaultExecutionSettings() },
    validate: (value) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return parseDto(ExecutionSettingsStateSchema, value)
      const candidate = { ...(value as Record<string, unknown>), settings: normalizeExecutionSettings((value as Record<string, unknown>).settings) }
      return parseDto(ExecutionSettingsStateSchema, candidate)
    },
    onWriteFailure: freeze,
  })
  handles.push(execution)
  return { preferences, execution }
}

const openModelStore = async (
  host: ProfileResourceHost,
  directory: string,
  scope: ProfileResourceScope,
  state: ProfileResourceState,
  freeze: () => void,
  handles: ProfileStoreHandle[],
): Promise<Awaited<ReturnType<typeof openModelRegistry>>> => {
  const models = await openModelRegistry(directory, freeze, (change): void => {
    if (state.active && !state.disposed) host.publishCatalog({ ...scope, ...change })
  })
  handles.push(models)
  return models
}

const openSettingsStores = async (host: ProfileResourceHost, directory: string, freeze: () => void, handles: ProfileStoreHandle[]) => {
  const mcpCatalog = await openMcpCatalog(directory, freeze)
  handles.push(mcpCatalog)
  const mcpSettings = await openMcpSettings(directory, host.crypto, host.platform, freeze)
  handles.push(mcpSettings)
  const webSettings = await openWebSettings(directory, host.crypto, host.platform, freeze)
  handles.push(webSettings)
  const skills = await openSkillSettings(directory, freeze)
  handles.push(skills)
  const web = { search: createWebSearchProvider(webSettings), fetch: createHttpFetchProvider() }
  const automationApiStorage = await openAutomationApiStorage(directory, host.crypto, host.platform, freeze)
  handles.push(automationApiStorage)
  const protectedStorage = await hasProtectedStorage(host.crypto, host.platform)
  return { mcpCatalog, mcpSettings, webSettings, skills, web, automationApiStorage, protectedStorage }
}

/** Open capability stores and web providers after the core project/preference stores. */
export const openProfileCapabilityStores = async (
  host: ProfileResourceHost,
  directory: string,
  scope: ProfileResourceScope,
  state: ProfileResourceState,
  freeze: () => void,
  handles: ProfileStoreHandle[],
): Promise<ProfileCapabilityStores> => {
  const models = await openModelStore(host, directory, scope, state, freeze, handles)
  const settings = await openSettingsStores(host, directory, freeze, handles)
  return { models, ...settings }
}

/** Open schedule, journal and history stores after the scope guard exists. */
export const openProfileHistoryStores = async (
  host: ProfileResourceHost,
  directory: string,
  artifacts: string,
  scope: ProfileResourceScope,
  projects: DurableStore<ProjectsState>,
  readProject: (id: string) => ProjectState,
  guard: ProfileScopeGuard,
  freeze: () => void,
  handles: ProfileStoreHandle[],
): Promise<ProfileHistoryStores> => {
  const historyRoot = join(directory, 'sessions-v2')
  const scheduleStore = await openScheduleStorage(directory, freeze)
  handles.push(scheduleStore)
  const scheduleHistoryStore = await openScheduleHistoryStorage(directory, freeze)
  handles.push(scheduleHistoryStore)
  const journal = openSessionJournal(directory, freeze, { root: historyRoot })
  const jobHistory = openJobHistory(
    journal,
    (): void => guard(scope),
    (job) => host.publish({ ...scope, version: 1, domain: 'jobs', projectId: job.source.projectId, conversationId: job.source.conversationId }),
  )
  handles.push(jobHistory)
  const workflowHistory = openWorkflowHistory(
    journal,
    (): void => guard(scope),
    (record) => host.publish({ ...scope, version: 1, domain: 'workflows', projectId: record.source.projectId, conversationId: record.source.conversationId }),
  )
  handles.push(workflowHistory)
  const checkpoints = await openTaskCheckpoints({
    journal,
    directory,
    scope,
    identity: host.identity,
    project: (id: string): ProjectState => readProject(id),
    projectRevision: (): number => projects.revision(),
    guard,
    publish: host.publish,
  })
  handles.push(checkpoints)
  const conversations = await openConversationStore(journal, (): void => guard(scope))
  handles.push(conversations)
  await validateTaskConversations(checkpoints, conversations, host.identity)
  cleanupPartialArtifacts(projects, artifacts)
  return { historyRoot, scheduleStore, scheduleHistoryStore, journal, jobHistory, workflowHistory, checkpoints, conversations }
}

const validConversationTask = (conversation: ConversationState, task: TaskState): boolean => {
  if (conversation.projectId !== task.projectId || conversation.ownerDeviceId !== task.owner_device_id) return false
  if (!task.conversation) return conversation.rootTaskId === task.taskId
  return (
    conversation.id === task.conversation.id &&
    ((conversation.rootTaskId === task.taskId && conversation.firstTurnId === task.conversation.turnId) ||
      conversation.turns.some((turn): boolean => turn.id === task.conversation!.turnId && turn.taskId === task.taskId))
  )
}

/** Verify every active local task conversation still belongs to its persisted owner and turn. */
export const validateTaskConversations = async (
  checkpoints: ProfileHistoryStores['checkpoints'],
  conversations: ProfileHistoryStores['conversations'],
  identity: ProfileResourceHost['identity'],
): Promise<void> => {
  for (const summary of checkpoints.api.taskSummaries().filter((row) => row.owner === identity.deviceId && !['completed', 'cancelled', 'requires_review'].includes(row.phase))) {
    const task = checkpoints.api.readTask(summary.taskId)
    if (!task.control || !task.agent) continue
    const conversation = await conversations.ensure(task)
    if (!validConversationTask(conversation, task)) throw new Error('Conversation task ownership mismatch')
  }
}

/** Remove leftover partial artifact files; folders without files are expected. */
export const cleanupPartialArtifacts = (projects: DurableStore<ProjectsState>, artifacts: string): void => {
  for (const row of projects.read().projects) {
    const folder = join(artifacts, row.id)
    try {
      for (const file of readdirSync(folder)) if (/^[a-f0-9-]{36}\.partial$/.test(file)) unlinkSync(join(folder, file))
    } catch {
      /* A project may have no files yet. */
    }
  }
}

/** Close all opened handles on startup failure without masking the primary error. */
export const closeProfileHandles = async (handles: ProfileStoreHandle[]): Promise<void> => {
  for (const handle of handles) await handle.close().catch((): void => {})
}
