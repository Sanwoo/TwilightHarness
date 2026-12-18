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
import type { ApprovalPolicyFact, CreatedTask, ExecutionSettingsState, SetApprovalPolicy, TaskInput, TaskReceipt, TaskState } from '@workspace/shared/tasks'
import type { LocalInput, LocalProject, LocalSnapshot } from '@workspace/shared/shell'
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
  realModelTaskConfirmation,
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
} from './authorization-policy.ts'
import { LocalOperationError } from '../storage/local-error.ts'
import { guardedProfileOperation, requireConfirmation } from './guarded-operation.ts'
import { resolveDirectoryGrant } from '../storage/local-files.ts'
import { normalizeMcpServers } from '../capabilities/mcp/mcp-settings.ts'
import { normalizeWebSearchConfig, webSearchCredentialBinding } from '../capabilities/web/web-settings.ts'
import { ForkSeedSchema } from '../sessions/history-pin.ts'
import { committedPiTranscript, restorePiTranscript } from '../execution/agent/pi-recovery.ts'
import type { ProfileController } from './profile-controller.ts'
import type { ProfileResources } from './profile-resources.ts'

/**
 * Renderer-controlled IPC handlers for privilege-sensitive operations.
 * They may lower authority silently, but every expansion is re-checked against current main state
 * and requires the main-owned trusted confirmation surface.
 */

export const saveExecutionSettingsGuarded = async (
  controller: Pick<ProfileController, 'use'>,
  trusted: TrustedConfirmation,
  input: LocalInput<'saveExecutionSettings'>,
): Promise<ExecutionSettingsState> =>
  guardedProfileOperation({
    controller,
    trusted,
    inspect: (resources) => {
      resources.assertScope(input)
      const state = resources.executionSettings()
      return {
        ...(requiresExecutionSettingsConfirmation(state.settings, input.settings) ? { request: executionSettingsConfirmation(state.settings, input.settings) } : {}),
        binding: canonicalJson({ revision: state.revision, settings: state.settings }),
      }
    },
    commit: (resources) => resources.saveExecutionSettings(input),
    driftMessage: '执行设置已变化，请刷新后重新确认。',
  })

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

export const setLocalPermissionsGuarded = async (controller: Pick<ProfileController, 'use'>, trusted: TrustedConfirmation, input: LocalInput<'setLocalPermissions'>): Promise<LocalSnapshot> =>
  guardedProfileOperation({
    controller,
    trusted,
    inspect: (resources) => {
      resources.assertScope(input)
      const project = resources.projectSnapshot(input.projectId)
      if (!project) throw new Error('Unknown local project')
      const baseline = projectPermissionBaseline(resources, input.projectId)!
      return {
        ...(requiresLocalPermissionsConfirmation(project.permissions, input.permissions)
          ? { request: localPermissionsConfirmation({ id: project.id, name: project.name }, project.permissions, input.permissions, fileAccessReenableContext(project)) }
          : {}),
        binding: baseline,
      }
    },
    commit: (resources) => resources.permissions(input),
    driftMessage: '项目授权已变化，请刷新后重新确认。',
  })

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
  await requireConfirmation(trusted, directoryGrantConfirmation(planned.project, planned.permissions, target.root, planned.existing))
  return controller.use((resources) => {
    resources.assertScope(input)
    if (projectPermissionBaseline(resources, input.projectId) !== planned.baseline) throw new LocalOperationError('项目授权已变化，请刷新后重新确认。')
    return resources.chooseDirectory(input, async () => target.root, target)
  })
}

