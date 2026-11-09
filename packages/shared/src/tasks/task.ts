import { CompactionEventSchema } from './compaction.js'
import { ModelSelectionSchema, RecordedModelRouteSchema } from '../capabilities/models.js'
import { TimingSchema, UsageSchema, RunObservationSchema } from './observability.js'
import { InputDependenciesSchema } from './input-dependencies.js'
import { Type, type Static } from 'typebox'
import { LocalId, Revision, PermissionsSchema } from '../common/local.js'
import { TaskControlStateSchema, TaskPhaseSchema } from './task-control.js'
import { AgentRoleSchema, SubagentDescriptorSchema, SubagentActivationSchema, SubagentSettlementSchema } from './delegation.js'
import { BrowserHandoffSchema } from '../capabilities/browser.js'
import { CapabilityStateSchema } from '../capabilities/capabilities.js'
import { LifecycleEventSchema, TurnExecutionSchema, TurnOutcomeSchema } from './lifecycle.js'
import { ToolRecoverySchema } from './tool-recovery.js'
import { PresentedEventSchema } from '../resources/presented-files.js'
import { TodosSchema, TodoWriteEventSchema } from './todo.js'
import { WorkspaceChangesIndexSchema } from '../resources/workspace-changes.js'
const exact = { additionalProperties: false }
export const BlobRefSchema = Type.Object({ id: LocalId, hash: Type.String({ pattern: '^[a-f0-9]{64}$' }), bytes: Revision }, exact)
export type BlobRef = Static<typeof BlobRefSchema>
export const HistoryPinSchema = Type.Object({ taskId: LocalId, version: Revision, boundary: Type.Optional(Revision), snapshot: Type.Optional(BlobRefSchema) }, exact)
export type HistoryPin = Static<typeof HistoryPinSchema>
export const PiStateSchema = Type.Object(
  {
    model: Type.Optional(ModelSelectionSchema),
    inputs: Type.Optional(InputDependenciesSchema),
    chatInputId: Type.Optional(LocalId),
    capabilities: Type.Optional(CapabilityStateSchema),
    sessionId: LocalId,
    browser: Type.Optional(BrowserHandoffSchema),
    execution: Type.Optional(TurnExecutionSchema),
    lifecycle: Type.Optional(LifecycleEventSchema),
    workspaceChanges: Type.Optional(WorkspaceChangesIndexSchema),
    todos: Type.Optional(TodosSchema),
    todoWrite: Type.Optional(TodoWriteEventSchema),
    presented: Type.Optional(Type.Array(PresentedEventSchema)),
    inputIds: Type.Array(LocalId),
    mode: Type.Union([Type.Literal('fake'), Type.Literal('real')]),
    status: Type.Union([Type.Literal('idle'), Type.Literal('running'), Type.Literal('waiting_input'), Type.Literal('stopped'), Type.Literal('waiting_children'), Type.Literal('waiting_human')]),
    prompt: BlobRefSchema,
    context: Type.Array(BlobRefSchema),
    contextVersion: Revision,
    requestModel: Type.Optional(RecordedModelRouteSchema),
    compaction: Type.Optional(CompactionEventSchema),
    contextGeneration: Type.Optional(Revision),
    contextOverflow: Type.Optional(Type.Object({ stepId: LocalId, retries: Revision }, exact)),
    contextResources: Type.Optional(Type.Array(Type.Object({ id: LocalId, kind: Type.Enum(['text', 'image']), content: Type.Array(BlobRefSchema) }, exact))),
    sources: Type.Array(LocalId),
    pendingInputs: Type.Array(BlobRefSchema),
    draft: Type.Union([BlobRefSchema, Type.Null()]),
    corrections: Revision,
    checkpointMessages: Revision,
    progress: Type.Optional(Type.Array(Type.Object({ call: Type.String(), result: Type.String(), repeats: Revision }, exact))),
    completion: Type.Optional(Type.Object({ modelEnded: Type.Boolean(), subtasksTerminal: Type.Boolean(), verified: Type.Boolean(), delivery: Type.Literal('unconfirmed') }, exact)),
    elapsedMs: Revision,
    notice: Type.String({ maxLength: 500 }),
  },
  exact,
)
export type PiState = Static<typeof PiStateSchema>
const taskPhase = TaskPhaseSchema
export const DelegationStateSchema = Type.Object(
  {
    step: Revision,
    batches: Type.Array(
      Type.Object(
        {
          rejections: Type.Optional(Type.Array(Type.Object({ key: LocalId, code: Type.String(), message: Type.String() }, exact))),
          key: LocalId,
          digest: Type.String({ maxLength: 64 }),
          children: Type.Array(LocalId),
          delivered: Type.Optional(Type.Array(LocalId, { uniqueItems: true })),
          join: Type.Union([Type.Object({ id: LocalId, payload: BlobRefSchema, consumed: Type.Boolean() }, exact), Type.Null()]),
        },
        exact,
      ),
    ),
  },
  exact,
)
export const ChildStateSchema = Type.Object(
  {
    id: LocalId,
    phase: taskPhase,
    version: Revision,
    attempt: Revision,
    work: Type.Optional(
      Type.Object(
        {
          subagent: Type.Optional(SubagentDescriptorSchema),
          activation: Type.Optional(SubagentActivationSchema),
          startRequestId: Type.Optional(LocalId),
          disposed: Type.Optional(Type.Boolean()),
          startRejection: Type.Optional(Type.String()),
          inputs: Type.Optional(
            Type.Array(
              Type.Object(
                {
                  requestId: LocalId,
                  messageId: LocalId,
                  attempt: Type.Optional(Revision),
                  delivery: Type.Union([Type.Literal('queue'), Type.Literal('steer')]),
                  content: BlobRefSchema,
                  settlement: Type.Optional(SubagentSettlementSchema),
                },
                exact,
              ),
            ),
          ),
          repliedInputs: Type.Optional(Type.Array(LocalId)),
          parentId: LocalId,
          parentAttempt: Revision,
          depth: Revision,
          delegation: Type.Optional(DelegationStateSchema),
          browser: Type.Optional(BrowserHandoffSchema),
          role: AgentRoleSchema,
          goal: Type.String({ maxLength: 2000 }),
          expectedOutput: Type.String({ maxLength: 1000 }),
          necessity: Type.String({ maxLength: 1000 }),
          required: Type.Boolean(),
          dependencies: Type.Array(LocalId),
          tools: Type.Array(Type.String({ maxLength: 100 }), { maxItems: 64 }),
          agent: PiStateSchema,
          messages: Type.Array(BlobRefSchema),
          messageStart: Revision,
          summary: Type.String({ maxLength: 2000 }),
          automaticRetries: Revision,
          attempts: Type.Array(
            Type.Object(
              {
                attempt: Revision,
                sessionId: LocalId,
                phase: taskPhase,
                context: Type.Array(BlobRefSchema),
                messages: Type.Array(BlobRefSchema),
                agent: PiStateSchema,
                activation: Type.Optional(SubagentActivationSchema),
              },
              exact,
            ),
          ),
        },
        exact,
      ),
    ),
  },
  exact,
)
export type ChildState = Static<typeof ChildStateSchema>

