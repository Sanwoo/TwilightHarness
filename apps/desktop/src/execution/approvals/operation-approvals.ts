import {
  type ApprovalOutcome,
  type ApprovalPolicy,
  type ApprovalPolicyFact,
  type NetworkAllowlist,
  type OperationApproval,
  type PermissionPreset,
  type SetApprovalPolicy,
  type TaskState,
  normalizeNetworkAllowlist,
  permissionPresets,
} from '@workspace/shared/tasks'
import { canonicalJson } from '@workspace/shared/common'
import { randomUUID } from 'node:crypto'
import { LocalOperationError } from '../../storage/local-error.ts'
import { createApprovalRequester, type ApprovalConfirmation, type ApprovalRequest, type ApprovalResources, type ApprovalWait } from './operation-approvals-request.ts'

/** Initial policy override for a new unattended session; `never` rejects protected operations rather than approving them. */
export interface TaskSessionPolicy {
  permissionPreset?: Extract<PermissionPreset, 'read-only' | 'workspace-write'> | undefined
  approvalPolicy?: Extract<ApprovalPolicy, 'never'> | undefined
  /** Explicit session allowlist; omitted means inherit the project allowlist. */
  networkAllowlist?: NetworkAllowlist | undefined
}

export interface OperationApprovals {
  initialize: (task: TaskState, sessionId: string, delegated: boolean, sessionPolicy?: TaskSessionPolicy) => Promise<void>
  policy: (taskId: string, sessionId: string) => ApprovalPolicyFact | undefined
  policyForConversation: (conversationId: string, sessionId: string) => ApprovalPolicyFact | undefined
  request: (input: ApprovalRequest) => Promise<ApprovalOutcome>
  setPolicy: (input: SetApprovalPolicy) => Promise<ApprovalPolicyFact>
  attach: (confirmation: ApprovalConfirmation, cancelOnRelease?: () => Promise<void>) => () => Promise<void>
  cancel: (sessionId?: string, outcome?: 'cancelled' | 'unavailable' | 'rejected', projectId?: string) => Promise<void>
  cancelConversation: (conversationId: string, outcome?: 'cancelled' | 'unavailable' | 'rejected') => Promise<void>
}

interface PolicyConversationState {
  rootTaskId: string
  approvalPolicies?: readonly ApprovalPolicyFact[] | undefined
}

interface DelegatedPolicyFact {
  sessionId: string
  parentSessionId: string
  fact: ApprovalPolicyFact
}

/** Resolve live delegated descendants through fact links, inferring legacy links from the task child graph. */
const delegatedDescendants = (resources: ApprovalResources, state: PolicyConversationState, parentSessionId: string): DelegatedPolicyFact[] => {
  const latest = new Map<string, ApprovalPolicyFact>()
  for (const row of state.approvalPolicies ?? []) latest.set(row.sessionId, row)
  const inferredParents = new Map<string, string>()
  try {
    const task = resources.readTask(state.rootTaskId)
    for (const child of task.children) {
      const childSessionId = child.work?.agent.sessionId
      const parent = child.work?.subagent?.parentSessionId
      if (childSessionId && parent) inferredParents.set(childSessionId, parent)
    }
  } catch {
    // Legacy conversations may not have a readable task checkpoint; explicit fact links still apply.
  }
  const children = new Map<string, DelegatedPolicyFact[]>()
  for (const fact of latest.values()) {
    if (fact.sessionId === parentSessionId) continue
    const parent = fact.parentSessionId ?? inferredParents.get(fact.sessionId)
    if (!parent) continue
    const rows = children.get(parent) ?? []
    rows.push({ sessionId: fact.sessionId, parentSessionId: parent, fact })
    children.set(parent, rows)
  }
  const result: DelegatedPolicyFact[] = []
  const visited = new Set<string>([parentSessionId])
  const queue = [parentSessionId]
  while (queue.length > 0) {
    const current = queue.shift()!
    for (const child of children.get(current) ?? []) {
      if (visited.has(child.sessionId)) continue
      visited.add(child.sessionId)
      result.push(child)
      queue.push(child.sessionId)
    }
  }
  return result
}

