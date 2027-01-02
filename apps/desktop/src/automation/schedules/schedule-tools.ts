import { canonicalJson, type JsonValue, parseDto } from '@workspace/shared/common'
import type { TaskState } from '@workspace/shared/tasks'
import {
  type ScheduleCreate,
  type ScheduleNewSessionTarget,
  type SchedulePolicy,
  type ScheduleRecord,
  type ScheduleTarget,
  type ScheduleTask,
  type ScheduleUpdate,
  ScheduleInputError,
  assertScheduleTarget,
  createScheduleRecord,
  isRecurringScheduleRecord,
  normalizeScheduleTarget,
  renewRecurringScheduleRecord,
  resolveScheduleTiming,
  scheduleTargetNetworkAllowlist,
  scheduleToolSchemas,
  snapshotScheduleTargetNetworkAllowlist,
} from '@workspace/shared/schedules'
import type { Static } from 'typebox'
import type { PiResources } from '../../execution/agent/pi-resources.ts'
import {
  modelRouteState,
  scheduleCreateConfirmation,
  scheduleDeleteConfirmation,
  scheduleNewSessionCreateConfirmation,
  scheduleNewSessionUpdateConfirmation,
  schedulePauseConfirmation,
  scheduleReconfirmConfirmation,
  scheduleRunConfirmation,
  scheduleSessionReconfirmConfirmation,
  scheduleUpdateConfirmation,
  type TrustedConfirmationRequest,
} from '../../kernel/policy/index.ts'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'
import { assertScheduleTarget as assertScheduleSessionBinding, assertScheduleWorktree, effectiveScheduleDepth } from './schedule-host.ts'
import { applyPolicyUpdate, assertProcessTargetPolicy, manualPolicySkipReason, normalizeSchedulePolicyInput } from './schedule-policy-rules.ts'

type ScheduleUpdateToolInput = Static<typeof scheduleToolSchemas.schedule_update>
interface ScheduleToolContext {
  resources: Pick<
    PiResources,
    'conversations' | 'sessionHeader' | 'schedules' | 'confirmation' | 'projectSnapshot' | 'revision' | 'scope' | 'models' | 'runtimeKey' | 'worktrees' | 'workspace' | 'findTask'
  >
  task: TaskState
  childId?: string
  rootState: () => TaskState
  gate: () => Promise<void>
  signal: AbortSignal
}

const withScheduleErrors = <T>(operation: () => T): T => {
  try {
    return operation()
  } catch (error: unknown) {
    throw error instanceof ScheduleInputError ? new ToolExecutionError(error.code, error.message) : error
  }
}

const scheduleUpdateChange = (input: ScheduleUpdateToolInput): ScheduleUpdate['change'] =>
  input.at !== undefined
    ? { kind: 'at' as const, at: input.at }
    : input.every_seconds !== undefined
      ? { kind: 'every' as const, every_seconds: input.every_seconds }
      : input.daily
        ? { kind: 'daily' as const, daily: input.daily }
        : input.weekly
          ? { kind: 'weekly' as const, weekly: input.weekly }
          : input.cron
            ? { kind: 'cron' as const, cron: input.cron }
            : input.rrule
              ? { kind: 'rrule' as const, rrule: input.rrule }
              : undefined

const previewCreateAt = (request: ScheduleCreate): string => withScheduleErrors(() => createScheduleRecord('preview', request, Date.now()).scheduledAt)

const previewUpdateAt = (current: ScheduleRecord, request: ScheduleUpdate): string =>
  withScheduleErrors(() => resolveScheduleTiming({ current, ...(request.change !== undefined ? { change: request.change } : {}) }, Date.now()).timing.scheduledAt)

const routeForSelection = (resources: ScheduleToolContext['resources'], selection: ScheduleNewSessionTarget['model'] | null | undefined) => {
  if (!resources.models) throw new ToolExecutionError('model_unavailable', '模型服务不可用。')
  const planned = resources.models.planSelection(selection ?? undefined)
  return modelRouteState(resources.models.view().providers, planned.route)
}

