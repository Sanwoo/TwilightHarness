import { canonicalJson } from '@workspace/shared/common'
import {
  type ScheduleCleanupWorktreeInput,
  type ScheduleCommandTarget,
  type ScheduleCreate,
  type ScheduleCreateInput,
  type ScheduleDirectory,
  type ScheduleEventTrigger,
  type ScheduleEventTarget,
  type ScheduleEventTriggerCreateInput,
  type ScheduleEventTriggerDeleteInput,
  type ScheduleEventTriggerUpdateInput,
  type ScheduleExecutionPolicy,
  type ScheduleGroupCreateInput,
  type ScheduleGroupDeleteInput,
  type ScheduleGroupGetInput,
  type ScheduleGroupUpdateInput,
  type ScheduleHistoryWorktree,
  type ScheduleNewSessionTarget,
  type SchedulePolicy,
  type ScheduleReconfirmInput,
  type ScheduleRecord,
  type ScheduleRun,
  type ScheduleRunInput,
  type ScheduleScriptTarget,
  type ScheduleTarget,
  type ScheduleTask,
  type ScheduleTargetWish,
  type ScheduleUpdate,
  type ScheduleUpdateInput,
  type ScheduleWorktree,
  SCHEDULE_EVENT_FILTER_MAX_LENGTH,
  ScheduleInputError,
  assertScheduleTarget,
  createScheduleRecord,
  isRecurringScheduleRecord,
  renewRecurringScheduleRecord,
  resolveScheduleTiming,
} from '@workspace/shared/schedules'
import type { WorktreeBinding } from '@workspace/shared/sessions'
import type { TaskState } from '@workspace/shared/tasks'
import type { Static } from 'typebox'
import { assertScheduleTarget as assertScheduleSessionTarget, assertScheduleWorktree } from '../../automation/schedules/schedule-host.ts'
import { worktreeRemovalBlocker } from '../../capabilities/worktrees/worktree-context.ts'
import { applyPolicyUpdate, assertProcessTargetPolicy, normalizeEventPolicyInput, normalizeSchedulePolicyInput } from '../../automation/schedules/schedule-policy-rules.ts'
import { LocalOperationError } from '../../storage/local-error.ts'
import {
  modelRouteState,
  scheduleCommandCreateConfirmation,
  scheduleCommandReconfirmConfirmation,
  scheduleCommandUpdateConfirmation,
  scheduleCreateConfirmation,
  scheduleEventTriggerConfirmation,
  scheduleEventTriggerDeleteConfirmation,
  scheduleGroupCreateConfirmation,
  scheduleGroupDeleteConfirmation,
  scheduleGroupUpdateConfirmation,
  scheduleNewSessionCreateConfirmation,
  scheduleNewSessionUpdateConfirmation,
  scheduleReconfirmConfirmation,
  scheduleRunConfirmation,
  scheduleScriptCreateConfirmation,
  scheduleScriptReconfirmConfirmation,
  scheduleScriptUpdateConfirmation,
  scheduleSessionReconfirmConfirmation,
  scheduleUpdateConfirmation,
  scheduleWorktreeCleanupConfirmation,
  type ConfirmedModelRouteDisplay,
  type TrustedConfirmation,
} from '../../kernel/policy/index.ts'
import { guardedProfileOperation, requireConfirmation } from '../guarded-operation.ts'
import type { ProfileController } from '../profile-controller.ts'
import type { CapabilityResources, ConversationResources, ExecutionResources, ModelChatResources, ProfileScopeResources, TaskApi, WorkspaceResources } from '../profile-resources.ts'

type ScheduleActionResources = Pick<ProfileScopeResources, 'assertScope' | 'projectSnapshot' | 'revision' | 'scope'> &
  Pick<ConversationResources, 'conversations' | 'sessionHeader'> &
  Pick<TaskApi, 'findTask' | 'openTask'> &
  Pick<CapabilityResources, 'scheduleStore' | 'schedules' | 'worktrees' | 'mcp' | 'mcpSettings' | 'processHost'> &
  Pick<ExecutionResources, 'taskControl'> &
  Pick<ModelChatResources, 'models' | 'runtimeKey'> &
  Pick<WorkspaceResources, 'workspace'>

