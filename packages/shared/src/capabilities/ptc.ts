import { Type, type Static } from 'typebox'
import { JsonValueSchema } from '../common/json.js'
import { ToolContentSchema } from './tools.js'
import { exact } from '../common/identity.js'
export * from './ptc-config.js'

const integer = (minimum: number, maximum: number): ReturnType<typeof Type.Integer> => Type.Integer({ minimum, maximum })
export const PtcErrorSchema = Type.Object(
  {
    kind: Type.Enum(['timeout', 'output-limit', 'exception', 'invalid-output', 'protocol', 'sandbox-unavailable', 'process-exit', 'abort']),
    message: Type.String({ maxLength: 2000 }),
  },
  exact,
)
export const PtcRunResultSchema = Type.Object(
  {
    programFormat: Type.Enum(['function-body', 'repl', 'script']),
    retainsState: Type.Boolean(),
    logs: Type.Array(Type.String(), { maxItems: 2048 }),
    value: Type.Optional(JsonValueSchema),
    error: Type.Optional(PtcErrorSchema),
    content: ToolContentSchema,
    toolCalls: Type.Object({ completed: integer(0, Number.MAX_SAFE_INTEGER), failed: integer(0, Number.MAX_SAFE_INTEGER) }, exact),
    durationMs: integer(0, Number.MAX_SAFE_INTEGER),
    dispatched: Type.Boolean(),
    sandbox: Type.Object(
      {
        mode: Type.Enum(['read-only', 'workspace-write', 'danger-full-access']),
        runner: Type.String({ maxLength: 64 }),
        enforcement: Type.Enum(['full', 'partial', 'none']),
      },
      exact,
    ),
  },
  exact,
)
export type PtcRunResult = Static<typeof PtcRunResultSchema>