const projectForTool = (resources: ScheduleToolContext['resources'], projectId: string) => {
  const project = resources.projectSnapshot(projectId)
  if (!project) throw new ToolExecutionError('project_unavailable', '项目不可用。')
  return project
}

const assertToolWorktree = (resources: ScheduleToolContext['resources'], projectId: string, worktree: import('@workspace/shared/schedules').ScheduleWorktree): void => {
  if (!resources.workspace || !resources.worktrees) throw new ToolExecutionError('worktree_unavailable', 'Worktree 执行宿主不可用。')
  try {
    assertScheduleWorktree({ projectSnapshot: resources.projectSnapshot, workspace: resources.workspace, worktrees: resources.worktrees }, projectId, worktree)
  } catch (error: unknown) {
    throw new ToolExecutionError('worktree_unavailable', error instanceof Error ? error.message : 'Worktree 仓库不在项目授权范围内或不可用。')
  }
}

type ManageableTarget = Extract<ScheduleTarget, { kind: 'session' | 'new-session' }>
type ManageableTask = Omit<ScheduleTask, 'target'> & { target: ManageableTarget }

const findManageableTask = (context: ScheduleToolContext, id: string): ManageableTask => {
  const current = context.resources.schedules!.list({ projectId: context.task.projectId }).tasks.find((row) => row.record.id === id)
  if (!current) throw new ToolExecutionError('schedule_not_found', '日程不存在。')
  if (current.target.kind === 'command') throw new ToolExecutionError('schedule_command', '固定命令日程不能通过 Agent 工具管理。')
  if (current.target.kind === 'script') throw new ToolExecutionError('schedule_script', '固定脚本日程不能通过 Agent 工具管理。')
  return current as ManageableTask
}

const assertSessionTargetUsable = (
  context: ScheduleToolContext,
  sessionId: string,
): { project: NonNullable<ReturnType<ScheduleToolContext['resources']['projectSnapshot']>>; routeState: ReturnType<typeof routeForSelection>; sessionId?: string } => {
  const { resources, task } = context
  const identity = resources.conversations.identities().find((row) => row.id === sessionId && row.projectId === task.projectId)
  if (!identity) throw new ToolExecutionError('session_unavailable', '日程的原会话不可用。')
  assertScheduleSessionBinding(
    { conversations: resources.conversations, sessionHeader: resources.sessionHeader!, projectSnapshot: resources.projectSnapshot },
    { projectId: task.projectId, sessionId },
  )
  const latest = resources.findTask(identity.latestTaskId)
  const root = resources.findTask(identity.rootTaskId)
  const mode = root?.agent?.mode ?? latest?.agent?.mode
  if (mode === 'fake') throw new ToolExecutionError('fake_session', '演示会话仅用于开发与测试，不能继续执行。')
  if (mode !== 'real') throw new ToolExecutionError('session_unavailable', '会话不是已确认的真实模型会话，不能管理自动发送请求的日程。')
  const project = projectForTool(resources, task.projectId)
  const routeState = routeForSelection(resources, latest?.agent?.model ?? root?.agent?.model ?? resources.models?.view().selection)
  const agentSessionId = latest?.agent?.sessionId ?? root?.agent?.sessionId
  return { project, routeState, ...(agentSessionId ? { sessionId: agentSessionId } : {}) }
}

interface ToolPlan {
  binding: string
  request?: TrustedConfirmationRequest
  commit: () => Promise<JsonValue>
}

const confirmToolPlan = async (context: ScheduleToolContext, plan: ToolPlan, inspect: () => ToolPlan | Promise<ToolPlan>): Promise<JsonValue> => {
  const { resources, signal } = context
  if (plan.request) {
    const confirmation = resources.confirmation
    if (!confirmation?.available()) throw new ToolExecutionError('confirmation_unavailable', '需要主窗口原生确认才能修改日程。')
    signal.throwIfAborted()
    let approved: boolean
    try {
      approved = await confirmation.confirm(plan.request, { signal })
    } catch {
      approved = false
    }
    if (!approved || signal.aborted) throw new ToolExecutionError('operation_cancelled', '用户取消了日程操作。')
  }
  await context.gate()
  signal.throwIfAborted()
  const current = await inspect()
  if (canonicalJson(current.binding) !== canonicalJson(plan.binding)) throw new ToolExecutionError('schedule_drift', '日程、目标、模型端点或权限已变化，请重新确认。')
  return current.commit()
}

