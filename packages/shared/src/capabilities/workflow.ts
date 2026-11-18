import { Type, type Static } from 'typebox'
import type { IpcMethod, IpcMethodsBridge } from '../common/ipc-contract.js'
import { LocalId, Revision } from '../common/identity.js'
import { JsonValueSchema } from '../common/json.js'
import { JobListInput, JobSourceSchema } from './jobs.js'

const exact = { additionalProperties: false }
export const WorkflowMetaSchema = Type.Object(
  {
    name: Type.String({ minLength: 1 }),
    description: Type.String({ minLength: 1 }),
    whenToUse: Type.Optional(Type.String()),
    phases: Type.Optional(
      Type.Array(Type.Object({ title: Type.String({ minLength: 1 }), detail: Type.Optional(Type.String()), provider: Type.Optional(Type.String()), model: Type.Optional(Type.String()) }, exact)),
    ),
  },
  exact,
)
export const WorkflowInputSchema = Type.Object(
  {
    // Shape-check here; domain validation reports META_INVALID with every violation before starting a run.
    meta: Type.Object(
      {
        name: Type.String(),
        description: Type.String(),
        whenToUse: Type.Optional(Type.String()),
        phases: Type.Optional(
          Type.Array(
            Type.Object({ title: Type.String(), detail: Type.Optional(Type.String()), provider: Type.Optional(Type.String()), model: Type.Optional(Type.String()) }, { additionalProperties: true }),
          ),
        ),
      },
      { additionalProperties: true },
    ),
    script: Type.String({
      maxLength: 262144,
      description:
        "Use ONLY for an explicit Workflow or large multi-agent orchestration request; prefer spawn_agent for one or two delegations. Write a plain JavaScript body with top-level await and return a JSON value (no return yields null). args is the optional JSON object. Hooks: agent(prompt, {label?, phase?, schema?, provider?, model?}) returns final text or an object validated against schema; ordinary child failure returns null. schema is object-rooted JSON Schema: type/properties/required/boolean additionalProperties/items/scalar enum/const/oneOf (plus annotations). parallel([() => ...]) awaits all thunks; ordinary exceptions become that item's null. pipeline(items, ...stages) passes (previous, original, index), without a cross-item barrier; an ordinary stage exception yields null and skips that item's remaining stages. Hook/argument/schema/cap/provider faults are fatal through both combinators. phase(title) groups subsequent agents; log(message) records progress. No filesystem, network, timers or Node imports are available: agents do the work. run_in_background registers a Job and returns jobId/runId; use job_output/job_kill. Foreground work is cancelled and drained by Stop.",
    }),
    args: Type.Optional(Type.Record(Type.String(), JsonValueSchema)),
    run_in_background: Type.Optional(Type.Boolean()),
  },
  exact,
)
export type WorkflowInput = Static<typeof WorkflowInputSchema>
export const WorkflowOutputSchema = Type.Union([
  Type.Object({ kind: Type.Literal('foreground'), runId: LocalId, agentsStarted: Revision, result: JsonValueSchema }, exact),
  Type.Object({ kind: Type.Literal('background'), runId: LocalId, jobId: LocalId }, exact),
])
export type WorkflowOutput = Static<typeof WorkflowOutputSchema>
export const WorkflowResultSchema = Type.Object(
  { value: JsonValueSchema, stopReason: Type.Enum(['completed', 'cancelled', 'error']), agentsStarted: Revision, error: Type.Optional(Type.String()) },
  exact,
)
export type WorkflowResult = Static<typeof WorkflowResultSchema>
export const WorkflowMemberSchema = Type.Object({ seq: Revision, label: Type.String(), phase: Type.Optional(Type.String()), childId: LocalId }, exact)
export type WorkflowMember = Static<typeof WorkflowMemberSchema>
const event = { namespace: Type.Literal('harness.workflow'), runId: LocalId, time: Revision }
export const WorkflowEventSchema = Type.Union([
  Type.Object({ ...event, type: Type.Literal('workflow/start') }, exact),
  Type.Object({ ...event, type: Type.Literal('workflow/phase'), title: Type.String() }, exact),
  Type.Object({ ...event, type: Type.Literal('workflow/log'), message: Type.String() }, exact),
  Type.Object({ ...event, type: Type.Literal('workflow/agent-start'), member: WorkflowMemberSchema }, exact),
  Type.Object({ ...event, type: Type.Literal('workflow/agent-end'), member: WorkflowMemberSchema, outcome: Type.Enum(['completed', 'failed', 'cancelled']) }, exact),
  Type.Object({ ...event, type: Type.Literal('workflow/end'), result: WorkflowResultSchema }, exact),
])
export type WorkflowEvent = Static<typeof WorkflowEventSchema>
export const WorkflowRecordSchema = Type.Object(
  {
    revision: Revision,
    runId: LocalId,
    owner: LocalId,
    source: JobSourceSchema,
    meta: WorkflowMetaSchema,
    jobId: Type.Optional(LocalId),
    event: WorkflowEventSchema,
  },
  exact,
)
export type WorkflowRecord = Static<typeof WorkflowRecordSchema>
export const WorkflowDirectorySchema = Type.Array(Type.Object({ record: WorkflowRecordSchema, events: Type.Array(WorkflowEventSchema) }, exact), { maxItems: 100 })
export type WorkflowDirectory = Static<typeof WorkflowDirectorySchema>
export const workflowChannel = 'harness:workflows:list'
export const WorkflowListInput = JobListInput
export type WorkflowBridge = IpcMethodsBridge<typeof workflowMethods>

export type WorkflowErrorCode =
  'SCRIPT_PARSE' | 'META_INVALID' | 'INVALID_ARGUMENT' | 'UNSUPPORTED_OPTION' | 'UNSUPPORTED_SCHEMA' | 'AGENT_CAP' | 'ITEM_CAP' | 'AGENT_START' | 'AGENT_RESULT' | 'RESULT_UNSERIALIZABLE' | 'CANCELLED'
export class WorkflowError extends Error {
  readonly fatal = true
  constructor(
    readonly code: WorkflowErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'WorkflowError'
  }
}

export const workflowMethods = {
  getWorkflows: { channel: workflowChannel, input: WorkflowListInput, output: WorkflowDirectorySchema },
} as const satisfies Record<string, IpcMethod>