const scheduleTarget = (resources: ScheduleActionResources, input: { scopeId: string; generation: string; projectId: string; sessionId: string }, options: { allowFakeModel?: boolean } = {}) => {
  resources.assertScope(input)
  const project = resources.projectSnapshot(input.projectId)
  if (!project) throw new Error('项目不可用。')
  const identity = resources.conversations.identities().find((row): boolean => row.id === input.sessionId && row.projectId === input.projectId)
  if (!identity) throw new Error('会话不可用。')
  assertScheduleSessionTarget(resources, { projectId: input.projectId, sessionId: input.sessionId })
  const root = resources.findTask(identity.rootTaskId)
  const latest = resources.findTask(identity.latestTaskId)
  const mode = root?.agent?.mode ?? latest?.agent?.mode
  if (options.allowFakeModel !== true) {
    if (mode === 'fake') throw new LocalOperationError('演示会话仅用于开发与测试，不能继续执行。')
    if (mode !== 'real') throw new LocalOperationError('会话不是已确认的真实模型会话，不能管理自动发送请求的日程。')
  }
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

const scheduleRouteState = (resources: ScheduleActionResources, target: { root: TaskState | undefined; latest: TaskState | undefined }): ConfirmedModelRouteDisplay => {
  const planned = resources.models.planSelection(target.latest?.agent?.model ?? target.root?.agent?.model)
  return modelRouteState(resources.models.view().providers, planned.route)
}

const routeStateForModel = (resources: ScheduleActionResources, model: ScheduleNewSessionTarget['model']): ConfirmedModelRouteDisplay => {
  const planned = resources.models.planSelection(model)
  return modelRouteState(resources.models.view().providers, planned.route)
}

const projectFor = (resources: ScheduleActionResources, input: { scopeId: string; generation: string; projectId: string }) => {
  resources.assertScope(input)
  const project = resources.projectSnapshot(input.projectId)
  if (!project) throw new Error('项目不可用。')
  return project
}

const assertNewSessionModelSend = (project: { permissions: { modelSend: boolean } }): void => {
  if (!project.permissions.modelSend) throw new LocalOperationError('Model send is not authorized')
}

const previewCreateAt = (request: ScheduleCreate): string => createScheduleRecord('preview', request, Date.now()).scheduledAt

const previewUpdateAt = (current: ScheduleRecord, request: ScheduleUpdate): string => {
  const { timing } = resolveScheduleTiming({ current, ...(request.change !== undefined ? { change: request.change } : {}) }, Date.now())
  return timing.scheduledAt
}

const validatePolicy = (policy: SchedulePolicy | undefined): SchedulePolicy | undefined => {
  try {
    return normalizeSchedulePolicyInput(policy, Date.now())
  } catch (error: unknown) {
    if (error instanceof ScheduleInputError) throw new LocalOperationError(error.message)
    throw error
  }
}

const nextPolicyFor = (current: SchedulePolicy | undefined, request: ScheduleUpdate): SchedulePolicy | undefined => {
  try {
    return applyPolicyUpdate(current, request.policy, Date.now())
  } catch (error: unknown) {
    if (error instanceof ScheduleInputError) throw new LocalOperationError(error.message)
    throw error
  }
}

const validateEventPolicy = (policy: SchedulePolicy | undefined): SchedulePolicy | undefined => {
  try {
    return normalizeEventPolicyInput(policy, Date.now())
  } catch (error: unknown) {
    if (error instanceof ScheduleInputError) throw new LocalOperationError(error.message)
    throw error
  }
}

const assertPolicyTarget = (target: ScheduleTarget, policy: SchedulePolicy | undefined): void => {
  try {
    assertProcessTargetPolicy(target, policy)
  } catch (error: unknown) {
    if (error instanceof ScheduleInputError) throw new LocalOperationError(error.message)
    throw error
  }
}

const commandTargetFromWish = (target: ScheduleCommandTarget): ScheduleCommandTarget => ({
  kind: 'command',
  ...(target.cwd !== undefined ? { cwd: target.cwd } : {}),
  timeoutSeconds: target.timeoutSeconds,
  permissionPreset: target.permissionPreset,
})

const scriptTargetFromWish = (target: ScheduleScriptTarget): ScheduleScriptTarget => ({
  kind: 'script',
  timeoutSeconds: target.timeoutSeconds,
  permissionPreset: target.permissionPreset,
})

const assertCommandTarget = (resources: ScheduleActionResources, project: { permissions: { fileAccess: boolean } }, target: ScheduleCommandTarget): void => {
  if (!project.permissions.fileAccess) throw new LocalOperationError('文件访问权限未授权，不能管理固定命令日程。')
  if (!resources.processHost) throw new LocalOperationError('进程执行宿主不可用。')
  if (target.cwd !== undefined && (target.cwd.includes('\0') || target.cwd.trim() !== target.cwd)) {
    throw new LocalOperationError('固定命令工作目录不能包含空字符或首尾空白。')
  }
  assertPolicyTarget(target, undefined)
  assertScheduleTarget(target)
}

const assertScriptTarget = (resources: ScheduleActionResources, project: { permissions: { fileAccess: boolean } }, target: ScheduleScriptTarget): void => {
  if (!project.permissions.fileAccess) throw new LocalOperationError('文件访问权限未授权，不能管理固定脚本日程。')
  if (!resources.processHost) throw new LocalOperationError('进程执行宿主不可用。')
  assertPolicyTarget(target, undefined)
  assertScheduleTarget(target)
}

const commandDefaultCwd = (project: { folder?: { path?: string } | null }): string | undefined => project.folder?.path

const assertWorktreePermission = (resources: ScheduleActionResources, projectId: string, worktree: ScheduleWorktree): void => {
  assertScheduleWorktree(resources, projectId, worktree)
}

const mcpRevision = (resources: ScheduleActionResources): number => resources.mcp?.view().revision ?? resources.mcpSettings.view().revision

const assertMcpServer = (resources: ScheduleActionResources, serverName: string): void => {
  const matches = (server: { serverName: string; enabled: boolean }): boolean => server.serverName === serverName && server.enabled
  const mcp = resources.mcp
  const exists = mcp ? mcp.view().servers.some(matches) || mcp.pluginServers().some(matches) : resources.mcpSettings.view().servers.some(matches) || resources.mcpSettings.pluginServers().some(matches)
  if (!exists) throw new LocalOperationError('MCP 服务器不存在或未启用。')
}

const isCommandTarget = (target: { kind?: string } | undefined): target is ScheduleCommandTarget => target?.kind === 'command'
const isScriptTarget = (target: { kind?: string } | undefined): target is ScheduleScriptTarget => target?.kind === 'script'
const persistedTargetWish = (target: ScheduleEventTarget): ScheduleTargetWish => {
  if (target.kind === 'session') return { kind: 'session', sessionId: target.sessionId }
  if (target.kind === 'command') {
    return {
      kind: 'command',
      ...(target.cwd !== undefined ? { cwd: target.cwd } : {}),
      timeoutSeconds: target.timeoutSeconds,
      permissionPreset: target.permissionPreset,
    }
  }
  if (target.kind === 'script') return { kind: 'script', timeoutSeconds: target.timeoutSeconds, permissionPreset: target.permissionPreset }
  return {
    kind: 'new-session',
    model: target.model,
    ...(target.worktree ? { worktree: target.worktree } : {}),
    ...(target.executionPolicy ? { executionPolicy: target.executionPolicy } : {}),
  }
}

const validateEventTriggerContent = (input: { title: string; prompt: string; serverName: string; method: string; filter?: unknown }): void => {
  if (!input.title.trim() || input.title !== input.title.trim()) throw new LocalOperationError('事件触发器名称不能为空且首尾不能有空白。')
  if (!input.prompt.trim() || input.prompt !== input.prompt.trim()) throw new LocalOperationError('事件触发器提示词不能为空且首尾不能有空白。')
  if (!input.serverName.trim() || input.serverName !== input.serverName.trim()) throw new LocalOperationError('MCP 服务器名称不能为空且首尾不能有空白。')
  if (!input.method.trim() || input.method !== input.method.trim()) throw new LocalOperationError('MCP 通知方法不能为空且首尾不能有空白。')
  if (input.filter !== undefined && canonicalJson(input.filter).length > SCHEDULE_EVENT_FILTER_MAX_LENGTH) throw new LocalOperationError('事件过滤条件过长。')
}

const resolveTargetWish = (
  resources: ScheduleActionResources,
  input: { scopeId: string; generation: string; projectId: string },
  wish: ScheduleTargetWish,
  options: { allowFakeModel?: boolean } = {},
): { project: ReturnType<typeof projectFor>; target: ScheduleEventTarget; route?: ConfirmedModelRouteDisplay; conversationId?: string; sessionId?: string } => {
  if (isCommandTarget(wish)) {
    const project = projectFor(resources, input)
    const target = commandTargetFromWish(wish)
    assertCommandTarget(resources, project, target)
    return { project, target }
  }
  if (isScriptTarget(wish)) {
    const project = projectFor(resources, input)
    const target = scriptTargetFromWish(wish)
    assertScriptTarget(resources, project, target)
    return { project, target }
  }
  if (wish.kind === 'session') {
    const target = scheduleTarget(resources, { ...input, sessionId: wish.sessionId }, options)
    assertNewSessionModelSend(target.project)
    const route = scheduleRouteState(resources, target)
    return { project: target.project, target: { kind: 'session', sessionId: wish.sessionId }, route, conversationId: wish.sessionId, ...(target.sessionId ? { sessionId: target.sessionId } : {}) }
  }
  const project = projectFor(resources, input)
  assertNewSessionModelSend(project)
  if (wish.worktree) assertWorktreePermission(resources, input.projectId, wish.worktree)
  const route = routeStateForModel(resources, wish.model)
  const target: ScheduleEventTarget = {
    kind: 'new-session',
    model: wish.model,
    route,
    ...(wish.worktree ? { worktree: wish.worktree } : {}),
    ...(wish.executionPolicy ? { executionPolicy: wish.executionPolicy } : {}),
  }
  assertScheduleTarget(target)
  return { project, target, route }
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
      const policy = validatePolicy(input.request.policy)
      const nextAt = previewCreateAt(input.request)
      if (input.target.kind === 'command') {
        const project = projectFor(resources, input)
        if (!project.permissions.fileAccess) throw new LocalOperationError('文件访问权限未授权，不能创建固定命令日程。')
        if (!resources.schedules) throw new Error('Schedule Host unavailable')
        const target = commandTargetFromWish(input.target)
        assertCommandTarget(resources, project, target)
        assertPolicyTarget(target, policy)
        const base = {
          kind: 'schedule-automation',
          operation: 'create',
          scopeId: input.scopeId,
          generation: input.generation,
          projectId: input.projectId,
          target,
          request: input.request,
          revision: resources.revision(),
        }
        return {
          request: scheduleCommandCreateConfirmation({
            project: { id: project.id, name: project.name },
            schedule: input.request,
            target,
            defaultCwd: commandDefaultCwd(project),
            permissions: project.permissions,
            nextAt,
          }),
          binding: canonicalJson({ ...base, permissions: project.permissions, processHost: Boolean(resources.processHost) }),
        }
      }
      if (input.target.kind === 'script') {
        const project = projectFor(resources, input)
        if (!resources.schedules) throw new Error('Schedule Host unavailable')
        const target = scriptTargetFromWish(input.target)
        assertScriptTarget(resources, project, target)
        assertPolicyTarget(target, policy)
        const base = {
          kind: 'schedule-automation',
          operation: 'create',
          scopeId: input.scopeId,
          generation: input.generation,
          projectId: input.projectId,
          target,
          request: input.request,
          revision: resources.revision(),
        }
        return {
          request: scheduleScriptCreateConfirmation({
            project: { id: project.id, name: project.name },
            schedule: input.request,
            target,
            defaultCwd: commandDefaultCwd(project),
            permissions: project.permissions,
            nextAt,
          }),
          binding: canonicalJson({ ...base, permissions: project.permissions, processHost: Boolean(resources.processHost) }),
        }
      }
      if (input.target.kind === 'session') {
        const target = scheduleTarget(resources, { ...input, sessionId: input.target.sessionId }, options)
        if (!resources.schedules) throw new Error('Schedule Host unavailable')
        const base = {
          kind: 'schedule-automation',
          operation: 'create',
          scopeId: input.scopeId,
          generation: input.generation,
          projectId: input.projectId,
          target: input.target,
          latestTaskId: target.identity.latestTaskId,
          request: input.request,
          revision: resources.revision(),
        }
        if (!target.real) return { binding: canonicalJson({ ...base, real: false }) }
        assertNewSessionModelSend(target.project)
        const routeState = scheduleRouteState(resources, target)
        return {
          request: scheduleCreateConfirmation({
            project: { id: target.project.id, name: target.project.name },
            conversationId: input.target.sessionId,
            ...(target.sessionId ? { sessionId: target.sessionId } : {}),
            schedule: input.request,
            route: routeState,
            nextAt,
          }),
          binding: canonicalJson({ ...base, real: true, routeState, permissions: target.project.permissions }),
        }
      }
      const project = projectFor(resources, input)
      if (!resources.schedules) throw new Error('Schedule Host unavailable')
      assertNewSessionModelSend(project)
      if (input.target.worktree) assertWorktreePermission(resources, input.projectId, input.target.worktree)
      const routeState = routeStateForModel(resources, input.target.model)
      const target: ScheduleTarget = {
        kind: 'new-session',
        model: input.target.model,
        route: routeState,
        ...(input.target.worktree ? { worktree: input.target.worktree } : {}),
        ...(input.target.executionPolicy ? { executionPolicy: input.target.executionPolicy } : {}),
      }
      assertScheduleTarget(target)
      assertPolicyTarget(target, policy)
      const base = {
        kind: 'schedule-automation',
        operation: 'create',
        scopeId: input.scopeId,
        generation: input.generation,
        projectId: input.projectId,
        target: input.target,
        request: input.request,
        revision: resources.revision(),
      }
      return {
        request: scheduleNewSessionCreateConfirmation({
          project: { id: project.id, name: project.name },
          schedule: input.request,
          model: input.target.model,
          route: routeState,
          ...(input.target.worktree ? { worktree: input.target.worktree } : {}),
          ...(input.target.executionPolicy ? { executionPolicy: input.target.executionPolicy } : {}),
          nextAt,
        }),
        binding: canonicalJson({ ...base, real: true, routeState, permissions: project.permissions }),
      }
    },
    commit: (resources) => {
      const schedules = resources.schedules
      if (!schedules) throw new Error('Schedule Host unavailable')
      if (input.target.kind === 'command') {
        const project = projectFor(resources, input)
        const target = commandTargetFromWish(input.target)
        assertCommandTarget(resources, project, target)
        return schedules.create({ projectId: input.projectId, target }, input.request)
      }
      if (input.target.kind === 'script') {
        const project = projectFor(resources, input)
        const target = scriptTargetFromWish(input.target)
        assertScriptTarget(resources, project, target)
        return schedules.create({ projectId: input.projectId, target }, input.request)
      }
      if (input.target.kind === 'session') return schedules.createSession({ projectId: input.projectId, sessionId: input.target.sessionId }, input.request)
      const routeState = routeStateForModel(resources, input.target.model)
      return schedules.create(
        {
          projectId: input.projectId,
          target: {
            kind: 'new-session',
            model: input.target.model,
            route: routeState,
            ...(input.target.worktree ? { worktree: input.target.worktree } : {}),
            ...(input.target.executionPolicy ? { executionPolicy: input.target.executionPolicy } : {}),
          },
        },
        input.request,
      )
    },
    driftMessage:
      input.target.kind === 'session'
        ? '会话或模型端点已变化，请刷新后重新确认。'
        : input.target.kind === 'command' || input.target.kind === 'script'
          ? '项目、文件访问权限或进程宿主已变化，请刷新后重新确认。'
          : '项目、模型端点或权限已变化，请刷新后重新确认。',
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
      const project = projectFor(resources, input)
      const schedules = resources.schedules
      if (!schedules) throw new Error('Schedule Host unavailable')
      const task = schedules.list({ projectId: input.projectId }).tasks.find((row): boolean => row.record.id === input.request.id)
      const base = {
        kind: 'schedule-automation',
        operation: 'update',
        scopeId: input.scopeId,
        generation: input.generation,
        projectId: input.projectId,
        request: input.request,
        revision: resources.revision(),
      }
      if (!task) return { binding: canonicalJson({ ...base, real: false, current: null }) }
      if (task.groupId) throw new LocalOperationError('多项目日程不能单独修改，请使用更新日程组。')
      if (task.pendingLaunch) throw new LocalOperationError('仍有启动中的运行，请稍后再试。')
      if (task.status === 'inactive') throw new LocalOperationError('日程已结束，请新建日程。')
      const nextPolicy = nextPolicyFor(task.policy, input.request)
      const policyChanged = canonicalJson(task.policy ?? null) !== canonicalJson(nextPolicy ?? null)
      if (task.target.kind === 'command') {
        if (!project.permissions.fileAccess) throw new LocalOperationError('文件访问权限未授权，不能管理固定命令日程。')
        if (!resources.processHost) throw new LocalOperationError('进程执行宿主不可用。')
        if (input.request.target && input.request.target.kind !== 'command') throw new LocalOperationError('日程目标类型不能切换。')
        const nextTarget = input.request.target?.kind === 'command' ? commandTargetFromWish(input.request.target) : task.target
        assertCommandTarget(resources, project, nextTarget)
        assertPolicyTarget(nextTarget, nextPolicy)
        const targetChanged = canonicalJson(nextTarget) !== canonicalJson(task.target)
        const nextAt = previewUpdateAt(task.record, input.request)
        const needsConfirmation = input.request.prompt !== undefined || input.request.change !== undefined || targetChanged || policyChanged
        if (!needsConfirmation)
          return {
            binding: canonicalJson({
              ...base,
              real: false,
              currentTask: task,
              nextTarget,
              nextPolicy: nextPolicy ?? null,
              permissions: project.permissions,
              processHost: Boolean(resources.processHost),
            }),
          }
        return {
          request: scheduleCommandUpdateConfirmation({
            project: { id: project.id, name: project.name },
            currentRecord: task.record,
            currentTarget: task.target,
            currentPolicy: task.policy,
            request: input.request,
            nextTarget,
            nextPolicy,
            permissions: project.permissions,
            defaultCwd: commandDefaultCwd(project),
            nextAt,
          }),
          binding: canonicalJson({
            ...base,
            real: true,
            currentTask: task,
            nextTarget,
            nextPolicy: nextPolicy ?? null,
            routeState: null,
            permissions: project.permissions,
            processHost: Boolean(resources.processHost),
          }),
        }
      }
      if (task.target.kind === 'script') {
        if (!project.permissions.fileAccess) throw new LocalOperationError('文件访问权限未授权，不能管理固定脚本日程。')
        if (!resources.processHost) throw new LocalOperationError('进程执行宿主不可用。')
        if (input.request.target && input.request.target.kind !== 'script') throw new LocalOperationError('日程目标类型不能切换。')
        const nextTarget = input.request.target?.kind === 'script' ? scriptTargetFromWish(input.request.target) : task.target
        assertScriptTarget(resources, project, nextTarget)
        assertPolicyTarget(nextTarget, nextPolicy)
        const targetChanged = canonicalJson(nextTarget) !== canonicalJson(task.target)
        const nextAt = previewUpdateAt(task.record, input.request)
        const needsConfirmation = input.request.prompt !== undefined || input.request.change !== undefined || targetChanged || policyChanged
        if (!needsConfirmation)
          return {
            binding: canonicalJson({
              ...base,
              real: false,
              currentTask: task,
              nextTarget,
              nextPolicy: nextPolicy ?? null,
              permissions: project.permissions,
              processHost: Boolean(resources.processHost),
            }),
          }
        return {
          request: scheduleScriptUpdateConfirmation({
            project: { id: project.id, name: project.name },
            currentRecord: task.record,
            currentTarget: task.target,
            currentPolicy: task.policy,
            request: input.request,
            nextTarget,
            nextPolicy,
            permissions: project.permissions,
            defaultCwd: commandDefaultCwd(project),
            nextAt,
          }),
          binding: canonicalJson({
            ...base,
            real: true,
            currentTask: task,
            nextTarget,
            nextPolicy: nextPolicy ?? null,
            routeState: null,
            permissions: project.permissions,
            processHost: Boolean(resources.processHost),
          }),
        }
      }
      if (task.target.kind === 'session') {
        assertNewSessionModelSend(project)
        const target = scheduleTarget(resources, { ...input, sessionId: task.target.sessionId }, options)
        const nextAt = previewUpdateAt(task.record, input.request)
        const needsConfirmation = input.request.prompt !== undefined || input.request.change !== undefined || policyChanged
        if (!needsConfirmation)
          return {
            binding: canonicalJson({
              ...base,
              real: false,
              currentTask: task,
              nextPolicy: nextPolicy ?? null,
              latestTaskId: target.identity.latestTaskId,
            }),
          }
        if (!target.real)
          return {
            binding: canonicalJson({
              ...base,
              real: false,
              currentTask: task,
              nextPolicy: nextPolicy ?? null,
              latestTaskId: target.identity.latestTaskId,
              fake: true,
            }),
          }
        const routeState = scheduleRouteState(resources, target)
        return {
          request: scheduleUpdateConfirmation({
            project: { id: target.project.id, name: target.project.name },
            conversationId: task.target.sessionId,
            ...(target.sessionId ? { sessionId: target.sessionId } : {}),
            current: task.record,
            currentPolicy: task.policy,
            request: input.request,
            route: routeState,
            nextPolicy,
            nextAt,
          }),
          binding: canonicalJson({
            ...base,
            real: true,
            currentTask: task,
            nextPolicy: nextPolicy ?? null,
            latestTaskId: target.identity.latestTaskId,
            routeState,
            permissions: target.project.permissions,
          }),
        }
      }
      assertNewSessionModelSend(project)
      const wish =
        input.request.target ??
        ({
          kind: 'new-session' as const,
          model: task.target.model,
          ...(task.target.worktree ? { worktree: task.target.worktree } : {}),
          ...(task.target.executionPolicy ? { executionPolicy: task.target.executionPolicy } : {}),
        } as const)
      if (wish.kind !== 'new-session') throw new LocalOperationError('日程目标类型不能切换。')
      if (wish.worktree) assertWorktreePermission(resources, input.projectId, wish.worktree)
      const routeState = routeStateForModel(resources, wish.model)
      const targetChanged =
        input.request.target !== undefined &&
        (canonicalJson(wish.model) !== canonicalJson(task.target.model) ||
          canonicalJson(wish.worktree ?? null) !== canonicalJson(task.target.worktree ?? null) ||
          canonicalJson(wish.executionPolicy ?? null) !== canonicalJson(task.target.executionPolicy ?? null))
      if (task.groupId && targetChanged) throw new LocalOperationError('多项目日程不能单独修改目标，请使用组更新。')
      const rebindRoute = task.groupId ? false : input.request.prompt !== undefined || input.request.change !== undefined || targetChanged
      const nextTarget: ScheduleNewSessionTarget = {
        kind: 'new-session',
        model: wish.model,
        route: rebindRoute ? routeState : task.target.route,
        ...(wish.worktree ? { worktree: wish.worktree } : {}),
        ...(wish.executionPolicy ? { executionPolicy: wish.executionPolicy } : {}),
      }
      assertScheduleTarget(nextTarget)
      assertPolicyTarget(nextTarget, nextPolicy)
      const needsConfirmation = input.request.prompt !== undefined || input.request.change !== undefined || targetChanged || policyChanged
      const nextAt = previewUpdateAt(task.record, input.request)
      if (!needsConfirmation)
        return {
          binding: canonicalJson({
            ...base,
            real: false,
            currentTask: task,
            nextTarget,
            nextPolicy: nextPolicy ?? null,
            routeState,
            permissions: project.permissions,
          }),
        }
      return {
        request: scheduleNewSessionUpdateConfirmation({
          project: { id: project.id, name: project.name },
          currentRecord: task.record,
          currentTarget: task.target,
          currentPolicy: task.policy,
          request: input.request,
          nextTarget,
          nextPolicy,
          nextAt,
        }),
        binding: canonicalJson({
          ...base,
          real: true,
          currentTask: task,
          nextTarget,
          nextPolicy: nextPolicy ?? null,
          routeState,
          permissions: project.permissions,
        }),
      }
    },
    commit: (resources) => {
      const schedules = resources.schedules
      if (!schedules) throw new Error('Schedule Host unavailable')
      const task = schedules.list({ projectId: input.projectId }).tasks.find((row): boolean => row.record.id === input.request.id)
      if (task?.target.kind === 'new-session') {
        const wish = input.request.target?.kind === 'new-session' ? input.request.target : undefined
        const targetChanged =
          wish !== undefined &&
          (canonicalJson(wish.model) !== canonicalJson(task.target.model) ||
            canonicalJson(wish.worktree ?? null) !== canonicalJson(task.target.worktree ?? null) ||
            canonicalJson(wish.executionPolicy ?? null) !== canonicalJson(task.target.executionPolicy ?? null))
        const rebindRoute = !task.groupId && (input.request.prompt !== undefined || input.request.change !== undefined || targetChanged)
        return schedules.update({ projectId: input.projectId }, input.request, rebindRoute ? { route: routeStateForModel(resources, wish?.model ?? task.target.model) } : {})
      }
      return schedules.update({ projectId: input.projectId }, input.request)
    },
    driftMessage: '日程、目标、调度策略、权限或模型端点已变化，请刷新后重新确认。',
  })