const planCreate = (context: ScheduleToolContext, input: Static<typeof scheduleToolSchemas.schedule_create>): ToolPlan => {
  const { resources, task, rootState } = context
  const schedules = resources.schedules!
  const sessionId = resources.conversations.find(task.taskId)?.id ?? task.conversation?.id ?? task.taskId
  if (task.agent?.mode === 'fake') throw new ToolExecutionError('fake_session', '演示会话仅用于开发与测试，不能继续执行。')
  const project = projectForTool(resources, task.projectId)
  const { target: wish, ...request } = input
  const policy = withScheduleErrors(() => normalizeSchedulePolicyInput(request.policy, Date.now()))
  const nextAt = previewCreateAt(request)
  if (!wish || wish.kind === 'session') {
    const { project: targetProject, routeState, sessionId: agentSessionId } = assertSessionTargetUsable(context, sessionId)
    const revision = resources.revision()
    const binding = canonicalJson({
      kind: 'schedule-automation',
      operation: 'tool-create',
      scopeId: resources.scope.scopeId,
      generation: resources.scope.generation,
      projectId: task.projectId,
      target: { kind: 'session', sessionId },
      request,
      routeState,
      permissions: targetProject.permissions,
      revision,
    })
    return {
      binding,
      request: scheduleCreateConfirmation({
        project: { id: targetProject.id, name: targetProject.name },
        conversationId: sessionId,
        ...(agentSessionId ? { sessionId: agentSessionId } : {}),
        schedule: request,
        route: routeState,
        nextAt,
      }),
      commit: async () => ({ ...(await schedules.createSession({ projectId: task.projectId, sessionId }, request, context.signal)) }),
    }
  }
  const selection = wish.model ?? rootState().agent?.model ?? task.agent?.model ?? resources.models?.view().selection
  if (!selection) throw new ToolExecutionError('model_unavailable', '缺少可用模型。')
  if (wish.worktree) assertToolWorktree(resources, task.projectId, wish.worktree)
  const routeState = routeForSelection(resources, selection)
  const projectAllowlist = project.networkAllowlist ?? []
  const target: ScheduleNewSessionTarget = withScheduleErrors(() =>
    snapshotScheduleTargetNetworkAllowlist(
      normalizeScheduleTarget({
        kind: 'new-session',
        model: selection,
        route: routeState,
        ...(wish.worktree ? { worktree: wish.worktree } : {}),
        ...(wish.executionPolicy ? { executionPolicy: wish.executionPolicy } : {}),
        ...(wish.networkAllowlist !== undefined ? { networkAllowlist: wish.networkAllowlist } : {}),
      }),
      projectAllowlist,
    ),
  )
  withScheduleErrors(() => {
    assertScheduleTarget(target)
    assertProcessTargetPolicy(target, policy)
  })
  const revision = resources.revision()
  const binding = canonicalJson({
    kind: 'schedule-automation',
    operation: 'tool-create',
    scopeId: resources.scope.scopeId,
    generation: resources.scope.generation,
    projectId: task.projectId,
    target,
    request,
    routeState,
    projectAllowlist,
    permissions: project.permissions,
    revision,
  })
  return {
    binding,
    request: scheduleNewSessionCreateConfirmation({
      project: { id: project.id, name: project.name },
      schedule: request,
      model: selection,
      route: routeState,
      ...(wish.worktree ? { worktree: wish.worktree } : {}),
      ...(target.executionPolicy ? { executionPolicy: target.executionPolicy } : {}),
      networkAllowlist: scheduleTargetNetworkAllowlist(target) ?? [],
      projectAllowlist,
      nextAt,
    }),
    commit: async () => ({ ...(await schedules.create({ projectId: task.projectId, target }, request, context.signal)) }),
  }
}