export const setApprovalPolicyGuarded = async (controller: Pick<ProfileController, 'use'>, trusted: TrustedConfirmation, input: SetApprovalPolicy): Promise<ApprovalPolicyFact> =>
  guardedProfileOperation({
    controller,
    trusted,
    inspect: (resources) => {
      resources.assertScope(input)
      if (!resources.conversations.identities().some((row): boolean => row.id === input.conversationId && row.projectId === input.projectId)) throw new Error('Approval Session mismatch')
      const project = resources.projectSnapshot(input.projectId)
      if (!project) throw new Error('Approval Session mismatch')
      const fact = operationApprovals(resources).policyForConversation(input.conversationId, input.sessionId)
      if (!fact) throw new Error('Approval policy unavailable')
      if (fact.id !== input.expectedPolicyId) throw new Error('Approval policy changed; refresh before switching')
      return {
        ...(requiresApprovalPolicyConfirmation(fact.policy, input.policy)
          ? {
              request: approvalPolicyConfirmation(input.policy, {
                projectId: input.projectId,
                projectName: project.name,
                conversationId: input.conversationId,
                sessionId: input.sessionId,
                previousPolicy: fact.policy,
              }),
            }
          : {}),
        binding: canonicalJson({ fact, projectName: project.name }),
      }
    },
    commit: (resources) => operationApprovals(resources).setPolicy(input),
    driftMessage: '会话审批策略已变化，请刷新后重新确认。',
  })

type NativeConsentRequest = { selectionId: string; decision: 'always' | 'deny' }
type NativeOsPermissionRequest = { permission: 'accessibility' | 'screenRecording'; action: 'request' | 'settings' }

export const requestNativeConsentGuarded = async (native: Pick<NativeService, 'consent' | 'describe'>, trusted: TrustedConfirmation, input: NativeConsentRequest): Promise<NativeStatus> => {
  if (input.decision === 'deny') return native.consent(input.selectionId, 'deny')
  const selection = native.describe(input.selectionId)
  if (!selection) throw new LocalOperationError('原生应用选择已过期或未知，请重新核对应用。')
  await requireConfirmation(trusted, nativeConsentConfirmation(selection))
  return native.consent(input.selectionId, 'always')
}

export const requestNativeOsPermissionGuarded = async (native: Pick<NativeService, 'permission'>, trusted: TrustedConfirmation, input: NativeOsPermissionRequest): Promise<NativeStatus> => {
  await requireConfirmation(trusted, nativeOsPermissionConfirmation(input.permission, input.action))
  return native.permission(input.permission, input.action)
}

export const actForgeGuarded = async (forge: Pick<Forge, 'act'>, trusted: TrustedConfirmation, input: ForgeAction, referenceUrl?: string): Promise<ForgeView> => {
  await requireConfirmation(trusted, forgeActionConfirmation(input, referenceUrl))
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
  if (requiresPluginActionConfirmation(request.action)) await requireConfirmation(trusted, pluginActionConfirmation(request, record, inspection), { signal: authority.signal })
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
  const normalizedInput = { ...input, servers: normalizeMcpServers(input.servers) }
  const changedSecrets = Object.keys(normalizedInput.secrets)
  return guardedProfileOperation({
    controller,
    trusted,
    inspect: async (resources) => {
      const previous = await effective(resources, input, normalizedInput)
      return {
        ...(requiresMcpSettingsConfirmation(previous.servers, normalizedInput.servers, normalizedInput.secrets)
          ? { request: mcpSettingsConfirmation(normalizedInput.servers, changedSecrets, previous.resolved) }
          : {}),
        binding: canonicalJson({ revision: previous.revision, servers: previous.servers, resolved: previous.resolved }),
      }
    },
    commit: async (resources) => {
      await effective(resources, normalizedInput, normalizedInput)
      if (canonicalJson(normalizeMcpServers(normalizedInput.servers)) !== canonicalJson(normalizedInput.servers)) throw new LocalOperationError('MCP 工作目录真实路径已变化，请刷新后重新确认。')
      const mcp = resources.mcp
      if (!mcp) throw new Error('MCP Profile 已改变，请刷新设置。')
      return mcp.save(normalizedInput)
    },
    driftMessage: 'MCP 设置或密钥已变化，请刷新后重新确认。',
  })
}

const webSettingsBaseline = (view: WebSettings): string => canonicalJson({ revision: view.revision, config: view.config, hasKey: view.hasKey, persistence: view.persistence })

