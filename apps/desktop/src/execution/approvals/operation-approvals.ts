import type { ApprovalOutcome, ApprovalPolicyFact, OperationApproval, OperationApprovalScope, SetApprovalPolicy, TaskState } from '@workspace/shared'
import { canonicalJson, parseDto, snapshotJsonValue } from '@workspace/shared/common'
import { OperationApprovalSchema, permissionPresets } from '@workspace/shared/tasks'
import { createHash, randomUUID } from 'node:crypto'
import type { PiResources } from '../agent/pi-resources.ts'

type Resources = Pick<PiResources, 'conversations' | 'executionSettings' | 'projectSnapshot' | 'ptc' | 'readTask' | 'scope'>

interface ApprovalRequest {
  task: TaskState
  sessionId: string
  actorId: string
  attempt: number
  turnId: string
  stepId: string
  callId: string
  toolId: string
  toolName: string
  args: unknown
  request: OperationApprovalScope
  signal: AbortSignal
}
interface ApprovalWait {
  request: OperationApproval
  settle: (outcome: ApprovalOutcome) => Promise<OperationApproval>
}
export interface ApprovalConfirmation {
  available: () => boolean
  confirm: (approval: OperationApproval, signal: AbortSignal) => Promise<'allowed-once' | 'rejected' | 'unavailable'>
}

export interface OperationApprovals {
  initialize: (task: TaskState, sessionId: string, delegated: boolean) => Promise<void>
  policy: (taskId: string, sessionId: string) => ApprovalPolicyFact | undefined
  policyForConversation: (conversationId: string, sessionId: string) => ApprovalPolicyFact | undefined
  request: (input: ApprovalRequest) => Promise<ApprovalOutcome>
  setPolicy: (input: SetApprovalPolicy) => Promise<ApprovalPolicyFact>
  attach: (confirmation: ApprovalConfirmation) => () => Promise<void>
  cancel: (sessionId?: string, outcome?: 'cancelled' | 'unavailable' | 'rejected', projectId?: string) => Promise<void>
}

