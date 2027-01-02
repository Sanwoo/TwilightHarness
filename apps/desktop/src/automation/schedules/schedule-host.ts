import { canonicalJson } from '@workspace/shared/common'
import type { ProcessPolicy } from '@workspace/shared/capabilities'
import {
  type ScheduleCommandTarget,
  type ScheduleScriptTarget,
  type ScheduleTask,
  type ScheduleWorktree,
  ScheduleInputError,
  assertScheduleTarget as assertScheduleTargetShape,
  normalizeScheduleNetworkAllowlist,
  scheduleTargetNetworkAllowlist,
} from '@workspace/shared/schedules'
import { inboxDelivery } from '@workspace/shared/sessions'
import { resolve as resolvePath, isAbsolute } from 'node:path'
import type { CapabilityResources, ConversationResources, ExecutionResources, ModelChatResources, ProfileScopeResources, TaskApi, WorkspaceResources } from '../../kernel/contracts/profile.ts'
import { modelRouteState } from '../../kernel/policy/index.ts'
import { runScheduledCommand } from '../../capabilities/process/scheduled-command.ts'
import { runScheduledScript } from '../../capabilities/process/scheduled-script.ts'
import type { ProcessHost } from '../../platform/process/process-host.ts'
import { LocalOperationError } from '../../storage/local-error.ts'
import { ScheduleTargetUnavailableError } from './schedule-errors.ts'
import type { TaskSessionPolicy } from '../../execution/approvals/operation-approvals.ts'
import { containsPath } from '../../storage/path-containment.ts'
import { assertProcessTargetLimits } from './schedule-policy-rules.ts'
import type {
  ScheduleClock,
  ScheduleCommandExecutionResult,
  ScheduleCommandPreflightResult,
  ScheduleCommandPrepared,
  ScheduleCommandRequest,
  ScheduleCommandRuntime,
  ScheduleDeliveryRequest,
  ScheduleMcpEvent,
  ScheduleNewSessionRequest,
  ScheduleNewSessionRuntime,
  ScheduleNotificationSource,
  SchedulePreflightResult as RuntimePreflightResult,
  ScheduleRunInspection,
  ScheduleScriptPrepared,
  ScheduleScriptRequest,
  ScheduleScriptRuntime,
} from './schedule-runtime.ts'
import { createScheduleMaintenance } from './schedule-maintenance.ts'
import { createScheduleService, type ScheduleSessionBinding, type Schedules } from './schedule-service.ts'

type ScheduleHostResources = Pick<ConversationResources, 'conversations' | 'sessionHeader'> &
  Pick<ProfileScopeResources, 'projectSnapshot' | 'revision' | 'scope'> &
  Pick<TaskApi, 'openTask' | 'findTask'> &
  Pick<CapabilityResources, 'scheduleStore' | 'scheduleHistoryStore' | 'worktrees' | 'mcp' | 'mcpSettings' | 'processHost'> &
  Pick<ExecutionResources, 'taskControl'> &
  Pick<ModelChatResources, 'models' | 'runtimeKey' | 'modelTransaction'> &
  Pick<WorkspaceResources, 'workspace'>

type WorktreeCheckResources = Pick<ProfileScopeResources, 'projectSnapshot'> & Pick<WorkspaceResources, 'workspace'> & Pick<CapabilityResources, 'worktrees'>

/** The persisted header remains authoritative when an actor is restored without a live parent. */
export const effectiveScheduleDepth = (resources: Pick<ConversationResources, 'sessionHeader'>, sessionId: string, runtimeDepth: number): number => {
  const header = resources.sessionHeader(sessionId)
  return Math.max(runtimeDepth, header.delegationDepth ?? 0, header.parentSession || header.origin === 'subagent' ? 1 : 0)
}

export const assertScheduleTarget = (
  resources: Pick<ConversationResources, 'conversations' | 'sessionHeader'> & Pick<ProfileScopeResources, 'projectSnapshot'>,
  binding: ScheduleSessionBinding,
): void => {
  if (!resources.projectSnapshot(binding.projectId) || !resources.conversations.identities().some((row) => row.id === binding.sessionId && row.projectId === binding.projectId))
    throw new ScheduleTargetUnavailableError('日程的原会话不可用。')
  if (effectiveScheduleDepth(resources, binding.sessionId, 0) > 0) throw new ScheduleInputError('subagent_session', '子 Agent 不能管理日程。')
  if (resources.conversations.catalog().entries.some((row) => row.id === binding.sessionId && row.archived)) throw new ScheduleTargetUnavailableError('会话已归档。')
}