export const reconfirmScheduleGuarded = async (
  controller: Pick<ProfileController, 'use'>,
  trusted: TrustedConfirmation,
  input: Static<typeof ScheduleReconfirmInput>,
  options: { allowFakeModel?: boolean } = {},
): Promise<ScheduleRecord> =>
  guardedProfileOperation({
    controller,
    trusted,
    inspect: async (resources) => {
      const project = projectFor(resources, input)
      const schedules = resources.schedules
      if (!schedules) throw new Error('Schedule Host unavailable')
      const task = schedules.list({ projectId: input.projectId }).tasks.find((row): boolean => row.record.id === input.request.id)
      if (!task) throw new LocalOperationError('日程不存在。')
      if (task.groupId) throw new LocalOperationError('多项目日程不能单独重新确认，请使用组操作。')
      if (!isRecurringScheduleRecord(task.record)) throw new LocalOperationError('仅周期性日程可以重新确认。')
      if (task.status !== 'inactive') throw new LocalOperationError('仅已停用的周期性日程可以重新确认。')
      if (task.pendingLaunch) throw new LocalOperationError('仍有启动中的运行，请稍后再试。')
      if (canonicalJson(task.record) !== canonicalJson(input.request.expected.record) || canonicalJson(task.target) !== canonicalJson(input.request.expected.target))
        throw new LocalOperationError('日程已更新，请刷新后重试。')
      const now = Date.now()
      if (task.policy?.expiresAt !== undefined && Date.parse(task.policy.expiresAt) <= now) throw new LocalOperationError('日程已过期，不能重新确认；请编辑或新建日程。')
      if (task.policy?.maxRuns !== undefined && (task.completedRuns ?? 0) >= task.policy.maxRuns) throw new LocalOperationError('日程已达最大运行次数，不能重新确认；请编辑或新建日程。')
      const renewed = renewRecurringScheduleRecord(task.record, now)
      if (task.target.kind === 'command') {
        assertCommandTarget(resources, project, task.target)
        assertPolicyTarget(task.target, task.policy)
        return {
          request: scheduleCommandReconfirmConfirmation({
            project: { id: project.id, name: project.name },
            record: task.record,
            target: task.target,
            policy: task.policy,
            permissions: project.permissions,
            defaultCwd: commandDefaultCwd(project),
            nextScheduledAt: renewed.scheduledAt,
          }),
          binding: canonicalJson({
            kind: 'schedule-automation',
            operation: 'reconfirm',
            scopeId: input.scopeId,
            generation: input.generation,
            projectId: input.projectId,
            id: input.request.id,
            currentTask: task,
            processHost: Boolean(resources.processHost),
            permissions: project.permissions,
            revision: resources.revision(),
            real: true,
          }),
        }
      }
      if (task.target.kind === 'script') {
        assertScriptTarget(resources, project, task.target)
        assertPolicyTarget(task.target, task.policy)
        return {
          request: scheduleScriptReconfirmConfirmation({
            project: { id: project.id, name: project.name },
            record: task.record,
            target: task.target,
            policy: task.policy,
            permissions: project.permissions,
            defaultCwd: commandDefaultCwd(project),
            nextScheduledAt: renewed.scheduledAt,
          }),
          binding: canonicalJson({
            kind: 'schedule-automation',
            operation: 'reconfirm',
            scopeId: input.scopeId,
            generation: input.generation,
            projectId: input.projectId,
            id: input.request.id,
            currentTask: task,
            target: task.target,
            policy: task.policy ?? null,
            processHost: Boolean(resources.processHost),
            permissions: project.permissions,
            revision: resources.revision(),
            real: true,
          }),
        }
      }
      if (task.target.kind === 'session') {
        assertNewSessionModelSend(project)
        const target = scheduleTarget(resources, { ...input, sessionId: task.target.sessionId }, options)
        const routeState = scheduleRouteState(resources, target)
        const base = {
          kind: 'schedule-automation',
          operation: 'reconfirm',
          scopeId: input.scopeId,
          generation: input.generation,
          projectId: input.projectId,
          id: input.request.id,
          currentTask: task,
          target: task.target,
          latestTaskId: target.identity.latestTaskId,
          routeState,
          permissions: project.permissions,
          revision: resources.revision(),
          real: true,
        }
        return {
          request: scheduleSessionReconfirmConfirmation({
            project: { id: project.id, name: project.name },
            conversationId: task.target.sessionId,
            ...(target.sessionId ? { sessionId: target.sessionId } : {}),
            record: task.record,
            policy: task.policy,
            nextScheduledAt: renewed.scheduledAt,
            route: routeState,
            permissions: project.permissions,
          }),
          binding: canonicalJson(base),
        }
      }
      if (task.target.kind !== 'new-session') throw new LocalOperationError('日程目标不可用。')
      assertNewSessionModelSend(project)
      if (task.target.worktree) assertWorktreePermission(resources, input.projectId, task.target.worktree)
      const routeState = routeStateForModel(resources, task.target.model)
      try {
        await resources.runtimeKey(resources.scope, input.projectId, task.target.model)
      } catch (error: unknown) {
        if (error instanceof LocalOperationError) throw error
        if (error instanceof Error && error.message.includes('Model send is not authorized')) throw new LocalOperationError('Model send is not authorized')
        throw new LocalOperationError('模型凭据不可用，请重新配置 Key 后再确认恢复。')
      }
      return {
        request: scheduleReconfirmConfirmation({
          project: { id: project.id, name: project.name },
          record: task.record,
          target: task.target,
          policy: task.policy,
          route: routeState,
          permissions: project.permissions,
          nextScheduledAt: renewed.scheduledAt,
        }),
        binding: canonicalJson({
          kind: 'schedule-automation',
          operation: 'reconfirm',
          scopeId: input.scopeId,
          generation: input.generation,
          projectId: input.projectId,
          id: input.request.id,
          currentTask: task,
          target: task.target,
          routeState,
          permissions: project.permissions,
          revision: resources.revision(),
          real: true,
        }),
      }
    },
    commit: (resources) => {
      const schedules = resources.schedules
      if (!schedules) throw new Error('Schedule Host unavailable')
      const task = schedules.list({ projectId: input.projectId }).tasks.find((row): boolean => row.record.id === input.request.id)
      if (!task) throw new LocalOperationError('日程不存在。')
      if (task.target.kind === 'session' || task.target.kind === 'command' || task.target.kind === 'script')
        return schedules.reconfirm({ projectId: input.projectId }, { id: input.request.id, expected: input.request.expected })
      if (task.target.kind !== 'new-session') throw new LocalOperationError('日程不存在。')
      const routeState = routeStateForModel(resources, task.target.model)
      return schedules.reconfirm(
        { projectId: input.projectId },
        {
          id: input.request.id,
          expected: input.request.expected,
          target: { kind: 'new-session', model: task.target.model, route: routeState },
        },
      )
    },
    driftMessage: '项目、日程、权限或模型端点已变化，请刷新后重新确认。',
  })

