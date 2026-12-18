import type {
  ForgeAction,
  ForgeView,
  McpInput,
  McpSettings,
  ModelInput,
  ModelProvider,
  ModelProviderView,
  ModelRoute,
  ModelSettings,
  NativeStatus,
  PluginAction,
  PluginInspection,
  PluginReceipt,
  PluginRecord,
  WebInput,
  WebSettings,
} from '@workspace/shared/capabilities'
import { canonicalJson } from '@workspace/shared/common'
import { parseDto } from '@workspace/shared/common'
import {
  questionAnswerRejection,
  safeCommandText,
  type ApprovalPolicyFact,
  type CreatedTask,
  type ExecutionSettingsState,
  type SetApprovalPolicy,
  type TaskInput,
  type TaskReceipt,
  type TaskState,
} from '@workspace/shared/tasks'
import type { LocalInput, LocalProject, LocalSnapshot } from '@workspace/shared/shell'
import type { ChatDocument } from '@workspace/shared/sessions'
import { ScheduleCreateInput, ScheduleUpdateInput, type ScheduleRecord } from '@workspace/shared/schedules'
import type { Static } from 'typebox'
import { assertScheduleTarget } from '../automation/schedules/schedule-host.ts'
import type { Forge } from '../capabilities/forge/forge-service.ts'
import type { NativeService } from '../capabilities/native/native-service.ts'
import type { PluginManager, PluginOperationAuthority } from '../extensions/plugins/plugin-manager.ts'
import { operationApprovals } from '../execution/approvals/operation-approvals.ts'
import {
  approvalPolicyConfirmation,
  directoryGrantConfirmation,
  executionSettingsConfirmation,
  externalLinkConfirmation,
  forgeActionConfirmation,
  goalAutomationConfirmation,
  localPermissionsConfirmation,
  mcpSettingsConfirmation,
  modelProviderConfirmation,
  modelRemoveConfirmation,
  modelRouteState,
  modelSummary,
  modelSwitchConfirmation,
  nativeConsentConfirmation,
  nativeOsPermissionConfirmation,
  openSourceFileConfirmation,
  pluginActionConfirmation,
  realModelAnswerConfirmation,
  realModelChildConfirmation,
  realModelTaskConfirmation,
  realModelTurnConfirmation,
  realModelWakeConfirmation,
  requiresApprovalPolicyConfirmation,
  requiresExecutionSettingsConfirmation,
  requiresLocalPermissionsConfirmation,
  requiresMcpSettingsConfirmation,
  requiresModelProviderConfirmation,
  requiresModelSwitchConfirmation,
  requiresPluginActionConfirmation,
  requiresWebSettingsConfirmation,
  scheduleCreateConfirmation,
  scheduleUpdateConfirmation,
  webSettingsConfirmation,
  type FileAccessReenableContext,
  type SummaryRouteReference,
  type TrustedConfirmation,
  type TrustedConfirmationRequest,
} from './authorization-policy.ts'
import { LocalOperationError, OperationCancelledError } from '../storage/local-error.ts'
import { resolveDirectoryGrant } from '../storage/local-files.ts'
import { normalizeMcpServers } from '../capabilities/mcp/mcp-settings.ts'
import { normalizeWebSearchConfig, webSearchCredentialBinding } from '../capabilities/web/web-settings.ts'
import { readChatSubmission, validateChatDraft } from '../sessions/chat-service.ts'
import { ForkSeedSchema } from '../sessions/history-pin.ts'
import { committedPiTranscript, restorePiTranscript } from '../execution/agent/pi-recovery.ts'
import type { ProfileController } from './profile-controller.ts'
import type { ProfileResources } from './profile-resources.ts'

const denied = (): Error => new OperationCancelledError()

/**
 * Renderer-controlled IPC handlers for privilege-sensitive operations.
 * They may lower authority silently, but every expansion is re-checked against current main state
 * and requires the main-owned trusted confirmation surface.
 */

export const saveExecutionSettingsGuarded = async (
  controller: Pick<ProfileController, 'use'>,
  trusted: TrustedConfirmation,
  input: LocalInput<'saveExecutionSettings'>,
): Promise<ExecutionSettingsState> => {
  const previous = await controller.use((resources) => {
    resources.assertScope(input)
    const state = resources.executionSettings()
    return { settings: state.settings, revision: state.revision, baseline: canonicalJson(state.settings) }
  })
  if (requiresExecutionSettingsConfirmation(previous.settings, input.settings)) {
    const approved = await trusted.confirm(executionSettingsConfirmation(previous.settings, input.settings))
    if (!approved) throw denied()
  }
  return controller.use((resources) => {
    resources.assertScope(input)
    const current = resources.executionSettings()
    if (current.revision !== previous.revision || canonicalJson(current.settings) !== previous.baseline) throw new LocalOperationError('执行设置已变化，请刷新后重新确认。')
    return resources.saveExecutionSettings(input)
  })
}

const projectPermissionBaseline = (resources: Pick<ProfileResources, 'projectSnapshot' | 'revision'>, projectId: string): string | null => {
  const project = resources.projectSnapshot(projectId)
  return project ? canonicalJson({ revision: resources.revision(), project: { id: project.id, name: project.name, permissions: project.permissions } }) : null
}

const fileAccessReenableContext = (project: Pick<LocalProject, 'grants' | 'files'>): FileAccessReenableContext => {
  const activeGrants = new Set(project.grants.filter((grant) => grant.active).map((grant) => grant.id))
  return {
    activeGrants: project.grants.filter((grant) => grant.active).map((grant) => grant.name),
    files: project.files.filter((file) => activeGrants.has(file.grantId)).map((file) => file.name),
  }
}

export const setLocalPermissionsGuarded = async (controller: Pick<ProfileController, 'use'>, trusted: TrustedConfirmation, input: LocalInput<'setLocalPermissions'>): Promise<LocalSnapshot> => {
  const previous = await controller.use((resources) => {
    resources.assertScope(input)
    const project = resources.projectSnapshot(input.projectId)
    if (!project) throw new Error('Unknown local project')
    return {
      project: { id: project.id, name: project.name },
      permissions: project.permissions,
      baseline: projectPermissionBaseline(resources, input.projectId)!,
      existing: fileAccessReenableContext(project),
    }
  })
  if (requiresLocalPermissionsConfirmation(previous.permissions, input.permissions)) {
    const approved = await trusted.confirm(localPermissionsConfirmation(previous.project, previous.permissions, input.permissions, previous.existing))
    if (!approved) throw denied()
  }
  return controller.use((resources) => {
    resources.assertScope(input)
    if (projectPermissionBaseline(resources, input.projectId) !== previous.baseline) throw new LocalOperationError('项目授权已变化，请刷新后重新确认。')
    return resources.permissions(input)
  })
}

