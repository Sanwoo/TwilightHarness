import type { TaskInput, TaskOutput } from '@workspace/shared'
import { taskMethods } from '@workspace/shared/tasks'
import { ipcMain, type BrowserWindow } from 'electron'
import type { TrustedConfirmation } from '../../app/authorization-policy.ts'
import { isTrustedDocument } from '../../app/policy.ts'
import type { ProfileController } from '../../app/profile-controller.ts'
import { createIpcRegistration } from '../../app/ipc/ipc-registration.ts'
import { createLocalTaskGuarded, sendTaskCommandGuarded } from '../../app/privileged-actions.ts'
import { localErrorMessage } from '../../storage/local-error.ts'
import type { TaskController } from './task-controller.ts'
import { userQuestions } from './user-questions.ts'

/** Admit fixed commands and local opt-ins only from the authenticated main frame. */
export const registerTaskIpc = (controller: ProfileController, window: BrowserWindow, url: string, trusted: TrustedConfirmation): (() => void) => {
  const registration = createIpcRegistration(ipcMain, window, url)
  let detachReview: (() => void) | undefined
  let disposed = false
  const unavailable = (): void => {
    detachReview?.()
    detachReview = undefined
  }
  const attachReview = (): void => {
    if (disposed || window.isDestroyed() || !isTrustedDocument(window.webContents.getURL(), url)) return
    void controller
      .use((resources): void => {
        if (disposed || window.isDestroyed() || !isTrustedDocument(window.webContents.getURL(), url)) return
        unavailable()
        detachReview = userQuestions(resources).attachReviewChannel(
          () => !disposed && !window.isDestroyed() && !window.webContents.isDestroyed() && isTrustedDocument(window.webContents.getURL(), url),
        )
      })
      .catch((): void => {})
  }
  const navigating = (_event: Electron.Event, _url: string, inPlace: boolean, mainFrame: boolean): void => {
    if (mainFrame && !inPlace) unavailable()
  }
  window.webContents.on('did-start-navigation', navigating)
  window.webContents.on('did-finish-load', attachReview)
  window.webContents.on('render-process-gone', unavailable)
  window.webContents.on('destroyed', unavailable)
  attachReview()
  /** Bind one typed action while preserving device permission and scope admission. */
  const bind = <M extends keyof typeof taskMethods>(method: M, action: (control: TaskController, input: TaskInput<M>) => Promise<TaskOutput<M>>): void => {
    registration.method(taskMethods[method], async (input): Promise<TaskOutput<M>> => {
      try {
        return await controller.use((resources): Promise<TaskOutput<M>> => {
          resources.assertScope(input)
          if (!resources.taskControl) throw new Error('Local task scope expired')
          return action(resources.taskControl, input)
        })
      } catch (error: unknown) {
        throw new Error(localErrorMessage(error, '任务控制未确认，请刷新状态并检查本机许可或磁盘。'), { cause: error })
      }
    })
  }
  /** Real-model sends bind the confirmed selection/route in main before and after the trusted prompt. */
  registration.method(taskMethods.createLocalTask, async (input) => {
    try {
      return await createLocalTaskGuarded(controller, trusted, input)
    } catch (error: unknown) {
      throw new Error(localErrorMessage(error, '任务控制未确认，请刷新状态并检查本机许可或磁盘。'), { cause: error })
    }
  })
  registration.method(taskMethods.sendTaskCommand, async (input) => {
    try {
      return await sendTaskCommandGuarded(controller, trusted, input)
    } catch (error: unknown) {
      throw new Error(localErrorMessage(error, '任务控制未确认，请刷新状态并检查本机许可或磁盘。'), { cause: error })
    }
  })
  bind('confirmTaskSubmission', (control, input) => control.confirmSubmission(input.commandId, input.rejected))
  bind('getTaskView', (control, input) => control.view(input.taskId))
  return (): void => {
    disposed = true
    unavailable()
    registration.dispose()
    if (!window.isDestroyed()) {
      window.webContents.removeListener('did-start-navigation', navigating)
      window.webContents.removeListener('did-finish-load', attachReview)
      window.webContents.removeListener('render-process-gone', unavailable)
      window.webContents.removeListener('destroyed', unavailable)
    }
  }
}
