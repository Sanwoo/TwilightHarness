import { createAttachmentOperations } from '../resources/attachments/attachment-operations.ts'
import { createBrowserImporter } from '../browser/browser-import.ts'
import { createImageAttachments, type ImageAttachments } from '../resources/attachments/image-attachments.ts'
import { createProjectOperations, changeProjectState } from '../storage/project-state.ts'
import type { NativeService } from '../native/native-service.ts'
import type { PluginManager } from '../plugins/plugin-manager.ts'
import type { Schedules } from '../schedules/schedule-service.ts'
import { type DurableStore, openDurableStore, type ReadonlyState } from '../storage/durable-store.ts'
import {
  type ScheduleState,
  type SessionHeader,
  type SessionEvent,
  type ModelSelection,
  type SessionResourceLayout,
  type WorkbenchSnapshot,
  type ModelCatalogChange,
  defaultExecutionSettings,
  ExecutionSettingsStateSchema,
  validatePtcSettings,
  canonicalJson,
  type ExecutionSettingsState,
  type ChatFile,
  type ChatImageSource,
  type ImageAttachmentRef,
  type ModelRoute,
  parseDto,
  type TaskControlState,
  LocalSnapshotSchema,
  LocalEventsSchema,
  type LocalSnapshot,
  type LocalEvents,
  type LocalInput,
  type LocalScopeInput,
  type LocalCommitInput,
  type UiPreferencesView,
  type ReadingAnchor,
  type LocalEvent,
  type LocalNotice,
  type LocalProject,
  type LocalFile,
  type BrowserDownload,
} from '@workspace/shared'
import type { JobRegistry } from '../jobs/job-registry.ts'
import type { WorkflowHost } from '../workflows/workflow-host.ts'
import type { Worktrees } from '../worktrees/worktree.ts'
import type { Forge } from '../forge/forge.ts'
import type { ProcessTools } from '../process/process-tools.ts'
import type { PtcHost } from '../ptc/ptc-host.ts'
import type { McpService } from '../mcp/mcp-service.ts'
import type { TaskController } from '../execution/control/task-controller.ts'
import type { PluginRuntime } from './plugin-runtime.ts'
import { clearResourceFacts } from '../resources/workspace/resource-workspace.ts'
import { openWorkflowHistory, type WorkflowHistory } from '../workflows/workflow-history.ts'
import { openMcpCatalog, type McpCatalogStore } from '../mcp/mcp-catalog.ts'
import { openMcpSettings, type McpSettingsStore } from '../mcp/mcp-settings.ts'
import { openScheduleStorage } from '../schedules/schedule-storage.ts'
import { openSkillSettings, type SkillSettingsStore } from '../skills/skill-settings.ts'
import { openWebSettings, type WebSettingsStore } from '../web/web-settings.ts'
import { createDeepSeekSearchProvider } from '../web/web-search.ts'
import { createHttpFetchProvider } from '../web/web-http.ts'
import type { WebProviders } from '../web/web-providers.ts'
import { verifyWorktreeIdentity } from '../worktrees/worktree-identity.ts'
import { containsWorkspacePath, resolveWorkspaceTarget } from '../resources/workspace/workspace-fs.ts'

import { openModelRegistry, type ModelRegistry } from '../models/model-registry.ts'
import type { ChatImageType, NormalizedImage } from '../resources/attachments/chat-image.ts'
import { buildChatContext, verifyChatInput } from '../sessions/chat-service.ts'

import { openConversationStore, type ConversationStore } from '../sessions/conversation-store.ts'
import { LocalOperationError, StorageRecoveryError } from '../storage/local-error.ts'