export const chooseDirectoryGuarded = async (
  controller: Pick<ProfileController, 'use'>,
  trusted: TrustedConfirmation,
  input: LocalInput<'chooseDirectory'>,
  choose: () => Promise<string | undefined>,
): Promise<LocalSnapshot> => {
  const planned = await controller.use((resources) => {
    resources.assertScope(input)
    const project = resources.projectSnapshot(input.projectId)
    if (!project) throw new Error('Unknown local project')
    if (resources.revision() !== input.expectedRevision) throw new Error('Project revision changed')
    return {
      project: { id: project.id, name: project.name },
      permissions: project.permissions,
      baseline: projectPermissionBaseline(resources, input.projectId)!,
      existing: fileAccessReenableContext(project),
    }
  })
  const selected = await choose()
  if (!selected)
    return controller.use((resources) => {
      resources.assertScope(input)
      return resources.snapshot()
    })
  const target = resolveDirectoryGrant(selected)
  await controller.use((resources) => {
    resources.assertScope(input)
    if (projectPermissionBaseline(resources, input.projectId) !== planned.baseline) throw new LocalOperationError('项目授权已变化，请刷新后重新确认。')
  })
  if (!(await trusted.confirm(directoryGrantConfirmation(planned.project, planned.permissions, target.root, planned.existing)))) throw denied()
  return controller.use((resources) => {
    resources.assertScope(input)
    if (projectPermissionBaseline(resources, input.projectId) !== planned.baseline) throw new LocalOperationError('项目授权已变化，请刷新后重新确认。')
    return resources.chooseDirectory(input, async () => target.root, target)
  })
}

export const setApprovalPolicyGuarded = async (controller: Pick<ProfileController, 'use'>, trusted: TrustedConfirmation, input: SetApprovalPolicy): Promise<ApprovalPolicyFact> => {
  const previous = await controller.use((resources) => {
    resources.assertScope(input)
    if (!resources.conversations.identities().some((row): boolean => row.id === input.conversationId && row.projectId === input.projectId)) throw new Error('Approval Session mismatch')
    const project = resources.projectSnapshot(input.projectId)
    if (!project) throw new Error('Approval Session mismatch')
    const fact = operationApprovals(resources).policyForConversation(input.conversationId, input.sessionId)
    if (!fact) throw new Error('Approval policy unavailable')
    if (fact.id !== input.expectedPolicyId) throw new Error('Approval policy changed; refresh before switching')
    return { fact, projectName: project.name }
  })
  if (requiresApprovalPolicyConfirmation(previous.fact.policy, input.policy)) {
    const approved = await trusted.confirm(
      approvalPolicyConfirmation(input.policy, {
        projectId: input.projectId,
        ...(previous.projectName ? { projectName: previous.projectName } : {}),
        conversationId: input.conversationId,
        sessionId: input.sessionId,
        previousPolicy: previous.fact.policy,
      }),
    )
    if (!approved) throw denied()
  }
  return controller.use((resources) => operationApprovals(resources).setPolicy(input))
}

type NativeConsentRequest = { selectionId: string; decision: 'always' | 'deny' }
type NativeOsPermissionRequest = { permission: 'accessibility' | 'screenRecording'; action: 'request' | 'settings' }

export const requestNativeConsentGuarded = async (native: Pick<NativeService, 'consent' | 'describe'>, trusted: TrustedConfirmation, input: NativeConsentRequest): Promise<NativeStatus> => {
  if (input.decision === 'deny') return native.consent(input.selectionId, 'deny')
  const selection = native.describe(input.selectionId)
  if (!selection) throw new LocalOperationError('原生应用选择已过期或未知，请重新核对应用。')
  const approved = await trusted.confirm(nativeConsentConfirmation(selection))
  if (!approved) throw denied()
  return native.consent(input.selectionId, 'always')
}

export const requestNativeOsPermissionGuarded = async (native: Pick<NativeService, 'permission'>, trusted: TrustedConfirmation, input: NativeOsPermissionRequest): Promise<NativeStatus> => {
  const approved = await trusted.confirm(nativeOsPermissionConfirmation(input.permission, input.action))
  if (!approved) throw denied()
  return native.permission(input.permission, input.action)
}

export const actForgeGuarded = async (forge: Pick<Forge, 'act'>, trusted: TrustedConfirmation, input: ForgeAction, referenceUrl?: string): Promise<ForgeView> => {
  const approved = await trusted.confirm(forgeActionConfirmation(input, referenceUrl))
  if (!approved) throw denied()
  return forge.act(input)
}

export const managePluginGuarded = async (
  plugins: Pick<PluginManager, 'operate'>,
  trusted: TrustedConfirmation,
  operationId: string,
  request: PluginAction,
  record: PluginRecord | undefined,
  authority: PluginOperationAuthority,
  inspection?: Pick<PluginInspection, 'source' | 'packageName' | 'manifest' | 'contentDigest'>,
): Promise<PluginReceipt> => {
  const boundAuthority: PluginOperationAuthority = {
    ...authority,
    ...((request.action === 'enable' || request.action === 'update' || request.action === 'approve-builds') && authority.expectedRecord === undefined
      ? { expectedRecord: record ? structuredClone(record) : null }
      : {}),
    ...(inspection && (request.action === 'install' || request.action === 'update') ? { expectedInspection: structuredClone(inspection) } : {}),
  }
  if (requiresPluginActionConfirmation(request.action)) {
    const approved = await trusted.confirm(pluginActionConfirmation(request, record, inspection), { signal: authority.signal })
    if (!approved) throw denied()
  }
  return plugins.operate(operationId, request, boundAuthority)
}

export const saveMcpSettingsGuarded = async (controller: Pick<ProfileController, 'use'>, trusted: TrustedConfirmation, input: McpInput<'saveMcpSettings'>): Promise<McpSettings> => {
  const effective = async (resources: ProfileResources, expectedScope: { scopeId: string; generation: string }, payload: McpInput<'saveMcpSettings'>) => {
    resources.assertScope(expectedScope)
    const mcp = resources.mcp
    if (!mcp) throw new Error('MCP Profile 已改变，请刷新设置。')
    const view = mcp.view()
    const refs = new Set(
      payload.servers
        .filter((server): boolean => server.enabled)
        .flatMap((server) => Object.values(server.transport === 'stdio' ? server.env : server.headers))
        .flatMap((binding): string[] => ('secretRef' in binding ? [binding.secretRef] : [])),
    )
    const stored = refs.size ? await mcp.previewSecrets([...refs]) : {}
    const resolved: Record<string, string | null> = {
      ...stored,
      ...Object.fromEntries(
        [...refs].flatMap((ref): [string, string | null][] => {
          if (Object.hasOwn(payload.secrets, ref)) return [[ref, payload.secrets[ref] ?? null]]
          if (!Object.hasOwn(stored, ref)) return [[ref, '(未设置)']]
          return []
        }),
      ),
    }
    return { revision: view.revision, servers: view.servers, resolved }
  }
  const planned = await controller.use(async (resources) => {
    resources.assertScope(input)
    const normalizedInput = { ...input, servers: normalizeMcpServers(input.servers) }
    return { normalizedInput, previous: await effective(resources, input, normalizedInput) }
  })
  const normalizedInput = planned.normalizedInput
  const previous = planned.previous
  const changedSecrets = Object.keys(normalizedInput.secrets)
  if (requiresMcpSettingsConfirmation(previous.servers, normalizedInput.servers, normalizedInput.secrets)) {
    const approved = await trusted.confirm(mcpSettingsConfirmation(normalizedInput.servers, changedSecrets, previous.resolved))
    if (!approved) throw denied()
  }
  return controller.use(async (resources) => {
    const current = await effective(resources, normalizedInput, normalizedInput)
    if (current.revision !== previous.revision || canonicalJson(current.servers) !== canonicalJson(previous.servers) || canonicalJson(current.resolved) !== canonicalJson(previous.resolved))
      throw new LocalOperationError('MCP 设置或密钥已变化，请刷新后重新确认。')
    if (canonicalJson(normalizeMcpServers(normalizedInput.servers)) !== canonicalJson(normalizedInput.servers)) throw new LocalOperationError('MCP 工作目录真实路径已变化，请刷新后重新确认。')
    const mcp = resources.mcp
    if (!mcp) throw new Error('MCP Profile 已改变，请刷新设置。')
    return mcp.save(normalizedInput)
  })
}

