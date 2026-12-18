import { dialog, type BrowserWindow, type MessageBoxOptions } from 'electron'
import type { TrustedConfirmation, TrustedConfirmationRequest } from './authorization-policy.ts'

/** Main-owned native confirmation. Renderer content cannot draw, click or forge this dialog. */
export const createTrustedConfirmation = (getWindow: () => BrowserWindow | undefined): TrustedConfirmation => {
  let queue: Promise<void> = Promise.resolve()
  const confirm = (request: TrustedConfirmationRequest, options: { signal?: AbortSignal } = {}): Promise<boolean> => {
    const signal = options.signal
    const parent = getWindow()
    if (signal?.aborted || !parent || parent.isDestroyed() || parent.webContents.isDestroyed()) return Promise.resolve(false)
    const run = async (): Promise<boolean> => {
      if (signal?.aborted || parent.isDestroyed() || parent.webContents.isDestroyed()) return false
      if (parent.isMinimized()) parent.restore()
      if (!parent.isVisible()) parent.show()
      parent.focus()
      const closed = new AbortController()
      const onClosed = (): void => closed.abort()
      parent.once('closed', onClosed)
      const combined = signal ? AbortSignal.any([signal, closed.signal]) : closed.signal
      const buttons = [request.confirmLabel, request.cancelLabel ?? '取消']
      const box: MessageBoxOptions = {
        type: request.kind === 'operation-approval' ? 'question' : 'warning',
        title: 'Twilight Harness 安全确认',
        message: request.message,
        detail: request.detail,
        buttons,
        defaultId: buttons.length - 1,
        cancelId: buttons.length - 1,
        noLink: true,
        signal: combined,
      }
      try {
        const result = await dialog.showMessageBox(parent, box)
        return !combined.aborted && !parent.isDestroyed() && result.response === 0
      } catch {
        // Dialog failure, parent destruction or cancellation closes the prompt without granting authority.
        return false
      } finally {
        parent.removeListener('closed', onClosed)
      }
    }
    const result = queue.then(run, run)
    queue = result.then(
      (): void => undefined,
      (): void => undefined,
    )
    if (!signal) return result
    return new Promise<boolean>((resolve): void => {
      const onAbort = (): void => resolve(false)
      signal.addEventListener('abort', onAbort, { once: true })
      void result.then((value): void => {
        signal.removeEventListener('abort', onAbort)
        resolve(signal.aborted ? false : value)
      })
    })
  }
  return { confirm }
}
