/**
 * Module: app/automation-api-schedules
 * Responsibility: profile resource-backed implementation of the HTTP API schedule management manager.
 * Boundary: only session/new-session prompt schedules; policy validation/errors are mapped to sanitized HTTP failures.
 */
import { parseDto } from '@workspace/shared/common'
import {
  type ScheduleCreate,
  type ScheduleDirectory,
  type ScheduleNewSessionTarget,
  type ScheduleNewSessionTargetWish,
  type ScheduleTarget,
  type ScheduleTask,
  type ScheduleUpdate,
  type ScheduleWorktree,
  ScheduleCreateSchema,
  ScheduleInputError,
  createScheduleRecord,
  assertScheduleTarget as assertScheduleTargetShape,
  resolveScheduleTiming,
} from '@workspace/shared/schedules'
import { modelRouteState } from '../kernel/policy/model-routes.ts'
import { ScheduleTargetUnavailableError } from '../automation/schedules/schedule-errors.ts'
import { assertScheduleTarget as assertSessionTargetAvailable, assertScheduleWorktree } from '../automation/schedules/schedule-host.ts'
import {
  AutomationApiScheduleError,
  type AutomationApiScheduleCreateBody,
  type AutomationApiScheduleManager,
  type AutomationApiScheduleSummary,
  type AutomationApiScheduleUpdateBody,
} from '../automation/api/automation-api-schedules.ts'
import type { ProfileResources } from './profile-resources-types.ts'
import type { ModelSelection } from '@workspace/shared/capabilities'

function fail(status: number, code: string, message: string): never {
  throw new AutomationApiScheduleError(status, code, message)
}

const translateError = (error: unknown): AutomationApiScheduleError => {
  if (error instanceof AutomationApiScheduleError) return error
  if (error instanceof ScheduleTargetUnavailableError) {
    return new AutomationApiScheduleError(409, 'schedule_unavailable', 'Schedule target is unavailable.')
  }
  const message = error instanceof Error ? error.message : ''
  if (error instanceof ScheduleInputError) {
    if (error.code === 'subagent_session') return new AutomationApiScheduleError(409, 'schedule_unavailable', 'Schedule target is unavailable.')
    if (message.includes('已过期')) return new AutomationApiScheduleError(409, 'schedule_expired', 'Schedule is expired.')
    if (message.includes('最大运行次数') || message.includes('最大执行次数')) {
      return new AutomationApiScheduleError(409, 'schedule_max_runs', 'Schedule reached its maximum runs.')
    }
    return new AutomationApiScheduleError(400, 'invalid_request', 'Schedule request is invalid.')
  }
  if (message === '项目不可用。' || message === '日程不存在。') return new AutomationApiScheduleError(404, 'not_found', 'Schedule not found.')
  if (message.includes('已停用') || message.includes('已结束')) return new AutomationApiScheduleError(409, 'schedule_inactive', 'Schedule is inactive.')
  if (message.includes('已过期')) return new AutomationApiScheduleError(409, 'schedule_expired', 'Schedule is expired.')
  if (message.includes('最大运行次数')) return new AutomationApiScheduleError(409, 'schedule_max_runs', 'Schedule reached its maximum runs.')
  if (message.includes('启动中') || message.includes('正在投递')) return new AutomationApiScheduleError(409, 'schedule_busy', 'Schedule is busy.')
  if (message.includes('已更新') || message.includes('已变化')) return new AutomationApiScheduleError(409, 'schedule_conflict', 'Schedule changed; refresh and retry.')
  if (message.includes('Model send is not authorized')) return new AutomationApiScheduleError(403, 'forbidden', 'Project is not authorized to send model requests.')
  if (message.includes('模型') || message.includes('Worktree') || message.includes('权限') || message.includes('不可用')) {
    return new AutomationApiScheduleError(409, 'schedule_unavailable', 'Schedule target is unavailable.')
  }
  return new AutomationApiScheduleError(500, 'internal_error', 'Schedule operation failed.')
}

