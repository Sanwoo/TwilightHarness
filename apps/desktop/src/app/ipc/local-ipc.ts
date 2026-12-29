import { localMethods, windowVisibilityChannels, type LocalInput, type LocalOutput } from '@workspace/shared/shell'
import { dialog, ipcMain, type BrowserWindow } from 'electron'
import type { ProfileController } from '../profile-controller.ts'
import type { AutomationApiResources, ProfileScopeResources, ProjectResources } from '../profile-resources.ts'
import type { RuntimeHost } from '../../execution/runtime/runtime-process-host.ts'
import { registerForgeIpc } from '../../capabilities/forge/forge-ipc.ts'
import { registerModelIpc } from '../../execution/models/model-ipc.ts'
import { registerPluginIpc } from '../../extensions/plugins/plugin-ipc.ts'
import { registerSkillIpc } from '../../extensions/skills/skill-ipc.ts'
import { registerWebIpc } from '../../capabilities/web/web-ipc.ts'
import { registerWorktreeIpc } from '../../capabilities/worktrees/worktree-ipc.ts'
import { createIpcRegistration } from '../../platform/ipc/ipc-registration.ts'
import { registerWorkbenchIpc } from './workbench-ipc.ts'
import type { TrustedConfirmation } from '../../kernel/policy/index.ts'
import {
  chooseDirectoryGuarded,
  openProjectFolderGuarded,
  removeProjectGuarded,
  saveAutomationApiGuarded,
  saveExecutionSettingsGuarded,
  setLocalPermissionsGuarded,
} from '../privileged-actions/index.ts'

type LocalIpcResources = ProfileScopeResources & ProjectResources & AutomationApiResources
type LocalBinder = <M extends keyof typeof localMethods>(method: M, action: (input: LocalInput<M>) => LocalOutput<M> | Promise<LocalOutput<M>>) => void
type LocalRunner = <M extends keyof typeof localMethods>(method: M, action: (resources: LocalIpcResources, input: LocalInput<M>) => LocalOutput<M> | Promise<LocalOutput<M>>) => void

/** Bind the finite local shell operations through the authenticated main queue. */
const bindLocalOperations = (controller: ProfileController, window: BrowserWindow, trusted: TrustedConfirmation, bind: LocalBinder, use: LocalRunner): void => {
  bind('recoverLocalStorage', controller.recover)
  use('getLocalSnapshot', (resources) => resources.snapshot())
  use('checkLocalSequence', (resources, input) => resources.checkSequence(input))
  bind('openProjectFolder', (input) =>
    openProjectFolderGuarded(controller, trusted, input, async () => {
      const result = await dialog.showOpenDialog(window, {
        title: '选择项目文件夹（仅本机）',
        properties: ['openDirectory', 'createDirectory', 'promptToCreate', 'dontAddToRecent'],
      })
      return result.canceled ? undefined : result.filePaths[0]
    }),
  )
  bind('chooseDirectory', (input) =>
    chooseDirectoryGuarded(controller, trusted, input, async () => {
      const result = await dialog.showOpenDialog(window, { title: '授权项目目录（仅本机）', properties: ['openDirectory', 'dontAddToRecent'] })
      return result.canceled ? undefined : result.filePaths[0]
    }),
  )
  use('importDirectory', (resources, input) => resources.importDirectory(input))
  use('revokeDirectory', (resources, input) => resources.revokeDirectory(input))
  bind('setLocalPermissions', (input) => setLocalPermissionsGuarded(controller, trusted, input))
  use('saveDraft', (resources, input) => resources.saveDraft(input))
  use('loadDraft', (resources, input) => resources.loadDraft(input))
  bind('saveExecutionSettings', (input) => saveExecutionSettingsGuarded(controller, trusted, input))
  use('getAutomationApi', (resources, input) => resources.automationApi.view(input))
  bind('saveAutomationApi', (input) => saveAutomationApiGuarded(controller, trusted, input))
  bind('removeProject', (input) => removeProjectGuarded(controller, input))
  use('loadUiPreferences', (resources, input) => resources.loadPreferences(input))
  use('saveUiPreferences', (resources, input) => resources.savePreferences(input))
}

/** Register a finite bridge; all payloads are exact TypeBox DTOs and all paths come from native dialogs. */
export const registerLocalIpc = (
  controller: ProfileController,
  window: BrowserWindow,
  url: string,
  readStream: RuntimeHost['taskStream'],
  watchStream: RuntimeHost['onTaskStream'],
  trusted: TrustedConfirmation,
  options: { allowFakeModel?: boolean } = {},
): (() => Promise<void>) => {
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
    forge: registerForgeIpc(controller, window, url, trusted),
    worktree: registerWorktreeIpc(controller, window, url),
    skills: registerSkillIpc(controller, window, url),
    web: registerWebIpc(controller, window, url, trusted),
    models: registerModelIpc(controller, window, url, trusted),
    plugins: registerPluginIpc(controller, window, url, trusted),
    workbench: registerWorkbenchIpc(controller, window, url, readStream, watchStream, trusted, options),
  }
  const disposers: (() => void | Promise<void>)[] = [registration.dispose, domains.models, domains.skills, domains.web, domains.forge, domains.worktree, domains.plugins, domains.workbench]
  /** Parse once, retain each operation's result type; registration sanitizes errors at the public boundary. */
  const bind = <M extends keyof typeof localMethods>(method: M, action: (input: LocalInput<M>) => LocalOutput<M> | Promise<LocalOutput<M>>): void => {
    registration.method(localMethods[method], action)
  }
  /** Admit resource operations through the same authenticated main queue. */
  const use = <M extends keyof typeof localMethods>(method: M, action: (resources: LocalIpcResources, input: LocalInput<M>) => LocalOutput<M> | Promise<LocalOutput<M>>): void =>
    bind(method, (input): Promise<LocalOutput<M>> => controller.use((resources) => action(resources, input)))
  bindLocalOperations(controller, window, trusted, bind, use)
  return async (): Promise<void> => {
    window.removeListener('show', publishVisibility)
    window.removeListener('hide', publishVisibility)
    window.removeListener('minimize', publishVisibility)
    window.removeListener('restore', publishVisibility)
    for (const dispose of disposers) await dispose()
  }
}