/** One Profile owns the audit history; only live, exact-call waits can consume a decision from main-owned confirmation. */
const createOperationApprovals = (resources: ApprovalResources): OperationApprovals => {
  const waits = new Map<string, ApprovalWait>()
  let confirmation: ApprovalConfirmation | undefined
  const policy = (taskId: string, sessionId: string): ApprovalPolicyFact | undefined => resources.conversations.find(taskId)?.approvalPolicies?.findLast((row) => row.sessionId === sessionId)
  const policyForConversation = (conversationId: string, sessionId: string): ApprovalPolicyFact | undefined =>
    resources.conversations.findById(conversationId)?.approvalPolicies?.findLast((row) => row.sessionId === sessionId)
  const cancel: OperationApprovals['cancel'] = (sessionId, outcome = 'cancelled', projectId) => cancelApprovals(resources, waits, { sessionId, projectId }, outcome)
  const cancelConversation: OperationApprovals['cancelConversation'] = (conversationId, outcome = 'cancelled') => cancelApprovals(resources, waits, { conversationId }, outcome)
  const request = createApprovalRequester({ resources, waits, policy, confirmation: () => confirmation })
  return {
    initialize: (task, sessionId, delegated, sessionPolicy): Promise<void> => initializeApprovalPolicy(resources, policy, task, sessionId, delegated, sessionPolicy),
    policy,
    policyForConversation,
    request,
    setPolicy: async (input): Promise<ApprovalPolicyFact> => {
      guardPolicyChange(resources, input)
      const clearAllowlist = input.clearNetworkAllowlist === true
      if (clearAllowlist && input.networkAllowlist !== undefined) throw new LocalOperationError('不能同时设置和清除网络白名单。')
      const nextAllowlist = clearAllowlist || input.networkAllowlist === undefined ? undefined : normalizeNetworkAllowlist(input.networkAllowlist)
      let fact: ApprovalPolicyFact | undefined
      let allowlistChanged = false
      const cascadedSessions: string[] = []
      await resources.conversations.update(input.conversationId, (state) => {
        const policies = state.approvalPolicies ?? []
        const previous = policies.findLast((row) => row.sessionId === input.sessionId)
        if (!previous || previous.id !== input.expectedPolicyId) throw new LocalOperationError('审批策略已变化，请刷新后重新选择。')
        const now = Date.now()
        const policyUnchanged = previous.policy === input.policy
        allowlistChanged = clearAllowlist ? previous.networkAllowlist !== undefined : nextAllowlist !== undefined && canonicalJson(previous.networkAllowlist ?? null) !== canonicalJson(nextAllowlist)
        const allowlist = clearAllowlist ? undefined : (nextAllowlist ?? previous.networkAllowlist)
        let nextPolicies = policies
        let changed = false
        if (policyUnchanged && !allowlistChanged) {
          fact = previous
        } else {
          const { networkAllowlist: _previousAllowlist, ...base } = previous
          fact = {
            ...base,
            id: randomUUID(),
            policy: input.policy,
            ...(allowlist !== undefined ? { networkAllowlist: allowlist } : {}),
            source: 'user',
            at: now,
          }
          nextPolicies = [...nextPolicies, fact]
          changed = true
        }
        for (const child of delegatedDescendants(resources, { ...state, approvalPolicies: nextPolicies }, input.sessionId)) {
          const sameAllowlist =
            allowlist === undefined ? child.fact.networkAllowlist === undefined : child.fact.networkAllowlist !== undefined && canonicalJson(child.fact.networkAllowlist) === canonicalJson(allowlist)
          const needsLink = child.fact.parentSessionId === undefined
          if (sameAllowlist && !needsLink) continue
          const { networkAllowlist: _childAllowlist, ...base } = child.fact
          const nextChild: ApprovalPolicyFact = {
            ...base,
            id: randomUUID(),
            parentSessionId: child.parentSessionId,
            ...(allowlist !== undefined ? { networkAllowlist: allowlist } : {}),
            at: now,
          }
          nextPolicies = [...nextPolicies, nextChild]
          if (!sameAllowlist) cascadedSessions.push(child.sessionId)
          changed = true
        }
        return changed ? { ...state, approvalPolicies: nextPolicies } : state
      })
      const cancelSessions = new Set([...(input.policy === 'never' || allowlistChanged ? [input.sessionId] : []), ...cascadedSessions])
      const affectedSessions = [...new Set([...(allowlistChanged ? [input.sessionId] : []), ...cascadedSessions])]
      const invalidatedSessions = [...new Set([input.sessionId, ...cascadedSessions])]
      await Promise.all([
        ...invalidatedSessions.map((sessionId) => resources.ptc?.invalidate({ sessionId })),
        ...[...cancelSessions].map((sessionId) => cancel(sessionId, 'rejected')),
        allowlistChanged || cascadedSessions.length > 0 ? resources.processes?.cancel(input.projectId) : undefined,
        ...affectedSessions.map((sessionId) => resources.workflow?.cancel?.({ projectId: input.projectId, sessionId }, '会话网络白名单已变化，已取消运行中的工作流。')),
      ])
      return fact!
    },
    attach: (next, cancelOnRelease = () => cancel(undefined, 'unavailable')) => {
      if (confirmation) throw new LocalOperationError('审批确认通道已连接，请刷新后重试。')
      confirmation = next
      return async (): Promise<void> => {
        if (confirmation !== next) return
        confirmation = undefined
        await cancelOnRelease()
      }
    },
    cancel,
    cancelConversation,
  }
}