const planUpdate = (context: ScheduleToolContext, args: unknown): ToolPlan => {
  const { resources, task } = context
  const input = parseDto(scheduleToolSchemas.schedule_update, args)
  const schedules = resources.schedules!
  const selectors = [input.at, input.every_seconds, input.daily, input.weekly, input.cron, input.rrule].filter((value) => value !== undefined).length
  if (selectors > 1 || (!selectors && input.title === undefined && input.prompt === undefined && input.policy === undefined && input.target === undefined))
    throw new ToolExecutionError('invalid_selector', '请提供名称、内容、策略、目标或一种定时规则。')
  const current = findManageableTask(context, input.id)
  if (current.groupId) throw new ToolExecutionError('schedule_group', '多项目日程不能单独修改，请使用更新日程组。')
  if (current.pendingLaunch) throw new ToolExecutionError('schedule_pending', '仍有启动中的运行，请稍后再试。')
  if (current.status === 'inactive') throw new ToolExecutionError('schedule_inactive', '日程已结束，请新建日程。')
  const change = scheduleUpdateChange(input)
  const nextPolicy = withScheduleErrors(() => applyPolicyUpdate(current.policy, input.policy, Date.now())) as SchedulePolicy | undefined
  if (current.target.kind === 'session') {
    if (input.target && input.target.kind !== 'session') throw new ToolExecutionError('target_switch', '已有会话日程不能更改投递目标。')
    const sessionId = current.target.sessionId
    const { project, routeState, sessionId: agentSessionId } = assertSessionTargetUsable(context, sessionId)
    const request: ScheduleUpdate = {
      id: input.id,
      expected: { record: current.record, target: current.target },
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.prompt !== undefined ? { prompt: input.prompt } : {}),
      ...(change ? { change } : {}),
      ...(input.policy !== undefined ? { policy: input.policy } : {}),
    }
    const nextAt = previewUpdateAt(current.record, request)
    const revision = resources.revision()
    return {
      binding: canonicalJson({
        kind: 'schedule-automation',
        operation: 'tool-update',
        scopeId: resources.scope.scopeId,
        generation: resources.scope.generation,
        projectId: task.projectId,
        currentTask: current,
        nextPolicy: nextPolicy ?? null,
        request,
        routeState,
        permissions: project.permissions,
        revision,
      }),
      request: scheduleUpdateConfirmation({
        project: { id: project.id, name: project.name },
        conversationId: sessionId,
        ...(agentSessionId ? { sessionId: agentSessionId } : {}),
        current: current.record,
        currentPolicy: current.policy,
        request,
        route: routeState,
        nextPolicy,
        nextAt,
      }),
      commit: async () => ({ ...(await schedules.update({ projectId: task.projectId }, request, { signal: context.signal })) }),
    }
  }
  if (input.target && input.target.kind === 'session') throw new ToolExecutionError('target_switch', '日程目标类型不能切换。')
  const project = projectForTool(resources, task.projectId)
  const projectAllowlist = project.networkAllowlist ?? []
  const wish = input.target?.kind === 'new-session' ? input.target : undefined
  const model = wish?.model ?? current.target.model
  const worktree = wish?.worktree ?? current.target.worktree
  const executionPolicy = wish?.executionPolicy ?? current.target.executionPolicy
  const existingAllowlist = scheduleTargetNetworkAllowlist(current.target)
  const requestedAllowlist = wish === undefined ? undefined : wish.networkAllowlist !== undefined ? wish.networkAllowlist : wish.executionPolicy?.networkAllowlist
  if (current.groupId) throw new ToolExecutionError('group_target', '多项目日程不能单独修改目标，请使用组更新。')
  if (worktree) assertToolWorktree(resources, task.projectId, worktree)
  const computedRoute = routeForSelection(resources, model)
  const rebindRoute = input.prompt !== undefined || change !== undefined || input.target !== undefined
  const routeState = computedRoute
  const nextRoute = rebindRoute ? computedRoute : current.target.route
  const nextTarget: ScheduleNewSessionTarget = withScheduleErrors(() =>
    snapshotScheduleTargetNetworkAllowlist(
      normalizeScheduleTarget({
        kind: 'new-session',
        model,
        route: nextRoute,
        ...(worktree ? { worktree } : {}),
        ...(executionPolicy ? { executionPolicy: { permissionPreset: executionPolicy.permissionPreset, approvalPolicy: executionPolicy.approvalPolicy } } : {}),
        ...(requestedAllowlist !== undefined ? { networkAllowlist: requestedAllowlist } : {}),
      }),
      wish ? (existingAllowlist !== undefined ? projectAllowlist : []) : (existingAllowlist ?? []),
    ),
  )
  withScheduleErrors(() => {
    assertScheduleTarget(nextTarget)
    assertProcessTargetPolicy(nextTarget, nextPolicy)
  })
  const nextAllowlist = scheduleTargetNetworkAllowlist(nextTarget) ?? []
  const request: ScheduleUpdate = {
    id: input.id,
    expected: { record: current.record, target: current.target },
    ...(input.title !== undefined ? { title: input.title } : {}),
    ...(input.prompt !== undefined ? { prompt: input.prompt } : {}),
    ...(change ? { change } : {}),
    ...(input.policy !== undefined ? { policy: input.policy } : {}),
    ...(wish
      ? {
          target: {
            kind: 'new-session' as const,
            model,
            ...(worktree ? { worktree } : {}),
            ...(nextTarget.executionPolicy ? { executionPolicy: nextTarget.executionPolicy } : {}),
            networkAllowlist: nextAllowlist,
          },
        }
      : {}),
  }
  const nextAt = previewUpdateAt(current.record, request)
  const revision = resources.revision()
  return {
    binding: canonicalJson({
      kind: 'schedule-automation',
      operation: 'tool-update',
      scopeId: resources.scope.scopeId,
      generation: resources.scope.generation,
      projectId: task.projectId,
      currentTask: current,
      request,
      nextTarget,
      nextPolicy: nextPolicy ?? null,
      routeState,
      projectAllowlist,
      permissions: project.permissions,
      revision,
    }),
    request: scheduleNewSessionUpdateConfirmation({
      project: { id: project.id, name: project.name },
      currentRecord: current.record,
      currentTarget: current.target,
      currentPolicy: current.policy,
      request,
      nextTarget,
      nextPolicy,
      nextAt,
    }),
    commit: async () => ({ ...(await schedules.update({ projectId: task.projectId }, request, rebindRoute ? { route: computedRoute, signal: context.signal } : { signal: context.signal })) }),
  }
}

