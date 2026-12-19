/**
 * Module: platform/ipc/ipc-observer
 * Responsibility: optional main-composed observer for rejected or failed IPC calls.
 * Boundary: platform adapter hook only; contains no policy and never receives payload arguments.
 */
export type IpcFailureKind = 'rejected' | 'failed'
type Observer = (kind: IpcFailureKind, channel: string) => void

let observer: Observer | undefined

/** Install the main diagnostics observer; pass undefined to detach it. */
export const setIpcFailureObserver = (next: Observer | undefined): void => {
  observer = next
}

/** Notify the observer without letting diagnostics affect IPC error semantics. */
export const notifyIpcFailure = (kind: IpcFailureKind, channel: string): void => {
  try {
    observer?.(kind, channel)
  } catch {
    /* Observability must never replace the original IPC failure. */
  }
}
