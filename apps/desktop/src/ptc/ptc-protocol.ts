import { Type, type Static } from 'typebox'
import { JsonValueSchema, PtcErrorSchema } from '@workspace/shared'

const exact = { additionalProperties: false }
export const PtcEvaluationSchema = Type.Object(
  {
    token: Type.String({ minLength: 1, maxLength: 64 }),
    code: Type.String({ maxLength: 100000 }),
    cwd: Type.String({ minLength: 1, maxLength: 32768 }),
    programFormat: Type.Enum(['function-body', 'repl', 'script']),
    tools: Type.Array(Type.String(), { maxItems: 64 }),
    maxOutputBytes: Type.Integer({ minimum: 1024, maximum: 524288 }),
  },
  exact,
)
export type PtcEvaluation = Static<typeof PtcEvaluationSchema>
export const PtcCompletionSchema = Type.Object({ token: PtcEvaluationSchema.properties.token, value: Type.Optional(JsonValueSchema), error: Type.Optional(PtcErrorSchema) }, exact)
export type PtcCompletion = Static<typeof PtcCompletionSchema>
export const PtcInvocationSchema = Type.Object({ token: PtcEvaluationSchema.properties.token, name: Type.String({ pattern: '^[a-z][a-z0-9_-]{0,63}$' }), args: JsonValueSchema }, exact)