const planPause = (context: ScheduleToolContext, args: unknown): ToolPlan => {
  const { resources, task } = context
  const input = parseDto(scheduleToolSchemas.schedule_pause, args)
  const schedules = resources.schedules!
  const current = findManageableTask(context, input.id)
  if (current.groupId) throw new ToolExecutionError('schedule_group', '多项目日程不能单独暂停，请使用更新日程组。')
  if (current.pendingLaunch) throw new ToolExecutionError('schedule_pending', '仍有启动中的运行，请稍后再试。')
  if (!isRecurringScheduleRecord(current.record)) throw new ToolExecutionError('invalid_rule', '仅周期性日程可以暂停。')
  if (current.status !== 'active') throw new ToolExecutionError('schedule_inactive', '日程已暂停或已结束。')
  const project = resources.projectSnapshot(task.projectId)
  if (!project) throw new ToolExecutionError('project_unavailable', '项目不可用。')
  if (current.target.kind === 'session') {
    assertScheduleSessionBinding(
      { conversations: resources.conversations, sessionHeader: resources.sessionHeader!, projectSnapshot: resources.projectSnapshot },
      { projectId: task.projectId, sessionId: current.target.sessionId },
    )
  }
  const revision = resources.revision()
  return {
    binding: canonicalJson({
      kind: 'schedule-automation',
      operation: 'tool-pause',
      scopeId: resources.scope.scopeId,
      generation: resources.scope.generation,
      projectId: task.projectId,
      currentTask: current,
      permissions: project.permissions,
      revision,
    }),
    request: schedulePauseConfirmation({
      project: { id: project.id, name: project.name },
      record: current.record,
      target: current.target,
      policy: current.policy,
      ...(current.target.kind === 'session' ? { conversationId: current.target.sessionId } : {}),
    }),
    commit: async () => {
      try {
        return await schedules.pause({ projectId: task.projectId }, input.id, context.signal)
      } catch (error: unknown) {
        if (error instanceof Error && /日程已更新|启动中|投递中/.test(error.message)) throw new ToolExecutionError('schedule_drift', error.message)
        throw error
      }
    },
  }
}

