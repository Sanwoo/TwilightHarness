import { builtinChannels, pluginChannels } from '@workspace/shared/capabilities'
import { ipcMain, type BrowserWindow } from 'electron'
import type { TrustedConfirmation } from '../../kernel/policy/index.ts'
import type { ProfileController } from '../../kernel/contracts/controller.ts'
import { managePluginGuarded } from '../../app/privileged-actions/index.ts'
import { createIpcRegistration } from '../../platform/ipc/ipc-registration.ts'
import { createPluginIpcGuards } from './plugin-ipc-guards.ts'
import { registerPluginOperations, type PluginOperationEntry } from './plugin-ipc-operations.ts'

export const registerPluginIpc = (controller: ProfileController, window: BrowserWindow, url: string, trusted: TrustedConfirmation): (() => void) => {
  const builtin = controller.builtin
  const registration = createIpcRegistration(ipcMain, window, url, {
    fallback: '插件操作失败，请刷新插件目录后重试。',
    // Plugin operations wrap backend failures into explicit public guidance before crossing IPC.
    message: (error) => {
      if (error instanceof Error && error.message) return error.message
      return typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string' && error.message ? error.message : undefined
    },
  })
  const unsubscribe = builtin.subscribe((): void => {
    if (!window.isDestroyed()) window.webContents.send(builtinChannels.changed)
  })
  let unsubscribeManager: (() => void) | undefined
  const manager = controller.use((resources) => {
    unsubscribeManager = resources.plugins?.subscribe(() => {
      if (!window.isDestroyed()) window.webContents.send(pluginChannels.managerChanged)
    })
  })
  const guards = createPluginIpcGuards(window, url)
  const operations = new Map<string, Set<PluginOperationEntry>>()
  registerPluginOperations({ controller, trusted, registration, builtin, operations, ...guards, managePlugin: managePluginGuarded })
  return (): void => {
    for (const active of operations.values()) for (const entry of active) entry.lifecycle.abort()
    operations.clear()
    unsubscribe()
    void manager.then(() => unsubscribeManager?.())
    registration.dispose()
  }
}
