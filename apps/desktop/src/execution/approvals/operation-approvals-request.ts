/**
 * Module: execution/approvals/operation-approvals-request
 * Responsibility: operation approval request construction, wait registration and decision settlement.
 * Boundary: only live, exact-call waits can consume a decision from main-owned confirmation.
 */
import { type ApprovalOutcome, type ApprovalPolicyFact, type OperationApproval, type OperationApprovalScope, type TaskState, OperationApprovalSchema } from '@workspace/shared/tasks'
import { canonicalJson, parseDto, snapshotJsonValue } from '@workspace/shared/common'
import { createHash, randomUUID } from 'node:crypto'
import type { PiResources } from '../agent/pi-resources.ts'
import type { WorkflowHost } from '../../automation/workflows/workflow-host.ts'

/** Resources consumed by operation approval flows. */
export type ApprovalResources = Pick<PiResources, 'conversations' | 'executionSettings' | 'projectSnapshot' | 'ptc' | 'readTask' | 'scope'> & {
  processes?: { cancel: (projectId: string) => Promise<void> } | undefined
  workflow?: Pick<WorkflowHost, 'cancel'> | undefined
}

/** Exact call and Turn identity supplied when opening an operation approval. */
export interface ApprovalRequest {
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

/** Live wait that settles an approval exactly once. */
export interface ApprovalWait {
  request: OperationApproval
  settle: (outcome: ApprovalOutcome) => Promise<OperationApproval>
}

/** Main-owned trusted confirmation channel for rendering an exact pending approval. */
export interface ApprovalConfirmation {
  available: () => boolean
  confirm: (approval: OperationApproval, signal: AbortSignal) => Promise<'allowed-once' | 'rejected' | 'unavailable'>
}

interface WaitContext {
  resources: ApprovalResources
  waits: Map<string, ApprovalWait>
  policy: (taskId: string, sessionId: string) => ApprovalPolicyFact | undefined
  confirmation: () => ApprovalConfirmation | undefined
}

interface WaitState {
  input: ApprovalRequest
  request: OperationApproval
  asked: Promise<unknown>
  sessionId: string
}

/** Build the per-service approval requester backed by live task and conversation state. */
export const createApprovalRequester =
  (context: WaitContext): ((input: ApprovalRequest) => Promise<ApprovalOutcome>) =>
  (input) =>
    requestApproval(context, input)

const requestApproval = async (context: WaitContext, input: ApprovalRequest): Promise<ApprovalOutcome> => {
  const sessionId = requireApprovalSession(context.resources, input)
  const request = buildApprovalRequest(input, sessionId)
  const asked = context.resources.conversations.update(sessionId, (state) => ({ ...state, operationApprovals: [...(state.operationApprovals ?? []), request] }))
  return waitForApproval(context, { input, request, asked, sessionId })
}

const requireApprovalSession = (resources: ApprovalResources, input: ApprovalRequest): string => {
  const session = resources.conversations.find(input.task.taskId)
  const live = resources.readTask(input.task.taskId)
  const actor = input.actorId === live.taskId ? live.agent : live.children.find((row) => row.id === input.actorId && row.attempt === input.attempt)?.work?.agent
  if (!session || actor?.execution?.sessionId !== input.sessionId || actor.execution.turnId !== input.turnId || actor.execution.outcome) throw new Error('Approval requires the calling open Turn')
  return session.id
}

const buildApprovalRequest = (input: ApprovalRequest, sessionId: string): OperationApproval => {
  const operation = {
    kind: 'operation-approval' as const,
    id: randomUUID(),
    projectId: input.task.projectId,
    conversationId: sessionId,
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
  return parseDto(OperationApprovalSchema, snapshotJsonValue({ ...operation, bindingHash: createHash('sha256').update(canonicalJson(operation)).digest('hex') }))
}

const waitForApproval = (context: WaitContext, state: WaitState): Promise<ApprovalOutcome> => {
  const { waits } = context
  const { input, request, asked } = state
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
      settlement = settleApproval(context, state, outcome)
      void settlement.then((row) => resolve(row.decision!.outcome), reject)
      return settlement
    }
    waits.set(request.id, { request, settle })
    input.signal.addEventListener('abort', onAbort, { once: true })
    // Register the wait before yielding to disk so revocation cannot miss an opening ask.
    void asked
      .then((): void => {
        continueApprovalWait(context, state, dialog, dialogSignal, settle)
      })
      .catch(reject)
  }).finally((): void => {
    input.signal.removeEventListener('abort', onAbort)
    waits.delete(request.id)
    dialog.abort()
  })
}

const settleApproval = (context: WaitContext, state: WaitState, outcome: ApprovalOutcome): Promise<OperationApproval> => {
  const { resources } = context
  const { input, request, asked, sessionId } = state
  return asked
    .then(() =>
      resources.conversations.update(sessionId, (value) => {
        const current = value.operationApprovals!.find((row) => row.id === request.id)!
        if (current.decision) throw new Error('Approval already settled')
        const effective = input.signal.aborted
          ? 'cancelled'
          : outcome === 'allowed-once' && value.approvalPolicies?.findLast((row) => row.sessionId === request.sessionId)?.policy !== 'ask'
            ? 'rejected'
            : outcome === 'allowed-once' && !context.confirmation()?.available()
              ? 'unavailable'
              : outcome
        value.operationApprovals = value.operationApprovals!.map((row) => (row.id === request.id ? { ...row, decision: { outcome: effective, decidedAt: Date.now() } } : row))
        return value
      }),
    )
    .then((value) => value.operationApprovals!.find((row) => row.id === request.id)!)
}

const continueApprovalWait = (context: WaitContext, state: WaitState, dialog: AbortController, dialogSignal: AbortSignal, settle: (outcome: ApprovalOutcome) => Promise<OperationApproval>): void => {
  const { input, request } = state
  if (input.signal.aborted) {
    void settle('cancelled').catch((): void => {})
  } else if (context.policy(input.task.taskId, input.sessionId)?.policy !== 'ask') {
    void settle('rejected').catch((): void => {})
  } else {
    const active = context.confirmation()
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
}