const webSettingsBaseline = (view: WebSettings): string => canonicalJson({ revision: view.revision, config: view.config, hasKey: view.hasKey, persistence: view.persistence })

export const saveWebSettingsGuarded = async (controller: Pick<ProfileController, 'use'>, trusted: TrustedConfirmation, input: WebInput<'saveWebSettings'>): Promise<WebSettings> => {
  if (input.key && input.clearKey) throw new LocalOperationError('不能同时保存和撤销凭据。')
  const normalizedInput = { ...input, config: normalizeWebSearchConfig(input.config) }
  const previous = await controller.use((resources) => {
    resources.assertScope(input)
    const view = resources.webSettings.view()
    return { config: view.config, baseline: webSettingsBaseline(view) }
  })
  const bindingChanged = webSearchCredentialBinding(previous.config) !== webSearchCredentialBinding(normalizedInput.config)
  const keyAction = input.key ? 'replace' : input.clearKey ? 'clear' : bindingChanged ? 'clear-on-binding-change' : 'keep'
  if (requiresWebSettingsConfirmation(previous.config, normalizedInput.config, keyAction !== 'keep')) {
    const approved = await trusted.confirm(webSettingsConfirmation(previous.config, normalizedInput.config, keyAction))
    if (!approved) throw denied()
  }
  return controller.use((resources) => {
    resources.assertScope(input)
    if (webSettingsBaseline(resources.webSettings.view()) !== previous.baseline) throw new LocalOperationError('网页检索设置已变化，请刷新后重新确认。')
    return resources.webSettings.save(normalizedInput)
  })
}

const modelReferenceCount = (resources: Pick<ProfileResources, 'taskSummaries' | 'findTask' | 'models'>, providerId: string): number => {
  let count = resources.models.view().selection?.provider === providerId ? 1 : 0
  for (const summary of resources.taskSummaries()) {
    const task = resources.findTask(summary.taskId)
    if (task?.agent?.model?.provider === providerId) count++
  }
  return count
}

const providerFingerprint = (provider: ModelProviderView | undefined): string =>
  canonicalJson(
    provider
      ? {
          id: provider.id,
          name: provider.name,
          baseURL: provider.baseURL,
          api: provider.api,
          models: provider.models,
          listing: provider.listing ?? null,
          retryPolicy: provider.retryPolicy ?? null,
          modelsMaxAgeMs: provider.modelsMaxAgeMs ?? null,
          hasKey: provider.hasKey,
          persistence: provider.persistence,
        }
      : null,
  )
const providerSummaryReferences = (providers: readonly ModelProviderView[], providerId: string): SummaryRouteReference[] =>
  providers.flatMap((provider) =>
    provider.id === providerId
      ? []
      : provider.models.flatMap((model) => {
          const target = model.compaction?.summaryTarget
          return target?.provider === providerId ? [{ provider: provider.id, model: model.id, targetModel: target.model }] : []
        }),
  )
const providerSummaryTargetState = (providers: readonly Pick<ModelProviderView, 'id' | 'baseURL' | 'api' | 'models'>[], providerId: string, models: ModelProvider['models']): string =>
  canonicalJson(
    models.flatMap((model) => {
      const target = model.compaction?.summaryTarget
      if (!target || target.provider === providerId) return []
      const targetProvider = providers.find((provider) => provider.id === target.provider)
      return [
        {
          model: model.id,
          provider: target.provider,
          targetModel: target.model,
          endpoint: targetProvider ? { baseURL: targetProvider.baseURL, api: targetProvider.api, models: targetProvider.models } : null,
        },
      ]
    }),
  )
const providerSyncState = (
  resources: Pick<ProfileResources, 'models' | 'taskSummaries' | 'findTask'>,
  providerId: string,
  outgoingModels = resources.models.view().providers.find((provider) => provider.id === providerId)?.models ?? [],
): { fingerprint: string; references: number; summaryReferences: SummaryRouteReference[]; summaryTargets: string } => {
  const providers = resources.models.view().providers
  return {
    fingerprint: providerFingerprint(providers.find((provider) => provider.id === providerId)),
    references: modelReferenceCount(resources, providerId),
    summaryReferences: providerSummaryReferences(providers, providerId),
    summaryTargets: providerSummaryTargetState(providers, providerId, outgoingModels),
  }
}
const assertProviderUnchanged = (
  resources: Pick<ProfileResources, 'models' | 'taskSummaries' | 'findTask'>,
  providerId: string,
  expected: ReturnType<typeof providerSyncState>,
  outgoingModels?: ModelProvider['models'],
): void => {
  if (canonicalJson(providerSyncState(resources, providerId, outgoingModels)) !== canonicalJson(expected)) throw new LocalOperationError('模型接口状态已变化，请刷新后重新确认。')
}

export const saveModelProviderGuarded = async (controller: Pick<ProfileController, 'use'>, trusted: TrustedConfirmation, input: ModelInput<'saveModelProvider'>): Promise<ModelSettings> => {
  const planned = await controller.use((resources) => {
    resources.assertScope(input)
    const providers = resources.models.view().providers
    return {
      previous: providers.find((provider) => provider.id === input.provider.id),
      providers,
      state: providerSyncState(resources, input.provider.id, input.provider.models),
    }
  })
  if (requiresModelProviderConfirmation(planned.previous, input.provider, !!input.key)) {
    const nextProviders = [...planned.providers.filter((provider) => provider.id !== input.provider.id), input.provider]
    const approved = await trusted.confirm(
      modelProviderConfirmation(planned.previous, input.provider, !!input.key, planned.state.references, nextProviders, planned.providers, planned.state.summaryReferences),
    )
    if (!approved) throw denied()
  }
  return controller.use((resources) => {
    resources.assertScope(input)
    const save = (): Promise<ModelSettings> => {
      assertProviderUnchanged(resources, input.provider.id, planned.state, input.provider.models)
      return resources.models.save(input)
    }
    return resources.modelTransaction ? resources.modelTransaction(save) : save()
  })
}

export const removeModelProviderGuarded = async (controller: Pick<ProfileController, 'use'>, trusted: TrustedConfirmation, input: ModelInput<'removeModelProvider'>): Promise<ModelSettings> => {
  const planned = await controller.use((resources) => {
    resources.assertScope(input)
    const provider = resources.models.view().providers.find((row) => row.id === input.providerId)
    return { provider, state: providerSyncState(resources, input.providerId) }
  })
  if (planned.provider) {
    const approved = await trusted.confirm(modelRemoveConfirmation(planned.provider, planned.state.references, planned.state.summaryReferences))
    if (!approved) throw denied()
  }
  return controller.use((resources) => {
    resources.assertScope(input)
    const remove = (): Promise<ModelSettings> => {
      assertProviderUnchanged(resources, input.providerId, planned.state)
      return resources.models.remove(input.providerId)
    }
    return resources.modelTransaction ? resources.modelTransaction(remove) : remove()
  })
}