export const TaskStateSchema = Type.Object(
  {
    authorization: Type.Optional(PermissionsSchema),
    conversation: Type.Optional(Type.Object({ id: LocalId, turnId: LocalId, history: Type.Array(HistoryPinSchema) }, exact)),
    runs: Type.Optional(Type.Array(RunObservationSchema)),
    revision: Revision,
    agent: Type.Optional(PiStateSchema),
    owner_device_id: Type.Optional(LocalId),
    control: Type.Optional(TaskControlStateSchema),
    projectId: LocalId,
    taskId: LocalId,
    version: Revision,
    attempt: Revision,
    generation: LocalId,
    phase: taskPhase,
    // Read compatibility for task journals written before independent child sessions.
    parentTaskId: Type.Optional(Type.Null()),
    children: Type.Array(ChildStateSchema),
    delegation: Type.Optional(DelegationStateSchema),
    reservations: Type.Optional(
      Type.Array(
        Type.Object(
          {
            timing: Type.Optional(TimingSchema),
            usage: Type.Optional(UsageSchema),
            requestId: LocalId,
            purpose: Type.Optional(Type.Literal('compaction')),
            sessionId: Type.Optional(LocalId),
            turnId: Type.Optional(LocalId),
            stepId: Type.Optional(LocalId),
            attemptId: Type.Optional(LocalId),
            dispatchedAt: Type.Optional(Revision),
            response: Type.Optional(BlobRefSchema),
            outcome: Type.Optional(TurnOutcomeSchema),
            model: Type.Optional(RecordedModelRouteSchema),
            messageId: Type.Optional(LocalId),
            capabilities: Type.Optional(CapabilityStateSchema),
            actorId: LocalId,
            attempt: Revision,
            context: Type.Array(BlobRefSchema),
            // Legacy reservation accounting; new records use model.maxTokens and usage.output.
            tokens: Type.Optional(Revision),
            status: Type.Union([Type.Literal('reserved'), Type.Literal('completed'), Type.Literal('failed')]),
          },
          exact,
        ),
      ),
    ),
    usage: Type.Object({ requests: Revision, outputTokens: Revision }, exact),
    tools: Type.Array(
      Type.Object(
        {
          id: LocalId,
          rootCallId: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
          parentCallId: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
          executionStartedAt: Type.Optional(Revision),
          policy: Type.Optional(Type.Object({ outcome: Type.Enum(['allowed', 'denied', 'aborted']), decidedAt: Revision }, exact)),
          recovery: Type.Optional(ToolRecoverySchema),
          timing: Type.Optional(TimingSchema),
          isError: Type.Optional(Type.Boolean()),
          actorId: Type.Optional(LocalId),
          attempt: Type.Optional(Revision),
          intent: BlobRefSchema,
          artifacts: Type.Optional(Type.Array(BlobRefSchema, { maxItems: 16 })),
          result: Type.Union([BlobRefSchema, Type.Null()]),
        },
        exact,
      ),
    ),
    messages: Type.Array(BlobRefSchema),
    sequence: Revision,
    // Legacy delivery records remain readable; current child delivery lives in work.inputs and delegation.
    inbox: Type.Optional(Type.Array(Type.Object({ id: LocalId, sequence: Revision, payload: BlobRefSchema }, exact))),
    outbox: Type.Optional(
      Type.Array(Type.Object({ id: LocalId, sequence: Revision, payload: BlobRefSchema, state: Type.Union([Type.Literal('pending'), Type.Literal('sealed'), Type.Literal('sent')]) }, exact)),
    ),
  },
  exact,
)
export type TaskState = Static<typeof TaskStateSchema>
