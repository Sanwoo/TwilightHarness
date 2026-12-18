import { validatePtcSettings, type BrowserDownload, type ImageAttachmentRef, type ModelCatalogChange, type ModelRoute, type ModelSelection } from '@workspace/shared/capabilities'
import { canonicalJson, createSerialQueue, parseDto } from '@workspace/shared/common'
import {
  defaultPreferences,
  LocalSequenceSchema,
  LocalSnapshotSchema,
  type LocalCommitInput,
  type LocalSequence,
  type LocalInput,
  type LocalOutput,
  type LocalNotice,
  type LocalProject,
  type LocalScopeInput,
  type LocalSnapshot,
  type ReadingAnchor,
  type UiPreferencesView,
} from '@workspace/shared/shell'
import { defaultExecutionSettings, ExecutionSettingsStateSchema, type BlobRef, type ExecutionSettingsState, type TaskState } from '@workspace/shared/tasks'
import { createUiPreferences } from '../storage/ui-preferences.ts'

import { type SessionResourceLayout } from '@workspace/shared/resources'
import { type ScheduleState } from '@workspace/shared/schedules'
import { type ChatFile, type ChatImageSource, type SessionEvent, type SessionHeader } from '@workspace/shared/sessions'

import { createBrowserImporter } from '../capabilities/browser/browser-import.ts'
import type { TaskController } from '../execution/control/task-controller.ts'
import type { Forge } from '../capabilities/forge/forge-service.ts'
import type { JobRegistry } from '../automation/jobs/job-registry.ts'
import { openMcpCatalog, type McpCatalogStore } from '../capabilities/mcp/mcp-catalog.ts'
import type { McpService } from '../capabilities/mcp/mcp-service.ts'
import { openMcpSettings, type McpSettingsStore } from '../capabilities/mcp/mcp-settings.ts'
import type { NativeService } from '../capabilities/native/native-service.ts'
import type { PluginManager } from '../extensions/plugins/plugin-manager.ts'
import type { ProcessTools } from '../platform/process/process-tools.ts'
import type { PtcHost } from '../execution/ptc/ptc-host.ts'
import { createAttachmentOperations } from '../resources/attachments/attachment-operations.ts'
import { createImageAttachments, type ImageAttachments } from '../resources/attachments/image-attachments.ts'
import { clearResourceFacts } from '../resources/resource-service.ts'
import { resolveWorkspaceTarget } from '../resources/workspace/workspace-fs.ts'
import type { Schedules } from '../automation/schedules/schedule-service.ts'
import { openScheduleStorage } from '../automation/schedules/schedule-storage.ts'
import { openSkillSettings, type SkillSettingsStore } from '../extensions/skills/skill-settings.ts'
import { openDurableStore, type DurableStore } from '../storage/durable-store.ts'
import { containsPath } from '../storage/path-containment.ts'
import { changeProjectState, createProjectOperations, projectSnapshot } from '../storage/project-state.ts'
import { createHttpFetchProvider } from '../capabilities/web/web-http.ts'
import type { WebProviders } from '../capabilities/web/web-providers.ts'
import { createDeepSeekSearchProvider } from '../capabilities/web/web-search.ts'
import { openWebSettings, type WebSettingsStore } from '../capabilities/web/web-settings.ts'
import { openWorkflowHistory, type WorkflowHistory } from '../automation/workflows/workflow-history.ts'
import type { WorkflowHost } from '../automation/workflows/workflow-host.ts'
import { verifyWorktreeIdentity } from '../capabilities/worktrees/worktree-identity.ts'
import type { Worktrees } from '../capabilities/worktrees/worktree-service.ts'
import type { PluginRuntime } from './plugin-runtime.ts'

import { openModelRegistry, type ModelRegistry } from '../execution/models/model-registry.ts'
import type { ChatImageType, NormalizedImage } from '../resources/attachments/chat-image.ts'
import { buildChatContext, readChatSubmission, verifyChatInput } from '../sessions/chat-service.ts'

import { openConversationStore, type ConversationStore } from '../sessions/conversation-store.ts'
import { LocalOperationError, StorageRecoveryError } from '../storage/local-error.ts'

