import type { ScheduleHistoryRecord } from '@workspace/shared/schedules'
import { worktreeRemovalBlocker } from '../../capabilities/worktrees/worktree-context.ts'
import type { CapabilityResources, ConversationResources, ExecutionResources, ProfileScopeResources, TaskApi } from '../../kernel/contracts/profile.ts'
import { LocalOperationError } from '../../kernel/errors/domain-error.ts'
import type { ScheduleClock } from './schedule-runtime.ts'
import { scheduleClock } from './schedule-runtime.ts'
import type { Schedules } from './schedule-service.ts'

const MAINTENANCE_INTERVAL_MS = 6 * 60 * 60 * 1000

export interface ScheduleMaintenanceResources
  extends
    Pick<ProfileScopeResources, 'revision' | 'scope'>,
    Pick<ConversationResources, 'conversations'>,
    Pick<TaskApi, 'findTask'>,
    Pick<CapabilityResources, 'worktrees'>,
    Pick<ExecutionResources, 'taskControl'> {
  schedules: Schedules
}

export interface ScheduleMaintenance {
  /** Run one cleanup scan immediately; safe to call from tests or lifecycle activation. */
  run: () => Promise<void>
  resume: () => void
  suspend: () => void
  dispose: () => void
}

const blockedReason = (record: ScheduleHistoryRecord): string => (!record.taskId ? '缺少任务标识，无法安全清理 Worktree。' : '任务标识无效，无法安全清理 Worktree。')

/** Low-frequency background cleanup for recovered worktree bindings; never force-removes dirty or active worktrees. */
export const createScheduleMaintenance = (
  resources: ScheduleMaintenanceResources,
  options: { clock?: ScheduleClock | undefined; intervalMs?: number | undefined; report?: ((error: unknown) => void) | undefined } = {},
): ScheduleMaintenance => {
  const clock = options.clock ?? scheduleClock
  const intervalMs = options.intervalMs ?? MAINTENANCE_INTERVAL_MS
  const report = options.report ?? ((error: unknown): void => console.warn('Schedule worktree maintenance skipped:', error))
  let timer: ReturnType<typeof setTimeout> | undefined
  let active = false
  let initialPending = true
  let disposed = false
  let running = false
  let controller: AbortController | undefined

  const clear = (): void => {
    if (timer !== undefined) clock.clearTimer(timer)
    timer = undefined
  }

  const arm = (delay = intervalMs): void => {
    if (!active || disposed || timer !== undefined) return
    timer = clock.setTimer((): void => {
      timer = undefined
      void scan().finally(() => arm())
    }, delay)
  }

  const updateCleanup = async (record: ScheduleHistoryRecord, state: 'removed' | 'blocked', reason?: string): Promise<void> => {
    if (disposed) return
    await resources.schedules.recordWorktreeCleanup(record.runId, state, reason)
  }

  const scan = async (): Promise<void> => {
    if (disposed || running) return
    running = true
    const abort = new AbortController()
    controller = abort
    try {
      const candidates = await resources.schedules.worktreeCleanupCandidates(clock.now())
      for (const record of candidates) {
        if (disposed || abort.signal.aborted) break
        if (!record.taskId) {
          await updateCleanup(record, 'blocked', blockedReason(record))
          continue
        }
        const conversation = resources.conversations.find(record.taskId)
        if (!resources.findTask(record.taskId) || !conversation) {
          await updateCleanup(record, 'blocked', '结果任务或会话已不存在，无法安全验证 Worktree。')
          continue
        }
        if (!conversation.worktree && !conversation.pendingWorktree) {
          await updateCleanup(record, 'removed')
          continue
        }
        const worktrees = resources.worktrees
        if (!worktrees) {
          await updateCleanup(record, 'blocked', 'Worktree 执行宿主不可用。')
          continue
        }
        const task = resources.findTask(record.taskId)
        const blocker = worktreeRemovalBlocker(conversation, task, record.taskId)
        if (blocker) {
          await updateCleanup(record, 'blocked', blocker)
          continue
        }
        const taskControl = resources.taskControl
        if (!taskControl) {
          await updateCleanup(record, 'blocked', '任务维护不可用，无法安全清理 Worktree。')
          continue
        }
        try {
          const result = await taskControl.maintain(
            record.taskId,
            async (current, signal, admit) => {
              await admit()
              return worktrees.remove(current.taskId, AbortSignal.any([signal, abort.signal]))
            },
            'workspace',
          )
          if (result.removed) await updateCleanup(record, 'removed')
          else {
            const current = resources.conversations.find(record.taskId)
            if (current && !current.worktree && !current.pendingWorktree) await updateCleanup(record, 'removed')
            else await updateCleanup(record, 'blocked', result.reason ?? 'Worktree 未清理。')
          }
        } catch (error: unknown) {
          if (abort.signal.aborted || disposed) break
          await updateCleanup(record, 'blocked', error instanceof LocalOperationError ? error.message : 'Worktree 清理失败，请检查项目授权与 Git 状态后重试。')
        }
      }
    } catch (error: unknown) {
      if (!disposed && !abort.signal.aborted) report(error)
    } finally {
      if (controller === abort) controller = undefined
      running = false
    }
  }

  return {
    run: async (): Promise<void> => {
      if (disposed) return
      active = true
      clear()
      await scan()
    },
    resume: (): void => {
      if (disposed) return
      active = true
      if (initialPending) {
        initialPending = false
        arm(0)
      } else arm()
    },
    suspend: (): void => {
      active = false
      clear()
      controller?.abort()
    },
    dispose: (): void => {
      disposed = true
      active = false
      clear()
      controller?.abort()
      controller = undefined
    },
  }
}