import { defaultPreferences } from '@workspace/contracts'
import { openSessionJournal } from '../sessions/session-journal.ts'
import { openJobHistory, type JobHistoryStore } from '../jobs/job-history.ts'
import { openTaskCheckpoints } from '../sessions/task-checkpoints.ts'
import { repairInterruptedTasks } from '../execution/agent/pi-tail-repair.ts'
import { userQuestions } from '../execution/control/user-questions.ts'
import { operationApprovals } from '../approvals/operation-approvals.ts'
import type { BrowserImport } from '../browser/browser-session.ts'
import { referenceAllowed } from '../execution/control/task-validation.ts'
import { randomUUID } from 'node:crypto'
import { readdirSync, unlinkSync } from 'node:fs'
import { basename, join } from 'node:path'
import { createWorkspaceFiles, type WorkspaceFiles } from '../tools/workspace-tools.ts'

import { ProjectsStateSchema, PreferencesStateSchema, type ProjectsState, type ProjectState, type TaskState, type BlobRef, type PreferencesState } from '../storage/local-schema.ts'
import { importLimits, readBlob } from '../storage/local-files.ts'
import { hasProtectedStorage, type SecretCrypto } from '../storage/credential-storage.ts'

import { localDirectory, type LocalIdentity } from './profile.ts'
import { createPiLifecycle, type PiLifecycle } from '../execution/agent/pi-lifecycle.ts'
import { createWorkspaceChanges, type WorkspaceChanges } from '../resources/workspace/workspace-changes.ts'
export { localDirectory, type LocalIdentity } from './profile.ts'
export interface ProfileResources extends PluginRuntime {
  native?: NativeService
  deviceId: string
  plugins?: PluginManager
  schedules?: Schedules
  scheduleStore: DurableStore<ScheduleState>
  sessionHeader: (id: string) => SessionHeader
  sessionEvents: (id: string) => SessionEvent[]
  subscribeSessionEvents: (listener: (session: string, event: SessionEvent) => void) => () => void
  jobs?: JobRegistry
  workflow?: WorkflowHost
  workflowHistory: WorkflowHistory
  jobHistory: JobHistoryStore
  worktrees?: Worktrees
  forge?: Forge
  workspace: WorkspaceFiles
  workspaceChanges?: WorkspaceChanges
  processes?: ProcessTools
  ptc?: PtcHost
  lifecycle: PiLifecycle
  historyRoot: string
  executionSettings: () => ExecutionSettingsState
  saveExecutionSettings: (input: LocalInput<'saveExecutionSettings'>) => Promise<ExecutionSettingsState>
  skills: SkillSettingsStore
  mcpCatalog: McpCatalogStore
  mcpSettings: McpSettingsStore
  mcp?: McpService
  webSettings: WebSettingsStore
  web: WebProviders
  models: ModelRegistry
  scope: LocalScopeInput
  verifyChatInput: (projectId: string, id: string) => void
  buildChatContext: (projectId: string, id: string, mode: 'fake' | 'real', selection?: ModelSelection) => ReturnType<typeof buildChatContext>
  conversations: ConversationStore
  createTurnTask: (candidate: TaskState) => Promise<TaskState>
  openTask: (id: string) => Promise<TaskState>
  readTaskVersion: (id: string, version: number) => TaskState
  readTaskPrefix: (id: string, version: number, boundary?: number) => { task: TaskState; boundary: number; time: number; inheritedEventCount: number; headTaskKey: string }
  taskBoundary: (id: string, version: number, revision: number) => number
  taskControl?: TaskController
  snapshot: () => LocalSnapshot
  revision: () => number
  projectSnapshot: (id: string) => LocalProject | undefined
  events: (input: LocalInput<'getLocalEvents'>) => LocalEvents
  createProject: (input: LocalInput<'createLocalProject'>) => Promise<LocalSnapshot>
  chooseDirectory: (input: LocalInput<'chooseDirectory'>, choose: () => Promise<string | undefined>) => Promise<LocalSnapshot>
  readChatImage: (projectId: string, id: string) => { data: string; mediaType: ChatImageType; width: number; height: number }
  readImageAttachment: (projectId: string, ref: ImageAttachmentRef) => NormalizedImage
  readImageSourceBytes: (projectId: string, ref: ImageAttachmentRef, source: ChatImageSource) => number
  requestImageAttachment: (projectId: string, ref: ImageAttachmentRef, route: ModelRoute, signal?: AbortSignal) => Promise<NormalizedImage>
  imageExecutionPath: (projectId: string, ref: ImageAttachmentRef) => string
  importChatImages: (input: LocalScopeInput & { projectId: string }, images: Parameters<ImageAttachments['save']>[1]) => Promise<ChatFile[]>
  importChatPaths: (input: LocalScopeInput & { projectId: string }, paths: string[]) => Promise<ChatFile[]>
  importDirectory: (input: LocalInput<'importDirectory'>) => Promise<LocalSnapshot>
  acceptBrowserImport: (task: TaskState, input: BrowserImport, childId: string | undefined, signal: AbortSignal) => Promise<BrowserDownload>
  readBrowserUpload: (projectId: string, fileId: string) => { name: string; bytes: Buffer }
  revokeDirectory: (input: LocalInput<'revokeDirectory'>) => Promise<LocalSnapshot>
  permissions: (input: LocalInput<'setLocalPermissions'>) => Promise<LocalSnapshot>
  saveDraft: (input: LocalInput<'saveDraft'>) => Promise<LocalSnapshot>
  loadPreferences: (input: LocalScopeInput) => UiPreferencesView
  savePreferences: (input: LocalInput<'saveUiPreferences'>, anchor?: ReadingAnchor, workspace?: SessionResourceLayout) => Promise<UiPreferencesView>
  readArtifact: (projectId: string, ref: BlobRef) => string
  readText: (projectId: string, fileId: string) => string
  listTasks: () => TaskState[]
  taskSummaries: () => WorkbenchSnapshot['localTasks']
  findTask: (id: string) => TaskState | undefined
  updateTask: (id: string, update: (state: TaskState) => TaskState, beforeCommit?: () => void) => Promise<TaskState>
  createTask: (input: LocalCommitInput & { projectId: string; control?: TaskControlState; taskId?: string }) => Promise<TaskState>
  readTask: (id: string) => TaskState
  resumeTask: (input: LocalScopeInput, id: string) => Promise<TaskState>
  writeArtifact: (input: LocalScopeInput & { projectId: string }, bytes: Buffer) => BlobRef
  runtimeKey: (input: LocalScopeInput, projectId: string, selection?: ModelSelection) => string
  disconnect: (runtimeLost?: boolean) => Promise<void>
  quiesce: (mode?: 'close' | 'recover') => Promise<void>
  seal: () => Promise<void>
  recover: (input: LocalScopeInput) => Promise<LocalSnapshot>
  close: () => Promise<void>
  suspend: () => void
}