export const selectTaskModelGuarded = async <Result>(
  controller: Pick<ProfileController, 'use'>,
  trusted: TrustedConfirmation,
  input: ModelInput<'selectTaskModel'>,
  perform: (resources: ProfileResources, model: ModelRoute) => Promise<Result>,
): Promise<Result> => {
  /** Capture the scoped resource handle, then keep network/compaction work off the Profile mutation queue. */
  const resources = await controller.use((current) => {
    current.assertScope(input)
    return current
  })
  resources.assertScope(input)
  const task = resources.findTask(input.taskId)
  if (!task?.agent) throw new LocalOperationError('Task unavailable')
  if (canonicalJson(task.agent.model ?? null) !== canonicalJson(input.expectedModel ?? null)) throw new LocalOperationError('模型选择已改变，请刷新。')
  const project = resources.projectSnapshot(task.projectId)
  if (!project) throw new LocalOperationError('Project unavailable')
  const providers = resources.models.view().providers
  const previousModel = task.agent.model
  const oldProvider = previousModel ? providers.find((provider) => provider.id === previousModel.provider) : undefined
  const planned = resources.models.planSelection(input.selection)
  const next = modelRouteState(providers, planned.route)
  const previous = previousModel
    ? {
        provider: previousModel.provider,
        model: previousModel.model,
        ...(oldProvider ? { baseURL: oldProvider.baseURL, api: oldProvider.api, summary: modelSummary(providers, { provider: oldProvider.id, id: previousModel.model }) } : {}),
      }
    : undefined
  if (requiresModelSwitchConfirmation(previous, next)) {
    const approved = await trusted.confirm(
      modelSwitchConfirmation({
        project: { id: project.id, name: project.name },
        taskId: input.taskId,
        conversationId: resources.conversations.find(task.taskId)?.id ?? task.taskId,
        ...(previous ? { previous } : {}),
        next,
      }),
    )
    if (!approved) throw denied()
  }
  resources.assertScope(input)
  const currentTask = resources.findTask(input.taskId)
  if (!currentTask?.agent) throw new LocalOperationError('Task unavailable')
  if (canonicalJson(currentTask.agent.model ?? null) !== canonicalJson(input.expectedModel ?? null)) throw new LocalOperationError('模型选择已改变，请刷新。')
  if (!resources.projectSnapshot(currentTask.projectId)) throw new LocalOperationError('Project unavailable')
  const { model: currentModel } = await resources.models.prepare(planned.selection)
  resources.assertScope(input)
  if (canonicalJson(modelRouteState(resources.models.view().providers, currentModel)) !== canonicalJson(next)) throw new LocalOperationError('Model endpoint changed during confirmation')
  return perform(resources, currentModel)
}

export const confirmRealModelTask = async (trusted: TrustedConfirmation, input: Parameters<typeof realModelTaskConfirmation>[0]): Promise<void> => {
  const approved = await trusted.confirm(realModelTaskConfirmation(input))
  if (!approved) throw denied()
}

const chatContextSummary = (document: ChatDocument): string[] => [
  ...document.parts.flatMap((part): string[] => {
    if (part.kind === 'text') return []
    if (part.kind === 'file') return [`文件引用：${part.label}（版本 ${part.version}${part.mediaType ? `，类型 ${part.mediaType}` : ''}，${part.bytes ?? 0} 字节）`]
    if (part.kind === 'folder') return [`文件夹引用：${part.label}（${part.files.length} 个文件：${part.files.map((file) => file.label).join('、') || '无'}）`]
    return [`历史会话引用：${part.label}（任务 ${part.taskId}，版本 ${part.version}，尝试 ${part.attempt}）`]
  }),
  ...document.attachments.map((item): string => `附件：${item.name}${item.file ? `（${item.file.mediaType ?? '文本'}，${item.file.bytes ?? 0} 字节）` : `（状态 ${item.state}）`}`),
]

interface RealModelTurnBinding {
  request: TrustedConfirmationRequest
  binding: string
}

type SendTaskCommandInput = TaskInput<'sendTaskCommand'>
type ManageGoalAction = Extract<SendTaskCommandInput['command']['action'], { kind: 'manage_goal' }>

const realModelConversation = (resources: Pick<ProfileResources, 'findTask' | 'conversations'>, task: TaskState) => {
  const conversation = (task.conversation?.id ? resources.conversations.findById(task.conversation.id) : undefined) ?? resources.conversations.find(task.taskId)
  const root = conversation ? resources.findTask(conversation.rootTaskId) : task
  const latest = conversation ? (resources.findTask(conversation.latestTaskId) ?? task) : task
  return { conversation, root, latest, conversationId: conversation?.id ?? task.conversation?.id ?? task.taskId }
}

const realModelRoute = (resources: ProfileResources, selection: Parameters<ProfileResources['models']['planSelection']>[0]) => {
  const planned = resources.models.planSelection(selection)
  const providers = resources.models.view().providers
  return { planned, providers, routeState: modelRouteState(providers, planned.route) }
}

const realModelChatContext = (resources: ProfileResources, projectId: string, chatInputId: string, conversationId: string, text: string) => {
  const chat = readChatSubmission(resources, projectId, chatInputId, conversationId, text)
  const validated = validateChatDraft(resources, projectId, chat.document)
  if (validated.issues.length) throw new LocalOperationError(validated.issues[0])
  return { chatInputId, contextSummary: chatContextSummary(validated.document), document: canonicalJson(validated.document) }
}

const inspectRealModelGoal = (resources: ProfileResources, input: SendTaskCommandInput, action: ManageGoalAction): RealModelTurnBinding | null => {
  resources.assertScope(input)
  const task = resources.findTask(input.command.task_id)
  if (!task) return null
  const { conversation, root, latest, conversationId } = realModelConversation(resources, task)
  if ((root?.agent?.mode ?? task.agent?.mode) !== 'real') return null
  const change = action.change
  if (change.operation !== 'create' && change.operation !== 'resume' && change.operation !== 'edit') return null
  const current = conversation?.goal
  if (change.operation === 'create' && current && current.phase !== 'complete') return null
  if ((change.operation === 'resume' || change.operation === 'edit') && !current) return null
  if (change.operation === 'resume' && (current!.phase === 'complete' || current!.roundsStarted >= current!.maxGoalRounds)) return null
  if (change.operation === 'edit' && current!.phase !== 'active') return null
  const project = resources.projectSnapshot(task.projectId)
  if (!project) throw new LocalOperationError('Local project required')
  if (!project.permissions.modelSend) throw new LocalOperationError('Model send is not authorized')
  const { routeState } = realModelRoute(resources, latest.agent?.model ?? task.agent?.model)
  const objective = change.operation === 'create' ? change.objective : change.operation === 'edit' ? (change.objective ?? current!.objective) : current!.objective
  const maxGoalRounds = change.operation === 'create' ? (change.maxGoalRounds ?? 256) : ((change.operation === 'edit' ? change.maxGoalRounds : undefined) ?? current!.maxGoalRounds)
  const sessionId = latest.agent?.sessionId ?? task.agent?.sessionId
  const request = goalAutomationConfirmation({
    project: { id: project.id, name: project.name },
    conversationId,
    ...(sessionId ? { sessionId } : {}),
    operation: change.operation,
    objective,
    ...(change.operation === 'edit' && current && current.objective !== objective ? { previousObjective: current.objective } : {}),
    maxGoalRounds,
    route: routeState,
  })
  return {
    request,
    binding: canonicalJson({
      kind: 'goal-automation',
      conversationId,
      taskId: latest.taskId,
      taskVersion: latest.version,
      operation: change.operation,
      current: current
        ? { id: current.id, revision: current.revision, objective: current.objective, phase: current.phase, maxGoalRounds: current.maxGoalRounds, roundsStarted: current.roundsStarted }
        : null,
      objective,
      maxGoalRounds,
      routeState,
    }),
  }
}

