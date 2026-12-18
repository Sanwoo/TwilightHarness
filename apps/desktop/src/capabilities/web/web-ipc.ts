import { webMethods } from '@workspace/shared/capabilities'
import { ipcMain, type BrowserWindow } from 'electron'
import type { TrustedConfirmation } from '../../app/authorization-policy.ts'
import type { ProfileController } from '../../app/profile-controller.ts'
import { createIpcRegistration } from '../../app/ipc/ipc-registration.ts'
import { saveWebSettingsGuarded } from '../../app/privileged-actions.ts'
import { localErrorMessage } from '../../storage/local-error.ts'

export const registerWebIpc = (controller: ProfileController, window: BrowserWindow, url: string, trusted: TrustedConfirmation): (() => void) => {
  const registration = createIpcRegistration(ipcMain, window, url)
  const checked = async <T>(operation: () => Promise<T>): Promise<T> => {
    try {
      return await operation()
    } catch (error: unknown) {
      // Only sanitized domain guidance crosses IPC; no key, raw response or backend cause.
      // eslint-disable-next-line preserve-caught-error
      throw new Error(localErrorMessage(error, '网页检索设置未保存，请刷新设置后重试。'))
    }
  }
  registration.method(webMethods.getWebSettings, (input) =>
    checked(() =>
      controller.use(async (resources) => {
        resources.assertScope(input)
        return resources.webSettings.view()
      }),
    ),
  )
  registration.method(webMethods.saveWebSettings, (input) => checked(() => saveWebSettingsGuarded(controller, trusted, input)))
  return registration.dispose
}
