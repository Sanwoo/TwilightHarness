/**
 * Forge runtime context, scope validation and observation snapshots.
 * Profile-owned observations have leases; only binding and explicit action facts enter the Session journal.
 */
import { type ForgeAction, type ForgeDiff, type ForgeFailure, type ForgeReference, type ForgeScope, type ForgeSnapshot, type ForgeView, forgeReferenceKey } from '@workspace/shared/capabilities'
import type { ChangeNotifier } from '@workspace/shared/common'
import type { CapabilityResources, ConversationResources, ExecutionResources, ProfileScopeResources, TaskApi, WorkspaceResources } from '../../kernel/contracts/profile.ts'
import { operationApprovals } from '../../execution/approvals/operation-approvals.ts'
import { ForgeError } from './forge-cli.ts'
import type { GitHubProvider } from './forge-github-provider.ts'

/** Observation cache row for one conversation's Forge state. */
export interface Observation {
  repository: ForgeView['repository']
  branch: string | null
  candidates: ForgeReference[]
  snapshot: ForgeSnapshot | null
  error: ForgeFailure | null
  updatedAt: number | null
  due: number
  refreshing: boolean
  cwd: string
  bindingId: string | null
  diff?: ForgeDiff
}

/** Resources required to resolve a conversation's Forge scope. */
export type ForgeResources = Pick<ConversationResources, 'conversations'> &
  Pick<ProfileScopeResources, 'scope' | 'projectSnapshot' | 'revision'> &
  Pick<TaskApi, 'readTask'> &
  Pick<WorkspaceResources, 'workspace'> &
  Pick<ExecutionResources, 'executionSettings'> &
  Pick<CapabilityResources, 'ptc'>

/** Shared mutable runtime state for one Forge service instance. */
export interface ForgeRuntime {
  resources: ForgeResources
  provider: GitHubProvider
  abort: AbortController
  observations: Map<string, Observation>
  actions: Map<string, { input: ForgeAction; work: Promise<ForgeView> }>
  listeners: ChangeNotifier
}

/** Resolve and validate the live conversation scope, workspace cwd and latest PR binding. */
export const resolveForgeContext = (resources: ForgeResources, abort: AbortController, scope: ForgeScope) => {
  abort.signal.throwIfAborted()
  resources.revision()
  if (scope.scopeId !== resources.scope.scopeId || scope.generation !== resources.scope.generation) throw new ForgeError('denied', 'Forge Profile 已失效。')
  const identity = resources.conversations.identities().find((row) => row.id === scope.conversationId && row.projectId === scope.projectId)
  const task = identity ? resources.readTask(identity.latestTaskId) : undefined
  const saved = task ? resources.conversations.find(task.taskId) : undefined
  if (!saved || !task?.agent || !resources.projectSnapshot(scope.projectId)?.permissions.fileAccess || !task.authorization?.fileAccess) throw new ForgeError('denied', '此会话的仓库文件权限不可用。')
  const cwd = resources.workspace.processPolicy(scope.projectId, task.taskId, task.agent.sessionId, saved.cwd).cwd
  const binding = saved.forge?.bindings.at(-1) ?? null
  return { saved, task, cwd, binding }
}

type ForgeContext = ReturnType<typeof resolveForgeContext>

/** Return a human-readable reason when remote PR operations are not currently allowed. */
export const forgeOperationError = (runtime: ForgeRuntime, scope: ForgeScope, resolved?: ForgeContext): string | null => {
  const { task } = resolved ?? resolveForgeContext(runtime.resources, runtime.abort, scope)
  const policy = operationApprovals(runtime.resources).policy(task.taskId, task.agent!.sessionId)
  if (!policy) return '会话操作权限尚未初始化。'
  if (policy.preset === 'read-only') return '当前会话为只读，不能修改远端 PR。'
  if (policy.policy !== 'ask' && policy.preset !== 'danger-full-access') return 'B09 策略禁止需要审批的远端操作。'
  if (runtime.resources.conversations.catalog().entries.some((entry) => entry.id === scope.conversationId && entry.archived)) return '会话已归档。'
  return null
}

