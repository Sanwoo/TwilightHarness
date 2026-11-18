import { webMethods } from '@workspace/shared/capabilities'
import { ipcMain, type BrowserWindow } from 'electron'
import type { ProfileController } from '../../app/profile-controller.ts'
import { createIpcRegistration } from '../../app/ipc/ipc-registration.ts'
import { localErrorMessage } from '../../storage/local-error.ts'

export const registerWebIpc = (controller: ProfileController, window: BrowserWindow, url: string): (() => void) => {
  const registration = createIpcRegistration(ipcMain, window, url)
  const bind = (method: keyof typeof webMethods): void => {
    registration.method(webMethods[method], async (input) => {
      try {
        return await controller.use(async (resources) => {
          if (input.scopeId !== resources.scope.scopeId || input.generation !== resources.scope.generation) throw new Error('Web settings scope changed')
          return 'config' in input ? await resources.webSettings.save(input) : resources.webSettings.view()
        })
      } catch (error: unknown) {
        // Only sanitized domain guidance crosses IPC; no key, raw response or backend cause.
        // eslint-disable-next-line preserve-caught-error
        throw new Error(localErrorMessage(error, '网页检索设置未保存，请刷新设置后重试。'))
      }
    })
  }
  bind('getWebSettings')
  bind('saveWebSettings')
  return registration.dispose
}