export const runScheduleGuarded = async (
  controller: Pick<ProfileController, 'use'>,
  trusted: TrustedConfirmation,
  input: Static<typeof ScheduleRunInput>,
  options: { allowFakeModel?: boolean } = {},
): Promise<ScheduleRun> => {
  const inspect = (resources: ScheduleActionResources) => {
    const project = projectFor(resources, input)
    const schedules = resources.schedules
    if (!schedules) throw new Error('Schedule Host unavailable')
    const task = schedules.list({ projectId: input.projectId }).tasks.find((row): boolean => row.record.id === input.id)
    if (!task) throw new LocalOperationError('日程不存在。')
    if (task.status !== 'active') throw new LocalOperationError('日程已停用或已结束。')
    if (task.pendingLaunch) throw new LocalOperationError('仍有启动中的运行，请稍后再试。')
    const base = {
      kind: 'schedule-automation',
      operation: 'run',
      scopeId: input.scopeId,
      generation: input.generation,
      projectId: input.projectId,
      id: input.id,
      record: task.record,
      target: task.target,
      policy: task.policy ?? null,
      completedRuns: task.completedRuns ?? 0,
      retryState: task.retryState ?? null,
      status: task.status,
      revision: resources.revision(),
    }
    if (task.target.kind === 'command') {
      if (!project.permissions.fileAccess) throw new LocalOperationError('文件访问权限未授权，不能管理固定命令日程。')
      if (!resources.processHost) throw new LocalOperationError('进程执行宿主不可用。')
      assertCommandTarget(resources, project, task.target)
      assertPolicyTarget(task.target, task.policy)
      return {
        request: scheduleRunConfirmation({
          project: { id: project.id, name: project.name },
          record: task.record,
          target: task.target,
          policy: task.policy,
          permissions: project.permissions,
          commandDefaultCwd: commandDefaultCwd(project),
        }),
        binding: canonicalJson({ ...base, real: true, permissions: project.permissions, processHost: Boolean(resources.processHost) }),
      }
    }
    if (task.target.kind === 'script') {
      if (!project.permissions.fileAccess) throw new LocalOperationError('文件访问权限未授权，不能管理固定脚本日程。')
      if (!resources.processHost) throw new LocalOperationError('进程执行宿主不可用。')
      assertScriptTarget(resources, project, task.target)
      assertPolicyTarget(task.target, task.policy)
      return {
        request: scheduleRunConfirmation({
          project: { id: project.id, name: project.name },
          record: task.record,
          target: task.target,
          policy: task.policy,
          permissions: project.permissions,
          commandDefaultCwd: commandDefaultCwd(project),
        }),
        binding: canonicalJson({ ...base, real: true, permissions: project.permissions, processHost: Boolean(resources.processHost) }),
      }
    }
    if (task.target.kind === 'session') {
      assertNewSessionModelSend(project)
      const target = scheduleTarget(resources, { ...input, sessionId: task.target.sessionId }, options)
      const routeState = scheduleRouteState(resources, target)
      return {
        request: scheduleRunConfirmation({
          project: { id: project.id, name: project.name },
          record: task.record,
          target: task.target,
          policy: task.policy,
          route: routeState,
          permissions: project.permissions,
          conversationId: task.target.sessionId,
          ...(target.sessionId ? { sessionId: target.sessionId } : {}),
        }),
        binding: canonicalJson({ ...base, real: true, latestTaskId: target.identity.latestTaskId, routeState, permissions: project.permissions }),
      }
    }
    assertNewSessionModelSend(project)
    if (task.target.worktree) assertWorktreePermission(resources, input.projectId, task.target.worktree)
    const routeState = routeStateForModel(resources, task.target.model)
    return {
      request: scheduleRunConfirmation({
        project: { id: project.id, name: project.name },
        record: task.record,
        target: task.target,
        policy: task.policy,
        route: routeState,
        permissions: project.permissions,
      }),
      binding: canonicalJson({ ...base, real: true, routeState, permissions: project.permissions }),
    }
  }
  const planned = await controller.use((resources) => inspect(resources))
  if (planned.request) await requireConfirmation(trusted, planned.request)
  const run = await controller.use((resources) => {
    const current = inspect(resources)
    if (Boolean(current.request) !== Boolean(planned.request) || canonicalJson(current.binding) !== canonicalJson(planned.binding))
      throw new LocalOperationError('日程、目标、状态或当前解析模型端点已变化，请刷新后重新确认。')
    const schedules = resources.schedules
    if (!schedules) throw new Error('Schedule Host unavailable')
    return (): Promise<ScheduleRun> => schedules.runNow({ projectId: input.projectId }, input.id)
  })
  return run()
}

