import type { ResourceScope } from '@workspace/shared/resources'
import { desktopClient } from '../../app/clients/resources.ts'

interface ResourceRead<Result> {
  lifetime: 'preview' | 'once'
  read: (input: ResourceScope & { requestId: string }) => Promise<Result>
  onSuccess: (result: Result) => void
  onError: (error: unknown) => void
}

/** A displayed preview owns its request until cancelled; a one-shot read only owns it until delivery. */
export const startResourceRead = <Result>(scope: ResourceScope, { lifetime, read, onSuccess, onError }: ResourceRead<Result>): (() => void) => {
  const input = { ...scope, requestId: crypto.randomUUID() }
  const bridge = desktopClient
  let active = true
  const release = (): void => {
    void bridge.cancelResourceRead(input).catch((): void => {})
  }
  const cancel = (): void => {
    if (!active) return
    active = false
    release()
  }
  void (async (): Promise<void> => {
    try {
      const result = await read(input)
      // A document may have been published after the host processed the cancellation.
      if (!active) return release()
      onSuccess(result)
      if (lifetime === 'once') cancel()
    } catch (error) {
      if (!active) return
      cancel()
      onError(error)
    }
  })()
  return cancel
}
