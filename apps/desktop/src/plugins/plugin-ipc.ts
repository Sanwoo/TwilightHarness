import { dialog, ipcMain, type BrowserWindow } from 'electron'
import { pluginChannels, PluginReadInput, PluginWriteInput, PluginManageInput, PluginCancelInput, ScopeInput } from '@workspace/shared'
import { createIpcRegistration } from '../ipc/ipc-registration.ts'
import type { ProfileController } from '../app/profile-controller.ts'
import type { ProfileResources } from '../app/profile-services.ts'

export const registerPluginIpc = (controller: ProfileController, window: BrowserWindow, url: string): (() => void) => {
  const pluginHost = controller.pluginHost
  const registration = createIpcRegistration(ipcMain, window, url)
  const unsubscribe = pluginHost.subscribe((): void => {
    if (!window.isDestroyed()) window.webContents.send(pluginChannels.changed)
  })
  let unsubscribeManager: (() => void) | undefined
  const manager = controller.use((resources) => {
    unsubscribeManager = resources.plugins?.subscribe(() => {
      if (!window.isDestroyed()) window.webContents.send(pluginChannels.managerChanged)
    })
  })
  const check = (resources: ProfileResources, input: { scopeId: string; generation: string }): void => {
    if (resources.scope.scopeId !== input.scopeId || resources.scope.generation !== input.generation) throw new Error('Plugin scope expired')
  }
  registration.input(pluginChannels.state, ScopeInput, (input) =>
    controller.use((resources) => {
      check(resources, input)
      if (!resources.plugins) throw new Error('Plugin manager unavailable')
      return resources.plugins.view()
    }),
  )
  registration.input(pluginChannels.manage, PluginManageInput, async ({ operationId, scopeId, generation, ...request }) => {
    const scope = { scopeId, generation }
    const plugins = await controller.use((resources) => {
      check(resources, scope)
      if (!resources.plugins) throw new Error('Plugin manager unavailable')
      return resources.plugins
    })
    return plugins.operate(operationId, request, {
      signal: new AbortController().signal,
      guard: () =>
        controller.readTransient(scope, () => {
          if (window.isDestroyed()) throw new Error('Management window closed')
        }),
      approveBuilds: async (builds, signal) => {
        const { response } = await dialog.showMessageBox(window, {
          type: 'warning',
          title: '批准插件安装脚本',
          message: '仅本次运行以下依赖的安装脚本',
          detail: `${builds.join('\n')}\n\n脚本具有应用宿主权限，不受工作区沙箱隔离。`,
          buttons: ['取消', '仅本次运行'],
          defaultId: 0,
          cancelId: 0,
          signal,
        })
        return response === 1
      },
    })
  })
  registration.input(pluginChannels.cancel, PluginCancelInput, async (input) => {
    const plugins = await controller.use((resources) => {
      check(resources, input)
      return resources.plugins
    })
    await plugins?.cancel(input.operationId)
  })
  registration.input(pluginChannels.catalog, ScopeInput, (input) =>
    controller.use((resources) => {
      check(resources, input)
      return pluginHost.catalog()
    }),
  )
  registration.input(pluginChannels.read, PluginReadInput, (input) =>
    controller.use((resources) => {
      check(resources, input)
      return pluginHost.read(resources, input.pluginId, input.slot, input.id)
    }),
  )
  registration.input(pluginChannels.write, PluginWriteInput, (input) =>
    controller.use(async (resources) => {
      check(resources, input)
      return pluginHost.write(resources, input.pluginId, input.id, input.expectedRevision, input.value)
    }),
  )
  return (): void => {
    unsubscribe()
    void manager.then(() => unsubscribeManager?.())
    registration.dispose()
  }
}
