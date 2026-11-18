import { ipcMain, type BrowserWindow } from 'electron'
import type { TaskStreamNotice } from '@workspace/shared'
import { TaskStreamWatchInput, TaskStreamUnwatchInput, taskStreamWatchChannel, taskStreamUnwatchChannel, taskStreamChangedChannel } from '@workspace/shared/resources'
import type { ProfileController } from '../app/profile-controller.ts'
import type { RuntimeHost } from '../execution/runtime/runtime-process-host.ts'
import { createIpcRegistration } from '../app/ipc/ipc-registration.ts'
import { isTrustedDocument } from '../app/policy.ts'

/** Wake only the trusted window's selected task; notifications contain no transcript or tool payload. */
export const registerTaskStreamWatch = (controller: ProfileController, window: BrowserWindow, url: string, watch: RuntimeHost['onTaskStream']): (() => void) => {
  const registration = createIpcRegistration(ipcMain, window, url)
  const selections = new Map<string, TaskStreamNotice>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  /** Coalesce deltas and recheck scope before sending a selection-bound invalidation. */
  const changed = (taskId: string): void => {
    for (const target of selections.values()) {
      if (target.taskId !== taskId || timers.has(target.subscriptionId)) continue
      timers.set(
        target.subscriptionId,
        setTimeout((): void => {
          timers.delete(target.subscriptionId)
          void controller
            .readTransient(target, (resources): void => {
              const task = resources.findTask(taskId)
              if (
                selections.get(target.subscriptionId) !== target ||
                !task ||
                task.projectId !== target.projectId ||
                task.version !== target.taskVersion ||
                window.isDestroyed() ||
                !isTrustedDocument(window.webContents.getURL(), url)
              )
                return
              target.sequence += 1
              window.webContents.send(taskStreamChangedChannel, { ...target })
            })
            .catch((): void => {})
        }, 40),
      )
    }
  }
  const unsubscribe = watch(changed)
  registration.input(taskStreamWatchChannel, TaskStreamWatchInput, (input): void => {
    if (!selections.has(input.subscriptionId) && selections.size >= 24) throw new Error('Stream subscription limit')
    selections.set(input.subscriptionId, { ...input, sequence: 0 })
    changed(input.taskId)
  })
  registration.input(taskStreamUnwatchChannel, TaskStreamUnwatchInput, (input): void => {
    selections.delete(input.subscriptionId)
    clearTimeout(timers.get(input.subscriptionId))
    timers.delete(input.subscriptionId)
  })
  return (): void => {
    selections.clear()
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
    unsubscribe()
    registration.dispose()
  }
}
