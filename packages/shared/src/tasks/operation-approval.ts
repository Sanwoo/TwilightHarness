import { Type, type Static } from 'typebox'
import { LocalId, Revision, ScopeInput } from '../common/local.js'
import { JsonValueSchema, ToolNameSchema } from '../common/tools.js'
import { ApprovalPolicySchema, PermissionPresetSchema } from '../common/execution.js'
import { ProcessLaunchSchema } from '../capabilities/process.js'

const exact = { additionalProperties: false }
export const ApprovalOutcomeSchema = Type.Enum(['allowed-once', 'rejected', 'cancelled', 'unavailable'])
export type ApprovalOutcome = Static<typeof ApprovalOutcomeSchema>

export const OperationApprovalScopeSchema = Type.Object(
  {
    operation: Type.String({ minLength: 1, maxLength: 300 }),
    target: Type.String({ minLength: 1, maxLength: 32768 }),
    scope: Type.String({ minLength: 1, maxLength: 2000 }),
    permissions: Type.Array(Type.String({ minLength: 1, maxLength: 160 }), { minItems: 1, maxItems: 16, uniqueItems: true }),
    reason: Type.String({ minLength: 1, maxLength: 2000 }),
    execution: Type.Optional(ProcessLaunchSchema),
  },
  exact,
)
export type OperationApprovalScope = Static<typeof OperationApprovalScopeSchema>
const binding = {
  sessionId: LocalId,
  taskId: LocalId,
  taskVersion: Revision,
  actorId: LocalId,
  attempt: Revision,
  turnId: LocalId,
  stepId: LocalId,
  callId: Type.String({ minLength: 1, maxLength: 256 }),
  toolId: LocalId,
}
export const OperationApprovalSchema = Type.Object(
  {
    kind: Type.Literal('operation-approval'),
    id: LocalId,
    projectId: LocalId,
    conversationId: LocalId,
    ...binding,
    toolName: ToolNameSchema,
    arguments: JsonValueSchema,
    request: OperationApprovalScopeSchema,
    bindingHash: Type.String({ pattern: '^[a-f0-9]{64}$' }),
    askedAt: Revision,
    decision: Type.Optional(Type.Object({ outcome: ApprovalOutcomeSchema, decidedAt: Revision }, exact)),
  },
  exact,
)
export type OperationApproval = Static<typeof OperationApprovalSchema>
export const ApprovalPolicyFactSchema = Type.Object(
  { id: LocalId, sessionId: LocalId, policy: ApprovalPolicySchema, preset: PermissionPresetSchema, source: Type.Enum(['profile', 'delegation', 'user']), at: Revision },
  exact,
)
export type ApprovalPolicyFact = Static<typeof ApprovalPolicyFactSchema>
export const DecideOperationApprovalInput = Type.Object(
  {
    ...ScopeInput.properties,
    kind: Type.Literal('operation-approval-decision'),
    projectId: LocalId,
    conversationId: LocalId,
    requestId: LocalId,
    ...binding,
    bindingHash: OperationApprovalSchema.properties.bindingHash,
    outcome: Type.Enum(['allowed-once', 'rejected', 'cancelled']),
  },
  exact,
)
export type DecideOperationApproval = Static<typeof DecideOperationApprovalInput>
export const SetApprovalPolicyInput = Type.Object(
  { ...ScopeInput.properties, projectId: LocalId, conversationId: LocalId, sessionId: LocalId, expectedPolicyId: LocalId, policy: ApprovalPolicySchema },
  exact,
)
export type SetApprovalPolicy = Static<typeof SetApprovalPolicyInput>
export const operationApprovalChannels = { decide: 'operation-approval:decide', policy: 'operation-approval:policy' } as const
export interface OperationApprovalBridge {
  decideOperationApproval: (input: DecideOperationApproval) => Promise<OperationApproval>
  setApprovalPolicy: (input: SetApprovalPolicy) => Promise<ApprovalPolicyFact>
}