/** Ensure the cached observation matches the current conversation directory and binding. */
export const ensureObservation = (runtime: ForgeRuntime, scope: ForgeScope, resolved?: ForgeContext): Observation => {
  const ctx = resolved ?? resolveForgeContext(runtime.resources, runtime.abort, scope)
  const previous = runtime.observations.get(scope.conversationId)
  if (previous && previous.cwd === ctx.cwd && previous.bindingId === (ctx.binding?.id ?? null)) return previous
  const value: Observation = {
    repository: null,
    branch: null,
    candidates: [],
    snapshot: null,
    error: null,
    updatedAt: null,
    due: 0,
    refreshing: false,
    cwd: ctx.cwd,
    bindingId: ctx.binding?.id ?? null,
  }
  runtime.observations.set(scope.conversationId, value)
  return value
}

/** Build the current Forge view including the operation permission diagnostic. */
export const buildForgeView = (runtime: ForgeRuntime, scope: ForgeScope): ForgeView => {
  const ctx = resolveForgeContext(runtime.resources, runtime.abort, scope)
  const value = ensureObservation(runtime, scope, ctx)
  return {
    repository: value.repository,
    branch: value.branch,
    binding: ctx.binding,
    candidates: value.candidates,
    snapshot: value.snapshot,
    updatedAt: value.updatedAt,
    refreshing: value.refreshing,
    error: value.error,
    action: ctx.saved.forge?.actions.at(-1) ?? null,
    operationError: forgeOperationError(runtime, scope, ctx),
  }
}

/** Apply a fetched snapshot or failure to an observation and schedule the next poll. */
export const applyObservation = (value: Observation, result: ForgeSnapshot | ForgeFailure): void => {
  value.snapshot = 'code' in result ? null : result
  value.error = 'code' in result ? result : null
  const now = Date.now()
  value.updatedAt = now
  value.refreshing = false
  value.due = now + (value.error?.code === 'rate-limited' ? 300000 : 30000)
  if (value.diff?.headSha !== value.snapshot?.headSha || value.diff?.baseSha !== value.snapshot?.baseSha) delete value.diff
}

/** Validate a stale-bound operation target and return its current cached observation. */
export const resolveBound = (runtime: ForgeRuntime, input: ForgeScope & { bindingId: string; headSha: string }) => {
  const ctx = resolveForgeContext(runtime.resources, runtime.abort, input)
  const value = ensureObservation(runtime, input, ctx)
  if (!ctx.binding?.ref || ctx.binding.id !== input.bindingId) throw new ForgeError('stale', 'PR 绑定已变化，请刷新。')
  if (!value.snapshot || value.snapshot.headSha !== input.headSha || value.error) throw new ForgeError('stale', 'PR 观察已失效，请刷新后重新操作。')
  return { ...ctx, ref: ctx.binding.ref, value, snapshot: value.snapshot }
}

/** Re-read the bound PR snapshot and reject if the binding or commit moved since observation. */
export const rereadBound = async (runtime: ForgeRuntime, input: ForgeScope & { bindingId: string; headSha: string }): Promise<ForgeSnapshot> => {
  const ctx = resolveBound(runtime, input)
  const result = (await runtime.provider.fetch([ctx.ref], ctx.cwd, runtime.abort.signal)).get(forgeReferenceKey(ctx.ref))!
  const current = resolveForgeContext(runtime.resources, runtime.abort, input)
  if (runtime.observations.get(input.conversationId) !== ctx.value || current.binding?.id !== input.bindingId) throw new ForgeError('stale', 'PR 绑定或目录已变化。')
  applyObservation(ctx.value, result)
  runtime.listeners.notify()
  if ('code' in result) throw new ForgeError(result.code, result.message)
  if (result.headSha !== input.headSha || result.baseSha !== ctx.snapshot.baseSha) throw new ForgeError('stale', 'PR 提交已变化，请检查刷新后的内容再操作。')
  return result
}