export const createScheduleGroupGuarded = async (
  controller: Pick<ProfileController, 'use'>,
  trusted: TrustedConfirmation,
  input: Static<typeof ScheduleGroupCreateInput>,
): Promise<ScheduleDirectory> =>
  guardedProfileOperation({
    controller,
    trusted,
    inspect: (resources) => {
      resources.assertScope(input)
      const projects = input.projectIds.map((projectId) => projectFor(resources, { ...input, projectId }))
      projects.forEach(assertNewSessionModelSend)
      validatePolicy(input.request.policy)
      const routeState = routeStateForModel(resources, input.target.model)
      const target: ScheduleNewSessionTarget = {
        kind: 'new-session',
        model: input.target.model,
        route: routeState,
        ...(input.target.executionPolicy ? { executionPolicy: input.target.executionPolicy } : {}),
      }
      assertScheduleTarget(target)
      const nextAt = previewCreateAt(input.request)
      const base = {
        kind: 'schedule-automation',
        operation: 'group-create',
        scopeId: input.scopeId,
        generation: input.generation,
        projectIds: input.projectIds,
        target,
        request: input.request,
        revision: resources.revision(),
      }
      return {
        request: scheduleGroupCreateConfirmation({
          projects: projects.map((project) => ({ id: project.id, name: project.name })),
          schedule: input.request,
          model: input.target.model,
          route: routeState,
          ...(input.target.executionPolicy ? { executionPolicy: input.target.executionPolicy } : {}),
          nextAt,
        }),
        binding: canonicalJson({
          ...base,
          real: true,
          routeState,
          permissions: projects.map((project) => ({ id: project.id, permissions: project.permissions, name: project.name })),
        }),
      }
    },
    commit: (resources) => {
      const schedules = resources.schedules
      if (!schedules) throw new Error('Schedule Host unavailable')
      const routeState = routeStateForModel(resources, input.target.model)
      const target: ScheduleNewSessionTarget = {
        kind: 'new-session',
        model: input.target.model,
        route: routeState,
        ...(input.target.executionPolicy ? { executionPolicy: input.target.executionPolicy } : {}),
      }
      assertScheduleTarget(target)
      return schedules.createGroup({
        projectIds: input.projectIds,
        target,
        request: input.request,
      })
    },
    driftMessage: '项目、模型端点或权限已变化，请刷新后重新确认。',
  })

