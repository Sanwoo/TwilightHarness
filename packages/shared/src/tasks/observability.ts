import { Type } from 'typebox'
import { LocalId, Revision } from '../common/identity.js'
import { ToolResultSchema } from '../capabilities/tools.js'

const exact = { additionalProperties: false }
export const TimingSchema = Type.Object({ runId: LocalId, startedAt: Revision, endedAt: Type.Optional(Revision) }, exact)
export const UsageSchema = Type.Object({ input: Revision, output: Revision, cacheRead: Revision, cacheWrite: Revision }, exact)
export const RunObservationSchema = Type.Object(
  { runId: LocalId, actorId: LocalId, parentId: Type.Union([LocalId, Type.Null()]), attempt: Revision, startedAt: Revision, endedAt: Type.Optional(Revision), status: Type.String({ maxLength: 30 }) },
  exact,
)
export const PiMetricsSchema = Type.Object(
  {
    elapsedMs: Revision,
    usage: UsageSchema,
    usageKind: Type.Union([Type.Literal('fake-placeholder'), Type.Literal('provider-reported')]),
    unknownRequests: Revision,
    errors: Revision,
    runs: Type.Array(RunObservationSchema),
    tools: Type.Array(
      Type.Object(
        {
          id: LocalId,
          actorId: LocalId,
          runId: Type.Union([LocalId, Type.Null()]),
          name: Type.String({ maxLength: 64 }),
          status: Type.Enum(['pending', 'preparing', 'running', 'unknown', 'not_started', 'error', 'completed']),
          parameters: Type.Optional(Type.String({ maxLength: 1000 })),
          elapsedMs: Type.Union([Revision, Type.Null()]),
          result: Type.String({ maxLength: 1000 }),
          structured: Type.Optional(ToolResultSchema),
        },
        exact,
      ),
      {},
    ),
  },
  exact,
)
