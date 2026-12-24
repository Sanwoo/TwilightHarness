import { Type, type Static } from 'typebox'
import { exact, JsonValueSchema, PositiveRevision } from '@workspace/shared/common'
import { PtcErrorSchema } from '@workspace/shared/capabilities'

export const PtcEvaluationSchema = Type.Object(
  {
    token: Type.String({ minLength: 1, maxLength: 64 }),
    code: Type.String({ maxLength: 100000 }),
    cwd: Type.String({ minLength: 1, maxLength: 32768 }),
    programFormat: Type.Enum(['function-body', 'repl', 'script']),
    tools: Type.Array(Type.String(), { maxItems: 64 }),
    maxOutputBytes: Type.Integer({ minimum: 1024, maximum: 524288 }),
    timeoutMs: Type.Optional(Type.Integer({ minimum: 1, maximum: 2_147_483_647 })),
  },
  exact,
)
export type PtcEvaluation = Static<typeof PtcEvaluationSchema>
export const PtcCompletionSchema = Type.Object(
  { token: PtcEvaluationSchema.properties.token, value: Type.Optional(JsonValueSchema), error: Type.Optional(PtcErrorSchema), logs: Type.Optional(Type.Array(Type.String(), { maxItems: 2048 })) },
  exact,
)
export type PtcCompletion = Static<typeof PtcCompletionSchema>
export const PtcInvocationSchema = Type.Object({ token: PtcEvaluationSchema.properties.token, name: Type.String({ pattern: '^[a-z][a-z0-9_-]{0,63}$' }), args: JsonValueSchema }, exact)

const transferId = Type.String({ minLength: 1, maxLength: 64 })
const byteOffset = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })
const toolFailure = Type.Object({ error: Type.Object({ code: Type.String(), message: Type.String(), name: Type.Optional(Type.String()) }, exact) }, exact)
export const PtcInvocationReplySchema = Type.Union([
  Type.Object({ value: JsonValueSchema }, exact),
  toolFailure,
  Type.Object({ transfer: Type.Object({ id: transferId, bytes: PositiveRevision }, exact) }, exact),
])
export const PtcResultChunkInputSchema = Type.Object({ token: PtcEvaluationSchema.properties.token, transferId, offset: byteOffset }, exact)
export const PtcResultChunkReplySchema = Type.Union([Type.Object({ offset: byteOffset, data: Type.String(), done: Type.Boolean() }, exact), toolFailure])
