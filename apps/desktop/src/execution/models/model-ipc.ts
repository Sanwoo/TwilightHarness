import { type ModelInput, type ModelOutput, type ModelRoute, modelCatalogChangedChannel, modelMethods } from '@workspace/shared/capabilities'
import { canonicalJson } from '@workspace/shared/common'
import { ipcMain, type BrowserWindow } from 'electron'
import { modelRouteState, type TrustedConfirmation } from '../../kernel/policy/index.ts'
import { isTrustedDocument } from '../../platform/electron/window-policy.ts'
import type { ProfileController } from '../../kernel/contracts/controller.ts'
import { removeModelProviderGuarded, saveModelProviderGuarded, selectTaskModelGuarded, type TaskModelSelectionResources } from '../../app/privileged-actions/index.ts'
import { transcriptHasImages } from '../agent/context-compaction.ts'
import { compactTaskContext } from '../agent/context-maintenance.ts'
import { projectPiActor } from '../agent/pi-actor.ts'
import { createIpcRegistration } from '../../platform/ipc/ipc-registration.ts'
import { LocalOperationError } from '../../kernel/errors/domain-error.ts'
import { captureTaskContext, commitTaskModelSelection, restoreTaskContext } from './model-switch-commit.ts'

const safeModelMessages = new Set([
  '模型目录已关闭。',
  '模型 ID 不能重复。',
  '所选模型未声明推理能力。',
  '所选模型不支持该推理档位。',
  '模型接口状态已变化，请刷新后重新确认。',
  '模型选择已改变，请刷新。',
  '模型推理能力配置无效。',
  '会话维护不可用。',
  '会话需要空闲且没有待执行输入，才能进行上下文维护。',
  '上下文维护的会话权限已改变。',
  'MODEL_IMAGE_UNSUPPORTED: 当前上下文包含图片，请选择支持图片的模型。',
  '模型切换失败，且任务上下文回滚失败；请刷新后手动核对任务上下文。',
  '任务模型在上下文回滚前已变化，请刷新后核对。',
  '默认模型选择提交失败，任务模型已回滚；请刷新后重试。',
  '默认模型选择提交失败，且任务模型回滚失败；请刷新后手动核对任务模型。',
  '任务模型在回滚前已变化，请刷新后核对。',
])

const errorField = (error: unknown, key: string): unknown => (typeof error === 'object' && error !== null && key in error ? (error as Record<string, unknown>)[key] : undefined)

const publicModelErrorMessage = (error: unknown): string | undefined => {
  const message = errorField(error, 'message')
  if (typeof message !== 'string') return undefined
  const category = errorField(error, 'domainCategory')
  if (category === 'operation-cancelled' || category === 'model-unavailable' || category === 'storage-recovery') return message
  if (category !== 'local-operation') return undefined
  if (errorField(error, 'modelPublic') === true || safeModelMessages.has(message)) return message
  return undefined
}

/** Model secrets are accepted only by main; responses contain redacted provider descriptors. */
export const registerModelIpc = (controller: ProfileController, window: BrowserWindow, url: string, trusted: TrustedConfirmation): (() => void) => {
  const fallback = '模型操作未完成，请刷新设置后重试。'
  const registration = createIpcRegistration(ipcMain, window, url, {
    fallback,
    message: publicModelErrorMessage,
    preserveCause: true,
  })
  const unsubscribe = controller.onModelCatalogChange((change): void => {
    if (!window.isDestroyed() && isTrustedDocument(window.webContents.mainFrame.url, url)) window.webContents.send(modelCatalogChangedChannel, change)
  })
  const bind = <M extends keyof typeof modelMethods>(
    method: M,
    action: (resources: TaskModelSelectionResources, input: ModelInput<M>) => ModelOutput<M> | Promise<ModelOutput<M>>,
    listing = false,
  ): void => {
    registration.method(modelMethods[method], async (input) => {
      const operation = await controller.use(async (resources) => {
        resources.assertScope(input)
        // Listing requests must not hold the mutation queue while a route is edited or removed.
        return { result: listing ? action(resources, input) : await action(resources, input) }
      })
      return await operation.result
    })
  }
  registration.method(modelMethods.saveModelProvider, (input) => saveModelProviderGuarded(controller, trusted, input))
  registration.method(modelMethods.removeModelProvider, (input) => removeModelProviderGuarded(controller, trusted, input))
  bind('setDefaultModel', (resources, input) => {
    const select = (): Promise<ModelOutput<'setDefaultModel'>> => resources.models.select(input.selection)
    return resources.modelTransaction ? resources.modelTransaction(select) : select()
  })
  bind('discoverModels', (resources, input) => resources.models.discover(input), true)
  bind('getModelCatalog', async (resources, input) => ({ ...resources.scope, ...(await resources.models.catalog(input.providerId, input.refresh)) }), true)
  registration.method(modelMethods.selectTaskModel, (input) => selectTaskModelGuarded(controller, trusted, input, (resources, model) => selectTaskModel(resources, input, model)))
  return (): void => {
    unsubscribe()
    registration.dispose()
  }
}

const selectTaskModel = async (resources: TaskModelSelectionResources, input: ModelInput<'selectTaskModel'>, model: ModelRoute) => {
  if (!resources.taskControl) throw new LocalOperationError('会话维护不可用。')
  const confirmedRoute = { provider: model.provider, id: model.id, baseURL: model.baseURL, api: model.api }
  const confirmedState = modelRouteState(resources.models.view().providers, model)
  const assertRoute = (host: TaskModelSelectionResources): void => {
    const current = host.models.resolve(input.selection).model
    if (canonicalJson(modelRouteState(host.models.view().providers, current)) !== canonicalJson(confirmedState)) throw new LocalOperationError('Model endpoint changed during confirmation')
  }
  return resources.taskControl.maintain(input.taskId, async (task, signal, admit) => {
    if (canonicalJson(task.agent?.model ?? null) !== canonicalJson(input.expectedModel ?? null)) throw new LocalOperationError('模型选择已改变，请刷新。')
    if (!model.input.includes('image') && transcriptHasImages(resources, projectPiActor(task, { kind: 'main' })))
      throw new LocalOperationError('MODEL_IMAGE_UNSUPPORTED: 当前上下文包含图片，请选择支持图片的模型。')
    assertRoute(resources)
    resources.assertScope(input)
    const contextSnapshot = captureTaskContext(task)
    try {
      await compactTaskContext(resources, task, signal, admit, input.selection, model, () => resources.assertScope(input), confirmedState)
      resources.assertScope(input)
      await admit()
      assertRoute(resources)
      const assertCommit = (): void => {
        signal.throwIfAborted()
        resources.assertScope(input)
        assertRoute(resources)
      }
      return await commitTaskModelSelection(resources, input, confirmedRoute, {
        commit: assertCommit,
        rollback: () => resources.assertScope(input),
      })
    } catch (error: unknown) {
      try {
        await restoreTaskContext(resources, input, contextSnapshot, () => resources.assertScope(input))
      } catch (rollbackError: unknown) {
        throw new LocalOperationError('模型切换失败，且任务上下文回滚失败；请刷新后手动核对任务上下文。', { cause: rollbackError })
      }
      throw error
    }
  })
}