const assertGroupConsistencyForAction = (tasks: readonly ScheduleTask[]): void => {
  if (!tasks.length) throw new LocalOperationError('日程组不存在。')
  const first = tasks[0]!
  const signature = (target: ScheduleTask['target']): string =>
    target.kind === 'new-session' ? canonicalJson({ kind: 'new-session', model: target.model, executionPolicy: target.executionPolicy ?? null, route: target.route }) : canonicalJson(target)
  if (first.target.kind !== 'new-session' || first.target.worktree !== undefined) throw new LocalOperationError('多项目日程仅支持无 Worktree 的新建会话目标。')
  const expected = signature(first.target)
  const expectedPolicy = canonicalJson(first.policy ?? null)
  for (const task of tasks.slice(1)) {
    if (task.target.kind !== 'new-session' || task.target.worktree !== undefined || signature(task.target) !== expected) throw new LocalOperationError('多项目日程组的副本目标已分叉，无法统一更新。')
    if (canonicalJson(task.policy ?? null) !== expectedPolicy) throw new LocalOperationError('多项目日程组的副本策略已分叉，无法统一更新。')
  }
}

export const updateScheduleGroupGuarded = async (
  controller: Pick<ProfileController, 'use'>,
  trusted: TrustedConfirmation,
  input: Static<typeof ScheduleGroupUpdateInput>,
): Promise<ScheduleDirectory> =>
  guardedProfileOperation({
    controller,
    trusted,
    inspect: (resources) => {
      resources.assertScope(input)
      projectFor(resources, { ...input, projectId: input.sourceProjectId })
      const schedules = resources.schedules
      if (!schedules) throw new Error('Schedule Host unavailable')
      const all = schedules.list().tasks
      const groupTasks = all.filter((task) => task.groupId === input.groupId)
      const source = groupTasks.find((task) => task.projectId === input.sourceProjectId && task.record.id === input.request.id)
      if (!source) throw new LocalOperationError('日程不存在。')
      if (canonicalJson(source.record) !== canonicalJson(input.request.expected.record) || canonicalJson(source.target) !== canonicalJson(input.request.expected.target))
        throw new LocalOperationError('日程已更新，请刷新后重试。')
      if (groupTasks.some((task) => task.pendingLaunch)) throw new LocalOperationError('仍有启动中的运行，请稍后再试。')
      if (groupTasks.some((task) => task.status === 'inactive')) throw new LocalOperationError('日程已结束，请新建日程。')
      assertGroupConsistencyForAction(groupTasks)
      if (source.target.kind !== 'new-session') throw new LocalOperationError('多项目日程仅支持新建会话目标。')
      const projects = groupTasks.map((task) => projectFor(resources, { ...input, projectId: task.projectId }))
      projects.forEach(assertNewSessionModelSend)
      const wish = input.request.target
      if (wish && wish.kind !== 'new-session') throw new LocalOperationError('日程目标类型不能切换。')
      const nextModel = wish?.model ?? source.target.model
      const routeState = routeStateForModel(resources, nextModel)
      const nextExecutionPolicy: ScheduleExecutionPolicy | undefined = wish ? wish.executionPolicy : source.target.executionPolicy
      const nextPolicy = nextPolicyFor(source.policy, input.request)
      const rebindRoute = wish !== undefined || input.request.prompt !== undefined || input.request.change !== undefined
      const nextTarget: ScheduleNewSessionTarget = {
        kind: 'new-session',
        model: nextModel,
        route: rebindRoute ? routeState : source.target.route,
        ...(nextExecutionPolicy ? { executionPolicy: nextExecutionPolicy } : {}),
      }
      assertScheduleTarget(nextTarget)
      assertPolicyTarget(nextTarget, nextPolicy)
      const nextAt = previewUpdateAt(source.record, input.request)
      const projectById = new Map(projects.map((project) => [project.id, project]))
      const replicas = groupTasks
        .map((task) => {
          if (task.target.kind !== 'new-session') throw new LocalOperationError('多项目日程仅支持新建会话目标。')
          return {
            projectId: task.projectId,
            projectName: projectById.get(task.projectId)!.name,
            record: task.record,
            target: task.target,
            policy: task.policy ?? null,
            task,
            routeState: routeStateForModel(resources, task.target.model),
          }
        })
        .sort((left, right) => left.projectId.localeCompare(right.projectId) || left.record.id.localeCompare(right.record.id))
      const base = {
        kind: 'schedule-automation',
        operation: 'group-update',
        scopeId: input.scopeId,
        generation: input.generation,
        sourceProjectId: input.sourceProjectId,
        groupId: input.groupId,
        request: input.request,
        revision: resources.revision(),
        group: replicas,
        permissions: projects.map((project) => ({ id: project.id, permissions: project.permissions, name: project.name })),
      }
      return {
        request: scheduleGroupUpdateConfirmation({
          projects: projects.map((project) => ({ id: project.id, name: project.name })),
          replicas: replicas.map((replica) => ({
            projectId: replica.projectId,
            projectName: replica.projectName,
            recordId: replica.record.id,
            model: replica.target.kind === 'new-session' ? replica.target.model : undefined,
          })),
          sourceProjectId: input.sourceProjectId,
          groupId: input.groupId,
          currentRecord: source.record,
          currentTarget: source.target,
          currentPolicy: source.policy,
          request: input.request,
          nextTarget,
          nextPolicy,
          nextAt,
        }),
        binding: canonicalJson({ ...base, real: true, nextTarget, nextPolicy: nextPolicy ?? null, routeState }),
      }
    },
    commit: (resources) => {
      const schedules = resources.schedules
      if (!schedules) throw new Error('Schedule Host unavailable')
      const source = schedules.list().tasks.find((task) => task.groupId === input.groupId && task.projectId === input.sourceProjectId && task.record.id === input.request.id)
      if (!source || source.target.kind !== 'new-session') throw new LocalOperationError('日程不存在。')
      const wish = input.request.target?.kind === 'new-session' ? input.request.target : undefined
      const rebindRoute = wish !== undefined || input.request.prompt !== undefined || input.request.change !== undefined
      const nextModel = wish?.model ?? source.target.model
      return schedules.updateGroup({
        sourceProjectId: input.sourceProjectId,
        groupId: input.groupId,
        request: input.request,
        ...(rebindRoute ? { route: routeStateForModel(resources, nextModel) } : {}),
      })
    },
    driftMessage: '项目、日程组副本、权限或模型端点已变化，请刷新后重新确认。',
  })

export const getScheduleGroupGuarded = async (controller: Pick<ProfileController, 'use'>, input: Static<typeof ScheduleGroupGetInput>): Promise<ScheduleDirectory> =>
  controller.use(async (resources) => {
    resources.assertScope(input)
    const schedules = resources.schedules
    if (!schedules) throw new Error('Schedule Host unavailable')
    const directory = await schedules.getScheduleGroup({ projectId: input.projectId, groupId: input.groupId })
    for (const task of directory.tasks) projectFor(resources, { ...input, projectId: task.projectId })
    return directory
  })

export const deleteScheduleGroupGuarded = async (controller: Pick<ProfileController, 'use'>, trusted: TrustedConfirmation, input: Static<typeof ScheduleGroupDeleteInput>): Promise<boolean> =>
  guardedProfileOperation({
    controller,
    trusted,
    inspect: async (resources) => {
      resources.assertScope(input)
      projectFor(resources, input)
      const schedules = resources.schedules
      if (!schedules) throw new Error('Schedule Host unavailable')
      const group = await schedules.getScheduleGroup({ projectId: input.projectId, groupId: input.groupId })
      if (group.tasks.some((task) => task.pendingLaunch)) throw new LocalOperationError('仍有启动中的运行，请稍后再试。')
      const projects = group.tasks.map((task) => projectFor(resources, { ...input, projectId: task.projectId }))
      const byId = new Map(projects.map((project) => [project.id, project]))
      const display = projects.map((project) => ({
        id: project.id,
        name: project.name,
        replicas: group.tasks.filter((task) => task.projectId === project.id).map((task) => ({ recordId: task.record.id, title: task.record.title, status: task.status })),
      }))
      return {
        request: scheduleGroupDeleteConfirmation({
          groupId: input.groupId,
          projectId: input.projectId,
          totalTasks: group.tasks.length,
          projects: display,
        }),
        binding: canonicalJson({
          kind: 'schedule-automation',
          operation: 'group-delete',
          scopeId: input.scopeId,
          generation: input.generation,
          projectId: input.projectId,
          groupId: input.groupId,
          group: group.tasks
            .map((task) => ({ projectId: task.projectId, record: task.record, target: task.target, policy: task.policy ?? null, status: task.status }))
            .sort((left, right) => left.projectId.localeCompare(right.projectId) || left.record.id.localeCompare(right.record.id)),
          permissions: projects.map((project) => ({ id: project.id, permissions: byId.get(project.id)!.permissions, name: project.name })),
          revision: resources.revision(),
        }),
      }
    },
    commit: (resources) => {
      const schedules = resources.schedules
      if (!schedules) throw new Error('Schedule Host unavailable')
      return schedules.deleteGroup({ projectId: input.projectId, groupId: input.groupId })
    },
    driftMessage: '多项目日程组或项目已变化，请刷新后重新确认。',
  })

