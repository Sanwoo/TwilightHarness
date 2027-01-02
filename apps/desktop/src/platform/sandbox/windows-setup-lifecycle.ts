/**
 * Module: platform/sandbox/windows-setup-lifecycle
 * Responsibility: serialize Windows sandbox setup work and bound shutdown waits with best-effort cancellation.
 * Boundary: process lifecycle coordination only; srt provisioning and IPC mapping stay outside.
 */

export type WindowsSetupShutdownOutcome = 'idle' | 'completed' | 'terminated'

export interface WindowsSetupControl {
  readonly closing: boolean
  onCancel(cancel: () => Promise<boolean>): void
}

export interface WindowsSetupLifecycle {
  readonly closing: boolean
  enqueue<T>(work: (control: WindowsSetupControl) => Promise<T>): Promise<T>
  shutdown(timeoutMs?: number, graceMs?: number): Promise<WindowsSetupShutdownOutcome>
}

const waitForSettlement = async (promise: Promise<void>, timeoutMs: number): Promise<boolean> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<false>((resolve): void => {
    timer = setTimeout(() => resolve(false), timeoutMs)
  })
  const result = await Promise.race([
    promise.then(
      (): true => true,
      (): true => true,
    ),
    timeout,
  ])
  if (timer) clearTimeout(timer)
  return result
}

/** Build one serial queue whose shutdown blocks new helpers and cancels an in-flight one after a timeout. */
export const createWindowsSetupLifecycle = (): WindowsSetupLifecycle => {
  let closing = false
  let tail: Promise<void> = Promise.resolve()
  let pending = 0
  let activeCancel: (() => Promise<boolean>) | undefined
  let shutdownPromise: Promise<WindowsSetupShutdownOutcome> | undefined

  const enqueue = <T>(work: (control: WindowsSetupControl) => Promise<T>): Promise<T> => {
    if (closing) {
      return Promise.resolve().then(() =>
        work({
          get closing(): boolean {
            return true
          },
          onCancel: (): void => {},
        }),
      )
    }
    pending += 1
    let ownCancel: (() => Promise<boolean>) | undefined
    const control: WindowsSetupControl = {
      get closing(): boolean {
        return closing
      },
      onCancel: (cancel): void => {
        ownCancel = cancel
        activeCancel = cancel
      },
    }
    const run = tail
      .then(
        () => work(control),
        () => work(control),
      )
      .finally(() => {
        pending -= 1
        if (activeCancel === ownCancel) activeCancel = undefined
      })
    tail = run.then(
      (): void => undefined,
      (): void => undefined,
    )
    return run
  }

  const shutdown = (timeoutMs = 5000, graceMs = 1000): Promise<WindowsSetupShutdownOutcome> => {
    if (shutdownPromise) return shutdownPromise
    shutdownPromise = (async (): Promise<WindowsSetupShutdownOutcome> => {
      closing = true
      if (pending === 0) return 'idle'
      if (await waitForSettlement(tail, timeoutMs)) return 'completed'
      const cancel = activeCancel
      activeCancel = undefined
      const requestedCancel = cancel ? await cancel().catch((): boolean => true) : false
      const settled = await waitForSettlement(tail, graceMs)
      return requestedCancel || !settled ? 'terminated' : 'completed'
    })()
    return shutdownPromise
  }

  return {
    get closing(): boolean {
      return closing
    },
    enqueue,
    shutdown,
  }
}