/** Verify a schedule worktree repository is still inside the project's active directory grants. */
export const assertScheduleWorktree = (resources: WorktreeCheckResources, projectId: string, worktree: ScheduleWorktree): void => {
  const project = resources.projectSnapshot(projectId)
  if (!project) throw new LocalOperationError('项目不可用。')
  if (!project.permissions.fileAccess) throw new LocalOperationError('文件访问权限未授权，不能创建 Worktree。')
  if (!resources.worktrees) throw new LocalOperationError('Worktree 执行宿主不可用。')
  const synthetic = 'schedule-worktree-preflight'
  let policy: ReturnType<WorkspaceResources['workspace']['processPolicy']>
  try {
    policy = resources.workspace.processPolicy(projectId, synthetic, synthetic, worktree.repository)
  } catch (error: unknown) {
    throw new LocalOperationError(`Worktree 仓库不在项目授权范围内或不可用：${error instanceof Error ? error.message : '授权检查失败。'}`, { cause: error })
  }
  if (!containsPath(policy.policy.workspaceRoot, policy.cwd)) throw new LocalOperationError('Worktree 仓库不在项目授权范围内或不可用。')
}

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : '发生未知错误，请刷新后重试。')

const processPolicyForTarget = (resolved: ProcessPolicy, target: ScheduleCommandTarget | ScheduleScriptTarget): ProcessPolicy => ({
  ...resolved,
  mode: target.permissionPreset,
  // Legacy targets without a snapshot default to deny-all; never fall back to the mutable project allowlist.
  networkAllowlist: normalizeScheduleNetworkAllowlist(target.networkAllowlist ?? []),
})

const preflightNewSession = async (resources: ScheduleHostResources, request: ScheduleNewSessionRequest): Promise<RuntimePreflightResult> => {
  const target = request.target
  request.signal?.throwIfAborted()
  try {
    assertScheduleTargetShape(target)
  } catch (error: unknown) {
    return { ok: false, reason: '配置无效', detail: errorMessage(error) }
  }
  try {
    resources.revision()
  } catch (error: unknown) {
    return { ok: false, reason: '状态已失效', detail: errorMessage(error) }
  }
  const project = resources.projectSnapshot(request.projectId)
  if (!project) return { ok: false, reason: '项目不可用', detail: '项目已删除或不可用。' }
  if (!resources.taskControl?.confirmed()) return { ok: false, reason: '执行器不可用', detail: '当前执行会话未连接。' }
  let planned: ReturnType<ScheduleHostResources['models']['planSelection']>
  try {
    planned = resources.models.planSelection(target.model)
  } catch (error: unknown) {
    return { ok: false, reason: '模型不可用', detail: errorMessage(error) }
  }
  const providers = resources.models.view().providers
  if (canonicalJson(modelRouteState(providers, planned.route)) !== canonicalJson(target.route))
    return { ok: false, reason: '模型路由已变化', detail: '模型端点或路由与保存时不一致，请重新确认并启用日程。' }
  try {
    await resources.runtimeKey(resources.scope, request.projectId, target.model)
  } catch (error: unknown) {
    return { ok: false, reason: '模型凭据不可用', detail: errorMessage(error) }
  }
  request.signal?.throwIfAborted()
  try {
    const prepared = await resources.models.prepare(target.model)
    if (canonicalJson(modelRouteState(resources.models.view().providers, prepared.model)) !== canonicalJson(target.route))
      return { ok: false, reason: '模型路由已变化', detail: '模型端点或路由在准备后发生变化，请重新确认并启用日程。' }
  } catch (error: unknown) {
    return { ok: false, reason: '模型不可用', detail: errorMessage(error) }
  }
  request.signal?.throwIfAborted()
  const current = resources.projectSnapshot(request.projectId)
  if (!current) return { ok: false, reason: '项目不可用', detail: '项目已删除或不可用。' }
  if (target.worktree) {
    if (!current.permissions.fileAccess) return { ok: false, reason: '文件访问权限未授权', detail: '项目未启用文件访问权限，不能创建 Worktree。' }
    if (!resources.worktrees) return { ok: false, reason: 'Worktree 不可用', detail: 'Worktree 执行宿主不可用。' }
    try {
      assertScheduleWorktree(resources, request.projectId, target.worktree)
    } catch (error: unknown) {
      return { ok: false, reason: 'Worktree 不可用', detail: errorMessage(error) }
    }
  }
  return { ok: true }
}

