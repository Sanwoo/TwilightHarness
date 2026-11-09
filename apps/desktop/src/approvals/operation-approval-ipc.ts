import { ipcMain, type BrowserWindow } from 'electron'
import { DecideOperationApprovalInput, SetApprovalPolicyInput, operationApprovalChannels } from '@workspace/shared'
import { operationApprovals } from './operation-approvals.ts'
import { createIpcRegistration } from '../ipc/ipc-registration.ts'
import { isTrustedDocument } from '../app/policy.ts'
import type { ProfileController } from '../app/profile-controller.ts'

/** The trusted desktop document is an answerer; its absence never grants permission. */
export const registerOperationApprovalIpc = (controller: ProfileController, window: BrowserWindow, url: string): (() => void) => {
  const registration = createIpcRegistration(ipcMain, window, url)
  let ready = isTrustedDocument(window.webContents.getURL(), url)
  const attached = controller.use((resources) =>
    operationApprovals(resources).attach(() => ready && !window.isDestroyed() && !window.webContents.isDestroyed() && isTrustedDocument(window.webContents.getURL(), url)),
  )
  registration.input(operationApprovalChannels.decide, DecideOperationApprovalInput, (input) => controller.use((resources) => operationApprovals(resources).decide(input)))
  registration.input(operationApprovalChannels.policy, SetApprovalPolicyInput, (input) => controller.use((resources) => operationApprovals(resources).setPolicy(input)))
  const unavailable = (): void => {
    ready = false
    void controller.use((resources) => operationApprovals(resources).cancel(undefined, 'unavailable')).catch((): void => {})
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
  return (): void => {
    registration.dispose()
    ready = false
    if (!window.isDestroyed()) {
      window.webContents.removeListener('did-start-navigation', navigating)
      window.webContents.removeListener('did-finish-load', loaded)
      window.webContents.removeListener('render-process-gone', unavailable)
      window.webContents.removeListener('destroyed', unavailable)
    }
    void attached.then((release) => release()).catch((): void => {})
  }
}
