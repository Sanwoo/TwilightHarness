import type { ModelInput, ModelOutput, ModelRoute } from '@workspace/shared'
import { canonicalJson } from '@workspace/shared/common'
import { modelCatalogChangedChannel, modelMethods } from '@workspace/shared/capabilities'
import { ipcMain, type BrowserWindow } from 'electron'
import { modelRouteState, type TrustedConfirmation } from '../../app/authorization-policy.ts'
import { isTrustedDocument } from '../../app/policy.ts'
import type { ProfileController } from '../../app/profile-controller.ts'
import type { ProfileResources } from '../../app/profile-resources.ts'
import { removeModelProviderGuarded, saveModelProviderGuarded, selectTaskModelGuarded } from '../../app/privileged-actions.ts'
import { transcriptHasImages } from '../agent/context-compaction.ts'
import { compactTaskContext } from '../agent/context-maintenance.ts'
import { projectPiActor } from '../agent/pi-actor.ts'
import { createIpcRegistration } from '../../app/ipc/ipc-registration.ts'
import { LocalOperationError, localErrorMessage } from '../../storage/local-error.ts'
import { captureTaskContext, commitTaskModelSelection, restoreTaskContext } from './model-switch-commit.ts'

/** Model secrets are accepted only by main; responses contain redacted provider descriptors. */
export const registerModelIpc = (controller: ProfileController, window: BrowserWindow, url: string, trusted: TrustedConfirmation): (() => void) => {
  const registration = createIpcRegistration(ipcMain, window, url)
  const unsubscribe = controller.onModelCatalogChange((change): void => {
    if (!window.isDestroyed() && isTrustedDocument(window.webContents.mainFrame.url, url)) window.webContents.send(modelCatalogChangedChannel, change)
  })
  const checked = async <Result>(operation: () => Promise<Result>): Promise<Result> => {
    try {
      return await operation()
    } catch (error: unknown) {
      throw new Error(localErrorMessage(error, '模型操作未完成，请检查配置、权限或磁盘后重试。'), { cause: error })
    }
  }
  const bind = <M extends keyof typeof modelMethods>(method: M, action: (resources: ProfileResources, input: ModelInput<M>) => ModelOutput<M> | Promise<ModelOutput<M>>, listing = false): void => {
    registration.method(modelMethods[method], (input) =>
      checked(async () => {
        const operation = await controller.use(async (resources) => {
          resources.assertScope(input)
          // Listing requests must not hold the mutation queue while a route is edited or removed.
          return { result: listing ? action(resources, input) : await action(resources, input) }
        })
        return await operation.result
      }),
    )
  }
  registration.method(modelMethods.saveModelProvider, (input) => checked(() => saveModelProviderGuarded(controller, trusted, input)))
  registration.method(modelMethods.removeModelProvider, (input) => checked(() => removeModelProviderGuarded(controller, trusted, input)))
  bind('setDefaultModel', (resources, input) => {
    const select = (): Promise<ModelOutput<'setDefaultModel'>> => resources.models.select(input.selection)
    return resources.modelTransaction ? resources.modelTransaction(select) : select()
  })
  bind('discoverModels', (resources, input) => resources.models.discover(input), true)
  bind('getModelCatalog', async (resources, input) => ({ ...resources.scope, ...(await resources.models.catalog(input.providerId, input.refresh)) }), true)
  const selectTaskModel = async (resources: ProfileResources, input: ModelInput<'selectTaskModel'>, model: ModelRoute) => {
    if (!resources.taskControl) throw new LocalOperationError('会话维护不可用。')
    const confirmedRoute = { provider: model.provider, id: model.id, baseURL: model.baseURL, api: model.api }
    const confirmedState = modelRouteState(resources.models.view().providers, model)
    const assertRoute = (host: ProfileResources): void => {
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
  registration.method(modelMethods.selectTaskModel, (input) => checked(() => selectTaskModelGuarded(controller, trusted, input, (resources, model) => selectTaskModel(resources, input, model))))
  return (): void => {
    unsubscribe()
    registration.dispose()
  }
}
