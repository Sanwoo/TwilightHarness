import { createHash, randomUUID } from 'node:crypto'
import {
  canonicalJson,
  parseDto,
  snapshotJsonValue,
  permissionPresets,
  OperationApprovalSchema,
  type ApprovalOutcome,
  type ApprovalPolicyFact,
  type DecideOperationApproval,
  type OperationApproval,
  type OperationApprovalScope,
  type SetApprovalPolicy,
  type TaskState,
} from '@workspace/shared'
import type { PiResources } from '../execution/agent/pi-resources.ts'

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
export interface OperationApprovals {
  initialize: (task: TaskState, sessionId: string, delegated: boolean) => Promise<void>
  policy: (taskId: string, sessionId: string) => ApprovalPolicyFact | undefined
  request: (input: ApprovalRequest) => Promise<ApprovalOutcome>
  decide: (input: DecideOperationApproval) => Promise<OperationApproval>
  setPolicy: (input: SetApprovalPolicy) => Promise<ApprovalPolicyFact>
  attach: (available: () => boolean) => () => Promise<void>
  cancel: (sessionId?: string, outcome?: 'cancelled' | 'unavailable' | 'rejected', projectId?: string) => Promise<void>
}

/** One Profile owns the audit history; only live, exact-call waits can consume a decision. */
export const createOperationApprovals = (resources: Resources): OperationApprovals => {
  const waits = new Map<string, ApprovalWait>()
  let channel: (() => boolean) | undefined
  const store = (): NonNullable<PiResources['conversations']> => {
    return resources.conversations
  }
  const policy = (taskId: string, sessionId: string): ApprovalPolicyFact | undefined => resources.conversations.find(taskId)?.approvalPolicies?.findLast((row) => row.sessionId === sessionId)
  const guard = (input: DecideOperationApproval | SetApprovalPolicy): void => {
    if (input.scopeId !== resources.scope.scopeId || input.generation !== resources.scope.generation) throw new Error('Approval Profile expired')
    const identity = store()
      .identities()
      .find((row) => row.id === input.conversationId && row.projectId === input.projectId)
    if (!identity || !resources.projectSnapshot(input.projectId)) throw new Error('Approval Session mismatch')
  }
  const cancel: OperationApprovals['cancel'] = async (sessionId, outcome = 'cancelled', projectId): Promise<void> => {
    const matches = (row: OperationApproval): boolean => (!sessionId || row.sessionId === sessionId) && (!projectId || row.projectId === projectId)
    await Promise.all([...waits.values()].filter((wait) => matches(wait.request)).map((wait) => wait.settle(outcome)))
    if (!resources.conversations) return
    for (const identity of store()
      .identities()
      .filter((row) => !projectId || row.projectId === projectId)) {
      if (
        !store()
          .find(identity.rootTaskId)
          ?.operationApprovals?.some((row) => !row.decision && matches(row))
      )
        continue
      await store().update(identity.id, (state) => ({
        ...state,
        operationApprovals: state.operationApprovals?.map((row) => (!row.decision && matches(row) ? { ...row, decision: { outcome, decidedAt: Date.now() } } : row)),
      }))
    }
  }
  return {
    initialize: async (task, sessionId, delegated): Promise<void> => {
      if (!resources.conversations) return
      const session = await store().ensure(task)
      if (policy(task.taskId, sessionId)) return
      const settings = resources.executionSettings().settings
      const child = task.children.find((row) => row.work?.agent.sessionId === sessionId)?.work?.subagent
      const preset = child?.preset ?? settings?.permissionPreset ?? 'workspace-write'
      await store().update(session.id, (state) => ({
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
    request: async (input): Promise<ApprovalOutcome> => {
      if (!resources.conversations) return 'unavailable'
      const session = store().find(input.task.taskId)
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
      const asked = store().update(session.id, (state) => ({ ...state, operationApprovals: [...(state.operationApprovals ?? []), request] }))
      const onAbort = (): void => {
        void waits
          .get(request.id)
          ?.settle('cancelled')
          .catch((): void => {})
      }
      return new Promise<ApprovalOutcome>((resolve, reject) => {
        let settlement: Promise<OperationApproval> | undefined
        const settle = (outcome: ApprovalOutcome): Promise<OperationApproval> => {
          if (settlement) return settlement
          // Claim synchronously: Stop, channel teardown and a click compete for the same slot.
          settlement = asked
            .then(() =>
              store().update(session.id, (state) => {
                const current = state.operationApprovals!.find((row) => row.id === request.id)!
                if (current.decision) throw new Error('Approval already settled')
                const effective = input.signal.aborted
                  ? 'cancelled'
                  : outcome === 'allowed-once' && state.approvalPolicies?.findLast((row) => row.sessionId === request.sessionId)?.policy !== 'ask'
                    ? 'rejected'
                    : outcome === 'allowed-once' && !channel?.()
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
            else if (!channel?.()) void settle('unavailable').catch((): void => {})
          })
          .catch(reject)
      }).finally((): void => {
        input.signal.removeEventListener('abort', onAbort)
        waits.delete(request.id)
      })
    },
    decide: async (input): Promise<OperationApproval> => {
      guard(input)
      const wait = waits.get(input.requestId)
      if (!wait) throw new Error('Approval is no longer pending')
      const request = wait.request
      if (
        input.projectId !== request.projectId ||
        input.conversationId !== request.conversationId ||
        input.bindingHash !== request.bindingHash ||
        ['sessionId', 'taskId', 'taskVersion', 'actorId', 'attempt', 'turnId', 'stepId', 'callId', 'toolId'].some(
          (key) => input[key as keyof DecideOperationApproval] !== request[key as keyof OperationApproval],
        )
      )
        throw new Error('Approval call binding mismatch')
      return wait.settle(input.outcome)
    },
    setPolicy: async (input): Promise<ApprovalPolicyFact> => {
      guard(input)
      let fact: ApprovalPolicyFact | undefined
      await store().update(input.conversationId, (state) => {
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
    attach: (available) => {
      if (channel) throw new Error('An approval channel is already attached')
      channel = available
      return async (): Promise<void> => {
        if (channel !== available) return
        channel = undefined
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
