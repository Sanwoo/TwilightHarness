import { worktreeMethods, type WorktreeView } from '@workspace/shared/sessions'
import { ipcMain, type BrowserWindow } from 'electron'
import type { ProfileController } from '../../kernel/contracts/controller.ts'
import { createIpcRegistration } from '../../platform/ipc/ipc-registration.ts'
import { assertSessionScope } from '../../sessions/session-manager.ts'
import { LocalOperationError } from '../../storage/local-error.ts'

export const registerWorktreeIpc = (controller: ProfileController, window: BrowserWindow, url: string): (() => void) => {
  const registration = createIpcRegistration(ipcMain, window, url)
  registration.method(worktreeMethods.sessionWorktree, async (input): Promise<WorktreeView> => {
    const { work } = await controller.use((resources) => {
      assertSessionScope(resources, input, input.projectId)
      const identity = resources.conversations.identities().find((row) => row.id === input.conversationId && row.projectId === input.projectId)
      if (!identity || !resources.worktrees || !resources.taskControl) throw new LocalOperationError('会话工作区不可用。')
      const worktrees = resources.worktrees
      if (input.action === 'inspect') return { work: worktrees.inspect(identity.latestTaskId) }
      const action = input.action
      return {
        work: resources.taskControl.maintain(
          identity.latestTaskId,
          async (task, signal, admit) => {
            await admit()
            assertSessionScope(resources, input, input.projectId)
            if (action === 'leave') {
              const view = await worktrees.leave(task.taskId, signal)
              await admit()
              return view
            }
            const plan = await worktrees.prepare(task.taskId, action, signal)
            await admit()
            await plan.execute()
            await admit()
            return worktrees.inspect(task.taskId)
          },
          'workspace',
        ),
      }
    })
    const result = await work
    return controller.use((resources) => {
      assertSessionScope(resources, input, input.projectId)
      return result
    })
  })
  return registration.dispose
}