const planResume = async (context: ScheduleToolContext, args: unknown): Promise<ToolPlan> => {
  const { resources, task } = context
  const input = parseDto(scheduleToolSchemas.schedule_resume, args)
  const schedules = resources.schedules!
  const current = findManageableTask(context, input.id)
  if (current.groupId) throw new ToolExecutionError('schedule_group', '多项目日程不能单独恢复，请使用更新日程组。')
  if (current.pendingLaunch) throw new ToolExecutionError('schedule_pending', '仍有启动中的运行，请稍后再试。')
  const recurringRecord = current.record
  if (!isRecurringScheduleRecord(recurringRecord)) throw new ToolExecutionError('invalid_rule', '仅周期性日程可以恢复。')
  if (current.status !== 'inactive') throw new ToolExecutionError('schedule_active', '日程已处于启用状态。')
  const now = Date.now()
  if (current.policy?.expiresAt !== undefined && Date.parse(current.policy.expiresAt) <= now) throw new ToolExecutionError('schedule_expired', '日程已过期，不能恢复；请编辑或新建日程。')
  if (current.policy?.maxRuns !== undefined && (current.completedRuns ?? 0) >= current.policy.maxRuns)
    throw new ToolExecutionError('schedule_max_runs', '日程已达最大运行次数，不能恢复；请编辑或新建日程。')
  const renewed = withScheduleErrors(() => renewRecurringScheduleRecord(recurringRecord, now))
  const expected = { record: current.record, target: current.target }
  if (current.target.kind === 'session') {
    const sessionId = current.target.sessionId
    const { project, routeState, sessionId: agentSessionId } = assertSessionTargetUsable(context, sessionId)
    const revision = resources.revision()
    return {
      binding: canonicalJson({
        kind: 'schedule-automation',
        operation: 'tool-resume',
        scopeId: resources.scope.scopeId,
        generation: resources.scope.generation,
        projectId: task.projectId,
        currentTask: current,
        request: { id: input.id, expected },
        routeState,
        permissions: project.permissions,
        revision,
      }),
      request: scheduleSessionReconfirmConfirmation({
        project: { id: project.id, name: project.name },
        conversationId: sessionId,
        ...(agentSessionId ? { sessionId: agentSessionId } : {}),
        record: current.record,
        policy: current.policy,
        nextScheduledAt: renewed.scheduledAt,
        route: routeState,
        permissions: project.permissions,
      }),
      commit: async () => ({
        ...(await schedules.reconfirm({ projectId: task.projectId }, { id: input.id, expected }, context.signal)),
      }),
    }
  }
  const target = current.target
  const project = projectForTool(resources, task.projectId)
  if (target.worktree) assertToolWorktree(resources, task.projectId, target.worktree)
  const routeState = routeForSelection(resources, target.model)
  try {
    await resources.runtimeKey(resources.scope, task.projectId, target.model)
  } catch (error: unknown) {
    if (error instanceof ToolExecutionError) throw error
    throw new ToolExecutionError('model_unavailable', '模型凭据不可用，请重新配置 Key 后再恢复。')
  }
  const revision = resources.revision()
  return {
    binding: canonicalJson({
      kind: 'schedule-automation',
      operation: 'tool-resume',
      scopeId: resources.scope.scopeId,
      generation: resources.scope.generation,
      projectId: task.projectId,
      currentTask: current,
      request: { id: input.id, expected, target: { kind: 'new-session', model: target.model, route: routeState } },
      routeState,
      permissions: project.permissions,
      revision,
    }),
    request: scheduleReconfirmConfirmation({
      project: { id: project.id, name: project.name },
      record: current.record,
      target,
      policy: current.policy,
      route: routeState,
      permissions: project.permissions,
      nextScheduledAt: renewed.scheduledAt,
    }),
    commit: async () => ({
      ...(await schedules.reconfirm({ projectId: task.projectId }, { id: input.id, expected, target: { kind: 'new-session', model: target.model, route: routeState } }, context.signal)),
    }),
  }
}