const launchNewSession = async (resources: ScheduleHostResources, request: ScheduleNewSessionRequest, pending: { runId: string }): Promise<{ taskId: string; sessionId: string }> => {
  const target = request.target
  request.signal?.throwIfAborted()
  const control = resources.taskControl
  if (!control?.confirmed()) throw new LocalOperationError('执行器不可用。')
  const model = resources.models.resolve(target.model).model
  // Legacy targets without a snapshot default to deny-all; never inherit the current project allowlist.
  const allowlist = scheduleTargetNetworkAllowlist(target) ?? []
  const sessionPolicy: TaskSessionPolicy = {
    ...(target.executionPolicy ?? {}),
    networkAllowlist: allowlist,
  }
  const create = () => {
    request.signal?.throwIfAborted()
    return control.create(
      request.projectId,
      { mode: 'real', model: target.model, prompt: request.prompt },
      undefined,
      target.worktree ? { repository: target.worktree.repository, from: target.worktree.from } : undefined,
      undefined,
      { selection: target.model, route: model, binding: target.route, chatDocument: null },
      {
        taskId: pending.runId,
        source: request.source,
        literalPrompt: true,
        ...(sessionPolicy ? { sessionPolicy } : {}),
      },
    )
  }
  const created = resources.modelTransaction ? await resources.modelTransaction(create) : await create()
  const sessionId = resources.conversations.find(created.taskId)?.id ?? created.taskId
  return { taskId: created.taskId, sessionId }
}

const inspectNewSessionTask = (resources: ScheduleHostResources, taskId: string): ScheduleRunInspection => {
  const found = resources.findTask(taskId)
  if (!found) return { exists: false }
  const conversation = resources.conversations.find(taskId)
  const sessionId = conversation?.id ?? found.conversation?.id
  return { exists: true, taskId, phase: found.phase, complete: Boolean(found.agent) && found.phase !== 'ready', ...(sessionId ? { sessionId } : {}) }
}

const mcpServerExists = (resources: ScheduleHostResources, serverName: string): boolean => {
  const matches = (server: { serverName: string; enabled: boolean }): boolean => server.serverName === serverName && server.enabled
  const mcp = resources.mcp
  if (mcp) return mcp.view().servers.some(matches) || mcp.pluginServers().some(matches)
  const settings = resources.mcpSettings
  return settings.view().servers.some(matches) || settings.pluginServers().some(matches)
}

const worktreeSnapshot = (resources: ScheduleHostResources, taskId: string, cleanupAfterDays?: number): import('@workspace/shared/schedules').ScheduleHistoryRecord['worktree'] => {
  const worktree = resources.conversations.find(taskId)?.worktree
  if (!worktree) return undefined
  return { ...worktree, ...(cleanupAfterDays !== undefined ? { cleanupAfterDays } : {}) }
}

const toNotificationSource = (resources: ScheduleHostResources): ScheduleNotificationSource | undefined => {
  const mcp = resources.mcp
  if (!mcp) return undefined
  return { subscribe: (listener: (event: ScheduleMcpEvent) => void) => mcp.onNotification(listener) }
}

