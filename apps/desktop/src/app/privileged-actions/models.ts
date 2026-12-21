import type { ModelInput, ModelProvider, ModelProviderView, ModelRoute, ModelSettings } from '@workspace/shared/capabilities'
import { canonicalJson } from '@workspace/shared/common'
import type { TaskInput, TaskReceipt } from '@workspace/shared/tasks'
import { inspectRealModelCommand } from '../../execution/control/real-model-command-guard.ts'
import { isReadOnlyFakeSession } from '../../execution/control/legacy-fake.ts'
import { LocalOperationError } from '../../storage/local-error.ts'
import {
  modelProviderConfirmation,
  modelRemoveConfirmation,
  modelRouteState,
  modelSummary,
  modelSwitchConfirmation,
  realModelTaskConfirmation,
  requiresModelProviderConfirmation,
  requiresModelSwitchConfirmation,
  type SummaryRouteReference,
  type TrustedConfirmation,
} from '../../kernel/policy/index.ts'
import { guardedProfileOperation, requireConfirmation } from '../guarded-operation.ts'
import type { ProfileController } from '../profile-controller.ts'
import type { ConversationResources, ExecutionResources, ModelChatResources, PluginRuntime, ProfileScopeResources, TaskApi, WorkspaceResources } from '../profile-resources.ts'

export type TaskModelSelectionResources = Pick<ProfileScopeResources, 'assertScope' | 'projectSnapshot' | 'scope'> &
  Pick<TaskApi, 'findTask' | 'readTask' | 'readTaskVersion' | 'updateTask'> &
  Pick<ConversationResources, 'conversations'> &
  Pick<ModelChatResources, 'models' | 'modelTransaction' | 'runtimeKey'> &
  Pick<ExecutionResources, 'taskControl'> &
  Pick<WorkspaceResources, 'readArtifact' | 'writeArtifact' | 'readText' | 'readImageAttachment' | 'requestImageAttachment'> &
  Pick<PluginRuntime, 'registry'>

const modelReferenceCount = (resources: Pick<TaskApi, 'taskSummaries' | 'findTask'> & Pick<ModelChatResources, 'models'>, providerId: string): number => {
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
  resources: Pick<ModelChatResources, 'models'> & Pick<TaskApi, 'taskSummaries' | 'findTask'>,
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

/** Revalidate task selection authority after a trusted prompt before committing it. */
const selectConfirmedTaskModel = (resources: TaskModelSelectionResources, input: ModelInput<'selectTaskModel'>): NonNullable<ReturnType<TaskModelSelectionResources['findTask']>> => {
  resources.assertScope(input)
  const task = resources.findTask(input.taskId)
  if (!task?.agent) throw new LocalOperationError('Task unavailable')
  if (canonicalJson(task.agent.model ?? null) !== canonicalJson(input.expectedModel ?? null)) throw new LocalOperationError('模型选择已改变，请刷新。')
  if (!resources.projectSnapshot(task.projectId)) throw new LocalOperationError('Project unavailable')
  return task
}

export const selectTaskModelGuarded = async <Result>(
  controller: Pick<ProfileController, 'use'>,
  trusted: TrustedConfirmation,
  input: ModelInput<'selectTaskModel'>,
  perform: (resources: TaskModelSelectionResources, model: ModelRoute) => Promise<Result>,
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
  selectConfirmedTaskModel(resources, input)
  const { model: currentModel } = await resources.models.prepare(planned.selection)
  resources.assertScope(input)
  if (canonicalJson(modelRouteState(resources.models.view().providers, currentModel)) !== canonicalJson(next)) throw new LocalOperationError('Model endpoint changed during confirmation')
  return perform(resources, currentModel)
}

export const confirmRealModelTask = async (trusted: TrustedConfirmation, input: Parameters<typeof realModelTaskConfirmation>[0]): Promise<void> => {
  await requireConfirmation(trusted, realModelTaskConfirmation(input))
}

export const sendTaskCommandGuarded = async (
  controller: Pick<ProfileController, 'use'>,
  trusted: TrustedConfirmation,
  input: TaskInput<'sendTaskCommand'>,
  options: { allowFakeModel?: boolean } = {},
): Promise<TaskReceipt> =>
  guardedProfileOperation({
    controller,
    trusted,
    inspect: (resources) => {
      resources.assertScope(input)
      if (!resources.taskControl) throw new Error('Local task scope expired')
      const conversation = resources.conversations.find(input.command.task_id)
      if (
        options.allowFakeModel !== true &&
        (resources.findTask(input.command.task_id)?.agent?.mode === 'fake' ||
          (conversation && isReadOnlyFakeSession(resources, { rootTaskId: conversation.rootTaskId, latestTaskId: conversation.latestTaskId }, options.allowFakeModel)))
      )
        throw new LocalOperationError('演示会话仅用于开发与测试，不能继续执行。')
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