const planRun = (context: ScheduleToolContext, args: unknown): ToolPlan => {
  const { resources, task } = context
  const input = parseDto(scheduleToolSchemas.schedule_run, args)
  const schedules = resources.schedules!
  const current = findManageableTask(context, input.id)
  if (current.pendingLaunch) throw new ToolExecutionError('schedule_pending', '仍有启动中的运行，请稍后再试。')
  if (current.status !== 'active') throw new ToolExecutionError('schedule_inactive', '日程已停用或已结束。')
  const skip = manualPolicySkipReason(current, Date.now())
  if (skip === 'expired') throw new ToolExecutionError('schedule_expired', '日程已过期，不能运行。')
  if (skip === 'maxRuns') throw new ToolExecutionError('schedule_max_runs', '日程已达最大运行次数，不能运行。')
  const base = {
    kind: 'schedule-automation',
    operation: 'tool-run',
    scopeId: resources.scope.scopeId,
    generation: resources.scope.generation,
    projectId: task.projectId,
    id: input.id,
    record: current.record,
    target: current.target,
    policy: current.policy ?? null,
    completedRuns: current.completedRuns ?? 0,
    retryState: current.retryState ?? null,
    status: current.status,
    revision: resources.revision(),
  }
  if (current.target.kind === 'session') {
    const sessionId = current.target.sessionId
    const { project, routeState, sessionId: agentSessionId } = assertSessionTargetUsable(context, sessionId)
    return {
      binding: canonicalJson({ ...base, routeState, permissions: project.permissions }),
      request: scheduleRunConfirmation({
        project: { id: project.id, name: project.name },
        record: current.record,
        target: current.target,
        policy: current.policy,
        route: routeState,
        permissions: project.permissions,
        conversationId: sessionId,
        ...(agentSessionId ? { sessionId: agentSessionId } : {}),
      }),
      commit: async () => ({ ...(await schedules.runNow({ projectId: task.projectId }, input.id)) }),
    }
  }
  const project = projectForTool(resources, task.projectId)
  if (current.target.worktree) assertToolWorktree(resources, task.projectId, current.target.worktree)
  const routeState = routeForSelection(resources, current.target.model)
  return {
    binding: canonicalJson({ ...base, routeState, permissions: project.permissions }),
    request: scheduleRunConfirmation({
      project: { id: project.id, name: project.name },
      record: current.record,
      target: current.target,
      policy: current.policy,
      route: routeState,
      permissions: project.permissions,
    }),
    commit: async () => ({ ...(await schedules.runNow({ projectId: task.projectId }, input.id)) }),
  }
}

const planDelete = (context: ScheduleToolContext, args: unknown): ToolPlan => {
  const { resources, task } = context
  const input = parseDto(scheduleToolSchemas.schedule_delete, args)
  const schedules = resources.schedules!
  const current = findManageableTask(context, input.id)
  if (current.groupId) throw new ToolExecutionError('schedule_group', '多项目日程不能单独删除，请使用删除日程组。')
  if (current.pendingLaunch) throw new ToolExecutionError('schedule_pending', '仍有启动中的运行，请稍后再试。')
  const project = resources.projectSnapshot(task.projectId)
  if (!project) throw new ToolExecutionError('project_unavailable', '项目不可用。')
  const revision = resources.revision()
  return {
    binding: canonicalJson({
      kind: 'schedule-automation',
      operation: 'tool-delete',
      scopeId: resources.scope.scopeId,
      generation: resources.scope.generation,
      projectId: task.projectId,
      currentTask: current,
      permissions: project.permissions,
      revision,
    }),
    request: scheduleDeleteConfirmation({
      project: { id: project.id, name: project.name },
      record: current.record,
      target: current.target,
      policy: current.policy,
    }),
    commit: async () => {
      try {
        return { id: input.id, deleted: await schedules.deleteExpected({ projectId: task.projectId }, input.id, { record: current.record, target: current.target }, context.signal) }
      } catch (error: unknown) {
        if (error instanceof Error && /日程已更新|启动中/.test(error.message)) throw new ToolExecutionError('schedule_drift', error.message)
        throw error
      }
    },
  }
}

