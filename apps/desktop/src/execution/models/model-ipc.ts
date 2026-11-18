import { canonicalJson } from '@workspace/shared/common'
import { modelCatalogChangedChannel, modelMethods } from '@workspace/shared/capabilities'
import { ipcMain, type BrowserWindow } from 'electron'
import { isTrustedDocument } from '../../app/policy.ts'
import type { ProfileController } from '../../app/profile-controller.ts'
import type { ProfileResources } from '../../app/profile-resources.ts'
import { modelTranscript } from '../agent/context-compaction.ts'
import { compactTaskContext } from '../agent/context-maintenance.ts'
import { projectPiActor } from '../agent/pi-actor.ts'
import { createIpcRegistration } from '../../app/ipc/ipc-registration.ts'
import { LocalOperationError, localErrorMessage } from '../../storage/local-error.ts'

/** Model secrets are accepted only by main; responses contain redacted provider descriptors. */
export const registerModelIpc = (controller: ProfileController, window: BrowserWindow, url: string): (() => void) => {
  const registration = createIpcRegistration(ipcMain, window, url)
  const unsubscribe = controller.onModelCatalogChange((change): void => {
    if (!window.isDestroyed() && isTrustedDocument(window.webContents.mainFrame.url, url)) window.webContents.send(modelCatalogChangedChannel, change)
  })
  const bind = <M extends keyof typeof modelMethods>(
    method: M,
    action: (resources: ProfileResources, input: import('@workspace/shared').ModelInput<M>) => import('@workspace/shared').ModelOutput<M> | Promise<import('@workspace/shared').ModelOutput<M>>,
    listing = false,
  ): void => {
    registration.method(modelMethods[method], async (input) => {
      try {
        const operation = await controller.use(async (resources) => {
          if (input.scopeId !== resources.scope.scopeId || input.generation !== resources.scope.generation) throw new Error('Model scope changed')
          // Listing requests must not hold the mutation queue while a route is edited or removed.
          return { result: listing ? action(resources, input) : await action(resources, input) }
        })
        return await operation.result
      } catch (error: unknown) {
        throw new Error(localErrorMessage(error, '模型操作未完成，请检查配置、权限或磁盘后重试。'), { cause: error })
      }
    })
  }
  bind('saveModelProvider', (resources, input) => resources.models.save(input))
  bind('removeModelProvider', (resources, input) => resources.models.remove(input.providerId))
  bind('setDefaultModel', (resources, input) => resources.models.select(input.selection))
  bind('discoverModels', (resources, input) => resources.models.discover(input), true)
  bind('getModelCatalog', async (resources, input) => ({ ...resources.scope, ...(await resources.models.catalog(input.providerId, input.refresh)) }), true)
  bind(
    'selectTaskModel',
    async (resources, input) => {
      if (!resources.taskControl) throw new LocalOperationError('会话维护不可用。')
      return resources.taskControl.maintain(input.taskId, async (task, signal, admit) => {
        if (canonicalJson(task.agent?.model ?? null) !== canonicalJson(input.expectedModel ?? null)) throw new LocalOperationError('模型选择已改变，请刷新。')
        const target = (await resources.models.prepare(input.selection)).model
        if (
          !target.input.includes('image') &&
          modelTranscript(resources, projectPiActor(task, { kind: 'main' })).some(
            (message) => (message.role === 'user' || message.role === 'toolResult') && Array.isArray(message.content) && message.content.some((part) => part.type === 'image'),
          )
        )
          throw new LocalOperationError('MODEL_IMAGE_UNSUPPORTED: 当前上下文包含图片，请选择支持图片的模型。')
        await compactTaskContext(resources, task, signal, admit, input.selection)
        await admit()
        await resources.updateTask(
          input.taskId,
          (saved) => {
            if (!saved.agent || canonicalJson(saved.agent.model ?? null) !== canonicalJson(input.expectedModel ?? null)) throw new LocalOperationError('模型选择已改变，请刷新。')
            return { ...saved, agent: { ...saved.agent, model: input.selection } }
          },
          () => signal.throwIfAborted(),
        )
        return resources.models.select(input.selection)
      })
    },
    true,
  )
  return (): void => {
    unsubscribe()
    registration.dispose()
  }
}