const runProcessPreflight = async (
  resources: ScheduleHostResources,
  processHost: ProcessHost | undefined,
  request: ScheduleCommandRequest | ScheduleScriptRequest,
): Promise<ScheduleCommandPreflightResult> => {
  request.signal?.throwIfAborted()
  const target = request.target
  try {
    assertScheduleTargetShape(target)
  } catch (error: unknown) {
    return { ok: false, reason: '配置无效', detail: errorMessage(error) }
  }
  if (target.kind !== 'command' && target.kind !== 'script') return { ok: false, reason: '配置无效', detail: '日程目标不是固定命令或脚本。' }
  try {
    assertProcessTargetLimits(target)
  } catch (error: unknown) {
    return { ok: false, reason: '配置无效', detail: errorMessage(error) }
  }
  try {
    resources.revision()
  } catch (error: unknown) {
    return { ok: false, reason: '状态已失效', detail: errorMessage(error) }
  }
  const project = resources.projectSnapshot(request.projectId)
  if (!project) return { ok: false, reason: '项目不可用', detail: '项目已删除或不可用。' }
  if (!project.permissions.fileAccess) return { ok: false, reason: '文件访问权限未授权', detail: '项目未启用文件访问权限。' }
  if (!processHost) return { ok: false, reason: '执行器不可用', detail: '进程执行宿主不可用。' }
  const syntheticTaskId = `schedule-${target.kind}-${request.scheduleId}`
  const syntheticSessionId = `schedule-${target.kind}-run-${request.runId}`
  let prepared: ScheduleCommandPrepared
  try {
    const base = resources.workspace.cwd(request.projectId, syntheticTaskId, syntheticSessionId)
    if (!base) return { ok: false, reason: '工作目录不可用', detail: '项目没有已授权的活动工作目录。' }
    const directory = target.kind === 'command' && target.cwd !== undefined ? (isAbsolute(target.cwd) ? target.cwd : resolvePath(base, target.cwd)) : base
    const resolved = resources.workspace.processPolicy(request.projectId, syntheticTaskId, syntheticSessionId, directory)
    if (!containsPath(resolved.policy.workspaceRoot, resolved.cwd) && resolved.policy.additionalWritableRoots.every((root) => !containsPath(root, resolved.cwd))) {
      return { ok: false, reason: '工作目录不可用', detail: '工作目录不在项目授权范围内。' }
    }
    prepared = {
      cwd: resolved.cwd,
      policy: processPolicyForTarget(resolved.policy, target),
      timeoutMs: target.timeoutSeconds * 1000,
    }
  } catch (error: unknown) {
    return { ok: false, reason: '工作目录不可用', detail: errorMessage(error) }
  }
  request.signal?.throwIfAborted()
  return { ok: true, prepared }
}

const executeProcess = (
  resources: ScheduleHostResources,
  processHost: ProcessHost | undefined,
  request: ScheduleCommandRequest | ScheduleScriptRequest,
  prepared: ScheduleScriptPrepared,
): Promise<ScheduleCommandExecutionResult> => {
  if (!processHost) {
    return Promise.resolve({
      exitCode: null,
      output: '',
      durationMs: 0,
      timedOut: false,
      truncated: false,
      canceled: false,
      error: '进程执行宿主不可用。',
    })
  }
  const target = request.target
  const label = target.kind === 'command' ? '固定命令' : '固定脚本'
  const guard = (): void => {
    resources.revision()
    const project = resources.projectSnapshot(request.projectId)
    if (!project) throw new LocalOperationError(`${label}目标项目不可用。`)
    if (!project.permissions.fileAccess) throw new LocalOperationError('项目文件访问权限未授权。')
    const syntheticTaskId = `schedule-${target.kind}-${request.scheduleId}`
    const syntheticSessionId = `schedule-${target.kind}-run-${request.runId}`
    const current = resources.workspace.processPolicy(request.projectId, syntheticTaskId, syntheticSessionId, prepared.cwd)
    const policy = processPolicyForTarget(current.policy, target)
    if (current.cwd !== prepared.cwd || canonicalJson({ cwd: current.cwd, policy }) !== canonicalJson({ cwd: prepared.cwd, policy: prepared.policy })) {
      throw new LocalOperationError(`${label}工作目录或沙箱授权已变化。`)
    }
  }
  return 'command' in request
    ? runScheduledCommand(processHost, {
        command: request.command,
        cwd: prepared.cwd,
        policy: prepared.policy,
        timeoutMs: prepared.timeoutMs,
        signal: request.signal ?? new AbortController().signal,
        guard,
      })
    : runScheduledScript(processHost, {
        script: request.script,
        cwd: prepared.cwd,
        policy: prepared.policy,
        timeoutMs: prepared.timeoutMs,
        signal: request.signal ?? new AbortController().signal,
        guard,
      })
}

export interface CreateSchedulesOptions {
  clock?: ScheduleClock
  allowFakeModel?: boolean | undefined
  notifications?: ScheduleNotificationSource | undefined
  processHost?: ProcessHost | undefined
  maintenance?: { intervalMs?: number | undefined; disabled?: boolean | undefined } | undefined
}

