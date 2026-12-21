import { canonicalJson } from '@workspace/shared/common'
import { ScheduleCreateInput, ScheduleUpdateInput, type ScheduleRecord } from '@workspace/shared/schedules'
import type { TaskState } from '@workspace/shared/tasks'
import type { Static } from 'typebox'
import { assertScheduleTarget } from '../../automation/schedules/schedule-host.ts'
import { LocalOperationError } from '../../storage/local-error.ts'
import { modelRouteState, scheduleCreateConfirmation, scheduleUpdateConfirmation, type TrustedConfirmation } from '../../kernel/policy/index.ts'
import { guardedProfileOperation } from '../guarded-operation.ts'
import type { ProfileController } from '../profile-controller.ts'
import type { CapabilityResources, ConversationResources, ExecutionResources, ModelChatResources, ProfileScopeResources, TaskApi } from '../profile-resources.ts'

type ScheduleActionResources = Pick<ProfileScopeResources, 'assertScope' | 'projectSnapshot' | 'revision'> &
  Pick<ConversationResources, 'conversations' | 'sessionHeader'> &
  Pick<TaskApi, 'findTask' | 'openTask'> &
  Pick<CapabilityResources, 'scheduleStore'> &
  Pick<ExecutionResources, 'taskControl'> &
  Pick<ModelChatResources, 'models'>

const scheduleTarget = (resources: ScheduleActionResources, input: { scopeId: string; generation: string; projectId: string; sessionId: string }, options: { allowFakeModel?: boolean } = {}) => {
  resources.assertScope(input)
  const project = resources.projectSnapshot(input.projectId)
  if (!project) throw new Error('项目不可用。')
  const identity = resources.conversations.identities().find((row): boolean => row.id === input.sessionId && row.projectId === input.projectId)
  if (!identity) throw new Error('会话不可用。')
  assertScheduleTarget(resources, { projectId: input.projectId, sessionId: input.sessionId })
  const root = resources.findTask(identity.rootTaskId)
  const latest = resources.findTask(identity.latestTaskId)
  const mode = root?.agent?.mode ?? latest?.agent?.mode
  if (mode === 'fake' && options.allowFakeModel !== true) throw new LocalOperationError('演示会话仅用于开发与测试，不能继续执行。')
  const sessionId = latest?.agent?.sessionId ?? root?.agent?.sessionId
  return {
    project,
    identity,
    root,
    latest,
    real: mode === 'real',
    ...(sessionId ? { sessionId } : {}),
  }
}

const scheduleRouteState = (resources: ScheduleActionResources, target: { root: TaskState | undefined; latest: TaskState | undefined }) => {
  const planned = resources.models.planSelection(target.latest?.agent?.model ?? target.root?.agent?.model)
  return modelRouteState(resources.models.view().providers, planned.route)
}

export const createScheduleGuarded = async (
  controller: Pick<ProfileController, 'use'>,
  trusted: TrustedConfirmation,
  input: Static<typeof ScheduleCreateInput>,
  options: { allowFakeModel?: boolean } = {},
): Promise<ScheduleRecord> =>
  guardedProfileOperation({
    controller,
    trusted,
    inspect: (resources) => {
      const target = scheduleTarget(resources, input, options)
      if (!resources.schedules) throw new Error('Schedule Host unavailable')
      const base = {
        kind: 'schedule-automation',
        operation: 'create',
        scopeId: input.scopeId,
        generation: input.generation,
        projectId: input.projectId,
        sessionId: input.sessionId,
        latestTaskId: target.identity.latestTaskId,
        request: input.request,
      }
      if (!target.real) return { binding: canonicalJson({ ...base, real: false }) }
      if (!target.project.permissions.modelSend) throw new LocalOperationError('Model send is not authorized')
      const routeState = scheduleRouteState(resources, target)
      return {
        request: scheduleCreateConfirmation({
          project: { id: target.project.id, name: target.project.name },
          conversationId: input.sessionId,
          ...(target.sessionId ? { sessionId: target.sessionId } : {}),
          schedule: input.request,
          route: routeState,
        }),
        binding: canonicalJson({ ...base, real: true, routeState }),
      }
    },
    commit: (resources) => {
      const schedules = resources.schedules
      if (!schedules) throw new Error('Schedule Host unavailable')
      return schedules.create({ projectId: input.projectId, sessionId: input.sessionId }, input.request)
    },
    driftMessage: '会话或模型端点已变化，请刷新后重新确认。',
  })

export const updateScheduleGuarded = async (
  controller: Pick<ProfileController, 'use'>,
  trusted: TrustedConfirmation,
  input: Static<typeof ScheduleUpdateInput>,
  options: { allowFakeModel?: boolean } = {},
): Promise<ScheduleRecord> =>
  guardedProfileOperation({
    controller,
    trusted,
    inspect: (resources) => {
      const target = scheduleTarget(resources, input, options)
      const schedules = resources.schedules
      if (!schedules) throw new Error('Schedule Host unavailable')
      const base = {
        kind: 'schedule-automation',
        operation: 'update',
        scopeId: input.scopeId,
        generation: input.generation,
        projectId: input.projectId,
        sessionId: input.sessionId,
        latestTaskId: target.identity.latestTaskId,
        request: input.request,
      }
      if (!target.real) return { binding: canonicalJson({ ...base, real: false }) }
      const current = schedules.list({ projectId: input.projectId, sessionId: input.sessionId }).tasks.find((row): boolean => row.record.id === input.request.id)?.record
      if (!current || (input.request.prompt === undefined && input.request.change === undefined)) return { binding: canonicalJson({ ...base, real: false, current: current ?? null }) }
      if (!target.project.permissions.modelSend) throw new LocalOperationError('Model send is not authorized')
      const routeState = scheduleRouteState(resources, target)
      return {
        request: scheduleUpdateConfirmation({
          project: { id: target.project.id, name: target.project.name },
          conversationId: input.sessionId,
          ...(target.sessionId ? { sessionId: target.sessionId } : {}),
          current,
          request: input.request,
          route: routeState,
        }),
        binding: canonicalJson({ ...base, real: true, current, routeState }),
      }
    },
    commit: (resources) => {
      const schedules = resources.schedules
      if (!schedules) throw new Error('Schedule Host unavailable')
      return schedules.update({ projectId: input.projectId, sessionId: input.sessionId }, input.request)
    },
    driftMessage: '会话或模型端点已变化，请刷新后重新确认。',
  })