import { randomUUID } from 'node:crypto'
import { readdirSync, unlinkSync } from 'node:fs'
import { basename, join } from 'node:path'
import { operationApprovals } from '../execution/approvals/operation-approvals.ts'
import type { BrowserImport } from '../capabilities/browser/browser-session.ts'
import { repairInterruptedTasks } from '../execution/agent/pi-tail-repair.ts'
import { referenceAllowed } from '../execution/control/task-validation.ts'
import { userQuestions } from '../execution/control/user-questions.ts'
import { openJobHistory, type JobHistoryStore } from '../automation/jobs/job-history.ts'
import { openSessionJournal } from '../sessions/session-journal.ts'
import { openTaskCheckpoints, type TaskApi } from '../sessions/task-checkpoints.ts'
import { createWorkspaceFiles, type WorkspaceFiles } from '../resources/workspace/workspace-tools.ts'

import { hasProtectedStorage, type SecretCrypto } from '../storage/credential-storage.ts'
import { importLimits, readBlob, type DirectoryGrantTarget } from '../storage/local-files.ts'
import { PreferencesStateSchema, ProjectsStateSchema, type PreferencesState, type ProjectsState, type ProjectState } from '../storage/profile-storage-schema.ts'

import { createPiLifecycle, type PiLifecycle } from '../execution/agent/pi-lifecycle.ts'
import { createWorkspaceChanges, type WorkspaceChanges } from '../resources/workspace/workspace-changes.ts'
import { localDirectory, type LocalIdentity } from './profile.ts'
export interface ProfileResources extends PluginRuntime, TaskApi {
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
  /** Serialize provider route changes with the task/default model switch transaction. */
  modelTransaction?: <T>(operation: () => T | Promise<T>) => Promise<T>
  scope: LocalScopeInput
  verifyChatInput: (projectId: string, id: string) => void
  buildChatContext: (projectId: string, id: string, mode: 'fake' | 'real', selection?: ModelSelection) => ReturnType<typeof buildChatContext>
  conversations: ConversationStore
  taskControl?: TaskController
  snapshot: () => LocalSnapshot
  revision: () => number
  projectSnapshot: (id: string) => LocalProject | undefined
  checkSequence: (input: LocalInput<'checkLocalSequence'>) => LocalSequence
  createProject: (input: LocalInput<'createLocalProject'>) => Promise<LocalSnapshot>
  chooseDirectory: (input: LocalInput<'chooseDirectory'>, choose: () => Promise<string | undefined>, expected?: DirectoryGrantTarget) => Promise<LocalSnapshot>
  readChatImage: (projectId: string, id: string) => { data: string; mediaType: ChatImageType; width: number; height: number }
  readImageAttachment: (projectId: string, ref: ImageAttachmentRef) => NormalizedImage
  readImageSourceBytes: (projectId: string, ref: ImageAttachmentRef, source: ChatImageSource) => number
  readImageSourceLabel: (projectId: string, ref: ImageAttachmentRef, source: ChatImageSource) => string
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
  loadDraft: (input: LocalInput<'loadDraft'>) => LocalOutput<'loadDraft'>
  assertScope: (input: LocalScopeInput) => void
  loadPreferences: (input: LocalScopeInput) => UiPreferencesView
  savePreferences: (input: LocalInput<'saveUiPreferences'>, anchor?: ReadingAnchor, workspace?: SessionResourceLayout) => Promise<UiPreferencesView>
  readArtifact: (projectId: string, ref: BlobRef) => string
  readText: (projectId: string, fileId: string) => string
  writeArtifact: (input: LocalScopeInput & { projectId: string }, bytes: Buffer) => BlobRef
  runtimeKey: (input: LocalScopeInput, projectId: string, selection?: ModelSelection) => Promise<string>
}