export const createSchedules = (resources: ScheduleHostResources, options: CreateSchedulesOptions = {}): Schedules => {
  const newSession: ScheduleNewSessionRuntime = {
    preflight: (request) => preflightNewSession(resources, request),
    launch: (request, pending) => launchNewSession(resources, request, pending),
    inspect: (taskId) => inspectNewSessionTask(resources, taskId),
  }
  const processHost = options.processHost ?? resources.processHost
  const command: ScheduleCommandRuntime = {
    preflight: (request) => runProcessPreflight(resources, processHost, request),
    execute: (request, prepared) => executeProcess(resources, processHost, request, prepared),
  }
  const script: ScheduleScriptRuntime = {
    preflight: (request) => runProcessPreflight(resources, processHost, request),
    execute: (request, prepared) => executeProcess(resources, processHost, request, prepared),
  }
  const notifications = options.notifications ?? toNotificationSource(resources)
  const service = createScheduleService(resources.scheduleStore, {
    clock: options.clock,
    guard: (): void => {
      resources.revision()
    },
    assertProject: (projectId): void => {
      if (!resources.projectSnapshot(projectId)) throw new Error('项目不可用。')
    },
    assertTarget: (binding): void => assertScheduleTarget(resources, binding),
    resolve: async (request: ScheduleDeliveryRequest) => {
      if (request.target.kind !== 'session') throw new Error('日程目标不是已有会话。')
      const sessionId = request.target.sessionId
      assertScheduleTarget(resources, { projectId: request.projectId, sessionId })
      const identity = resources.conversations.identities().find((row) => row.id === sessionId)!
      const latest = await resources.openTask(identity.latestTaskId)
      const root = resources.findTask(identity.rootTaskId)
      const mode = root?.agent?.mode ?? latest?.agent?.mode
      if (options.allowFakeModel !== true) {
        if (mode === 'fake') throw new ScheduleTargetUnavailableError('演示会话仅用于开发与测试，不能继续执行。')
        if (mode !== 'real') throw new ScheduleTargetUnavailableError('会话不是已确认的真实模型会话，不能继续执行。')
      }
      if (!resources.taskControl?.confirmed()) throw new Error('Session activation provider unavailable')
      return {
        followup: (id, text) =>
          resources.taskControl!.send(sessionId, {
            id,
            requestId: id,
            source: request.source,
            content: text.match(/[\s\S]{1,8000}/g)!.map((part) => ({ kind: 'text' as const, text: part })),
            ...inboxDelivery('followup'),
          }),
        flush: () => resources.conversations.flush(sessionId),
      }
    },
    newSession,
    command,
    script,
    historyStore: resources.scheduleHistoryStore,
    ...(notifications ? { notifications } : {}),
    worktreeSnapshot: (taskId, cleanupAfterDays) => worktreeSnapshot(resources, taskId, cleanupAfterDays),
    eventServerExists: (serverName) => mcpServerExists(resources, serverName),
    projectExists: (projectId) => resources.projectSnapshot(projectId) !== undefined,
    validateTask: (task: ScheduleTask): void => {
      if (!resources.projectSnapshot(task.projectId)) throw new Error('项目不可用。')
    },
  })
  const maintenance =
    options.maintenance?.disabled === true
      ? undefined
      : createScheduleMaintenance(
          {
            revision: resources.revision,
            scope: resources.scope,
            conversations: resources.conversations,
            findTask: resources.findTask,
            ...(resources.worktrees ? { worktrees: resources.worktrees } : {}),
            taskControl: resources.taskControl,
            schedules: service,
          },
          {
            clock: options.clock,
            ...(options.maintenance?.intervalMs !== undefined ? { intervalMs: options.maintenance.intervalMs } : {}),
            report: (error) => console.warn('Schedule worktree maintenance skipped:', error),
          },
        )
  let closed = false
  return {
    ...service,
    requestDrive: (): void => {
      if (closed) return
      maintenance?.resume()
      service.requestDrive()
    },
    suspend: (): void => {
      maintenance?.suspend()
      service.suspend()
    },
    dispose: async (): Promise<void> => {
      closed = true
      maintenance?.dispose()
      await service.dispose()
    },
  }
}