const summarize = (task: ScheduleTask): AutomationApiScheduleSummary => {
  const { prompt: _prompt, ...record } = task.record
  if (task.target.kind === 'session') {
    return {
      id: task.record.id,
      projectId: task.projectId,
      title: task.record.title,
      status: task.status,
      target: { kind: 'session', sessionId: task.target.sessionId },
      scheduledAt: task.record.scheduledAt,
      record,
      ...(task.policy !== undefined ? { policy: task.policy } : {}),
      ...(task.completedRuns !== undefined ? { completedRuns: task.completedRuns } : {}),
      pendingLaunch: task.pendingLaunch !== undefined,
    }
  }
  if (task.target.kind !== 'new-session') fail(403, 'schedule_target_forbidden', 'Automation API only manages session or new-session prompt schedules.')
  return {
    id: task.record.id,
    projectId: task.projectId,
    title: task.record.title,
    status: task.status,
    target: {
      kind: 'new-session',
      model: task.target.model,
      ...(task.target.worktree !== undefined ? { worktree: task.target.worktree } : {}),
      ...(task.target.executionPolicy !== undefined ? { executionPolicy: task.target.executionPolicy } : {}),
    },
    scheduledAt: task.record.scheduledAt,
    record,
    ...(task.policy !== undefined ? { policy: task.policy } : {}),
    ...(task.completedRuns !== undefined ? { completedRuns: task.completedRuns } : {}),
    pendingLaunch: task.pendingLaunch !== undefined,
  }
}

type ManageableTask = Omit<ScheduleTask, 'target'> & { target: Extract<ScheduleTarget, { kind: 'session' | 'new-session' }> }

