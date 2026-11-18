import { AgentRoleSchema, ModelFailureSchema, PiModeSchema, SubagentOutputSchema } from '@workspace/shared/tasks'
import { CapabilityStateSchema, ImageAttachmentRefSchema, ModelRouteSchema, ModelSelectionSchema, ToolDeclarationsSchema, ToolNameSchema, ToolResultSchema } from '@workspace/shared/capabilities'
import { CheckpointSchema, RuntimeStatusSchema } from '@workspace/shared/shell'
import { ImageMediaTypeSchema } from '@workspace/shared/resources'
import { LocalId, Revision } from '@workspace/shared/common'
import { Type, type Static } from 'typebox'
import { Value } from 'typebox/value'

const exact = { additionalProperties: false }
const text = Type.String({ maxLength: 16000000 })
export const PiLoadSchema = Type.Object(
  {
    model: Type.Optional(ModelRouteSchema),
    reasoningEffort: ModelSelectionSchema.properties.reasoningEffort,
    context: text,
    entryMode: Type.Enum(['prompt', 'continue']),
    prompt: text,
    promptMessages: Type.Optional(text),
    files: Type.Array(Type.Object({ id: LocalId, name: Type.String() }, exact), { maxItems: 100 }),
    cwd: Type.Optional(Type.String({ minLength: 1, maxLength: 32768 })),
    outputSchema: Type.Optional(SubagentOutputSchema),
    activationId: Type.Optional(LocalId),
    team: Type.Optional(Type.Object({ role: Type.Enum(['lead', 'teammate']), name: Type.String() }, exact)),
    role: Type.Union([Type.Literal('main'), AgentRoleSchema]),
    sessionId: LocalId,
    turnId: LocalId,
    requestPrefix: LocalId,
    capabilities: CapabilityStateSchema,
  },
  exact,
)
export type PiLoad = Static<typeof PiLoadSchema>
export const PiOperationSchema = Type.Union([
  Type.Object({ kind: Type.Literal('load') }, exact),
  Type.Object({ kind: Type.Literal('capabilities') }, exact),
  Type.Object({ kind: Type.Literal('credentials') }, exact),
  Type.Object({ kind: Type.Literal('dispatch'), requestId: LocalId }, exact),
  Type.Object({ kind: Type.Literal('step'), stepId: LocalId, model: ModelRouteSchema }, exact),
  Type.Object({ kind: Type.Literal('request'), stepId: LocalId, attemptId: LocalId, model: Type.Optional(ModelRouteSchema), requestId: LocalId, context: text }, exact),
  Type.Object({ kind: Type.Literal('request-error'), requestId: LocalId, text, failure: Type.Optional(ModelFailureSchema), recover: Type.Optional(Type.Boolean()) }, exact),
  Type.Object({ kind: Type.Literal('message'), text, requestId: Type.Optional(LocalId), outputTokens: Type.Optional(Revision), failed: Type.Optional(Type.Boolean()) }, exact),
  Type.Object({ kind: Type.Literal('intent'), callId: Type.String({ minLength: 1, maxLength: 256 }), name: ToolNameSchema, args: text }, exact),
  Type.Object({ kind: Type.Literal('tool'), callId: Type.String({ minLength: 1, maxLength: 256 }) }, exact),
  Type.Object({ kind: Type.Literal('result'), callId: Type.String({ minLength: 1, maxLength: 256 }) }, exact),
  Type.Object(
    { kind: Type.Literal('turn'), context: text, failed: Type.Boolean(), noProgress: Type.Boolean(), stopReason: Type.Enum(['stop', 'toolUse', 'error', 'aborted', 'length', 'pending', 'deferred']) },
    exact,
  ),
  Type.Object({ kind: Type.Literal('settle'), failed: Type.Boolean() }, exact),
])
export const PiReplySchema = Type.Object(
  {
    text,
    stop: Type.Boolean(),
    isError: Type.Boolean(),
    context: Type.Optional(Type.String({ maxLength: 300_000_000 })),
    retry: Type.Optional(Type.Boolean()),
    committed: Type.Optional(Type.Boolean()),
    result: Type.Optional(ToolResultSchema),
    declarations: Type.Optional(ToolDeclarationsSchema),
    planActive: Type.Optional(Type.Boolean()),
    modelContent: Type.Optional(
      Type.Array(
        Type.Union([
          Type.Object({ type: Type.Literal('text'), text }, exact),
          Type.Object({ type: Type.Literal('image'), data: Type.Literal(''), mimeType: ImageMediaTypeSchema, ref: ImageAttachmentRefSchema }, exact),
        ]),
        { maxItems: 100 },
      ),
    ),
    steering: Type.Optional(
      Type.Array(Type.Object({ id: LocalId, text: Type.String({ maxLength: 2000 }), timestamp: Revision, context: Type.Optional(text), message: Type.Optional(text) }, exact), { maxItems: 200 }),
    ),
  },
  exact,
)
const PiRunSchema = Type.Object({ runId: LocalId, childId: Type.Optional(LocalId), mode: PiModeSchema, taskId: LocalId, version: Revision, attempt: Revision }, exact)