type TaskCommandAction = SendTaskCommandInput['command']['action']
type ContinueChildAction = Extract<TaskCommandAction, { kind: 'continue_child' }>
type SubmitFormAction = Extract<TaskCommandAction, { kind: 'submit_form' }>
type RetryChildAction = Extract<TaskCommandAction, { kind: 'cancel_child' | 'retry_child' }>
type ContinueAction = Extract<TaskCommandAction, { kind: 'continue' }>
type ResumeQueueAction = Extract<TaskCommandAction, { kind: 'resume_queue' }>
type SteerTurnAction = Extract<TaskCommandAction, { kind: 'steer_turn' }>

const realModelRouteBinding = (resources: ProfileResources, selection: Parameters<ProfileResources['models']['planSelection']>[0]) => {
  const { planned, providers, routeState } = realModelRoute(resources, selection)
  return { model: `${planned.route.provider}/${planned.route.id}`, baseURL: planned.route.baseURL, summary: modelSummary(providers, planned.route), routeState }
}

const realModelSendProject = (resources: ProfileResources, task: TaskState) => {
  const project = resources.projectSnapshot(task.projectId)
  if (!project) throw new LocalOperationError('Local project required')
  if (!project.permissions.modelSend || !task.authorization?.modelSend) throw new LocalOperationError('Model send is not authorized')
  return project
}

const inspectRealModelTurn = (resources: ProfileResources, input: SendTaskCommandInput): RealModelTurnBinding | null => {
  const action = input.command.action
  if (action.kind !== 'submit_turn' && action.kind !== 'edit_turn') return null
  resources.assertScope(input)
  const task = resources.findTask(input.command.task_id)
  if (!task) return null
  const { conversation, root, latest, conversationId } = realModelConversation(resources, task)
  if ((root?.agent?.mode ?? task.agent?.mode) !== 'real') return null
  const project = resources.projectSnapshot(task.projectId)
  if (!project) throw new LocalOperationError('Local project required')
  if (!project.permissions.modelSend) throw new LocalOperationError('Model send is not authorized')
  const { planned, providers, routeState } = realModelRoute(resources, latest.agent?.model ?? task.agent?.model)
  const chatContext = action.kind === 'submit_turn' && action.chatInputId ? realModelChatContext(resources, task.projectId, action.chatInputId, conversationId, action.text) : null
  const contextSummary = chatContext?.contextSummary
  const targetTurn = action.kind === 'edit_turn' ? conversation?.turns.find((turn) => turn.id === action.turn_id) : undefined
  const previousText = targetTurn?.text
  const request = realModelTurnConfirmation({
    project: { id: project.id, name: project.name },
    conversationId,
    taskId: latest.taskId,
    model: `${planned.route.provider}/${planned.route.id}`,
    baseURL: planned.route.baseURL,
    summary: modelSummary(providers, planned.route),
    prompt: action.text,
    ...(previousText !== undefined ? { previousText } : {}),
    ...(contextSummary?.length ? { contextSummary } : {}),
    edit: action.kind === 'edit_turn',
  })
  return {
    request,
    binding: canonicalJson({
      conversationId,
      taskId: latest.taskId,
      edit: action.kind === 'edit_turn',
      prompt: action.text,
      previousText: previousText ?? null,
      chatInputId: action.kind === 'submit_turn' ? (action.chatInputId ?? null) : null,
      contextSummary: contextSummary ?? null,
      chatDocument: chatContext?.document ?? null,
      turn: targetTurn ?? null,
      routeState,
    }),
  }
}

const inspectRealModelChild = (resources: ProfileResources, input: SendTaskCommandInput, action: ContinueChildAction): RealModelTurnBinding | null => {
  resources.assertScope(input)
  const task = resources.findTask(input.command.task_id)
  if (!task?.agent) return null
  const child = task.children.find((row) => row.id === action.childId)
  if (!child?.work || child.version !== task.version || child.attempt !== action.childAttempt || task.attempt !== action.parentAttempt) return null
  if (child.work.agent.mode !== 'real') return null
  const project = realModelSendProject(resources, task)
  const { latest, conversationId } = realModelConversation(resources, task)
  const route = realModelRouteBinding(resources, child.work.agent.model ?? latest.agent?.model ?? task.agent.model)
  const request = realModelChildConfirmation({
    project: { id: project.id, name: project.name },
    conversationId,
    taskId: task.taskId,
    child: { id: child.id, attempt: child.attempt, role: child.work.role, goal: child.work.goal },
    requestId: action.requestId,
    delivery: action.delivery,
    prompt: action.text,
    model: route.model,
    baseURL: route.baseURL,
    summary: route.summary,
  })
  return {
    request,
    binding: canonicalJson({
      action: 'continue_child',
      conversationId,
      taskId: task.taskId,
      taskVersion: task.version,
      taskAttempt: task.attempt,
      latestTaskId: latest.taskId,
      latestTaskVersion: latest.version,
      child: {
        id: child.id,
        attempt: child.attempt,
        version: child.version,
        phase: child.phase,
        role: child.work.role,
        goal: child.work.goal,
        sessionId: child.work.agent.sessionId,
        model: child.work.agent.model ?? null,
      },
      requestId: action.requestId,
      delivery: action.delivery,
      text: action.text,
      routeState: route.routeState,
    }),
  }
}

const inspectRealModelAnswer = (resources: ProfileResources, input: SendTaskCommandInput, action: SubmitFormAction): RealModelTurnBinding | null => {
  resources.assertScope(input)
  const task = resources.findTask(input.command.task_id)
  if (!task) return null
  const conversation = resources.conversations.find(task.taskId)
  if (!conversation) return null
  const question = conversation.questions?.find((row) => row.questionId === action.form)
  if (
    !question ||
    question.sessionId !== conversation.id ||
    action.sessionId !== conversation.id ||
    action.task !== question.taskId ||
    action.version !== question.version ||
    (question.status !== 'open' && question.status !== 'pending')
  )
    return null
  const questionTask = resources.findTask(question.taskId)
  if (!questionTask || questionTask.version !== question.version || questionTask.projectId !== task.projectId) return null
  const root = resources.findTask(conversation.rootTaskId) ?? questionTask
  if ((questionTask.agent?.mode ?? root.agent?.mode ?? task.agent?.mode) !== 'real') return null
  if (questionAnswerRejection(question.questions, action.values) || action.values.answers.some((item) => !!item.custom && !safeCommandText(item.custom))) return null
  const project = realModelSendProject(resources, questionTask)
  const latest = resources.findTask(conversation.latestTaskId) ?? questionTask
  const route = realModelRouteBinding(resources, latest.agent?.model ?? questionTask.agent?.model ?? task.agent?.model)
  const request = realModelAnswerConfirmation({
    project: { id: project.id, name: project.name },
    conversationId: conversation.id,
    taskId: question.taskId,
    latestTaskId: latest.taskId,
    question: { id: question.questionId, tool: question.tool, status: question.status, items: question.questions },
    answer: action.values,
    model: route.model,
    baseURL: route.baseURL,
    summary: route.summary,
  })
  return {
    request,
    binding: canonicalJson({
      action: 'submit_form',
      conversationId: conversation.id,
      conversationRevision: conversation.revision,
      commandTaskId: task.taskId,
      question: { id: question.questionId, taskId: question.taskId, version: question.version, status: question.status, tool: question.tool, questions: question.questions },
      latestTaskId: latest.taskId,
      latestTaskVersion: latest.version,
      latestTaskAttempt: latest.attempt,
      latestPhase: latest.phase,
      answer: action.values,
      routeState: route.routeState,
    }),
  }
}