const scheduleSummary = (task: ScheduleTask): JsonValue => {
  const { prompt: _prompt, ...record } = task.record
  const target: JsonValue =
    task.target.kind === 'session'
      ? { kind: 'session', sessionId: task.target.sessionId }
      : task.target.kind === 'new-session'
        ? {
            kind: 'new-session',
            model: task.target.model,
            ...(task.target.worktree ? { worktree: task.target.worktree } : {}),
            ...(task.target.executionPolicy ? { executionPolicy: task.target.executionPolicy } : {}),
            ...(task.target.networkAllowlist !== undefined ? { networkAllowlist: task.target.networkAllowlist } : {}),
          }
        : { kind: task.target.kind }
  return {
    ...record,
    status: task.status,
    target,
    ...(task.policy !== undefined ? { policy: task.policy } : {}),
    ...(task.completedRuns !== undefined ? { completedRuns: task.completedRuns } : {}),
    ...(task.groupId ? { groupId: task.groupId } : {}),
    pendingLaunch: task.pendingLaunch !== undefined,
  }
}

export const executeScheduleTool = async (name: string, args: unknown, context: ScheduleToolContext): Promise<JsonValue> => {
  const { resources, task, rootState, gate } = context
  const sessionId = resources.conversations.find(task.taskId)?.id ?? task.conversation?.id ?? task.taskId
  const child = context.childId ? rootState().children.find((row) => row.id === context.childId) : undefined
  if (!resources.sessionHeader || !resources.schedules) throw new ToolExecutionError('SCHEDULE_UNAVAILABLE', 'Schedule Host unavailable')
  const depth = effectiveScheduleDepth({ sessionHeader: resources.sessionHeader }, context.childId ?? sessionId, child?.work?.depth ?? (context.childId ? 1 : 0))
  if (depth > 0) throw new ToolExecutionError('subagent_session', '子 Agent 不能使用日程管理工具。')
  await gate()
  context.signal.throwIfAborted()
  if (name !== 'schedule_list') {
    const mode = rootState().agent?.mode ?? task.agent?.mode
    if (mode === 'fake') throw new ToolExecutionError('fake_session', '演示会话仅用于开发与测试，不能继续执行。')
    if (mode !== 'real') throw new ToolExecutionError('session_unavailable', '会话不是已确认的真实模型会话，不能管理自动发送请求的日程。')
  }
  if (name === 'schedule_list') {
    return resources.schedules
      .list({ projectId: task.projectId })
      .tasks.filter((row) => row.target.kind !== 'command' && row.target.kind !== 'script')
      .map(scheduleSummary)
  }
  if (name === 'schedule_create' || name === 'schedule_update') {
    const target = args !== null && typeof args === 'object' && 'target' in args ? args.target : undefined
    if (target !== null && typeof target === 'object' && 'kind' in target && target.kind === 'command') throw new ToolExecutionError('schedule_command', '固定命令日程不能通过 Agent 工具管理。')
    if (target !== null && typeof target === 'object' && 'kind' in target && target.kind === 'script') throw new ToolExecutionError('schedule_script', '固定脚本日程不能通过 Agent 工具管理。')
  }
  const inspect =
    name === 'schedule_create'
      ? () => planCreate(context, parseDto(scheduleToolSchemas.schedule_create, args))
      : name === 'schedule_delete'
        ? () => planDelete(context, args)
        : name === 'schedule_pause'
          ? () => planPause(context, args)
          : name === 'schedule_resume'
            ? () => planResume(context, args)
            : name === 'schedule_run'
              ? () => planRun(context, args)
              : name === 'schedule_update'
                ? () => planUpdate(context, args)
                : () => {
                    throw new ToolExecutionError('unknown_tool', '未知的日程工具。')
                  }
  const plan = await inspect()
  return confirmToolPlan(context, plan, inspect)
}
