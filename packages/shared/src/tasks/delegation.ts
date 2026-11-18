import { Type, type Static } from 'typebox'
import { ModelSelectionSchema, RecordedModelRouteSchema } from '../capabilities/models.js'
import { LocalId, Revision } from '../common/identity.js'
import { JsonValueSchema } from '../common/json.js'
import { PermissionsSchema } from '../shell/local.js'
import { PermissionPresetSchema } from './execution-settings.js'
import type { TaskState } from './task-state.js'

const exact = { additionalProperties: false }
/** An actor address is meaningful only inside its authorized parent task/version. */
export const ChildAddressSchema = Type.Object({ id: LocalId, attempt: Revision }, exact)
export type ChildAddress = Static<typeof ChildAddressSchema>
export const AgentRoleSchema = Type.Union([Type.Literal('agent'), Type.Literal('browser')])
export const DelegateBatchSchema = Type.Object(
  {
    tasks: Type.Array(
      Type.Object(
        {
          key: LocalId,
          role: AgentRoleSchema,
          goal: Type.String({ minLength: 1, maxLength: 2000 }),
          inputIds: Type.Array(LocalId, { maxItems: 100, uniqueItems: true }),
          expectedOutput: Type.String({ minLength: 1, maxLength: 1000 }),
          required: Type.Boolean(),
          necessity: Type.String({ minLength: 1, maxLength: 1000 }),
          dependsOn: Type.Array(LocalId, { uniqueItems: true }),
        },
        exact,
      ),
      { minItems: 1 },
    ),
  },
  exact,
)
export const ChildProjectionSchema = Type.Object(
  {
    id: LocalId,
    role: AgentRoleSchema,
    phase: Type.String({ maxLength: 30 }),
    attempt: Revision,
    required: Type.Boolean(),
    dependencies: Type.Array(LocalId),
  },
  exact,
)
export type DelegateBatch = Static<typeof DelegateBatchSchema>
export type AgentRole = Static<typeof AgentRoleSchema>

export const SubagentDeliverySchema = Type.Enum(['parent', 'caller'])
export const SubagentOutputSchema = Type.Record(Type.String(), Type.Unknown())
export const SubagentStartSchema = Type.Object(
  {
    prompt: Type.String({ minLength: 1, maxLength: 8000 }),
    model: Type.Optional(ModelSelectionSchema),
    delivery: Type.Optional(SubagentDeliverySchema),
    outputSchema: Type.Optional(SubagentOutputSchema),
  },
  exact,
)
export type SubagentStart = Static<typeof SubagentStartSchema>
export const SubagentSendSchema = Type.Object(
  {
    childId: LocalId,
    text: Type.String({ minLength: 1, maxLength: 2000 }),
    delivery: Type.Optional(Type.Enum(['queue', 'steer'])),
    resultDelivery: Type.Optional(SubagentDeliverySchema),
    outputSchema: Type.Optional(SubagentOutputSchema),
  },
  exact,
)
export type SubagentSend = Static<typeof SubagentSendSchema>
/** Cold resume uses this exact composition and policy, never current parent defaults. */
export const SubagentDescriptorSchema = Type.Object(
  {
    runtime: Type.Literal('pi'),
    mode: Type.Enum(['spawn', 'fork']),
    parentSessionId: LocalId,
    authorization: PermissionsSchema,
    preset: PermissionPresetSchema,
    grantIds: Type.Array(LocalId),
    cwd: Type.Optional(Type.String({ minLength: 1, maxLength: 32768 })),
    modelRoute: Type.Optional(RecordedModelRouteSchema),
  },
  exact,
)
export const SubagentActivationSchema = Type.Object(
  {
    id: LocalId,
    delivery: SubagentDeliverySchema,
    outputSchema: Type.Optional(SubagentOutputSchema),
    notification: Type.Optional(Type.Enum(['delivered', 'parent-unavailable', 'failed'])),
  },
  exact,
)
/** Host-owned address of one captured result, independent of later activations. */
export const SubagentSettlementSchema = Type.Object({ taskId: LocalId, taskVersion: Revision, childId: LocalId, attempt: Revision, activationId: LocalId }, exact)
export type SubagentSettlement = Static<typeof SubagentSettlementSchema>
export const SubagentResultSchema = Type.Object(
  {
    childId: LocalId,
    attempt: Revision,
    activationId: LocalId,
    phase: Type.String(),
    output: Type.String({ maxLength: 100000 }),
    structured: Type.Optional(JsonValueSchema),
  },
  exact,
)
export type SubagentResult = Static<typeof SubagentResultSchema>
const child = Type.Object({ childId: LocalId }, exact)
export const subagentToolSchemas = {
  spawn_agent: SubagentStartSchema,
  fork_agent: SubagentStartSchema,
  send_agent: SubagentSendSchema,
  followup_agent: SubagentSendSchema,
  wait_agent: Type.Object({ childIds: Type.Array(LocalId, { minItems: 1, uniqueItems: true }), timeoutMs: Type.Optional(Type.Integer({ minimum: 0, maximum: 60000 })) }, exact),
  inspect_agents: Type.Object({ childId: Type.Optional(LocalId) }, exact),
  interrupt_agent: child,
  dispose_agent: child,
  send_parent: Type.Object({ text: Type.String({ minLength: 1, maxLength: 2000 }) }, exact),
} as const
/** Fixed role capabilities isolate browser control; delegation still uses the root authorization and parent input pins. */
export const roleTools = {
  browser: ['delegate_batch', 'browser'],
  agent: ['delegate_batch', 'read_text', 'search_text', 'submit_text_draft'],
} as const

/** A settled attempt can be continued even when its Session remains resumable. */
export const subagentAttemptFinished = (phase: TaskState['phase']): boolean => ['completed', 'cancelled', 'requires_review', 'paused'].includes(phase)