const inspectRealModelChildRetry = (resources: ProfileResources, input: SendTaskCommandInput, action: RetryChildAction): RealModelTurnBinding | null => {
  resources.assertScope(input)
  const task = resources.findTask(input.command.task_id)
  if (!task?.agent) return null
  const child = task.children.find((row) => row.id === action.childId)
  if (!child?.work || child.version !== task.version) return null
  if (action.childAttempt !== undefined && action.childAttempt !== child.attempt) return null
  if (action.parentAttempt !== undefined && action.parentAttempt !== task.attempt) return null
  if (child.work.subagent || child.work.role === 'browser') return null
  if (!['requires_review', 'cancelled', 'paused'].includes(child.phase)) return null
  if (task.tools.some((tool) => !tool.result && (!tool.actorId || tool.actorId === child.id))) return null
  if (child.work.agent.mode !== 'real') return null
  const project = realModelSendProject(resources, task)
  const { latest, conversationId } = realModelConversation(resources, task)
  const route = realModelRouteBinding(resources, child.work.agent.model ?? latest.agent?.model ?? task.agent.model)
  const request = realModelWakeConfirmation({
    project: { id: project.id, name: project.name },
    conversationId,
    taskId: task.taskId,
    operation: 'retry_child',
    model: route.model,
    baseURL: route.baseURL,
    summary: route.summary,
    child: { id: child.id, attempt: child.attempt, role: child.work.role, goal: child.work.goal },
  })
  return {
    request,
    binding: canonicalJson({
      action: 'retry_child',
      conversationId,
      taskId: task.taskId,
      taskVersion: task.version,
      taskAttempt: task.attempt,
      latestTaskId: latest.taskId,
      latestTaskVersion: latest.version,
      child: {
        id: child.id,
        attempt: child.attempt,
        version: child.version,
        phase: child.phase,
        role: child.work.role,
        goal: child.work.goal,
        sessionId: child.work.agent.sessionId,
        model: child.work.agent.model ?? null,
      },
      routeState: route.routeState,
    }),
  }
}

const inspectRealModelContinue = (resources: ProfileResources, input: SendTaskCommandInput, action: ContinueAction): RealModelTurnBinding | null => {
  resources.assertScope(input)
  const task = resources.findTask(input.command.task_id)
  if (!task?.agent) return null
  if (task.phase !== 'paused' && task.phase !== 'ready') return null
  const { conversation, root, latest, conversationId } = realModelConversation(resources, task)
  if ((root?.agent?.mode ?? task.agent.mode) !== 'real') return null
  const project = realModelSendProject(resources, task)
  const route = realModelRouteBinding(resources, latest.agent?.model ?? task.agent.model)
  const waiting = (conversation?.turns ?? []).filter((turn) => turn.status === 'waiting' && turn.wakeup)
  const turns = waiting.map((turn) => ({ id: turn.id, source: turn.source.kind, target: turn.target, text: turn.text }))
  const request = realModelWakeConfirmation({
    project: { id: project.id, name: project.name },
    conversationId,
    taskId: task.taskId,
    operation: 'continue',
    model: route.model,
    baseURL: route.baseURL,
    summary: route.summary,
    ...(turns.length ? { turns } : {}),
    ...(task.agent.pendingInputs.length ? { pendingInputs: task.agent.pendingInputs.length } : {}),
  })
  return {
    request,
    binding: canonicalJson({
      action: 'continue',
      projectVersion: action.project_version,
      conversationId,
      taskId: task.taskId,
      taskVersion: task.version,
      taskRevision: task.revision,
      taskAttempt: task.attempt,
      taskPhase: task.phase,
      latestTaskId: latest.taskId,
      latestTaskVersion: latest.version,
      latestTaskAttempt: latest.attempt,
      latestPhase: latest.phase,
      pendingInputs: task.agent.pendingInputs,
      queue: waiting,
      routeState: route.routeState,
    }),
  }
}

const inspectRealModelResumeQueue = (resources: ProfileResources, input: SendTaskCommandInput, action: ResumeQueueAction): RealModelTurnBinding | null => {
  resources.assertScope(input)
  const task = resources.findTask(input.command.task_id)
  if (!task?.agent) return null
  const conversation = resources.conversations.find(task.taskId)
  if (!conversation) return null
  const root = resources.findTask(conversation.rootTaskId) ?? task
  const latest = resources.findTask(conversation.latestTaskId) ?? task
  if ((root.agent?.mode ?? latest.agent?.mode ?? task.agent.mode) !== 'real') return null
  if (!['completed', 'cancelled'].includes(latest.phase)) return null
  const waiting = conversation.turns.filter((turn) => turn.status === 'waiting' && turn.wakeup)
  if (!waiting.length) return null
  const project = realModelSendProject(resources, task)
  const route = realModelRouteBinding(resources, latest.agent?.model ?? task.agent.model)
  const turns = waiting.map((turn) => ({ id: turn.id, source: turn.source.kind, target: turn.target, text: turn.text }))
  const request = realModelWakeConfirmation({
    project: { id: project.id, name: project.name },
    conversationId: conversation.id,
    taskId: latest.taskId,
    operation: 'resume_queue',
    model: route.model,
    baseURL: route.baseURL,
    summary: route.summary,
    turns,
  })
  return {
    request,
    binding: canonicalJson({
      action: 'resume_queue',
      projectVersion: action.project_version,
      conversationId: conversation.id,
      conversationRevision: conversation.revision,
      taskId: task.taskId,
      latestTaskId: latest.taskId,
      latestTaskVersion: latest.version,
      latestTaskAttempt: latest.attempt,
      latestPhase: latest.phase,
      queue: waiting,
      routeState: route.routeState,
    }),
  }
}

