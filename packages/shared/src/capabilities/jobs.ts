import type { IpcBridge } from '../common/ipc-contract.js'
import { Type, type Static } from 'typebox'
import { LocalId, Revision, ScopeInput } from '../common/local.js'

const exact = { additionalProperties: false }
export const JobStatusSchema = Type.Enum(['running', 'stopping', 'completed', 'killed', 'failed'])
export type JobStatus = Static<typeof JobStatusSchema>
export const jobTerminal = (status: JobStatus): boolean => status !== 'running' && status !== 'stopping'
export const JobSourceSchema = Type.Object(
  { projectId: LocalId, conversationId: LocalId, taskId: LocalId, taskVersion: Revision, toolId: Type.String({ maxLength: 256 }), childId: Type.Optional(LocalId) },
  exact,
)
export type JobSource = Static<typeof JobSourceSchema>
export const JobViewSchema = Type.Object(
  {
    id: LocalId,
    owner: LocalId,
    kind: Type.String({ minLength: 1, maxLength: 64 }),
    label: Type.String({ minLength: 1, maxLength: 1000 }),
    source: JobSourceSchema,
    status: JobStatusSchema,
    delivery: Type.Enum(['wakeup', 'quiet']),
    startedAt: Revision,
    finishedAt: Type.Optional(Revision),
    progress: Type.Optional(Type.String({ maxLength: 1000 })),
    detail: Type.Optional(Type.String({ maxLength: 2000 })),
    resourcesMayRemain: Type.Optional(Type.Boolean()),
    output: Type.Object({ earliest: Revision, total: Revision }, exact),
  },
  exact,
)
export type JobView = Static<typeof JobViewSchema>
export const JobOutputSchema = Type.Object(
  {
    job: JobViewSchema,
    text: Type.String({ maxLength: 262144 }),
    from: Revision,
    next: Revision,
    lossy: Type.Boolean(),
    result: Type.Optional(Type.String({ maxLength: 16000 })),
    releasedBy: Type.Optional(Type.Literal('user steered')),
  },
  exact,
)
export type JobOutput = Static<typeof JobOutputSchema>
export const JobHistorySchema = Type.Object(
  { revision: Revision, event: Type.Enum(['job/registered', 'job/settled']), job: JobViewSchema, cause: Type.Enum(['producer', 'cancel', 'teardown']), producerReported: Type.Boolean() },
  exact,
)
export type JobHistory = Static<typeof JobHistorySchema>
export const ActivitySummarySchema = Type.Object({ jobs: Type.Object({ count: Revision, active: Revision }, exact), workflows: Type.Object({ count: Revision, active: Revision }, exact) }, exact)
export type ActivitySummary = Static<typeof ActivitySummarySchema>
export const JobDirectorySchema = Type.Object({ live: Type.Array(JobViewSchema), history: Type.Array(JobHistorySchema, { maxItems: 100 }) }, exact)
export type JobDirectory = Static<typeof JobDirectorySchema>
export const JobListInput = Type.Object({ ...ScopeInput.properties, projectId: LocalId, conversationId: LocalId }, exact)
export type JobListRequest = Static<typeof JobListInput>
export const JobReadInput = Type.Object({ ...JobListInput.properties, jobId: LocalId, from: Revision, limit: Type.Integer({ minimum: 1, maximum: 16384 }) }, exact)
export type JobReadRequest = Static<typeof JobReadInput>
export const JobCancelInput = Type.Object({ ...JobListInput.properties, jobId: LocalId }, exact)
export const JobCancelResultSchema = Type.Object({ outcome: Type.Enum(['requested', 'already-finished']), job: JobViewSchema }, exact)
export const jobToolSchemas = {
  job_list: Type.Object({}, exact),
  job_output: Type.Object({ job_id: LocalId, wait: Type.Optional(Type.Boolean()), timeout_ms: Type.Optional(Type.Integer({ minimum: 1, maximum: 600000 })) }, exact),
  job_kill: Type.Object({ job_id: LocalId, reason: Type.Optional(Type.String({ maxLength: 300 })) }, exact),
}
export const jobChannels = { summary: 'harness:jobs:summary', list: 'harness:jobs:list', read: 'harness:jobs:read', cancel: 'harness:jobs:cancel' } as const
export const jobInputs = {
  getActivitySummary: JobListInput,
  getJobs: JobListInput,
  getJobOutput: JobReadInput,
  cancelJob: JobCancelInput,
} as const
export const jobOutputs = {
  getActivitySummary: ActivitySummarySchema,
  getJobs: JobDirectorySchema,
  getJobOutput: JobOutputSchema,
  cancelJob: JobCancelResultSchema,
} as const
export const jobMethodChannels = {
  getActivitySummary: jobChannels.summary,
  getJobs: jobChannels.list,
  getJobOutput: jobChannels.read,
  cancelJob: jobChannels.cancel,
} as const satisfies Record<keyof typeof jobInputs, string>
export type JobBridge = IpcBridge<typeof jobInputs, typeof jobOutputs>
