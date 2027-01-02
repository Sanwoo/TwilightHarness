import { webMethods } from '@workspace/shared/capabilities'
import { ipcMain, type BrowserWindow } from 'electron'
import type { TrustedConfirmation } from '../../kernel/policy/index.ts'
import type { ProfileController } from '../../kernel/contracts/controller.ts'
import { createIpcRegistration } from '../../platform/ipc/ipc-registration.ts'
import { saveWebSettingsGuarded } from '../../app/privileged-actions/index.ts'
import { LocalOperationError } from '../../kernel/errors/domain-error.ts'

export const registerWebIpc = (controller: ProfileController, window: BrowserWindow, url: string, trusted: TrustedConfirmation): (() => void) => {
  const registration = createIpcRegistration(ipcMain, window, url, {
    fallback: '网页检索设置未保存，请刷新设置后重试。',
    // Only sanitized domain guidance crosses IPC; no key, raw response or backend cause.
    message: (error) => (error instanceof LocalOperationError ? error.message : undefined),
  })
  registration.method(webMethods.getWebSettings, (input) =>
    controller.use(async (resources) => {
      resources.assertScope(input)
      return resources.webSettings.view()
    }),
  )
  registration.method(webMethods.saveWebSettings, (input) => saveWebSettingsGuarded(controller, trusted, input))
  return registration.dispose
}
