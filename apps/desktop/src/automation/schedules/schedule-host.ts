import { inboxDelivery } from '@workspace/shared/sessions'
import { ScheduleInputError } from '@workspace/shared/schedules'
import type { CapabilityResources, ConversationResources, ExecutionResources, ProfileScopeResources, TaskApi } from '../../kernel/contracts/profile.ts'
import { LocalOperationError } from '../../storage/local-error.ts'
import type { ScheduleClock } from './schedule-runtime.ts'
import { createScheduleService, type ScheduleBinding, type Schedules } from './schedule-service.ts'

type ScheduleHostResources = Pick<ConversationResources, 'conversations' | 'sessionHeader'> &
  Pick<ProfileScopeResources, 'projectSnapshot' | 'revision'> &
  Pick<TaskApi, 'openTask'> &
  Pick<CapabilityResources, 'scheduleStore'> &
  Pick<ExecutionResources, 'taskControl'>

/** The persisted header remains authoritative when an actor is restored without a live parent. */
export const effectiveScheduleDepth = (resources: Pick<ConversationResources, 'sessionHeader'>, sessionId: string, runtimeDepth: number): number => {
  const header = resources.sessionHeader(sessionId)
  return Math.max(runtimeDepth, header.delegationDepth ?? 0, header.parentSession || header.origin === 'subagent' ? 1 : 0)
}

export const assertScheduleTarget = (resources: ScheduleHostResources, binding: ScheduleBinding): void => {
  if (!resources.projectSnapshot(binding.projectId) || !resources.conversations.identities().some((row) => row.id === binding.sessionId && row.projectId === binding.projectId))
    throw new Error('日程的原会话不可用。')
  if (effectiveScheduleDepth(resources, binding.sessionId, 0) > 0) throw new ScheduleInputError('subagent_session', '子 Agent 不能管理日程。')
  if (resources.conversations.catalog().entries.some((row) => row.id === binding.sessionId && row.archived)) throw new Error('会话已归档。')
}

export const createSchedules = (resources: ScheduleHostResources, options: { clock?: ScheduleClock; allowFakeModel?: boolean | undefined } = {}): Schedules =>
  createScheduleService(resources.scheduleStore, {
    clock: options.clock,
    guard: (): void => {
      resources.revision()
    },
    assertTarget: (binding): void => assertScheduleTarget(resources, binding),
    resolve: async (task) => {
      assertScheduleTarget(resources, task)
      const identity = resources.conversations.identities().find((row) => row.id === task.sessionId)!
      const latest = await resources.openTask(identity.latestTaskId)
      if (latest.agent?.mode === 'fake' && options.allowFakeModel !== true) throw new LocalOperationError('演示会话仅用于开发与测试，不能继续执行。')
      if (!resources.taskControl?.confirmed()) throw new Error('Session activation provider unavailable')
      return {
        followup: (id, text) =>
          resources.taskControl!.send(task.sessionId, {
            id,
            requestId: id,
            source: { kind: 'schedule', id: task.record.id },
            content: text.match(/[\s\S]{1,8000}/g)!.map((part) => ({ kind: 'text' as const, text: part })),
            ...inboxDelivery('followup'),
          }),
        flush: () => resources.conversations.flush(task.sessionId),
      }
    },
  })