/** One Profile owns the audit history; only live, exact-call waits can consume a decision from main-owned confirmation. */
const createOperationApprovals = (resources: Resources): OperationApprovals => {
  const waits = new Map<string, ApprovalWait>()
  let confirmation: ApprovalConfirmation | undefined
  const policy = (taskId: string, sessionId: string): ApprovalPolicyFact | undefined => resources.conversations.find(taskId)?.approvalPolicies?.findLast((row) => row.sessionId === sessionId)
  const policyForConversation = (conversationId: string, sessionId: string): ApprovalPolicyFact | undefined =>
    resources.conversations.findById(conversationId)?.approvalPolicies?.findLast((row) => row.sessionId === sessionId)
  const guard = (input: SetApprovalPolicy): void => {
    if (input.scopeId !== resources.scope.scopeId || input.generation !== resources.scope.generation) throw new Error('Approval Profile expired')
    const identity = resources.conversations.identities().find((row) => row.id === input.conversationId && row.projectId === input.projectId)
    if (!identity || !resources.projectSnapshot(input.projectId)) throw new Error('Approval Session mismatch')
  }
  const cancel: OperationApprovals['cancel'] = async (sessionId, outcome = 'cancelled', projectId): Promise<void> => {
    const matches = (row: OperationApproval): boolean => (!sessionId || row.sessionId === sessionId) && (!projectId || row.projectId === projectId)
    await Promise.all([...waits.values()].filter((wait) => matches(wait.request)).map((wait) => wait.settle(outcome)))
    for (const identity of resources.conversations.identities().filter((row) => !projectId || row.projectId === projectId)) {
      if (!resources.conversations.findById(identity.id)?.operationApprovals?.some((row) => !row.decision && matches(row))) continue
      await resources.conversations.update(identity.id, (state) => ({
        ...state,
        operationApprovals: state.operationApprovals?.map((row) => (!row.decision && matches(row) ? { ...row, decision: { outcome, decidedAt: Date.now() } } : row)),
      }))
    }
  }
  return {
    initialize: async (task, sessionId, delegated): Promise<void> => {
      const session = await resources.conversations.ensure(task)
      if (policy(task.taskId, sessionId)) return
      const settings = resources.executionSettings().settings
      const child = task.children.find((row) => row.work?.agent.sessionId === sessionId)?.work?.subagent
      const preset = child?.preset ?? settings?.permissionPreset ?? 'workspace-write'
      await resources.conversations.update(session.id, (state) => ({
        ...state,
        approvalPolicies: state.approvalPolicies?.some((row) => row.sessionId === sessionId)
          ? state.approvalPolicies
          : [
              ...(state.approvalPolicies ?? []),
              {
                id: randomUUID(),
                sessionId,
                policy: delegated ? 'never' : (settings?.approvalPolicy ?? permissionPresets[preset].approval),
                preset,
                source: delegated ? 'delegation' : 'profile',
                at: Date.now(),
              },
            ],
      }))
    },
    policy,
    policyForConversation,
    request: async (input): Promise<ApprovalOutcome> => {
      const session = resources.conversations.find(input.task.taskId)
      const live = resources.readTask(input.task.taskId)
      const actor = input.actorId === live.taskId ? live.agent : live.children.find((row) => row.id === input.actorId && row.attempt === input.attempt)?.work?.agent
      if (!session || actor?.execution?.sessionId !== input.sessionId || actor.execution.turnId !== input.turnId || actor.execution.outcome) throw new Error('Approval requires the calling open Turn')
      const operation = {
        kind: 'operation-approval' as const,
        id: randomUUID(),
        projectId: input.task.projectId,
        conversationId: session.id,
        sessionId: input.sessionId,
        taskId: input.task.taskId,
        taskVersion: input.task.version,
        actorId: input.actorId,
        attempt: input.attempt,
        turnId: input.turnId,
        stepId: input.stepId,
        callId: input.callId,
        toolId: input.toolId,
        toolName: input.toolName,
        arguments: snapshotJsonValue(input.args),
        request: input.request,
        askedAt: Date.now(),
      }
      const request = parseDto(OperationApprovalSchema, snapshotJsonValue({ ...operation, bindingHash: createHash('sha256').update(canonicalJson(operation)).digest('hex') }))
      const asked = resources.conversations.update(session.id, (state) => ({ ...state, operationApprovals: [...(state.operationApprovals ?? []), request] }))
      const onAbort = (): void => {
        void waits
          .get(request.id)
          ?.settle('cancelled')
          .catch((): void => {})
      }
      const dialog = new AbortController()
      const dialogSignal = AbortSignal.any([input.signal, dialog.signal])
      return new Promise<ApprovalOutcome>((resolve, reject) => {
        let settlement: Promise<OperationApproval> | undefined
        const settle = (outcome: ApprovalOutcome): Promise<OperationApproval> => {
          if (settlement) return settlement
          // Claim synchronously: Stop, channel teardown and a click compete for the same slot.
          dialog.abort()
          settlement = asked
            .then(() =>
              resources.conversations.update(session.id, (state) => {
                const current = state.operationApprovals!.find((row) => row.id === request.id)!
                if (current.decision) throw new Error('Approval already settled')
                const effective = input.signal.aborted
                  ? 'cancelled'
                  : outcome === 'allowed-once' && state.approvalPolicies?.findLast((row) => row.sessionId === request.sessionId)?.policy !== 'ask'
                    ? 'rejected'
                    : outcome === 'allowed-once' && !confirmation?.available()
                      ? 'unavailable'
                      : outcome
                state.operationApprovals = state.operationApprovals!.map((row) => (row.id === request.id ? { ...row, decision: { outcome: effective, decidedAt: Date.now() } } : row))
                return state
              }),
            )
            .then((state) => state.operationApprovals!.find((row) => row.id === request.id)!)
          void settlement.then((row) => resolve(row.decision!.outcome), reject)
          return settlement
        }
        waits.set(request.id, { request, settle })
        input.signal.addEventListener('abort', onAbort, { once: true })
        // Register the wait before yielding to disk so revocation cannot miss an opening ask.
        void asked
          .then((): void => {
            if (input.signal.aborted) onAbort()
            else if (policy(input.task.taskId, input.sessionId)?.policy !== 'ask') void settle('rejected').catch((): void => {})
            else {
              const active = confirmation
              if (!active || !active.available()) {
                void settle('unavailable').catch((): void => {})
                return
              }
              // Only main-owned trusted confirmation can authorize an exact pending approval.
              void active
                .confirm(request, dialogSignal)
                .then((outcome): void => {
                  if (input.signal.aborted || dialog.signal.aborted) return
                  void settle(outcome).catch((): void => {})
                })
                .catch((): void => {
                  if (!input.signal.aborted && !dialog.signal.aborted) void settle('unavailable').catch((): void => {})
                })
            }
          })
          .catch(reject)
      }).finally((): void => {
        input.signal.removeEventListener('abort', onAbort)
        waits.delete(request.id)
        dialog.abort()
      })
    },
    setPolicy: async (input): Promise<ApprovalPolicyFact> => {
      guard(input)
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
    attach: (next) => {
      if (confirmation) throw new Error('An approval confirmation channel is already attached')
      confirmation = next
      return async (): Promise<void> => {
        if (confirmation !== next) return
        confirmation = undefined
        await cancel(undefined, 'unavailable')
      }
    },
    cancel,
  }
}

const services = new WeakMap<PiResources['scope'], OperationApprovals>()
export const operationApprovals = (resources: Resources): OperationApprovals => {
  const previous = services.get(resources.scope)
  if (previous) return previous
  const service = createOperationApprovals(resources)
  services.set(resources.scope, service)
  return service
}