/** Create one manager over the live profile resource holder. */
export const createAutomationApiScheduleManager = (resources: () => ProfileResources): AutomationApiScheduleManager => {
  const services = () => {
    const current = resources()
    current.revision()
    return current
  }
  const schedulesFor = (current: ProfileResources): NonNullable<ProfileResources['schedules']> => {
    if (!current.schedules) fail(503, 'service_unavailable', 'Schedule service is unavailable.')
    return current.schedules
  }
  const projectFor = (current: ProfileResources, projectId: string) => {
    const project = current.projectSnapshot(projectId)
    if (!project) fail(404, 'not_found', 'Project not found.')
    return project
  }
  const assertModelSend = (project: { permissions: { modelSend: boolean } }): void => {
    if (!project.permissions.modelSend) fail(403, 'forbidden', 'Project is not authorized to send model requests.')
  }
  const findTask = (current: ProfileResources, projectId: string, scheduleId: string): ManageableTask => {
    const task = schedulesFor(current)
      .list({ projectId })
      .tasks.find((row) => row.record.id === scheduleId)
    if (!task) fail(404, 'not_found', 'Schedule not found.')
    if (task.target.kind === 'command' || task.target.kind === 'script') {
      fail(403, 'schedule_target_forbidden', 'Automation API only manages session or new-session prompt schedules.')
    }
    return task as ManageableTask
  }
  const refreshed = (current: ProfileResources, projectId: string, scheduleId: string): AutomationApiScheduleSummary => {
    const task = schedulesFor(current)
      .list({ projectId })
      .tasks.find((row) => row.record.id === scheduleId)
    if (!task) fail(404, 'not_found', 'Schedule not found.')
    return summarize(task)
  }
  const routeFor = (current: ProfileResources, model: ModelSelection) => {
    try {
      const planned = current.models.planSelection(model)
      return modelRouteState(current.models.view().providers, planned.route)
    } catch {
      return fail(409, 'model_unavailable', 'Model is unavailable.')
    }
  }
  const assertWorktree = (current: ProfileResources, project: { permissions: { fileAccess: boolean } }, projectId: string, worktree: ScheduleWorktree): void => {
    if (!project.permissions.fileAccess) fail(403, 'forbidden', 'Project file access is not authorized.')
    try {
      assertScheduleWorktree(current, projectId, worktree)
    } catch {
      fail(409, 'schedule_unavailable', 'Worktree repository is unavailable.')
    }
  }
  const assertSessionTargetUsable = (current: ProfileResources, projectId: string, sessionId: string): void => {
    const identity = current.conversations.identities().find((row) => row.id === sessionId && row.projectId === projectId)
    if (!identity) fail(409, 'schedule_unavailable', 'Schedule target is unavailable.')
    try {
      assertSessionTargetAvailable(current, { projectId, sessionId })
    } catch {
      fail(409, 'schedule_unavailable', 'Schedule target is unavailable.')
    }
    const latest = current.findTask(identity.latestTaskId)
    const root = current.findTask(identity.rootTaskId)
    if ((root?.agent?.mode ?? latest?.agent?.mode) !== 'real') fail(409, 'schedule_unavailable', 'Schedule target is unavailable.')
  }
  const createTarget = (current: ProfileResources, projectId: string, input: AutomationApiScheduleCreateBody): ScheduleTarget => {
    if (input.target && input.sessionId) fail(400, 'invalid_request', 'Provide target or sessionId, not both.')
    if (input.target?.kind === 'session') return { kind: 'session', sessionId: input.target.sessionId }
    if (!input.target && input.sessionId) return { kind: 'session', sessionId: input.sessionId }
    const wish = input.target?.kind === 'new-session' ? input.target : undefined
    const selection = wish?.model ?? current.models.view().selection
    if (!selection) fail(409, 'model_unavailable', 'No model is selected.')
    const project = projectFor(current, projectId)
    assertModelSend(project)
    if (wish?.worktree) assertWorktree(current, project, projectId, wish.worktree)
    const target: ScheduleNewSessionTarget = {
      kind: 'new-session',
      model: selection,
      route: routeFor(current, selection),
      ...(wish?.worktree ? { worktree: wish.worktree } : {}),
      ...(wish?.executionPolicy ? { executionPolicy: wish.executionPolicy } : {}),
    }
    try {
      assertScheduleTargetShape(target)
    } catch {
      fail(400, 'invalid_request', 'Schedule request is invalid.')
    }
    return target
  }
  const updateChange = (input: AutomationApiScheduleUpdateBody): ScheduleUpdate['change'] => {
    const selectors = [input.at, input.every_seconds, input.daily, input.weekly, input.cron, input.rrule]
    const flat = selectors.filter((value) => value !== undefined)
    if (input.change !== undefined && flat.length > 0) fail(400, 'invalid_request', 'Provide one timing change.')
    if (flat.length > 1) fail(400, 'invalid_request', 'Provide only one timing selector.')
    if (input.change !== undefined) return input.change
    if (input.at !== undefined) return { kind: 'at', at: input.at }
    if (input.every_seconds !== undefined) return { kind: 'every', every_seconds: input.every_seconds }
    if (input.daily !== undefined) return { kind: 'daily', daily: input.daily }
    if (input.weekly !== undefined) return { kind: 'weekly', weekly: input.weekly }
    if (input.cron !== undefined) return { kind: 'cron', cron: input.cron }
    if (input.rrule !== undefined) return { kind: 'rrule', rrule: input.rrule }
    return undefined
  }

  return {
    list: (projectId, guard) => {
      try {
        const current = services()
        guard?.()
        projectFor(current, projectId)
        const directory: ScheduleDirectory = schedulesFor(current).list({ projectId })
        return {
          revision: directory.revision,
          unreadCount: directory.unreadCount ?? 0,
          schedules: directory.tasks.filter((task) => (task.target.kind === 'session' || task.target.kind === 'new-session') && task.groupId === undefined).map(summarize),
        }
      } catch (error: unknown) {
        throw translateError(error)
      }
    },
    create: async (projectId, input, guard) => {
      try {
        const current = services()
        guard?.()
        const project = projectFor(current, projectId)
        assertModelSend(project)
        const { target: _target, sessionId: _sessionId, ...rest } = input
        const request: ScheduleCreate = parseDto(ScheduleCreateSchema, rest)
        createScheduleRecord('preview', request, Date.now())
        const target = createTarget(current, projectId, input)
        if (target.kind === 'session') assertSessionTargetUsable(current, projectId, target.sessionId)
        guard?.()
        const record = await schedulesFor(current).create({ projectId, target }, request, undefined, guard)
        return refreshed(current, projectId, record.id)
      } catch (error: unknown) {
        throw translateError(error)
      }
    },
    update: async (projectId, scheduleId, input, guard) => {
      try {
        const current = services()
        guard?.()
        const project = projectFor(current, projectId)
        const task = findTask(current, projectId, scheduleId)
        if (task.groupId) fail(409, 'schedule_group', 'Group schedules cannot be managed individually.')
        if (task.pendingLaunch) fail(409, 'schedule_busy', 'Schedule is busy.')
        if (task.status === 'inactive') fail(409, 'schedule_inactive', 'Schedule is inactive.')
        const change = updateChange(input)
        const selectorsPresent = [input.at, input.every_seconds, input.daily, input.weekly, input.cron, input.rrule, input.change].some((value) => value !== undefined)
        if (!selectorsPresent && input.title === undefined && input.prompt === undefined && input.policy === undefined && input.target === undefined) {
          fail(400, 'invalid_request', 'Schedule update is empty.')
        }
        const expected = input.expected ?? { record: task.record, target: task.target }
        let request: ScheduleUpdate = {
          id: scheduleId,
          expected,
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.prompt !== undefined ? { prompt: input.prompt } : {}),
          ...(change !== undefined ? { change } : {}),
          ...(input.policy !== undefined ? { policy: input.policy } : {}),
        }
        let route: ReturnType<typeof routeFor> | undefined
        if (input.target) {
          assertModelSend(project)
          if (task.target.kind === 'session') {
            if (input.target.kind !== 'session') fail(409, 'target_switch', 'Session schedule target cannot change.')
            if (input.target.sessionId !== task.target.sessionId) fail(409, 'target_switch', 'Session schedule target cannot change.')
          } else {
            if (input.target.kind !== 'new-session') fail(409, 'target_switch', 'Schedule target kind cannot change.')
            const model = input.target.model ?? task.target.model
            const worktree = input.target.worktree ?? task.target.worktree
            const executionPolicy = input.target.executionPolicy ?? task.target.executionPolicy
            if (worktree) assertWorktree(current, project, projectId, worktree)
            const wish: ScheduleNewSessionTargetWish = {
              kind: 'new-session',
              model,
              ...(worktree ? { worktree } : {}),
              ...(executionPolicy ? { executionPolicy } : {}),
            }
            try {
              assertScheduleTargetShape({ ...wish, route: task.target.route })
            } catch {
              fail(400, 'invalid_request', 'Schedule request is invalid.')
            }
            route = routeFor(current, model)
            request = { ...request, target: wish }
          }
        } else if (task.target.kind === 'new-session' && (input.prompt !== undefined || change !== undefined)) {
          route = routeFor(current, task.target.model)
        }
        assertModelSend(project)
        if (task.target.kind === 'new-session' && task.target.worktree) {
          assertWorktree(current, project, projectId, task.target.worktree)
        }
        if (task.target.kind === 'session') assertSessionTargetUsable(current, projectId, task.target.sessionId)
        resolveScheduleTiming({ current: task.record, ...(change !== undefined ? { change } : {}) }, Date.now())
        guard?.()
        if (route && task.target.kind === 'new-session') {
          await schedulesFor(current).update({ projectId }, request, { route, guard })
        } else {
          await schedulesFor(current).update({ projectId }, request, { guard })
        }
        return refreshed(current, projectId, scheduleId)
      } catch (error: unknown) {
        throw translateError(error)
      }
    },
    pause: async (projectId, scheduleId, guard) => {
      try {
        const current = services()
        guard?.()
        projectFor(current, projectId)
        const task = findTask(current, projectId, scheduleId)
        if (task.groupId) fail(409, 'schedule_group', 'Group schedules cannot be managed individually.')
        if (task.pendingLaunch) fail(409, 'schedule_busy', 'Schedule is busy.')
        if (task.status !== 'active') fail(409, 'schedule_inactive', 'Schedule is inactive.')
        if (task.record.kind === 'after' || task.record.kind === 'at') fail(409, 'schedule_not_recurring', 'Only recurring schedules can be paused.')
        if (task.target.kind === 'session') assertSessionTargetUsable(current, projectId, task.target.sessionId)
        guard?.()
        const record = await schedulesFor(current).pause({ projectId }, scheduleId, undefined, guard)
        return refreshed(current, projectId, record.id)
      } catch (error: unknown) {
        throw translateError(error)
      }
    },
    resume: async (projectId, scheduleId, guard) => {
      try {
        const current = services()
        guard?.()
        const project = projectFor(current, projectId)
        assertModelSend(project)
        const task = findTask(current, projectId, scheduleId)
        if (task.groupId) fail(409, 'schedule_group', 'Group schedules cannot be managed individually.')
        if (task.pendingLaunch) fail(409, 'schedule_busy', 'Schedule is busy.')
        if (task.status !== 'inactive') fail(409, 'schedule_active', 'Schedule is already active.')
        if (task.record.kind === 'after' || task.record.kind === 'at') fail(409, 'schedule_not_recurring', 'Only recurring schedules can be resumed.')
        const now = Date.now()
        if (task.policy?.expiresAt !== undefined && Date.parse(task.policy.expiresAt) <= now) {
          fail(409, 'schedule_expired', 'Schedule is expired.')
        }
        if (task.policy?.maxRuns !== undefined && (task.completedRuns ?? 0) >= task.policy.maxRuns) {
          fail(409, 'schedule_max_runs', 'Schedule reached its maximum runs.')
        }
        const expected = { record: task.record, target: task.target }
        if (task.target.kind === 'session') {
          assertSessionTargetUsable(current, projectId, task.target.sessionId)
          guard?.()
          const record = await schedulesFor(current).reconfirm({ projectId }, { id: scheduleId, expected }, undefined, guard)
          return refreshed(current, projectId, record.id)
        }
        if (task.target.worktree) assertWorktree(current, project, projectId, task.target.worktree)
        const route = routeFor(current, task.target.model)
        try {
          await current.runtimeKey(current.scope, projectId, task.target.model)
        } catch {
          fail(409, 'model_unavailable', 'Model credentials are unavailable.')
        }
        guard?.()
        const record = await schedulesFor(current).reconfirm({ projectId }, { id: scheduleId, expected, target: { kind: 'new-session', model: task.target.model, route } }, undefined, guard)
        return refreshed(current, projectId, record.id)
      } catch (error: unknown) {
        throw translateError(error)
      }
    },
    delete: async (projectId, scheduleId, guard) => {
      try {
        const current = services()
        guard?.()
        projectFor(current, projectId)
        const task = findTask(current, projectId, scheduleId)
        if (task.groupId) fail(409, 'schedule_group', 'Group schedules cannot be managed individually.')
        if (task.pendingLaunch) fail(409, 'schedule_busy', 'Schedule is busy.')
        guard?.()
        const deleted = await schedulesFor(current).deleteExpected({ projectId }, scheduleId, { record: task.record, target: task.target }, undefined, guard)
        if (!deleted) fail(404, 'not_found', 'Schedule not found.')
        return true
      } catch (error: unknown) {
        throw translateError(error)
      }
    },
  }
}
