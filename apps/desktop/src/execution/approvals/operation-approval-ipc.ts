import { operationApprovalMethods } from '@workspace/shared/tasks'
import { ipcMain, type BrowserWindow } from 'electron'
import { operationApprovalConfirmation, type TrustedConfirmation } from '../../kernel/policy/index.ts'
import { isTrustedDocument } from '../../platform/electron/window-policy.ts'
import type { ProfileController } from '../../kernel/contracts/controller.ts'
import { createIpcRegistration } from '../../platform/ipc/ipc-registration.ts'
import { cancelProfileApprovals } from '../../app/profile-resources-storage.ts'
import { setApprovalPolicyGuarded } from '../../app/privileged-actions/index.ts'
import { operationApprovals } from './operation-approvals.ts'

/** Main-owned confirmation answers approval requests; the renderer can only request safe policy changes. */
export const registerOperationApprovalIpc = (
  controller: ProfileController,
  window: BrowserWindow,
  url: string,
  trusted: TrustedConfirmation,
  options: { allowFakeModel?: boolean } = {},
): (() => Promise<void>) => {
  const registration = createIpcRegistration(ipcMain, window, url)
  const allowFakeModel = options.allowFakeModel === true
  let ready = isTrustedDocument(window.webContents.getURL(), url)
  const available = (): boolean => ready && !window.isDestroyed() && !window.webContents.isDestroyed() && isTrustedDocument(window.webContents.getURL(), url)
  const attached = controller.use((resources) =>
    operationApprovals(resources).attach(
      {
        available,
        confirm: async (approval, signal) => {
          if (!available()) return 'unavailable'
          const approved = await trusted.confirm(operationApprovalConfirmation(approval), { signal })
          return approved ? 'allowed-once' : available() ? 'rejected' : 'unavailable'
        },
      },
      () => cancelProfileApprovals(resources, allowFakeModel, 'unavailable'),
    ),
  )
  registration.method(operationApprovalMethods.setApprovalPolicy, (input) => setApprovalPolicyGuarded(controller, trusted, input, { allowFakeModel }))
  const unavailable = (): void => {
    ready = false
    void controller.use((resources) => cancelProfileApprovals(resources, allowFakeModel, 'unavailable')).catch((): void => {})
  }
  const loaded = (): void => {
    ready = isTrustedDocument(window.webContents.getURL(), url)
  }
  const navigating = (_event: Electron.Event, _url: string, inPlace: boolean, mainFrame: boolean): void => {
    if (mainFrame && !inPlace) unavailable()
  }
  window.webContents.on('did-start-navigation', navigating)
  window.webContents.on('did-finish-load', loaded)
  window.webContents.on('render-process-gone', unavailable)
  window.webContents.on('destroyed', unavailable)
  let disposal: Promise<void> | undefined
  return (): Promise<void> => {
    if (disposal) return disposal
    registration.dispose()
    ready = false
    if (!window.isDestroyed()) {
      window.webContents.removeListener('did-start-navigation', navigating)
      window.webContents.removeListener('did-finish-load', loaded)
      window.webContents.removeListener('render-process-gone', unavailable)
      window.webContents.removeListener('destroyed', unavailable)
    }
    return (disposal = attached.then((release) => release()).catch((): void => {}))
  }
}