const inspectRealModelSteer = (resources: ProfileResources, input: SendTaskCommandInput, action: SteerTurnAction): RealModelTurnBinding | null => {
  resources.assertScope(input)
  const task = resources.findTask(input.command.task_id)
  if (!task?.agent) return null
  const conversation = resources.conversations.find(task.taskId)
  if (!conversation) return null
  const turn = conversation.turns.find((row) => row.id === action.turn_id)
  if (!turn || turn.revision !== action.turn_revision || turn.status !== 'waiting' || turn.source.kind !== 'user' || turn.target !== 'next-turn') return null
  const root = resources.findTask(conversation.rootTaskId) ?? task
  const latest = resources.findTask(conversation.latestTaskId) ?? task
  if ((root.agent?.mode ?? latest.agent?.mode ?? task.agent.mode) !== 'real') return null
  if (latest.phase !== 'running' || conversation.held) return null
  const project = realModelSendProject(resources, task)
  const route = realModelRouteBinding(resources, latest.agent?.model ?? task.agent.model)
  const request = realModelWakeConfirmation({
    project: { id: project.id, name: project.name },
    conversationId: conversation.id,
    taskId: latest.taskId,
    operation: 'steer_turn',
    model: route.model,
    baseURL: route.baseURL,
    summary: route.summary,
    turn: { id: turn.id, revision: turn.revision, text: turn.text },
  })
  return {
    request,
    binding: canonicalJson({
      action: 'steer_turn',
      conversationId: conversation.id,
      conversationRevision: conversation.revision,
      taskId: task.taskId,
      latestTaskId: latest.taskId,
      latestTaskVersion: latest.version,
      latestTaskAttempt: latest.attempt,
      latestPhase: latest.phase,
      turn,
      routeState: route.routeState,
    }),
  }
}

const inspectRealModelCommand = (resources: ProfileResources, input: SendTaskCommandInput): RealModelTurnBinding | null => {
  const action = input.command.action
  if (action.kind === 'manage_goal') return inspectRealModelGoal(resources, input, action)
  if (action.kind === 'submit_turn' || action.kind === 'edit_turn') return inspectRealModelTurn(resources, input)
  if (action.kind === 'continue_child') return inspectRealModelChild(resources, input, action)
  if (action.kind === 'submit_form') return inspectRealModelAnswer(resources, input, action)
  if (action.kind === 'retry_child') return inspectRealModelChildRetry(resources, input, action)
  if (action.kind === 'continue') return inspectRealModelContinue(resources, input, action)
  if (action.kind === 'resume_queue') return inspectRealModelResumeQueue(resources, input, action)
  if (action.kind === 'steer_turn') return inspectRealModelSteer(resources, input, action)
  return null
}

export const sendTaskCommandGuarded = async (controller: Pick<ProfileController, 'use'>, trusted: TrustedConfirmation, input: TaskInput<'sendTaskCommand'>): Promise<TaskReceipt> => {
  const planned = await controller.use((resources) => {
    resources.assertScope(input)
    if (!resources.taskControl) throw new Error('Local task scope expired')
    return inspectRealModelCommand(resources, input)
  })
  if (planned) {
    if (!(await trusted.confirm(planned.request))) throw denied()
    return controller.use((resources) => {
      resources.assertScope(input)
      if (!resources.taskControl) throw new Error('Local task scope expired')
      const current = inspectRealModelCommand(resources, input)
      if (!current || current.binding !== planned.binding) throw new LocalOperationError('会话或模型端点已变化，请刷新后重新确认。')
      return resources.taskControl.submit(input.command, true)
    })
  }
  return controller.use((resources) => {
    resources.assertScope(input)
    if (!resources.taskControl) throw new Error('Local task scope expired')
    if (inspectRealModelCommand(resources, input)) throw new LocalOperationError('会话或模型端点已变化，请刷新后重新确认。')
    return resources.taskControl.submit(input.command, true)
  })
}

export const createLocalTaskGuarded = async (controller: Pick<ProfileController, 'use'>, trusted: TrustedConfirmation, input: TaskInput<'createLocalTask'>): Promise<CreatedTask> => {
  const taskControl = (resources: ProfileResources) => {
    resources.assertScope(input)
    if (!resources.taskControl) throw new Error('Local task scope expired')
    return resources.taskControl
  }
  if (input.agent.mode !== 'real') return controller.use((resources) => taskControl(resources).create(input.projectId, input.agent, input.forkId, input.worktree, input.sessionId))
  const planned = await controller.use((resources) => {
    taskControl(resources)
    const project = resources.projectSnapshot(input.projectId)
    if (!project) throw new Error('Local project required')
    if (!project.permissions.modelSend) throw new Error('Model send is not authorized')
    const chatContext = input.agent.chatInputId ? realModelChatContext(resources, input.projectId, input.agent.chatInputId, input.sessionId ?? input.forkId ?? 'new', input.agent.prompt) : null
    const selection = resources.models.planSelection(input.agent.model)
    const providers = resources.models.view().providers
    const contextSummary = chatContext?.contextSummary
    const branchId = input.forkId ?? input.sessionId
    const forkEntry = branchId ? resources.conversations.catalog().entries.find((entry): boolean => entry.id === branchId && entry.projectId === input.projectId && !!entry.source) : undefined
    const forkSource = forkEntry?.source
    const fork = forkSource
      ? (() => {
          if (!forkSource.seed) throw new LocalOperationError('分支缺少已确认的持久种子，请重新创建分支。')
          const seed = parseDto(ForkSeedSchema, JSON.parse(resources.readArtifact(input.projectId, forkSource.seed)) as unknown)
          const source = seed.task
          if (!source.agent || source.taskId !== forkSource.taskId || source.version !== forkSource.version || source.attempt !== forkSource.attempt || seed.boundary !== forkSource.boundary)
            throw new LocalOperationError('分支来源身份无法核验。')
          const messages = committedPiTranscript(restorePiTranscript(source.agent, source.messages, (ref) => resources.readArtifact(input.projectId, ref))).filter(
            (message) => message.role !== 'system',
          )
          const sourceTitle = forkSource
            ? resources.conversations.catalog().entries.find((entry): boolean => entry.id === forkSource.conversationId && entry.projectId === input.projectId)?.title
            : undefined
          return {
            sourceConversationId: forkSource.conversationId,
            ...(sourceTitle ? { sourceTitle } : {}),
            sourceTaskId: forkSource.taskId,
            sourceVersion: forkSource.version,
            sourceAttempt: forkSource.attempt,
            ...(forkSource.boundary !== undefined ? { boundary: forkSource.boundary } : {}),
            ...(forkSource.mode ? { mode: forkSource.mode } : {}),
            messages: messages.length,
            bytes: Buffer.byteLength(JSON.stringify(messages)),
          }
        })()
      : undefined
    return {
      resources,
      selection: selection.selection,
      routeState: modelRouteState(providers, selection.route),
      chatContext,
      confirmation: {
        project: { id: project.id, name: project.name },
        model: `${selection.route.provider}/${selection.route.id}`,
        baseURL: selection.route.baseURL,
        summary: modelSummary(providers, selection.route),
        prompt: input.agent.prompt,
        ...(contextSummary?.length ? { contextSummary } : {}),
        ...(fork ? { fork } : {}),
      },
    }
  })
  await confirmRealModelTask(trusted, planned.confirmation)
  const resources = planned.resources
  taskControl(resources)
  const project = resources.projectSnapshot(input.projectId)
  if (!project?.permissions.modelSend) throw new LocalOperationError('Model send permission changed during confirmation')
  // Load any unsettled catalog only after confirmation, off the Profile mutation queue, and bind the resulting route.
  const { model } = await resources.models.prepare(planned.selection)
  resources.assertScope(input)
  if (canonicalJson(modelRouteState(resources.models.view().providers, model)) !== canonicalJson(planned.routeState)) throw new LocalOperationError('Model endpoint changed during confirmation')
  return controller.use((current) => {
    const control = taskControl(current)
    const currentProject = current.projectSnapshot(input.projectId)
    if (!currentProject?.permissions.modelSend) throw new LocalOperationError('Model send permission changed during confirmation')
    const currentChatContext = input.agent.chatInputId ? realModelChatContext(current, input.projectId, input.agent.chatInputId, input.sessionId ?? input.forkId ?? 'new', input.agent.prompt) : null
    if (canonicalJson(currentChatContext) !== canonicalJson(planned.chatContext)) throw new LocalOperationError('结构化输入上下文已变化，请刷新后重新确认。')
    const create = (): Promise<CreatedTask> =>
      control.create(input.projectId, { ...input.agent, model: planned.selection }, input.forkId, input.worktree, input.sessionId, {
        selection: planned.selection,
        route: model,
        binding: planned.routeState,
        chatDocument: planned.chatContext?.document ?? null,
      })
    return current.modelTransaction ? current.modelTransaction(create) : create()
  })
}

