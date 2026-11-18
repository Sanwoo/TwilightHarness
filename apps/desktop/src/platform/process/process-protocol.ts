import { Type, type Static } from 'typebox'
import { JsonValueSchema } from '@workspace/shared/common'
import { ProcessLaunchSchema, ProcessResultSchema, ProcessOutputSchema } from '@workspace/shared/capabilities'

const exact = { additionalProperties: false }
const rpcId = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER })
export const ProgramCallSchema = Type.Object({ type: Type.Literal('tool'), id: rpcId, name: Type.String({ pattern: '^[a-z][A-Za-z0-9_-]{0,63}$' }), args: JsonValueSchema }, exact)
export const ProcessCommandSchema = Type.Union([
  Type.Object(
    {
      type: Type.Literal('start'),
      launch: ProcessLaunchSchema,
      executable: Type.String(),
      args: Type.Array(Type.String()),
      env: Type.Record(Type.String(), Type.String()),
      control: Type.Boolean(),
      maxOutputBytes: Type.Optional(Type.Integer({ minimum: 131072, maximum: 12582912 })),
      ownerDeadline: Type.Optional(Type.Boolean()),
      maxMessageBytes: Type.Optional(Type.Integer({ minimum: 65536, maximum: 4194304 })),
      maxPendingCalls: Type.Optional(Type.Integer({ minimum: 1, maximum: 128 })),
    },
    exact,
  ),
  Type.Object({ type: Type.Literal('input'), text: Type.String({ maxLength: 32768 }) }, exact),
  Type.Object({ type: Type.Literal('end') }, exact),
  Type.Object({ type: Type.Literal('cancel'), reason: Type.String({ maxLength: 300 }) }, exact),
  Type.Object({ type: Type.Literal('rpc-result'), id: rpcId, result: JsonValueSchema }, exact),
])
export type ProcessCommand = Static<typeof ProcessCommandSchema>
export const ProcessEventSchema = Type.Union([
  Type.Object({ type: Type.Literal('started'), pid: Type.Integer({ minimum: 1 }) }, exact),
  Type.Object({ type: Type.Literal('output'), stream: ProcessOutputSchema.properties.chunks.items.properties.stream, text: Type.String({ maxLength: 8192 }), truncated: Type.Boolean() }, exact),
  ProgramCallSchema,
  Type.Object(
    {
      type: Type.Literal('exit'),
      exitCode: ProcessResultSchema.properties.exitCode,
      signal: ProcessResultSchema.properties.signal,
      error: ProcessResultSchema.properties.error,
      cancellationReason: ProcessResultSchema.properties.cancellationReason,
    },
    exact,
  ),
])
export type ProcessEvent = Static<typeof ProcessEventSchema>
