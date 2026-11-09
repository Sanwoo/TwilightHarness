import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import { isTrustedDocument } from '../app/policy.ts'

/** Validate the originating window, main frame, document and arity before decoding IPC input. */
export const authorizeLocalIpc = (event: IpcMainInvokeEvent, window: BrowserWindow, url: string, args: unknown[], count: number): void => {
  if (window.isDestroyed() || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame || !isTrustedDocument(event.senderFrame.url, url) || args.length !== count)
    throw new Error('Unauthorized local resource request')
}
