import {
  type ApprovalOutcome,
  type ApprovalPolicy,
  type ApprovalPolicyFact,
  type OperationApproval,
  type PermissionPreset,
  type SetApprovalPolicy,
  type TaskState,
  permissionPresets,
} from '@workspace/shared/tasks'
import { randomUUID } from 'node:crypto'
import { createApprovalRequester, type ApprovalConfirmation, type ApprovalRequest, type ApprovalResources, type ApprovalWait } from './operation-approvals-request.ts'

/** Main-owned trusted confirmation channel for rendering an exact pending approval. */
export type { ApprovalConfirmation } from './operation-approvals-request.ts'

/** Initial policy override for a new unattended session; `never` rejects protected operations rather than approving them. */
export interface TaskSessionPolicy {
  permissionPreset: Extract<PermissionPreset, 'read-only' | 'workspace-write'>
  approvalPolicy: Extract<ApprovalPolicy, 'never'>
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
      let fact: ApprovalPolicyFact | undefined
      await resources.conversations.update(input.conversationId, (state) => {
        const previous = state.approvalPolicies?.findLast((row) => row.sessionId === input.sessionId)
        if (!previous || previous.id !== input.expectedPolicyId) throw new Error('Approval policy changed; refresh before switching')
        if (previous.policy === input.policy) {
          fact = previous
          return state
        }
        fact = { ...previous, id: randomUUID(), policy: input.policy, source: 'user', at: Date.now() }
        return { ...state, approvalPolicies: [...(state.approvalPolicies ?? []), fact] }
      })
      await Promise.all([resources.ptc?.invalidate({ sessionId: input.sessionId }), input.policy === 'never' ? cancel(input.sessionId, 'rejected') : undefined])
      return fact!
    },
    attach: (next, cancelOnRelease = () => cancel(undefined, 'unavailable')) => {
      if (confirmation) throw new Error('An approval confirmation channel is already attached')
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
  if (input.scopeId !== resources.scope.scopeId || input.generation !== resources.scope.generation) throw new Error('Approval Profile expired')
  const identity = resources.conversations.identities().find((row) => row.id === input.conversationId && row.projectId === input.projectId)
  if (!identity || !resources.projectSnapshot(input.projectId)) throw new Error('Approval Session mismatch')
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