/** Storage mechanics are owned exclusively by the Profile controller. */
export interface OpenedProfile {
  resources: ProfileResources
  storage: {
    writable: () => boolean
    freeze: () => void
    reconcile: () => Promise<void>
    seal: () => Promise<void>
    release: () => Promise<void>
  }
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
): Promise<OpenedProfile> => {
  const directory = localDirectory(userData, identity)
  const artifacts = join(directory, 'artifacts')
  const scope = { scopeId: randomUUID(), generation: randomUUID() }
  const modelTransactions = createSerialQueue()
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
      initial: { revision: 0, sequence: 0, projects: [] } as ProjectsState,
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
    const protectedStorage = await hasProtectedStorage(crypto, platform)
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
    /** Commit a project state change and publish its new sequence. */
    const change = async (input: LocalCommitInput, update: (state: ProjectsState) => void): Promise<LocalSnapshot> => {
      const next = await projects.commit(
        input.expectedRevision,
        (): void => guard(input),
        (state: ProjectsState): ProjectsState => changeProjectState(state, update),
      )
      publish({ ...scope, version: 1, sequence: next.sequence })
      return snapshot()
    }
    const { loadPreferences, savePreferences } = createUiPreferences({ scope, store: preferences, guard })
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
      searchOutputDirectory: join(directory, 'cache', 'search-output'),
      project: (id) => {
        guard(scope)
        return readProject(id)
      },
      cwd: (taskId, sessionId) => {
        const child = sessionId ? resources.readTask(taskId).children.find((row) => row.work?.agent.sessionId === sessionId)?.work?.subagent : undefined
        if (child) return child.cwd
        const conversation = conversations.find(taskId)
        if (conversation?.pendingWorktree && !conversation.worktree) throw new LocalOperationError('Worktree 尚未创建成功，当前会话不能在原目录执行。')
        if (conversation?.worktree && conversation.cwd && containsPath(conversation.worktree.path, conversation.cwd)) {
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
      buildChatContext: (projectId, id, mode, selection): ReturnType<typeof buildChatContext> => buildChatContext(resources, readChatSubmission(resources, projectId, id), mode, selection),
      scope,
      historyRoot,
      lifecycle,
      conversations,
      models,
      modelTransaction: modelTransactions.run,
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
      assertScope: guard,
      loadPreferences,
      /** Require a fresh snapshot whenever the caller has not observed the current sequence. */
      checkSequence: (input: LocalInput<'checkLocalSequence'>): LocalSequence => {
        guard(input)
        const state = projects.read()
        return parseDto(LocalSequenceSchema, {
          ...scope,
          version: 1,
          sequence: state.sequence,
          resyncRequired: input.after !== state.sequence,
        })
      },
      ...createProjectOperations({ artifacts, guard, readProject, project, change, snapshot, owner: () => resources }),
      ...createAttachmentOperations({ scope, artifacts, guard, readProject, project, change, images, imagePaths, authorizeImage, projects, freeze, owner: () => resources }),
      /** Publish complete downloads to an authorized Session directory for ordinary resource presentation. */
      acceptBrowserImport: createBrowserImporter({ verify: () => guard(scope), readTask: checkpoints.api.readTask, readProject, workspace, conversations }),
      savePreferences,
      ...checkpoints.api,
      /** Decrypt only for a current trusted Runtime with explicit model permission; never in a DTO. */
      runtimeKey: async (input: LocalScopeInput, projectId: string, selection?: ModelSelection): Promise<string> => {
        guard(input)
        if (!readProject(projectId).permissions.modelSend) throw new Error('Model send is not authorized')
        const key = await models.readKey(selection)
        guard(input)
        if (!readProject(projectId).permissions.modelSend) throw new Error('Model send is not authorized')
        if (!key) throw new LocalOperationError('所选模型尚未配置 Key。')
        return key
      },
    }
    const storage: OpenedProfile['storage'] = {
      writable: () => active && !recoveryRequired && !disposed,
      freeze: (): void => {
        active = false
      },
      seal: (): Promise<void> => {
        sealing ??= (async (): Promise<void> => {
          active = false
          for (const handle of handles) await handle.drain()
          await checkpoints.seal()
        })().catch((error: unknown): never => {
          sealing = undefined
          throw error
        })
        return sealing
      },
      /** Reconcile all files and references before repairing interrupted execution in a fresh scope. */
      reconcile: async (): Promise<void> => {
        guard(scope, true)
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
        sealing = undefined
        recoveryRequired = false
        active = true
        await repairProfileExecution(resources)
        resources.workspaceChanges = createWorkspaceChanges(resources)
      },
      /** A failed release retains its cursor; already closed stores must never be closed again. */
      release: (): Promise<void> => {
        closing ??= (async (): Promise<void> => {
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
    }
    resources.workspaceChanges = createWorkspaceChanges(resources)
    await repairProfileExecution(resources)
    return { resources, storage }
  } catch (error: unknown) {
    for (const handle of handles) await handle.close().catch((): void => {})
    throw error
  }
}

const repairProfileExecution = async (resources: ProfileResources): Promise<void> => {
  await repairInterruptedTasks(resources)
  await userQuestions(resources).cancel(undefined, 'unavailable')
  await operationApprovals(resources).cancel(undefined, 'unavailable')
}