export const openWebLinkGuarded = async (resolveDestination: () => Promise<string>, trusted: TrustedConfirmation, openExternal: (url: string) => Promise<void>): Promise<void> => {
  const destination = await resolveDestination()
  if (!(await trusted.confirm(externalLinkConfirmation(destination)))) throw denied()
  // Recheck task authority after the prompt so revocation cannot dispatch a stale link.
  const current = await resolveDestination()
  if (current !== destination) throw new LocalOperationError('External link authorization changed during confirmation')
  await openExternal(current)
}

export interface SourceFileTarget {
  path: string
  version: string
}

export const openSourceFileGuarded = async (resolveTarget: () => Promise<SourceFileTarget>, trusted: TrustedConfirmation, openPath: (path: string) => Promise<string>): Promise<{ opened: true }> => {
  const target = await resolveTarget()
  if (!(await trusted.confirm(openSourceFileConfirmation(target.path, target.version)))) throw denied()
  // Authorization or file content may have changed while the trusted prompt was open; require the same path and version.
  const current = await resolveTarget()
  if (current.path !== target.path || current.version !== target.version) throw new LocalOperationError('Source file authorization or identity changed during confirmation')
  const error = await openPath(current.path)
  if (error) throw new LocalOperationError('系统应用未能打开源文件。')
  return { opened: true }
}

type ScheduleInspection = { real: false } | { real: true; binding: string; request: TrustedConfirmationRequest }

const scheduleTarget = (resources: ProfileResources, input: { scopeId: string; generation: string; projectId: string; sessionId: string }) => {
  resources.assertScope(input)
  const project = resources.projectSnapshot(input.projectId)
  if (!project) throw new Error('项目不可用。')
  const identity = resources.conversations.identities().find((row): boolean => row.id === input.sessionId && row.projectId === input.projectId)
  if (!identity) throw new Error('会话不可用。')
  assertScheduleTarget(resources, { projectId: input.projectId, sessionId: input.sessionId })
  const root = resources.findTask(identity.rootTaskId)
  const latest = resources.findTask(identity.latestTaskId)
  const sessionId = latest?.agent?.sessionId ?? root?.agent?.sessionId
  return {
    project,
    identity,
    root,
    latest,
    real: (root?.agent?.mode ?? latest?.agent?.mode) === 'real',
    ...(sessionId ? { sessionId } : {}),
  }
}

const scheduleRouteState = (resources: ProfileResources, target: { root: TaskState | undefined; latest: TaskState | undefined }) => {
  const planned = resources.models.planSelection(target.latest?.agent?.model ?? target.root?.agent?.model)
  return modelRouteState(resources.models.view().providers, planned.route)
}

export const createScheduleGuarded = async (controller: Pick<ProfileController, 'use'>, trusted: TrustedConfirmation, input: Static<typeof ScheduleCreateInput>): Promise<ScheduleRecord> => {
  const inspect = (resources: ProfileResources): ScheduleInspection => {
    const target = scheduleTarget(resources, input)
    if (!resources.schedules) throw new Error('Schedule Host unavailable')
    if (!target.real) return { real: false }
    if (!target.project.permissions.modelSend) throw new LocalOperationError('Model send is not authorized')
    const routeState = scheduleRouteState(resources, target)
    return {
      real: true,
      binding: canonicalJson({
        kind: 'schedule-automation',
        operation: 'create',
        scopeId: input.scopeId,
        generation: input.generation,
        projectId: input.projectId,
        sessionId: input.sessionId,
        latestTaskId: target.identity.latestTaskId,
        request: input.request,
        routeState,
      }),
      request: scheduleCreateConfirmation({
        project: { id: target.project.id, name: target.project.name },
        conversationId: input.sessionId,
        ...(target.sessionId ? { sessionId: target.sessionId } : {}),
        schedule: input.request,
        route: routeState,
      }),
    }
  }
  const planned = await controller.use((resources) => inspect(resources))
  if (planned.real && !(await trusted.confirm(planned.request))) throw denied()
  return controller.use((resources) => {
    const schedules = resources.schedules
    if (!schedules) throw new Error('Schedule Host unavailable')
    const current = inspect(resources)
    if (planned.real && (!current.real || current.binding !== planned.binding)) throw new LocalOperationError('会话或模型端点已变化，请刷新后重新确认。')
    return schedules.create({ projectId: input.projectId, sessionId: input.sessionId }, input.request)
  })
}

export const updateScheduleGuarded = async (controller: Pick<ProfileController, 'use'>, trusted: TrustedConfirmation, input: Static<typeof ScheduleUpdateInput>): Promise<ScheduleRecord> => {
  const inspect = (resources: ProfileResources): ScheduleInspection => {
    const target = scheduleTarget(resources, input)
    const schedules = resources.schedules
    if (!schedules) throw new Error('Schedule Host unavailable')
    if (!target.real) return { real: false }
    const current = schedules.list({ projectId: input.projectId, sessionId: input.sessionId }).tasks.find((row): boolean => row.record.id === input.request.id)?.record
    if (!current || (input.request.prompt === undefined && input.request.change === undefined)) return { real: false }
    if (!target.project.permissions.modelSend) throw new LocalOperationError('Model send is not authorized')
    const routeState = scheduleRouteState(resources, target)
    return {
      real: true,
      binding: canonicalJson({
        kind: 'schedule-automation',
        operation: 'update',
        scopeId: input.scopeId,
        generation: input.generation,
        projectId: input.projectId,
        sessionId: input.sessionId,
        latestTaskId: target.identity.latestTaskId,
        current,
        request: input.request,
        routeState,
      }),
      request: scheduleUpdateConfirmation({
        project: { id: target.project.id, name: target.project.name },
        conversationId: input.sessionId,
        ...(target.sessionId ? { sessionId: target.sessionId } : {}),
        current,
        request: input.request,
        route: routeState,
      }),
    }
  }
  const planned = await controller.use((resources) => inspect(resources))
  if (planned.real && !(await trusted.confirm(planned.request))) throw denied()
  return controller.use((resources) => {
    const schedules = resources.schedules
    if (!schedules) throw new Error('Schedule Host unavailable')
    const current = inspect(resources)
    if (planned.real && (!current.real || current.binding !== planned.binding)) throw new LocalOperationError('会话或模型端点已变化，请刷新后重新确认。')
    return schedules.update({ projectId: input.projectId, sessionId: input.sessionId }, input.request)
  })
}