export const createScheduleEventTriggerGuarded = async (
  controller: Pick<ProfileController, 'use'>,
  trusted: TrustedConfirmation,
  input: Static<typeof ScheduleEventTriggerCreateInput>,
  options: { allowFakeModel?: boolean } = {},
): Promise<ScheduleEventTrigger> =>
  guardedProfileOperation({
    controller,
    trusted,
    inspect: (resources) => {
      resources.assertScope(input)
      validateEventTriggerContent(input)
      assertMcpServer(resources, input.serverName)
      const policy = validateEventPolicy(input.policy)
      const resolved = resolveTargetWish(resources, input, input.target, options)
      const base = {
        kind: 'schedule-automation',
        operation: 'event-create',
        scopeId: input.scopeId,
        generation: input.generation,
        projectId: input.projectId,
        target: resolved.target,
        title: input.title,
        prompt: input.prompt,
        serverName: input.serverName,
        method: input.method,
        filter: input.filter ?? null,
        policy: policy ?? null,
        status: 'active',
        revision: resources.revision(),
        mcpRevision: mcpRevision(resources),
      }
      return {
        request: scheduleEventTriggerConfirmation({
          project: { id: resolved.project.id, name: resolved.project.name },
          operation: 'create',
          nextStatus: 'active',
          title: input.title,
          prompt: input.prompt,
          serverName: input.serverName,
          method: input.method,
          ...(input.filter !== undefined ? { filter: input.filter } : {}),
          target: resolved.target,
          ...(resolved.route ? { route: resolved.route } : {}),
          policy,
          defaultCwd: commandDefaultCwd(resolved.project),
          permissions: resolved.project.permissions,
        }),
        binding: canonicalJson({
          ...base,
          permissions: resolved.project.permissions,
          processHost: Boolean(resources.processHost),
          routeState: resolved.route ?? null,
        }),
      }
    },
    commit: (resources) => {
      const schedules = resources.schedules
      if (!schedules) throw new Error('Schedule Host unavailable')
      const resolved = resolveTargetWish(resources, input, input.target, options)
      const policy = validateEventPolicy(input.policy)
      return schedules.createEventTrigger({
        projectId: input.projectId,
        target: resolved.target,
        title: input.title,
        prompt: input.prompt,
        serverName: input.serverName,
        method: input.method,
        ...(input.filter !== undefined ? { filter: input.filter } : {}),
        ...(policy !== undefined ? { policy } : {}),
      })
    },
    driftMessage: '项目、MCP 服务器、目标配置、权限或模型端点已变化，请刷新后重新确认。',
  })

export const updateScheduleEventTriggerGuarded = async (
  controller: Pick<ProfileController, 'use'>,
  trusted: TrustedConfirmation,
  input: Static<typeof ScheduleEventTriggerUpdateInput>,
  options: { allowFakeModel?: boolean } = {},
): Promise<ScheduleEventTrigger> =>
  guardedProfileOperation({
    controller,
    trusted,
    inspect: (resources) => {
      resources.assertScope(input)
      const project = projectFor(resources, input)
      const schedules = resources.schedules
      if (!schedules) throw new Error('Schedule Host unavailable')
      const current = schedules.listEventTriggers({ projectId: input.projectId }).eventTriggers.find((trigger) => trigger.id === input.id)
      if (!current) throw new LocalOperationError('事件触发器不存在。')
      if (current.pendingLaunch) throw new LocalOperationError('仍有启动中的运行，请稍后再试。')
      if (schedules.isEventTriggerDeliveryActive(current.id)) throw new LocalOperationError('事件触发器正在投递中，请稍后再试。')
      if (input.clearFilter === true && input.filter !== undefined) throw new LocalOperationError('不能同时设置和清空过滤条件。')
      const nextTitle = input.title ?? current.title
      const nextPrompt = input.prompt ?? current.prompt
      const nextServerName = input.serverName ?? current.serverName
      const nextMethod = input.method ?? current.method
      const nextFilter = input.clearFilter === true ? undefined : input.filter !== undefined ? input.filter : current.filter
      validateEventTriggerContent({ title: nextTitle, prompt: nextPrompt, serverName: nextServerName, method: nextMethod, ...(nextFilter !== undefined ? { filter: nextFilter } : {}) })
      assertMcpServer(resources, nextServerName)
      const nextPolicy = input.policy !== undefined ? validateEventPolicy(input.policy) : current.policy
      const policyCleared = input.policy !== undefined && nextPolicy === undefined
      // Re-resolve the target from its model/persisted options or the new wish rather than trusting a stored route.
      const targetWish = input.target ?? persistedTargetWish(current.target)
      const resolved = resolveTargetWish(resources, input, targetWish, options)
      const nextValues = {
        title: nextTitle,
        prompt: nextPrompt,
        serverName: nextServerName,
        method: nextMethod,
        ...(nextFilter !== undefined ? { filter: nextFilter } : {}),
        clearFilter: input.clearFilter === true,
        policy: nextPolicy ?? null,
        status: input.status ?? current.status,
      }
      const base = {
        kind: 'schedule-automation',
        operation: 'event-update',
        scopeId: input.scopeId,
        generation: input.generation,
        projectId: input.projectId,
        id: input.id,
        current,
        nextValues,
        target: resolved.target,
        policy: nextPolicy ?? null,
        revision: resources.revision(),
        mcpRevision: mcpRevision(resources),
      }
      return {
        request: scheduleEventTriggerConfirmation({
          project: { id: project.id, name: project.name },
          operation: 'update',
          currentId: current.id,
          current,
          nextStatus: input.status ?? current.status,
          title: nextTitle,
          prompt: nextPrompt,
          serverName: nextServerName,
          method: nextMethod,
          ...(nextFilter !== undefined ? { filter: nextFilter } : {}),
          target: resolved.target,
          ...(resolved.route ? { route: resolved.route } : {}),
          currentPolicy: current.policy,
          policy: nextPolicy,
          policyCleared,
          defaultCwd: commandDefaultCwd(resolved.project),
          permissions: resolved.project.permissions,
        }),
        binding: canonicalJson({
          ...base,
          permissions: resolved.project.permissions,
          processHost: Boolean(resources.processHost),
          routeState: resolved.route ?? null,
        }),
      }
    },
    commit: (resources) => {
      const schedules = resources.schedules
      if (!schedules) throw new Error('Schedule Host unavailable')
      const current = schedules.listEventTriggers({ projectId: input.projectId }).eventTriggers.find((trigger) => trigger.id === input.id)
      if (!current) throw new LocalOperationError('事件触发器不存在。')
      const targetWish = input.target ?? persistedTargetWish(current.target)
      const resolved = resolveTargetWish(resources, input, targetWish, options)
      return schedules.updateEventTrigger({
        projectId: input.projectId,
        id: input.id,
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.prompt !== undefined ? { prompt: input.prompt } : {}),
        target: resolved.target,
        ...(input.serverName !== undefined ? { serverName: input.serverName } : {}),
        ...(input.method !== undefined ? { method: input.method } : {}),
        ...(input.filter !== undefined ? { filter: input.filter } : {}),
        ...(input.clearFilter === true ? { clearFilter: true } : {}),
        ...(input.policy !== undefined ? { policy: input.policy } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
      })
    },
    driftMessage: '项目、事件触发器、MCP 服务器、目标配置、权限或模型端点已变化，请刷新后重新确认。',
  })

export const deleteScheduleEventTriggerGuarded = async (
  controller: Pick<ProfileController, 'use'>,
  trusted: TrustedConfirmation,
  input: Static<typeof ScheduleEventTriggerDeleteInput>,
): Promise<boolean> =>
  guardedProfileOperation({
    controller,
    trusted,
    inspect: (resources) => {
      resources.assertScope(input)
      const project = projectFor(resources, input)
      const schedules = resources.schedules
      if (!schedules) throw new Error('Schedule Host unavailable')
      const trigger = schedules.listEventTriggers({ projectId: input.projectId }).eventTriggers.find((row) => row.id === input.id)
      if (!trigger) throw new LocalOperationError('事件触发器不存在。')
      if (trigger.pendingLaunch) throw new LocalOperationError('仍有启动中的运行，请稍后再试。')
      if (schedules.isEventTriggerDeliveryActive(trigger.id)) throw new LocalOperationError('事件触发器正在投递中，请稍后再试。')
      return {
        request: scheduleEventTriggerDeleteConfirmation({ project: { id: project.id, name: project.name }, trigger, defaultCwd: commandDefaultCwd(project) }),
        binding: canonicalJson({
          kind: 'schedule-automation',
          operation: 'event-delete',
          scopeId: input.scopeId,
          generation: input.generation,
          projectId: input.projectId,
          trigger,
          revision: resources.revision(),
          permissions: project.permissions,
        }),
      }
    },
    commit: (resources) => {
      const schedules = resources.schedules
      if (!schedules) throw new Error('Schedule Host unavailable')
      return schedules.deleteEventTrigger({ projectId: input.projectId }, input.id)
    },
    driftMessage: '事件触发器或项目已变化，请刷新后重新确认。',
  })

