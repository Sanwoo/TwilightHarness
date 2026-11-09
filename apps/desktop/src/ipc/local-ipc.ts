import { registerForgeIpc } from '../forge/forge-ipc.ts'
import { registerSkillIpc } from '../skills/skill-ipc.ts'
import { registerWorktreeIpc } from '../worktrees/worktree-ipc.ts'
import { registerWebIpc } from '../web/web-ipc.ts'
import { registerModelIpc } from '../models/model-ipc.ts'
import { registerPluginIpc } from '../plugins/plugin-ipc.ts'
import type { RuntimeHost } from '../execution/runtime/runtime-process-host.ts'
import { localErrorMessage } from '../storage/local-error.ts'
import type { ProfileResources } from '../app/profile-services.ts'
import { defaultPreferences } from '@workspace/contracts'
import { createIpcRegistration } from './ipc-registration.ts'
import { ipcMain, dialog, type BrowserWindow } from 'electron'
import { localChannels, windowVisibilityChannels, localInputs, type LocalInput } from '@workspace/shared'
import type { ProfileController } from '../app/profile-controller.ts'
import { registerWorkbenchIpc } from './workbench-ipc.ts'

/** Register a finite bridge; all payloads are exact TypeBox DTOs and all paths come from native dialogs. */
export const registerLocalIpc = (controller: ProfileController, window: BrowserWindow, url: string, readStream: RuntimeHost['taskStream'], watchStream: RuntimeHost['onTaskStream']): (() => void) => {
  const registration = createIpcRegistration(ipcMain, window, url)
  const visible = (): boolean => window.isVisible() && !window.isMinimized()
  registration.noInput(windowVisibilityChannels.read, visible)
  const publishVisibility = (): void => {
    // Native visibility getters can lag the event until Electron finishes dispatching it.
    setImmediate(() => {
      if (!window.isDestroyed()) window.webContents.send(windowVisibilityChannels.changed, visible())
    })
  }
  window.on('show', publishVisibility)
  window.on('hide', publishVisibility)
  window.on('minimize', publishVisibility)
  window.on('restore', publishVisibility)
  const disposeForge = registerForgeIpc(controller, window, url)
  const disposeWorktree = registerWorktreeIpc(controller, window, url)
  const disposeSkills = registerSkillIpc(controller, window, url)
  const disposeWeb = registerWebIpc(controller, window, url)
  const disposeModels = registerModelIpc(controller, window, url)
  const disposePlugins = registerPluginIpc(controller, window, url)
  const disposeWorkbench = registerWorkbenchIpc(controller, window, url, readStream, watchStream)
  /** Parse once, retain each operation's result type and sanitize errors at the public boundary. */
  const bind = <M extends keyof typeof localInputs>(method: M, action: (input: LocalInput<M>) => unknown): void => {
    registration.input(
      localChannels[method],
      localInputs[method],
      async (input): Promise<unknown> => {
        try {
          return await action(input)
        } catch (error: unknown) {
          // Discard paths, key material and backend causes before crossing IPC.
          // eslint-disable-next-line preserve-caught-error
          throw new Error(localErrorMessage(error, '本地操作未完成。请检查授权、文件格式、限额或磁盘后重试。'))
        }
      },
      method === 'getLocalSnapshot' ? 0 : 1,
    )
  }
  /** Admit resource operations through the same authenticated main queue. */
  const use = <M extends keyof typeof localInputs>(method: M, action: (resources: ProfileResources, input: LocalInput<M>) => unknown): void =>
    bind(method, (input): Promise<unknown> => controller.use((resources): unknown => action(resources, input)))
  bind('recoverLocalStorage', controller.recover)
  use('getLocalSnapshot', (resources) => resources.snapshot())
  use('getLocalEvents', (resources, input) => resources.events(input))
  use('createLocalProject', (resources, input) => resources.createProject(input))
  bind('chooseDirectory', async (input) => {
    await controller.use((resources) => {
      resources.loadPreferences(input)
      if (!resources.projectSnapshot(input.projectId) || resources.snapshot().revision !== input.expectedRevision) throw new Error('Project revision changed')
    })
    const result = await dialog.showOpenDialog(window, { title: '授权项目目录（仅本机）', properties: ['openDirectory', 'dontAddToRecent'] })
    return controller.use((resources) => resources.chooseDirectory(input, async () => (result.canceled ? undefined : result.filePaths[0])))
  })
  use('importDirectory', (resources, input) => resources.importDirectory(input))
  use('revokeDirectory', (resources, input) => resources.revokeDirectory(input))
  use('setLocalPermissions', (resources, input) => resources.permissions(input))
  use('saveDraft', (resources, input) => resources.saveDraft(input))
  use('saveExecutionSettings', (resources, input) => resources.saveExecutionSettings(input))
  use('loadUiPreferences', (resources, input) => resources.loadPreferences(input))
  use('saveUiPreferences', (resources, input) => resources.savePreferences(input))
  use('resetUiPreferences', (resources, input) => resources.savePreferences({ ...input, preferences: defaultPreferences() }))
  return (): void => {
    window.removeListener('show', publishVisibility)
    window.removeListener('hide', publishVisibility)
    window.removeListener('minimize', publishVisibility)
    window.removeListener('restore', publishVisibility)
    registration.dispose()
    disposeModels()
    disposeSkills()
    disposeWeb()
    disposeForge()
    disposeWorktree()
    disposePlugins()
    disposeWorkbench()
  }
}