export const saveWebSettingsGuarded = async (controller: Pick<ProfileController, 'use'>, trusted: TrustedConfirmation, input: WebInput<'saveWebSettings'>): Promise<WebSettings> => {
  if (input.key && input.clearKey) throw new LocalOperationError('不能同时保存和撤销凭据。')
  const normalizedInput = { ...input, config: normalizeWebSearchConfig(input.config) }
  const keyActionFor = (previous: WebSettings['config']): 'replace' | 'clear' | 'clear-on-binding-change' | 'keep' =>
    input.key ? 'replace' : input.clearKey ? 'clear' : webSearchCredentialBinding(previous) !== webSearchCredentialBinding(normalizedInput.config) ? 'clear-on-binding-change' : 'keep'
  return guardedProfileOperation({
    controller,
    trusted,
    inspect: (resources) => {
      resources.assertScope(input)
      const view = resources.webSettings.view()
      const keyAction = keyActionFor(view.config)
      return {
        ...(requiresWebSettingsConfirmation(view.config, normalizedInput.config, keyAction !== 'keep') ? { request: webSettingsConfirmation(view.config, normalizedInput.config, keyAction) } : {}),
        binding: webSettingsBaseline(view),
      }
    },
    commit: (resources) => {
      resources.assertScope(input)
      return resources.webSettings.save(normalizedInput)
    },
    driftMessage: '网页检索设置已变化，请刷新后重新确认。',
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
export const saveModelProviderGuarded = async (controller: Pick<ProfileController, 'use'>, trusted: TrustedConfirmation, input: ModelInput<'saveModelProvider'>): Promise<ModelSettings> =>
  guardedProfileOperation({
    controller,
    trusted,
    inspect: (resources) => {
      resources.assertScope(input)
      const providers = resources.models.view().providers
      const previous = providers.find((provider) => provider.id === input.provider.id)
      const state = providerSyncState(resources, input.provider.id, input.provider.models)
      const nextProviders = [...providers.filter((provider) => provider.id !== input.provider.id), input.provider]
      return {
        ...(requiresModelProviderConfirmation(previous, input.provider, !!input.key)
          ? { request: modelProviderConfirmation(previous, input.provider, !!input.key, state.references, nextProviders, providers, state.summaryReferences) }
          : {}),
        binding: canonicalJson(state),
      }
    },
    commit: (resources) => {
      const save = (): Promise<ModelSettings> => resources.models.save(input)
      return resources.modelTransaction ? resources.modelTransaction(save) : save()
    },
    driftMessage: '模型接口状态已变化，请刷新后重新确认。',
  })

export const removeModelProviderGuarded = async (controller: Pick<ProfileController, 'use'>, trusted: TrustedConfirmation, input: ModelInput<'removeModelProvider'>): Promise<ModelSettings> =>
  guardedProfileOperation({
    controller,
    trusted,
    inspect: (resources) => {
      resources.assertScope(input)
      const provider = resources.models.view().providers.find((row) => row.id === input.providerId)
      const state = providerSyncState(resources, input.providerId)
      return {
        ...(provider ? { request: modelRemoveConfirmation(provider, state.references, state.summaryReferences) } : {}),
        binding: canonicalJson(state),
      }
    },
    commit: (resources) => {
      const remove = (): Promise<ModelSettings> => resources.models.remove(input.providerId)
      return resources.modelTransaction ? resources.modelTransaction(remove) : remove()
    },
    driftMessage: '模型接口状态已变化，请刷新后重新确认。',
  })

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
    await requireConfirmation(
      trusted,
      modelSwitchConfirmation({
        project: { id: project.id, name: project.name },
        taskId: input.taskId,
        conversationId: resources.conversations.find(task.taskId)?.id ?? task.taskId,
        ...(previous ? { previous } : {}),
        next,
      }),
    )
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
  await requireConfirmation(trusted, realModelTaskConfirmation(input))
}

import { inspectRealModelCommand, realModelChatContext } from '../execution/control/real-model-command-guard.ts'
export const sendTaskCommandGuarded = async (controller: Pick<ProfileController, 'use'>, trusted: TrustedConfirmation, input: TaskInput<'sendTaskCommand'>): Promise<TaskReceipt> =>
  guardedProfileOperation({
    controller,
    trusted,
    inspect: (resources) => {
      resources.assertScope(input)
      if (!resources.taskControl) throw new Error('Local task scope expired')
      const planned = inspectRealModelCommand(resources, input)
      return {
        ...(planned ? { request: planned.request } : {}),
        binding: planned?.binding ?? null,
      }
    },
    commit: (resources) => {
      resources.assertScope(input)
      if (!resources.taskControl) throw new Error('Local task scope expired')
      return resources.taskControl.submit(input.command, true)
    },
    driftMessage: '会话或模型端点已变化，请刷新后重新确认。',
  })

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
  await requireConfirmation(trusted, externalLinkConfirmation(destination))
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
  await requireConfirmation(trusted, openSourceFileConfirmation(target.path, target.version))
  // Authorization or file content may have changed while the trusted prompt was open; require the same path and version.
  const current = await resolveTarget()
  if (current.path !== target.path || current.version !== target.version) throw new LocalOperationError('Source file authorization or identity changed during confirmation')
  const error = await openPath(current.path)
  if (error) throw new LocalOperationError('系统应用未能打开源文件。')
  return { opened: true }
}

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

export const createScheduleGuarded = async (controller: Pick<ProfileController, 'use'>, trusted: TrustedConfirmation, input: Static<typeof ScheduleCreateInput>): Promise<ScheduleRecord> =>
  guardedProfileOperation({
    controller,
    trusted,
    inspect: (resources) => {
      const target = scheduleTarget(resources, input)
      if (!resources.schedules) throw new Error('Schedule Host unavailable')
      const base = {
        kind: 'schedule-automation',
        operation: 'create',
        scopeId: input.scopeId,
        generation: input.generation,
        projectId: input.projectId,
        sessionId: input.sessionId,
        latestTaskId: target.identity.latestTaskId,
        request: input.request,
      }
      if (!target.real) return { binding: canonicalJson({ ...base, real: false }) }
      if (!target.project.permissions.modelSend) throw new LocalOperationError('Model send is not authorized')
      const routeState = scheduleRouteState(resources, target)
      return {
        request: scheduleCreateConfirmation({
          project: { id: target.project.id, name: target.project.name },
          conversationId: input.sessionId,
          ...(target.sessionId ? { sessionId: target.sessionId } : {}),
          schedule: input.request,
          route: routeState,
        }),
        binding: canonicalJson({ ...base, real: true, routeState }),
      }
    },
    commit: (resources) => {
      const schedules = resources.schedules
      if (!schedules) throw new Error('Schedule Host unavailable')
      return schedules.create({ projectId: input.projectId, sessionId: input.sessionId }, input.request)
    },
    driftMessage: '会话或模型端点已变化，请刷新后重新确认。',
  })

export const updateScheduleGuarded = async (controller: Pick<ProfileController, 'use'>, trusted: TrustedConfirmation, input: Static<typeof ScheduleUpdateInput>): Promise<ScheduleRecord> =>
  guardedProfileOperation({
    controller,
    trusted,
    inspect: (resources) => {
      const target = scheduleTarget(resources, input)
      const schedules = resources.schedules
      if (!schedules) throw new Error('Schedule Host unavailable')
      const base = {
        kind: 'schedule-automation',
        operation: 'update',
        scopeId: input.scopeId,
        generation: input.generation,
        projectId: input.projectId,
        sessionId: input.sessionId,
        latestTaskId: target.identity.latestTaskId,
        request: input.request,
      }
      if (!target.real) return { binding: canonicalJson({ ...base, real: false }) }
      const current = schedules.list({ projectId: input.projectId, sessionId: input.sessionId }).tasks.find((row): boolean => row.record.id === input.request.id)?.record
      if (!current || (input.request.prompt === undefined && input.request.change === undefined)) return { binding: canonicalJson({ ...base, real: false, current: current ?? null }) }
      if (!target.project.permissions.modelSend) throw new LocalOperationError('Model send is not authorized')
      const routeState = scheduleRouteState(resources, target)
      return {
        request: scheduleUpdateConfirmation({
          project: { id: target.project.id, name: target.project.name },
          conversationId: input.sessionId,
          ...(target.sessionId ? { sessionId: target.sessionId } : {}),
          current,
          request: input.request,
          route: routeState,
        }),
        binding: canonicalJson({ ...base, real: true, current, routeState }),
      }
    },
    commit: (resources) => {
      const schedules = resources.schedules
      if (!schedules) throw new Error('Schedule Host unavailable')
      return schedules.update({ projectId: input.projectId, sessionId: input.sessionId }, input.request)
    },
    driftMessage: '会话或模型端点已变化，请刷新后重新确认。',
  })