const guardPolicyChange = (resources: ApprovalResources, input: SetApprovalPolicy): void => {
  if (input.scopeId !== resources.scope.scopeId || input.generation !== resources.scope.generation) throw new LocalOperationError('本机数据或工作区状态已变化，请刷新后重试。')
  const identity = resources.conversations.identities().find((row) => row.id === input.conversationId && row.projectId === input.projectId)
  if (!identity || !resources.projectSnapshot(input.projectId)) throw new LocalOperationError('会话不存在或不属于当前项目，请刷新后重试。')
}

const initializeApprovalPolicy = async (
  resources: ApprovalResources,
  policy: OperationApprovals['policy'],
  task: TaskState,
  sessionId: string,
  delegated: boolean,
  sessionPolicy?: TaskSessionPolicy,
): Promise<void> => {
  const session = await resources.conversations.ensure(task)
  if (policy(task.taskId, sessionId)) return
  const settings = resources.executionSettings().settings
  const child = task.children.find((row) => row.work?.agent.sessionId === sessionId)?.work?.subagent
  const override = delegated ? undefined : sessionPolicy
  const preset = override?.permissionPreset ?? child?.preset ?? settings?.permissionPreset ?? 'workspace-write'
  const parentFact = delegated && child?.parentSessionId ? resources.conversations.find(task.taskId)?.approvalPolicies?.findLast((row) => row.sessionId === child.parentSessionId) : undefined
  const inheritedAllowlist = delegated ? parentFact?.networkAllowlist : override?.networkAllowlist
  const networkAllowlist = inheritedAllowlist === undefined ? undefined : normalizeNetworkAllowlist(inheritedAllowlist)
  const parentSessionId = delegated ? child?.parentSessionId : undefined
  await resources.conversations.update(session.id, (state) => ({
    ...state,
    approvalPolicies: state.approvalPolicies?.some((row) => row.sessionId === sessionId)
      ? state.approvalPolicies
      : [
          ...(state.approvalPolicies ?? []),
          {
            id: randomUUID(),
            sessionId,
            policy: override?.approvalPolicy ?? (delegated ? 'never' : (settings?.approvalPolicy ?? permissionPresets[preset].approval)),
            preset,
            source: delegated ? 'delegation' : 'profile',
            at: Date.now(),
            ...(networkAllowlist !== undefined ? { networkAllowlist } : {}),
            ...(parentSessionId !== undefined ? { parentSessionId } : {}),
          },
        ],
  }))
}

const cancelApprovals = async (
  resources: ApprovalResources,
  waits: Map<string, ApprovalWait>,
  filter: { sessionId?: string | undefined; conversationId?: string | undefined; projectId?: string | undefined },
  outcome: ApprovalOutcome,
): Promise<void> => {
  const matches = (row: OperationApproval): boolean =>
    (!filter.sessionId || row.sessionId === filter.sessionId) && (!filter.conversationId || row.conversationId === filter.conversationId) && (!filter.projectId || row.projectId === filter.projectId)
  await Promise.all([...waits.values()].filter((wait) => matches(wait.request)).map((wait) => wait.settle(outcome)))
  for (const identity of resources.conversations.identities().filter((row) => !filter.projectId || row.projectId === filter.projectId)) {
    if (!resources.conversations.findById(identity.id)?.operationApprovals?.some((row) => !row.decision && matches(row))) continue
    await resources.conversations.update(identity.id, (state) => ({
      ...state,
      ...(state.operationApprovals
        ? { operationApprovals: state.operationApprovals.map((row) => (!row.decision && matches(row) ? { ...row, decision: { outcome, decidedAt: Date.now() } } : row)) }
        : {}),
    }))
  }
}

const services = new WeakMap<ApprovalResources['scope'], OperationApprovals>()
export const operationApprovals = (resources: ApprovalResources): OperationApprovals => {
  const previous = services.get(resources.scope)
  if (previous) return previous
  const service = createOperationApprovals(resources)
  services.set(resources.scope, service)
  return service
}