interface WorktreeCleanupBinding {
  mode: 'cleanup' | 'blocked' | 'noop' | 'reconciled'
  projectId: string
  runId: string
  taskId: string | null
  reason?: string
  history?: {
    cleanupState: string | null
    cleanupReason: string | null
    cleanupCheckedAt: string | null
  }
  revision?: number
  permissions?: unknown
  worktree?: ScheduleHistoryWorktree
  recordWorktree?: ScheduleHistoryWorktree
  taskPhase?: string
}

export const cleanupScheduleWorktreeGuarded = async (
  controller: Pick<ProfileController, 'use'>,
  trusted: TrustedConfirmation,
  input: Static<typeof ScheduleCleanupWorktreeInput>,
): Promise<boolean> => {
  const inspect = async (resources: ScheduleActionResources) => {
    resources.assertScope(input)
    const project = projectFor(resources, input)
    if (!input.runId && !input.taskId) throw new LocalOperationError('需要提供运行或任务标识。')
    const schedules = resources.schedules
    if (!schedules) throw new Error('Schedule Host unavailable')
    const record = input.runId ? await schedules.findRun({ projectId: input.projectId, runId: input.runId }) : await schedules.findRun({ projectId: input.projectId, taskId: input.taskId! })
    if (!record) throw new LocalOperationError('该项目没有对应的日程运行历史，不能清理非日程任务。')
    if (input.taskId && record.taskId !== input.taskId) throw new LocalOperationError('运行记录与任务标识不匹配。')
    if (!record.worktree) throw new LocalOperationError('此运行没有 Worktree 绑定。')
    const base = {
      kind: 'schedule-automation',
      operation: 'worktree-cleanup',
      scopeId: input.scopeId,
      generation: input.generation,
      projectId: input.projectId,
      runId: record.runId,
      history: {
        cleanupState: record.worktreeCleanupState ?? null,
        cleanupReason: record.worktreeCleanupReason ?? null,
        cleanupCheckedAt: record.worktreeCleanupCheckedAt ?? null,
      },
      revision: resources.revision(),
      permissions: project.permissions,
    }
    if (record.worktreeCleanupState === 'removed') return { binding: canonicalJson({ ...base, mode: 'noop', taskId: null }) }
    const blocked = (reason: string, taskId?: string) => ({ binding: canonicalJson({ ...base, mode: 'blocked', reason, taskId: taskId ?? null, worktree: record.worktree }) })
    const taskId = record.taskId
    if (!taskId) return blocked('缺少结果任务标识，无法安全清理 Worktree。')
    const task = resources.findTask(taskId)
    const conversation = resources.conversations.find(taskId)
    if (!task || !conversation) return blocked('结果任务或会话已不存在，无法安全清理 Worktree。', taskId)
    if (task.projectId !== input.projectId || conversation.projectId !== input.projectId) throw new LocalOperationError('任务或会话不属于该项目，不能清理 Worktree。')
    if (!conversation.worktree && !conversation.pendingWorktree) return { binding: canonicalJson({ ...base, mode: 'reconciled', taskId }) }
    if (!conversation.worktree) return blocked('会话 Worktree 绑定不存在，无法安全清理。', taskId)
    if (!project.permissions.fileAccess) throw new LocalOperationError('项目文件访问许可已撤销，不能清理 Worktree。')
    if (!resources.worktrees) throw new LocalOperationError('Worktree 执行宿主不可用。')
    const blocker = worktreeRemovalBlocker(conversation, task, taskId)
    if (blocker) return blocked(blocker, taskId)
    const snapshot = {
      ...conversation.worktree,
      ...(record.worktree.cleanupAfterDays !== undefined ? { cleanupAfterDays: record.worktree.cleanupAfterDays } : {}),
    }
    return {
      request: scheduleWorktreeCleanupConfirmation({
        project: { id: project.id, name: project.name },
        runId: record.runId,
        taskId,
        worktree: snapshot,
        taskPhase: task.phase,
      }),
      binding: canonicalJson({
        ...base,
        mode: 'cleanup',
        taskId,
        worktree: snapshot,
        taskPhase: task.phase,
        recordWorktree: record.worktree,
        permissions: project.permissions,
      }),
    }
  }
  const driftMessage = '任务状态、Worktree 绑定或历史记录已变化，请刷新后重新确认。'
  const planned = await controller.use((resources) => inspect(resources))
  if (planned.request) await requireConfirmation(trusted, planned.request)
  const decision = await controller.use(async (resources) => {
    const current = await inspect(resources)
    if (Boolean(current.request) !== Boolean(planned.request) || canonicalJson(current.binding) !== canonicalJson(planned.binding)) throw new LocalOperationError(driftMessage)
    const data = JSON.parse(current.binding) as WorktreeCleanupBinding
    const schedules = resources.schedules
    if (!schedules) throw new Error('Schedule Host unavailable')
    if (data.mode === 'noop') return { kind: 'immediate' as const, value: false }
    if (data.mode === 'reconciled') {
      await schedules.recordWorktreeCleanup(data.runId, 'removed')
      return { kind: 'immediate' as const, value: true }
    }
    if (data.mode === 'blocked') {
      await schedules.recordWorktreeCleanup(data.runId, 'blocked', data.reason)
      return { kind: 'immediate' as const, value: false }
    }
    if (!data.taskId) throw new LocalOperationError('缺少结果任务标识，无法清理 Worktree。')
    const worktrees = resources.worktrees
    if (!worktrees) throw new LocalOperationError('Worktree 执行宿主不可用。')
    const taskId = data.taskId
    const taskControl = resources.taskControl
    return {
      kind: 'deferred' as const,
      work: Promise.resolve().then(async (): Promise<boolean> => {
        const run = async (signal?: AbortSignal, expected?: WorktreeBinding): Promise<boolean> => {
          let result: { removed: boolean; reason?: string }
          try {
            result = await worktrees.remove(taskId, signal, expected ? { expected } : {})
          } catch (error: unknown) {
            if (signal?.aborted) return false
            const reason = error instanceof LocalOperationError ? error.message : 'Worktree 清理失败。'
            await schedules.recordWorktreeCleanup(data.runId, 'blocked', reason)
            return false
          }
          if (!result.removed) {
            const conversation = resources.conversations.find(taskId)
            if (conversation && !conversation.worktree && !conversation.pendingWorktree) {
              await schedules.recordWorktreeCleanup(data.runId, 'removed')
              return true
            }
          }
          await schedules.recordWorktreeCleanup(data.runId, result.removed ? 'removed' : 'blocked', result.removed ? undefined : result.reason)
          return result.removed
        }
        try {
          if (!taskControl) throw new LocalOperationError('任务维护不可用，无法安全清理 Worktree。')
          return await taskControl.maintain(
            taskId,
            async (task, signal, admit) => {
              await admit()
              resources.assertScope(input)
              const project = resources.projectSnapshot(input.projectId)
              if (!project) throw new LocalOperationError('项目不可访问。')
              if (!project.permissions.fileAccess) throw new LocalOperationError('项目文件访问许可已撤销，不能清理 Worktree。')
              const conversation = resources.conversations.find(task.taskId)
              const current = conversation?.worktree
              const expected = data.recordWorktree
              if (!current || !expected) throw new LocalOperationError('任务状态或 Worktree 绑定已改变，请刷新后重试。')
              const currentBinding: WorktreeBinding = {
                repositoryRoot: current.repositoryRoot,
                path: current.path,
                branch: current.branch,
                baseCommit: current.baseCommit,
                originalDirectory: current.originalDirectory,
                gitCommonDir: current.gitCommonDir,
                gitDirectory: current.gitDirectory,
              }
              const expectedFields = {
                repositoryRoot: expected.repositoryRoot,
                path: expected.path,
                branch: expected.branch,
                baseCommit: expected.baseCommit,
                originalDirectory: expected.originalDirectory,
                gitCommonDir: expected.gitCommonDir,
                gitDirectory: expected.gitDirectory,
              }
              if (canonicalJson(currentBinding) !== canonicalJson(expectedFields)) throw new LocalOperationError('任务状态或 Worktree 绑定已改变，请刷新后重试。')
              return run(signal, currentBinding)
            },
            'workspace',
          )
        } catch (error: unknown) {
          const reason = error instanceof LocalOperationError ? error.message : 'Worktree 清理失败。'
          try {
            await schedules.recordWorktreeCleanup(data.runId, 'blocked', reason)
          } catch {
            throw error
          }
          return false
        }
      }),
    }
  })
  if (decision.kind === 'immediate') return decision.value
  const result = await decision.work
  return controller.use((resources) => {
    resources.assertScope(input)
    return result
  })
}