/** Hydrate profile-local stores without reading or importing the old shell probe snapshot. */
export const openProfileResources = async (
  plugins: PluginRuntime,
  userData: string,
  identity: LocalIdentity,
  crypto: SecretCrypto,
  platform: string,
  publish: (notice: LocalNotice) => void,
  publishCatalog: (change: ModelCatalogChange) => void = (): void => {},
): Promise<ProfileResources> => {
  const directory = localDirectory(userData, identity)
  const artifacts = join(directory, 'artifacts')
  const scope = { scopeId: randomUUID(), generation: randomUUID() }
  let active = true
  let recoveryRequired = false
  let disposed = false
  const handles: { close: () => Promise<void>; drain: () => Promise<void>; recover: () => Promise<void> }[] = []
  /** Freeze execution immediately when any business file fails to persist. */
  const freeze = (): void => {
    recoveryRequired = true
    active = false
  }
  try {
    const projects = await openDurableStore({
      onWriteFailure: freeze,
      directory,
      name: 'projects',
      version: 2,
      limit: 1024 * 1024,
      initial: { revision: 0, sequence: 0, projects: [], events: [] } as ProjectsState,
      validate: (value: unknown): ProjectsState => parseDto(ProjectsStateSchema, value),
    })
    handles.push(projects)
    for (const row of projects.read().projects) {
      if (row.files.reduce((sum: number, file): number => sum + file.bytes, 0) > importLimits.total) throw new Error('Stored import exceeds quota')
      if (row.draft) readBlob(join(artifacts, row.id), row.draft)
      for (const file of row.files)
        if (row.permissions.fileAccess && file.readable && row.grants.some((grant): boolean => grant.id === file.grantId && grant.active)) readBlob(join(artifacts, row.id), file.blob)
    }
    const preferences = await openDurableStore({
      onWriteFailure: freeze,
      directory,
      name: 'ui-preferences',
      limit: 512 * 1024,
      initial: { revision: 0, preferences: defaultPreferences() },
      validate: (value: unknown): PreferencesState => parseDto(PreferencesStateSchema, value),
    })
    handles.push(preferences)
    const execution = await openDurableStore({
      directory,
      name: 'execution-settings',
      limit: 16384,
      initial: { revision: 0, settings: defaultExecutionSettings() },
      validate: (value) => parseDto(ExecutionSettingsStateSchema, value),
      onWriteFailure: freeze,
    })
    handles.push(execution)
    const models = await openModelRegistry(directory, crypto, platform, freeze, (change): void => {
      if (active && !disposed) publishCatalog({ ...scope, ...change })
    })
    handles.push(models)
    const mcpCatalog = await openMcpCatalog(directory, freeze)
    handles.push(mcpCatalog)
    const mcpSettings = await openMcpSettings(directory, crypto, platform, freeze)
    handles.push(mcpSettings)
    const webSettings = await openWebSettings(directory, crypto, platform, freeze)
    handles.push(webSettings)
    const skills = await openSkillSettings(directory, freeze)
    handles.push(skills)
    const web: WebProviders = { search: createDeepSeekSearchProvider(webSettings), fetch: createHttpFetchProvider() }
    const protectedStorage = hasProtectedStorage(crypto, platform)
    /** Reject closed scopes and stale Renderer/Runtime generations before every effect and commit. */
    const guard = (input: LocalScopeInput, allowSuspended = false): void => {
      if (disposed || input.scopeId !== scope.scopeId || input.generation !== scope.generation) throw new LocalOperationError('Profile scope or Runtime generation expired')
      if (!allowSuspended && recoveryRequired) throw new StorageRecoveryError('本地保存未确认，请核对磁盘后恢复。')
      if (!active && !allowSuspended) throw new LocalOperationError('Profile scope or Runtime generation expired')
    }
    /** Resolve project ownership inside this profile store, never by name or external path. */
    const project = (state: ProjectsState, id: string): ProjectState => {
      const value = state.projects.find((row: ProjectState): boolean => row.id === id)
      if (!value) throw new Error('Project does not belong to this scope')
      return value
    }
    /** Copy only the requested project, preserving fresh ownership and permission checks on every read. */
    const readProject = (id: string): ProjectState => {
      const row = projects.select((state) => state.projects.find((row): boolean => row.id === id))
      if (!row) throw new Error('Project does not belong to this scope')
      return row
    }
    const images = createImageAttachments(join(directory, 'attachments', 'v1'), join(directory, 'cache', 'attachments'))
    const imagePaths = new Map<string, ImageAttachmentRef>()
    const authorizeImage = (projectId: string, ref: ImageAttachmentRef): void => {
      guard(scope)
      if (ref.projectId !== projectId || !readProject(projectId).permissions.fileAccess) throw new LocalOperationError('图片所属项目或文件授权已改变。')
    }
    const historyRoot = join(directory, 'sessions-v2')
    const scheduleStore = await openScheduleStorage(directory, freeze)
    handles.push(scheduleStore)
    const journal = openSessionJournal(directory, freeze, { root: historyRoot })
    const jobHistory = openJobHistory(
      journal,
      (): void => guard(scope),
      (job) => publish({ ...scope, version: 1, domain: 'jobs', projectId: job.source.projectId, conversationId: job.source.conversationId }),
    )
    handles.push(jobHistory)
    const workflowHistory = openWorkflowHistory(
      journal,
      (): void => guard(scope),
      (record) => publish({ ...scope, version: 1, domain: 'workflows', projectId: record.source.projectId, conversationId: record.source.conversationId }),
    )
    handles.push(workflowHistory)
    const checkpoints = await openTaskCheckpoints({
      journal,
      directory,
      scope,
      identity,
      project: (id: string): ProjectState => readProject(id),
      projectRevision: (): number => projects.revision(),
      guard,
      publish,
    })
    handles.push(checkpoints)
    const conversations = await openConversationStore(journal, (): void => guard(scope))
    handles.push(conversations)
    for (const summary of checkpoints.api.taskSummaries().filter((row) => row.owner === identity.deviceId && !['completed', 'cancelled', 'requires_review'].includes(row.phase))) {
      const task = checkpoints.api.readTask(summary.taskId)
      if (!task.control || !task.agent) continue
      const conversation = await conversations.ensure(task)
      if (
        conversation.projectId !== task.projectId ||
        conversation.ownerDeviceId !== task.owner_device_id ||
        (task.conversation
          ? conversation.id !== task.conversation.id ||
            (!(conversation.rootTaskId === task.taskId && conversation.firstTurnId === task.conversation.turnId) &&
              !conversation.turns.some((turn): boolean => turn.id === task.conversation!.turnId && turn.taskId === task.taskId))
          : conversation.rootTaskId !== task.taskId)
      )
        throw new Error('Conversation task ownership mismatch')
    }
    for (const row of projects.read().projects) {
      const folder = join(artifacts, row.id)
      try {
        for (const file of readdirSync(folder)) if (/^[a-f0-9-]{36}\.partial$/.test(file)) unlinkSync(join(folder, file))
      } catch {
        /* A project may have no files yet. */
      }
    }
    /** Project one validated local project without exposing native paths or blob references. */
    const projectSnapshot = (row: ReadonlyState<ProjectState>): LocalProject => {
      const activeGrants = new Set(row.grants.filter((grant) => grant.active).map((grant) => grant.id))
      return {
        id: row.id,
        name: row.name,
        permissions: row.permissions,
        draftId: row.draft?.id ?? null,
        grants: row.grants.map((grant): LocalProject['grants'][number] => ({ id: grant.id, name: grant.name, active: grant.active })),
        files: row.files.map((file): LocalFile => ({
          id: file.id,
          name: file.name,
          grantId: file.grantId,
          bytes: file.bytes,
          hash: file.hash,
          version: file.version,
          source: file.source,
          ...(file.mediaType ? { mediaType: file.mediaType } : {}),
          readable: file.readable && row.permissions.fileAccess && activeGrants.has(file.grantId),
        })),
      }
    }
    /** Read current metadata for one internal operation without caching permission state across calls. */
    const readProjectSnapshot = (id: string): LocalProject | undefined => {
      guard(scope)
      return projects.select((state) => {
        const row = state.projects.find((row): boolean => row.id === id)
        return row ? projectSnapshot(row) : undefined
      })
    }
    /** Return only safe IDs/metadata; native paths, references and encrypted keys remain in main. */
    const snapshot = (): LocalSnapshot => {
      guard(scope)
      const state = projects.read()
      return parseDto(LocalSnapshotSchema, {
        ...scope,
        version: 1,
        revision: state.revision,
        sequence: state.sequence,
        projects: state.projects.map(projectSnapshot),
        models: models.view(),
        executionSettings: execution.read(),
        protectedStorage,
      })
    }
    /** Add a durable bounded event in the same commit as its project state change. */
    const change = async (input: LocalCommitInput, kind: LocalEvent['kind'], projectId: string | null, update: (state: ProjectsState) => void): Promise<LocalSnapshot> => {
      const next = await projects.commit(
        input.expectedRevision,
        (): void => guard(input),
        (state: ProjectsState): ProjectsState => changeProjectState(state, { kind, projectId }, update),
      )
      publish({ ...scope, version: 1, sequence: next.sequence })
      return snapshot()
    }
    /** Return only confirmed preference metadata bound to this scope generation. */
    const loadPreferences = (input: LocalScopeInput): UiPreferencesView => {
      guard(input)
      return { ...scope, ...preferences.read() }
    }
    const lifecycle = createPiLifecycle(journal)
    lifecycle.on('afterExecute', async ({ name, result }): Promise<void> => {
      if (['write', 'edit'].includes(name) && !result.error) skills.filesystem.invalidate()
    })
    lifecycle.on('prepareRequest', async (input): Promise<void> => {
      if (input.state.agent?.mode === 'real') await models.prepare(input.state.agent.model)
    })
    lifecycle.on('beforeExecute', async (input): Promise<void> => input.tool.workspace?.beforeExecute())
    lifecycle.on('afterExecute', async (input): Promise<void> => input.tool.workspace?.afterExecute(input.result))
    const workspace = createWorkspaceFiles({
      project: (id) => {
        guard(scope)
        return readProject(id)
      },
      cwd: (taskId, sessionId) => {
        const child = sessionId ? resources.readTask(taskId).children.find((row) => row.work?.agent.sessionId === sessionId)?.work?.subagent : undefined
        if (child) return child.cwd
        const conversation = conversations.find(taskId)
        if (conversation?.pendingWorktree && !conversation.worktree) throw new LocalOperationError('Worktree 尚未创建成功，当前会话不能在原目录执行。')
        if (conversation?.worktree && conversation.cwd && containsWorkspacePath(conversation.worktree.path, conversation.cwd)) {
          const project = readProject(conversation.projectId)
          ;[conversation.worktree.path, conversation.worktree.gitCommonDir, conversation.worktree.gitDirectory].forEach((path) => resolveWorkspaceTarget(project.id, path, path, project.grants))
          verifyWorktreeIdentity(conversation.worktree)
        }
        return conversation?.cwd
      },
      grantIds: (taskId, sessionId) => resources.readTask(taskId).children.find((row) => row.work?.agent.sessionId === sessionId)?.work?.subagent?.grantIds,
      setCwd: async (taskId, cwd, sessionId): Promise<void> => {
        const child = sessionId ? resources.readTask(taskId).children.find((row) => row.work?.agent.sessionId === sessionId && row.work.subagent) : undefined
        if (child) {
          await resources.updateTask(taskId, (saved) => ({
            ...saved,
            children: saved.children.map((row) => (row.id === child.id ? { ...row, work: { ...row.work!, subagent: { ...row.work!.subagent!, cwd } } } : row)),
          }))
          return
        }
        const session = conversations.find(taskId)
        if (!session) throw new Error('Workspace requires an existing Session')
        await conversations.update(session.id, (saved) => ({ ...saved, cwd }))
      },
      preset: (taskId, sessionId) => operationApprovals(resources).policy(taskId, sessionId)?.preset ?? 'workspace-write',
      artifact: (projectId, bytes) => resources.writeArtifact({ ...scope, projectId }, bytes),
      attachment: (projectId, path) => {
        const ref = imagePaths.get(`${projectId}/${path}`)
        return ref ? { ref, data: resources.readImageAttachment(projectId, ref).data } : undefined
      },
      saveImage: async (projectId, target, bytes, mediaType) => {
        const row = readProject(projectId)
        if (!row.permissions.fileAccess || !row.grants.some((grant) => grant.id === target.grantId && grant.active)) throw new Error('Workspace image authorization revoked')
        return (await resources.importChatImages({ ...scope, projectId }, [{ name: basename(target.path).slice(0, 160), data: bytes, mediaType }]))[0]!.image!
      },
    })
    const stopped = new Set<string>()
    let stopping: Promise<void> | undefined
    let sealing: Promise<void> | undefined
    let closing: Promise<void> | undefined
    let releaseStage = 0
    const resources: ProfileResources = {
      ...plugins,
      deviceId: identity.deviceId,
      scheduleStore,
      sessionHeader: journal.header,
      sessionEvents: journal.events,
      subscribeSessionEvents: journal.subscribe,
      jobHistory,
      workflowHistory,
      workspace,
      executionSettings: () => {
        guard(scope)
        return execution.read()
      },
      saveExecutionSettings: async (input) => {
        if (input.settings.ptc) validatePtcSettings(input.settings.ptc)
        const previous = execution.read().settings.ptc
        const saved = await execution.commit(
          input.expectedRevision,
          () => guard(input),
          (state) => ({ revision: state.revision + 1, settings: input.settings }),
        )
        if (canonicalJson(previous ?? null) !== canonicalJson(saved.settings.ptc ?? null)) await resources.ptc?.invalidate()
        return saved
      },
      verifyChatInput: (projectId, id): void => verifyChatInput(resources, projectId, id),
      /** Reuse the validated editor context for inputs admitted during a running Step. */
      buildChatContext: (projectId, id, mode, selection): ReturnType<typeof buildChatContext> => buildChatContext(resources, projectId, id, mode, selection),
      scope,
      historyRoot,
      lifecycle,
      conversations,
      models,
      skills,
      mcpCatalog,
      mcpSettings,
      webSettings,
      web,
      snapshot,
      /** Return only the committed revision for lightweight metadata queries. */
      revision: (): number => {
        guard(scope)
        return projects.revision()
      },
      projectSnapshot: readProjectSnapshot,
      loadPreferences,
      /** Replay stable sequence numbers or require a fresh snapshot after ring-buffer truncation. */
      events: (input: LocalInput<'getLocalEvents'>): LocalEvents => {
        guard(input)
        const state = projects.read()
        const resyncRequired = input.after > state.sequence || input.after < (state.events[0]?.sequence ?? state.sequence + 1) - 1
        return parseDto(LocalEventsSchema, {
          ...scope,
          version: 1,
          sequence: state.sequence,
          resyncRequired,
          events: resyncRequired ? [] : state.events.filter((event: LocalEvent): boolean => event.sequence > input.after),
        })
      },
      ...createProjectOperations({ artifacts, guard, readProject, project, change, snapshot, owner: () => resources }),
      ...createAttachmentOperations({ scope, artifacts, guard, readProject, project, change, images, imagePaths, authorizeImage, projects, freeze, owner: () => resources }),
      /** Publish complete downloads to an authorized Session directory for ordinary B15 presentation. */
      acceptBrowserImport: createBrowserImporter({ verify: () => guard(scope), readTask: checkpoints.api.readTask, readProject, workspace, conversations }),
      /** Persist only preferences; UI cannot overwrite projects or task snapshots. */
      savePreferences: async (input: LocalInput<'saveUiPreferences'>, anchor?: ReadingAnchor, workspace?: SessionResourceLayout): Promise<UiPreferencesView> => {
        await preferences.commit(
          input.expectedRevision,
          (): void => guard(input),
          (state: PreferencesState): PreferencesState => {
            const reading = anchor
              ? [...(state.preferences.reading ?? []).filter((row): boolean => row.projectId !== anchor.projectId || row.conversationId !== anchor.conversationId).slice(-49), anchor]
              : state.preferences.reading
            const resources = workspace
              ? [...(state.preferences.resources ?? []).filter((row): boolean => row.projectId !== workspace.projectId || row.conversationId !== workspace.conversationId).slice(-29), workspace]
              : state.preferences.resources
            return {
              revision: state.revision + 1,
              preferences: { ...(resources ? { resources } : {}), density: input.preferences.density, showRuntimeDetails: input.preferences.showRuntimeDetails, ...(reading ? { reading } : {}) },
            }
          },
        )
        return loadPreferences(input)
      },
      ...checkpoints.api,
      /** Decrypt only for a current trusted Runtime with explicit model permission; never in a DTO. */
      runtimeKey: (input: LocalScopeInput, projectId: string, selection?: ModelSelection): string => {
        guard(input)
        if (!readProject(projectId).permissions.modelSend) throw new Error('Model send is not authorized')
        const resolved = models.resolve(selection)
        if (!resolved.key) throw new LocalOperationError('所选模型尚未配置 Key。')
        return resolved.key
      },
      /** Connectivity loss pauses services without permanently closing the task controller. */
      disconnect: async (runtimeLost = false): Promise<void> => {
        resources.schedules?.suspend()
        await resources.taskControl?.disconnect()
        await resources.ptc?.invalidate()
        if (runtimeLost) await resources.jobs?.close()
      },
      /** Share successful stop stages across seal/close and retries; recovery must retain reconnect authority. */
      quiesce: async (mode = 'close'): Promise<void> => {
        if (stopping) {
          await stopping
          return resources.quiesce(mode)
        }
        if (!stopped.has('schedules')) resources.schedules?.suspend()
        const stages: [string, () => Promise<void> | undefined][] = [
          ['forge', () => resources.forge?.close()],
          ['schedules', () => resources.schedules?.dispose()],
          ['approvals', () => (active ? operationApprovals(resources).cancel() : undefined)],
          ['jobs', () => resources.jobs?.close()],
          [mode === 'recover' ? 'task-disconnect' : 'task-close', () => (mode === 'recover' ? resources.taskControl?.disconnect() : resources.taskControl?.close())],
          ['ptc', () => resources.ptc?.close()],
          ['mcp', () => resources.mcp?.close()],
        ]
        stopping = (async (): Promise<void> => {
          for (const [name, stop] of stages) {
            if (stopped.has(name) || (name === 'task-disconnect' && stopped.has('task-close'))) continue
            await stop()
            stopped.add(name)
          }
        })()
        try {
          await stopping
        } finally {
          stopping = undefined
        }
      },
      seal: (): Promise<void> => {
        sealing ??= (async (): Promise<void> => {
          await resources.quiesce()
          active = false
          for (const handle of handles) await handle.drain()
          await checkpoints.seal()
        })().catch((error: unknown): never => {
          sealing = undefined
          throw error
        })
        return sealing
      },
      /** Reconcile every file, including artifact references, before allowing any further work. */
      recover: async (input: LocalScopeInput): Promise<LocalSnapshot> => {
        guard(input, true)
        await resources.quiesce('recover')
        active = false
        await resources.workspaceChanges?.dispose()
        clearResourceFacts(resources)
        for (const handle of handles) await handle.recover()
        for (const row of projects.read().projects) {
          if (row.draft) readBlob(join(artifacts, row.id), row.draft)
          for (const file of row.files) if (referenceAllowed(row, file.blob)) readBlob(join(artifacts, row.id), file.blob)
        }
        scope.scopeId = randomUUID()
        scope.generation = randomUUID()
        recoveryRequired = false
        active = true
        await repairInterruptedTasks(resources)
        await userQuestions(resources).cancel(undefined, 'unavailable')
        await operationApprovals(resources).cancel(undefined, 'unavailable')
        // A failed shutdown may already have permanently closed control; ordinary recovery keeps it reconnectable.
        if (stopped.has('task-close')) resources.taskControl = undefined
        stopped.clear()
        sealing = undefined
        releaseStage = 0
        resources.workspaceChanges = createWorkspaceChanges(resources)
        return snapshot()
      },
      /** Dispose this profile's store owners and credentials after a successful lifecycle drain. */
      close: (): Promise<void> => {
        closing ??= (async (): Promise<void> => {
          await resources.seal()
          const releases = [() => resources.workspaceChanges?.dispose(), ...handles.map((handle) => () => handle.close())]
          while (releaseStage < releases.length) {
            await releases[releaseStage]!()
            releaseStage++
          }
          clearResourceFacts(resources)
          workspace.clearObservations()
          disposed = true
        })().catch((error: unknown): never => {
          closing = undefined
          throw error
        })
        return closing
      },
      /** Revoke admission immediately on suspension without discarding unresolved local writes. */
      suspend: (): void => {
        active = false
      },
    }
    resources.workspaceChanges = createWorkspaceChanges(resources)
    await repairInterruptedTasks(resources)
    await userQuestions(resources).cancel(undefined, 'unavailable')
    await operationApprovals(resources).cancel(undefined, 'unavailable')
    return resources
  } catch (error: unknown) {
    for (const handle of handles) await handle.close().catch((): void => {})
    throw error
  }
}
