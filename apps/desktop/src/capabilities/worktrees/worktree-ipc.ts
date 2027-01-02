import { canonicalJson } from '@workspace/shared/common'
import { worktreeMethods, type ProjectWorktreeOptions, type WorktreeBinding, type WorktreeRequest, type WorktreeView } from '@workspace/shared/sessions'
import type { TaskState } from '@workspace/shared/tasks'
import { ipcMain, type BrowserWindow } from 'electron'
import type { ProfileController } from '../../kernel/contracts/controller.ts'
import type { ProfileResourceSet } from '../../kernel/contracts/profile.ts'
import { worktreeRemovalConfirmation, type TrustedConfirmationRequest } from '../../kernel/policy/index.ts'
import { createIpcRegistration } from '../../platform/ipc/ipc-registration.ts'
import { assertSessionScope } from '../../sessions/session-manager.ts'
import { LocalOperationError } from '../../kernel/errors/domain-error.ts'
import { assertWorktreeProjectAccess, worktreeRemovalBlocker } from './worktree-context.ts'
import { assertWorktreeUnshared } from './worktree-operations.ts'

interface RemovalBinding {
  taskId: string
  version: number
  attempt: number
  phase: string
  worktree: WorktreeBinding
}

export const registerWorktreeIpc = (controller: ProfileController, window: BrowserWindow, url: string): (() => void) => {
  const registration = createIpcRegistration(ipcMain, window, url)

  const confirmRemoval = async (request: TrustedConfirmationRequest): Promise<boolean> => {
    const confirmation = await controller.use((resources) => resources.confirmation)
    if (!confirmation?.available()) throw new LocalOperationError('主窗口原生确认不可用，无法移除 Worktree。')
    try {
      return await confirmation.confirm(request)
    } catch (error: unknown) {
      throw new LocalOperationError('主窗口原生确认不可用，无法移除 Worktree。', { cause: error })
    }
  }

  const readRemoval = (resources: ProfileResourceSet, input: WorktreeRequest, requireTerminal: boolean): { task: TaskState; binding: RemovalBinding; record: WorktreeBinding } => {
    assertSessionScope(resources, input, input.projectId)
    assertWorktreeProjectAccess(resources, input.projectId)
    const identity = resources.conversations.identities().find((row) => row.id === input.conversationId && row.projectId === input.projectId)
    if (!identity || !resources.worktrees || !resources.taskControl) throw new LocalOperationError('会话工作区不可用。')
    const task = resources.readTask(identity.latestTaskId)
    if (requireTerminal && task.phase !== 'completed' && task.phase !== 'cancelled') throw new LocalOperationError('任务尚未结束，未清理 Worktree。')
    const conversation = resources.conversations.find(identity.latestTaskId)
    const record = conversation?.worktree
    if (!record || !conversation) throw new LocalOperationError('此会话没有 Worktree。')
    const blocker = worktreeRemovalBlocker(conversation, task, task.taskId)
    if (blocker) throw new LocalOperationError(blocker)
    assertWorktreeUnshared(resources, identity.id, record)
    return { task, binding: { taskId: task.taskId, version: task.version, attempt: task.attempt, phase: task.phase, worktree: record }, record }
  }

  const assertRemovalBinding = (resources: ProfileResourceSet, expected: RemovalBinding): void => {
    const task = resources.readTask(expected.taskId)
    const record = resources.conversations.find(task.taskId)?.worktree
    const current = { taskId: task.taskId, version: task.version, attempt: task.attempt, phase: task.phase, worktree: record ?? null }
    if (canonicalJson(current) !== canonicalJson(expected)) throw new LocalOperationError('任务状态或 Worktree 绑定已改变，请刷新后重试。')
  }

  const inspectView = async (input: WorktreeRequest, taskId: string): Promise<WorktreeView> => {
    const { work } = await controller.use((resources) => {
      assertSessionScope(resources, input, input.projectId)
      if (!resources.worktrees) throw new LocalOperationError('Worktree 服务不可用。')
      const worktrees = resources.worktrees
      return { work: worktrees.inspect(taskId) }
    })
    const view = await work
    return controller.use((resources) => {
      assertSessionScope(resources, input, input.projectId)
      return view
    })
  }

  registration.method(worktreeMethods.worktreeOptions, async (input): Promise<ProjectWorktreeOptions> => {
    const { work } = await controller.use((resources) => {
      assertSessionScope(resources, input, input.projectId)
      const worktrees = resources.worktrees
      if (!worktrees?.projectOptions) throw new LocalOperationError('Worktree 服务不可用。')
      return { work: worktrees.projectOptions(input.projectId) }
    })
    const options = await work
    return controller.use((resources) => {
      assertSessionScope(resources, input, input.projectId)
      return options
    })
  })

  registration.method(worktreeMethods.sessionWorktree, async (input): Promise<WorktreeView> => {
    if (input.action === 'remove') {
      const initial = await controller.use((resources) => readRemoval(resources, input, true))
      const confirmed = await confirmRemoval(worktreeRemovalConfirmation({ path: initial.record.path, branch: initial.record.branch }))
      if (!confirmed) return inspectView(input, initial.task.taskId)
      const decision = await controller.use((resources) => {
        const current = readRemoval(resources, input, false)
        if (canonicalJson(current.binding) !== canonicalJson(initial.binding)) throw new LocalOperationError('任务状态或 Worktree 绑定已改变，请刷新后重试。')
        const worktrees = resources.worktrees!
        const taskControl = resources.taskControl!
        return {
          work: taskControl.maintain(
            current.task.taskId,
            async (task, signal, admit) => {
              await admit()
              assertSessionScope(resources, input, input.projectId)
              assertWorktreeProjectAccess(resources, input.projectId)
              assertRemovalBinding(resources, initial.binding)
              const removed = await worktrees.remove(task.taskId, signal, { expected: initial.binding.worktree })
              if (removed.removed) return { kind: 'done' as const, view: await worktrees.inspect(task.taskId) }
              if (!removed.forceRequired) throw new LocalOperationError(removed.reason ?? '未能移除 Worktree。')
              const record = resources.conversations.find(task.taskId)?.worktree
              if (!record) throw new LocalOperationError('会话没有可移除的 Worktree。')
              return {
                kind: 'confirm' as const,
                binding: { taskId: task.taskId, version: task.version, attempt: task.attempt, phase: task.phase, worktree: record },
                path: record.path,
                branch: record.branch,
                reason: removed.reason ?? 'Worktree 存在本地修改或未合并提交。',
              }
            },
            'workspace',
          ),
        }
      })
      const outcome = await decision.work
      if (outcome.kind === 'done')
        return controller.use((resources) => {
          assertSessionScope(resources, input, input.projectId)
          return outcome.view
        })
      const forcedConfirmed = await confirmRemoval(worktreeRemovalConfirmation({ path: outcome.path, branch: outcome.branch, reason: outcome.reason, mode: 'force' }))
      if (!forcedConfirmed) return inspectView(input, outcome.binding.taskId)
      const forced = await controller.use((resources) => {
        const current = readRemoval(resources, input, false)
        if (canonicalJson(current.binding) !== canonicalJson(outcome.binding)) throw new LocalOperationError('任务状态或 Worktree 绑定已改变，请刷新后重试。')
        const worktrees = resources.worktrees!
        const taskControl = resources.taskControl!
        return {
          work: taskControl.maintain(
            outcome.binding.taskId,
            async (task, signal, admit) => {
              await admit()
              assertSessionScope(resources, input, input.projectId)
              assertWorktreeProjectAccess(resources, input.projectId)
              assertRemovalBinding(resources, outcome.binding)
              const removed = await worktrees.remove(task.taskId, signal, { force: true, expected: outcome.binding.worktree })
              if (!removed.removed) throw new LocalOperationError(removed.reason ?? 'Worktree 移除失败。')
              return worktrees.inspect(task.taskId)
            },
            'workspace',
          ),
        }
      })
      const view = await forced.work
      return controller.use((resources) => {
        assertSessionScope(resources, input, input.projectId)
        return view
      })
    }
    const { work } = await controller.use((resources) => {
      assertSessionScope(resources, input, input.projectId)
      const identity = resources.conversations.identities().find((row) => row.id === input.conversationId && row.projectId === input.projectId)
      if (!identity || !resources.worktrees || !resources.taskControl) throw new LocalOperationError('会话工作区不可用。')
      const worktrees = resources.worktrees
      const action = input.action
      if (action === 'inspect') return { work: worktrees.inspect(identity.latestTaskId) }
      if (action === 'remove') throw new LocalOperationError('移除 Worktree 需使用专用流程。')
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
