import { defaultPreferences, localMethods, windowVisibilityChannels, type LocalInput, type LocalOutput } from '@workspace/shared/shell'
import { dialog, ipcMain, type BrowserWindow } from 'electron'
import type { ProfileController } from '../profile-controller.ts'
import type { ProfileResources } from '../profile-resources.ts'
import type { RuntimeHost } from '../../execution/runtime/runtime-process-host.ts'
import { registerForgeIpc } from '../../capabilities/forge/forge-ipc.ts'
import { registerModelIpc } from '../../execution/models/model-ipc.ts'
import { registerPluginIpc } from '../../extensions/plugins/plugin-ipc.ts'
import { registerSkillIpc } from '../../extensions/skills/skill-ipc.ts'
import { localErrorMessage } from '../../storage/local-error.ts'
import { registerWebIpc } from '../../capabilities/web/web-ipc.ts'
import { registerWorktreeIpc } from '../../capabilities/worktrees/worktree-ipc.ts'
import { createIpcRegistration } from './ipc-registration.ts'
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
  const domains = {
    forge: registerForgeIpc(controller, window, url),
    worktree: registerWorktreeIpc(controller, window, url),
    skills: registerSkillIpc(controller, window, url),
    web: registerWebIpc(controller, window, url),
    models: registerModelIpc(controller, window, url),
    plugins: registerPluginIpc(controller, window, url),
    workbench: registerWorkbenchIpc(controller, window, url, readStream, watchStream),
  }
  const disposers = [registration.dispose, domains.models, domains.skills, domains.web, domains.forge, domains.worktree, domains.plugins, domains.workbench]
  /** Parse once, retain each operation's result type and sanitize errors at the public boundary. */
  const bind = <M extends keyof typeof localMethods>(method: M, action: (input: LocalInput<M>) => LocalOutput<M> | Promise<LocalOutput<M>>): void => {
    registration.method(localMethods[method], async (input): Promise<LocalOutput<M>> => {
      try {
        return await action(input)
      } catch (error: unknown) {
        // Discard paths, key material and backend causes before crossing IPC.
        // eslint-disable-next-line preserve-caught-error
        throw new Error(localErrorMessage(error, '本地操作未完成。请检查授权、文件格式、限额或磁盘后重试。'))
      }
    })
  }
  /** Admit resource operations through the same authenticated main queue. */
  const use = <M extends keyof typeof localMethods>(method: M, action: (resources: ProfileResources, input: LocalInput<M>) => LocalOutput<M> | Promise<LocalOutput<M>>): void =>
    bind(method, (input): Promise<LocalOutput<M>> => controller.use((resources) => action(resources, input)))
  bind('recoverLocalStorage', controller.recover)
  use('getLocalSnapshot', (resources) => resources.snapshot())
  use('getLocalEvents', (resources, input) => resources.events(input))
  use('createLocalProject', (resources, input) => resources.createProject(input))
  bind('chooseDirectory', async (input) => {
    await controller.use((resources) => {
      resources.assertScope(input)
      if (!resources.projectSnapshot(input.projectId) || resources.snapshot().revision !== input.expectedRevision) throw new Error('Project revision changed')
    })
    const result = await dialog.showOpenDialog(window, { title: '授权项目目录（仅本机）', properties: ['openDirectory', 'dontAddToRecent'] })
    return controller.use((resources) => resources.chooseDirectory(input, async () => (result.canceled ? undefined : result.filePaths[0])))
  })
  use('importDirectory', (resources, input) => resources.importDirectory(input))
  use('revokeDirectory', (resources, input) => resources.revokeDirectory(input))
  use('setLocalPermissions', (resources, input) => resources.permissions(input))
  use('saveDraft', (resources, input) => resources.saveDraft(input))
  use('loadDraft', (resources, input) => resources.loadDraft(input))
  use('saveExecutionSettings', (resources, input) => resources.saveExecutionSettings(input))
  use('loadUiPreferences', (resources, input) => resources.loadPreferences(input))
  use('saveUiPreferences', (resources, input) => resources.savePreferences(input))
  use('resetUiPreferences', (resources, input) => resources.savePreferences({ ...input, preferences: defaultPreferences() }))
  return (): void => {
    window.removeListener('show', publishVisibility)
    window.removeListener('hide', publishVisibility)
    window.removeListener('minimize', publishVisibility)
    window.removeListener('restore', publishVisibility)
    disposers.forEach((dispose): void => dispose())
  }
}
