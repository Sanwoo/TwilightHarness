import { randomUUID } from 'node:crypto'
import type { QuitPreparation, QuitPreparationResult } from '@workspace/shared/shell'

/** One window owns each exit acknowledgement; late responses cannot authorize a subsequent quit. */
export const createQuitPreparation = (
  send: (request: QuitPreparation) => void,
): {
  prepare: () => Promise<QuitPreparationResult>
  complete: (result: QuitPreparationResult) => void
  cancel: () => void
  dispose: () => void
} => {
  let lastId: string | undefined
  let pending:
    | {
        requestId: string
        promise: Promise<QuitPreparationResult>
        resolve: (result: QuitPreparationResult) => void
        reject: (error: Error) => void
        timer: ReturnType<typeof setTimeout>
      }
    | undefined
  const dispose = (): void => {
    if (pending) {
      clearTimeout(pending.timer)
      pending.reject(new Error('退出前草稿保存未确认。'))
      pending = undefined
    }
    lastId = undefined
  }
  const cancel = (): void => {
    if (lastId) send({ requestId: lastId, phase: 'cancel' })
    dispose()
  }
  return {
    prepare: (): Promise<QuitPreparationResult> => {
      if (pending) return pending.promise
      cancel()
      const requestId = randomUUID()
      lastId = requestId
      const result = Promise.withResolvers<QuitPreparationResult>()
      const timer = setTimeout((): void => {
        pending = undefined
        result.reject(new Error('退出前草稿保存超时，请重试。'))
      }, 10000)
      pending = { requestId, ...result, timer }
      try {
        send({ requestId, phase: 'prepare' })
      } catch {
        dispose()
      }
      return result.promise
    },
    complete: (result): void => {
      if (pending?.requestId !== result.requestId) return
      clearTimeout(pending.timer)
      pending.resolve(result)
      pending = undefined
    },
    cancel,
    dispose,
  }
}