// Credentials use a separate private response and are never valid persisted tool results.
export const PiCredentialSchema = Type.Object(
  {
    model: Type.Optional(ModelRouteSchema),
    reasoningEffort: ModelSelectionSchema.properties.reasoningEffort,
    kind: Type.Literal('credentials'),
    key: Type.String({ maxLength: 16384 }),
    text: Type.Literal(''),
    stop: Type.Literal(false),
    isError: Type.Literal(false),
  },
  exact,
)
export const PiResponseSchema = Type.Union([PiReplySchema, PiCredentialSchema])
export type PiOperation = Static<typeof PiOperationSchema>
export type PiReply = Static<typeof PiReplySchema>
export type PiResponse = Static<typeof PiResponseSchema>
export type PiRun = Static<typeof PiRunSchema>

// These messages belong to the private main/utility port, never the public bridge.
const idSchema = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER })
export const RuntimeCommandSchema = Type.Union([
  Type.Object({ type: Type.Literal('pi-run'), run: PiRunSchema }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('pi-cancel'), runId: Type.String() }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('pi-release'), sessionId: LocalId }, exact),
  Type.Object({ type: Type.Literal('pi-reply'), runId: Type.String(), id: idSchema, reply: Type.Union([PiResponseSchema, Type.Null()]) }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('initialize'), checkpoint: CheckpointSchema }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('probe') }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('shutdown') }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('committed'), id: idSchema, checkpoint: CheckpointSchema }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('rejected'), id: idSchema }, { additionalProperties: false }),
])
export const RuntimeEventSchema = Type.Union([
  Type.Object({ type: Type.Literal('pi-request'), runId: Type.String(), id: idSchema, operation: PiOperationSchema }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('pi-done'), runId: Type.String(), failed: Type.Boolean() }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('pi-partial'), runId: LocalId, requestId: LocalId, sequence: Type.Optional(Revision), text: Type.String({ maxLength: 2000 }) }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('status'), status: RuntimeStatusSchema }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('commit'), id: idSchema, checkpoint: CheckpointSchema }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('stopped') }, { additionalProperties: false }),
])
export type RuntimeCommand = Static<typeof RuntimeCommandSchema>
export type RuntimeEvent = Static<typeof RuntimeEventSchema>

/** Validate only the finite command union on the private utility port. */
export const isRuntimeCommand = (value: unknown): value is RuntimeCommand => Value.Check(RuntimeCommandSchema, value)

/** Validate only the finite event union on the private utility port. */
export const isRuntimeEvent = (value: unknown): value is RuntimeEvent => Value.Check(RuntimeEventSchema, value)
