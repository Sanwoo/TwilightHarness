import { type TaskInput, type TaskOutput, taskMethods } from '@workspace/shared/tasks'
import { ipcMain, type BrowserWindow } from 'electron'
import type { TrustedConfirmation } from '../../kernel/policy/index.ts'
import { isTrustedDocument } from '../../platform/electron/window-policy.ts'
import type { ProfileController } from '../../kernel/contracts/controller.ts'
import { createIpcRegistration } from '../../platform/ipc/ipc-registration.ts'
import { LocalOperationError, localErrorMessage } from '../../storage/local-error.ts'
import { createLocalTaskGuarded, sendTaskCommandGuarded } from '../../app/privileged-actions/index.ts'
import type { TaskController } from './task-controller.ts'
import { userQuestions } from './user-questions.ts'

const attachTaskReview = (controller: ProfileController, window: BrowserWindow, url: string) => {
  let detach: (() => void) | undefined
  let disposed = false
  const unavailable = (): void => {
    detach?.()
    detach = undefined
  }
  const dispose = (): void => {
    disposed = true
    unavailable()
  }
  const attach = (): void => {
    if (disposed || window.isDestroyed() || !isTrustedDocument(window.webContents.getURL(), url)) return
    void controller
      .use((resources): void => {
        if (disposed || window.isDestroyed() || !isTrustedDocument(window.webContents.getURL(), url)) return
        unavailable()
        detach = userQuestions(resources).attachReviewChannel(() => !disposed && !window.isDestroyed() && !window.webContents.isDestroyed() && isTrustedDocument(window.webContents.getURL(), url))
      })
      .catch((): void => {})
  }
  return { attach, unavailable, dispose }
}

/** Admit fixed commands and local opt-ins only from the authenticated main frame. */
export const registerTaskIpc = (controller: ProfileController, window: BrowserWindow, url: string, trusted: TrustedConfirmation, options: { allowFakeModel: boolean }): (() => void) => {
  const fallback = '任务操作未完成，请检查项目权限、模型配置或本机存储后重试。'
  const registration = createIpcRegistration(ipcMain, window, url, {
    fallback,
    message: (error) => localErrorMessage(error, fallback),
    preserveCause: true,
  })
  const review = attachTaskReview(controller, window, url)
  const navigating = (_event: Electron.Event, _url: string, inPlace: boolean, mainFrame: boolean): void => {
    if (mainFrame && !inPlace) review.unavailable()
  }
  window.webContents.on('did-start-navigation', navigating)
  window.webContents.on('did-finish-load', review.attach)
  window.webContents.on('render-process-gone', review.unavailable)
  window.webContents.on('destroyed', review.dispose)
  review.attach()
  /** Bind one typed action while preserving device permission and scope admission. */
  const bind = <M extends keyof typeof taskMethods>(method: M, action: (control: TaskController, input: TaskInput<M>) => Promise<TaskOutput<M>>): void => {
    registration.method(taskMethods[method], (input): Promise<TaskOutput<M>> =>
      controller.use((resources): Promise<TaskOutput<M>> => {
        resources.assertScope(input)
        if (!resources.taskControl) throw new LocalOperationError('当前任务会话已失效，请刷新工作区后重试。')
        return action(resources.taskControl, input)
      }),
    )
  }
  /** Real-model sends bind the confirmed selection/route in main before and after the trusted prompt. */
  registration.method(taskMethods.createLocalTask, (input) => createLocalTaskGuarded(controller, trusted, input))
  registration.method(taskMethods.sendTaskCommand, (input) => sendTaskCommandGuarded(controller, trusted, input, options))
  bind('confirmTaskSubmission', (control, input) => control.confirmSubmission(input.commandId, input.rejected))
  bind('getTaskView', (control, input) => control.view(input.taskId))
  return (): void => {
    review.dispose()
    registration.dispose()
    if (!window.isDestroyed()) {
      window.webContents.removeListener('did-start-navigation', navigating)
      window.webContents.removeListener('did-finish-load', review.attach)
      window.webContents.removeListener('render-process-gone', review.unavailable)
      window.webContents.removeListener('destroyed', review.dispose)
    }
  }
}
