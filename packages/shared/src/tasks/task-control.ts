import { Type, type Static } from 'typebox'
import { ModelSelectionSchema } from '../capabilities/models.js'
import { exact, LocalId, PositiveRevision, Revision } from '../common/identity.js'
import { ScopeInput, type IpcMethod, type IpcMethodsBridge } from '../common/ipc-contract.js'
import { ConversationActionSchema, ConversationViewSchema, isConversationAction } from '../sessions/conversation.js'
import { CreateWorktreeSchema } from '../sessions/worktree.js'
import { CompactionEventSchema } from './compaction.js'
import { ChildProjectionSchema } from './delegation.js'
import { FormSubmissionSchema } from './forms.js'
import { PiModeSchema, PiSubmissionSchema } from './pi-agent-contract.js'

import { CapabilityUsageSchema, SkillSummarySchema } from '../capabilities/capability-state.js'
import { canonicalJson } from '../common/json.js'
import { TurnExecutionSchema } from './lifecycle.js'

export const TaskPhaseSchema = Type.Union([
  Type.Literal('ready'),
  Type.Literal('running'),
  Type.Literal('paused'),
  Type.Literal('waiting'),
  Type.Literal('completed'),
  Type.Literal('cancelled'),
  Type.Literal('requires_review'),
])
export const TaskActionSchema = Type.Union([
  ConversationActionSchema,
  FormSubmissionSchema,
  Type.Object({ kind: Type.Literal('continue'), project_version: PositiveRevision }, exact),
  Type.Object({ kind: Type.Literal('stop') }, exact),
  Type.Object(
    {
      kind: Type.Literal('continue_child'),
      childId: LocalId,
      childAttempt: Revision,
      parentAttempt: Revision,
      project_version: PositiveRevision,

      requestId: LocalId,
      delivery: Type.Union([Type.Literal('queue'), Type.Literal('steer')]),
      text: Type.String({ minLength: 1, maxLength: 2000 }),
    },
    exact,
  ),
  Type.Object(
    { kind: Type.Union([Type.Literal('cancel_child'), Type.Literal('retry_child')]), childId: LocalId, childAttempt: Type.Optional(Revision), parentAttempt: Type.Optional(Revision) },
    exact,
  ),
])
export const TaskCommandSchema = Type.Object(
  {
    command_id: LocalId,
    // Transport retry metadata never creates a new Inbox delivery.
    delivery: Type.Optional(PositiveRevision),
    task_id: LocalId,
    task_version: PositiveRevision,
    expected_revision: Revision,
    expected_state: TaskPhaseSchema,
    expires_at: PositiveRevision,
    action: TaskActionSchema,
  },
  exact,
)
export const TaskAckSchema = Type.Object(
  {
    command_id: LocalId,
    delivery: Type.Optional(PositiveRevision),
    messageId: Type.Optional(LocalId),
    status: Type.Union([Type.Literal('applied'), Type.Literal('rejected')]),
    reason: Type.Union([Type.String({ maxLength: 120 }), Type.Null()]),
    applied_at: PositiveRevision,
    revision: Revision,
    phase: TaskPhaseSchema,
  },
  exact,
)
export const TaskReceiptSchema = Type.Object(
  {
    command: TaskCommandSchema,
    result: TaskAckSchema,
  },
  exact,
)
export const TaskViewStateSchema = Type.Object(
  {
    conversation: Type.Optional(ConversationViewSchema),
    /** Absent when the execution mode is not yet known; consumers must not assume real. */
    mode: Type.Optional(PiModeSchema),
    model: Type.Optional(ModelSelectionSchema),
    capabilities: Type.Optional(CapabilityUsageSchema),
    children: Type.Optional(Type.Array(ChildProjectionSchema)),
    compaction: Type.Optional(CompactionEventSchema),
    agent_status: Type.Optional(Type.String({ maxLength: 30 })),
    execution: Type.Optional(TurnExecutionSchema),
    task_id: LocalId,
    project_id: LocalId,
    owner_device_id: LocalId,
    task_version: PositiveRevision,
    revision: Revision,
    attempt: PositiveRevision,
    phase: TaskPhaseSchema,
    question_id: Type.Union([LocalId, Type.Null()]),

    project_version: PositiveRevision,
  },
  exact,
)
export const TaskViewSchema = Type.Object(
  {
    localSkills: Type.Optional(Type.Array(SkillSummarySchema, { maxItems: 1024 })),
    tasks: Type.Array(
      Type.Object(
        {
          task: TaskViewStateSchema,
          current_project_version: Revision,
        },
        exact,
      ),
    ),
    commands: Type.Array(TaskReceiptSchema, { maxItems: 100 }),
  },
  exact,
)
export const TaskControlStateSchema = Type.Object(
  {
    project_version: PositiveRevision,
    question_id: Type.Union([LocalId, Type.Null()]),
    in_flight: Type.Boolean(),
    receipts: Type.Array(TaskReceiptSchema),
  },
  exact,
)

export const CreatedTaskSchema = Type.Object({ taskId: LocalId, projectId: LocalId }, exact)
export const taskMethods = {
  getTaskView: { channel: 'control:view', input: Type.Object({ ...ScopeInput.properties, taskId: Type.Optional(LocalId) }, exact), output: TaskViewSchema },
  createLocalTask: {
    channel: 'control:create',
    input: Type.Object(
      {
        ...ScopeInput.properties,
        projectId: LocalId,
        confirmLocalInputs: Type.Literal(true),
        agent: PiSubmissionSchema,
        forkId: Type.Optional(LocalId),
        sessionId: Type.Optional(LocalId),
        worktree: Type.Optional(CreateWorktreeSchema),
      },
      exact,
    ),
    output: CreatedTaskSchema,
  },
  sendTaskCommand: { channel: 'control:submit', input: Type.Object({ ...ScopeInput.properties, command: TaskCommandSchema }, exact), output: TaskReceiptSchema },
  confirmTaskSubmission: { channel: 'control:confirm-submission', input: Type.Object({ ...ScopeInput.properties, commandId: LocalId, rejected: Type.Boolean() }, exact), output: Type.Null() },
} as const satisfies Record<string, IpcMethod>

export type CreatedTask = Static<typeof CreatedTaskSchema>
export type TaskCommand = Static<typeof TaskCommandSchema>
export type TaskAck = Static<typeof TaskAckSchema>
export type TaskViewState = Static<typeof TaskViewStateSchema>
export type TaskReceipt = Static<typeof TaskReceiptSchema>
export type TaskView = Static<typeof TaskViewSchema>
export type TaskViewRow = TaskView['tasks'][number]
export type TaskControlState = Static<typeof TaskControlStateSchema>
export type TaskInput<K extends keyof typeof taskMethods> = Static<(typeof taskMethods)[K]['input']>
export type TaskOutput<K extends keyof typeof taskMethods> = Static<(typeof taskMethods)[K]['output']>
export type TaskBridge = IpcMethodsBridge<typeof taskMethods>
/** Match immutable input intent; transport retries never replace its body or create another wakeup. */
export const isTaskCommandRetry = (saved: TaskCommand, incoming: TaskCommand): boolean =>
  (saved.action.kind === 'submit_turn' &&
    incoming.action.kind === 'submit_turn' &&
    saved.command_id === incoming.command_id &&
    saved.task_id === incoming.task_id &&
    canonicalJson(saved.action) === canonicalJson(incoming.action)) ||
  canonicalJson(saved) === canonicalJson(incoming)

/** Identify states that cannot accept new local execution work. */
export const taskTerminal = (phase: TaskViewState['phase']): boolean => phase === 'completed' || phase === 'cancelled' || phase === 'requires_review'

const isContinuationAction = (action: TaskCommand['action']): boolean => action.kind === 'continue_child' || action.kind === 'cancel_child' || action.kind === 'retry_child'

const commandActionScope = (action: TaskCommand['action']): { exactState: boolean; flexible: boolean } => {
  const conversation = isConversationAction(action)
  const continuation = isContinuationAction(action)
  const stop = action.kind === 'stop'
  const answer = action.kind === 'submit_form'
  return { exactState: !conversation && !continuation && !stop && !answer, flexible: conversation || continuation || answer }
}

/** Check the common command boundary against a fresh projection; each host separately verifies live authority and effects. */
export const commandBoundaryRejection = (state: Pick<TaskViewState, 'task_version' | 'revision' | 'phase'>, command: TaskCommand, now: number): string | null => {
  if (command.expires_at <= now) return 'expired'
  const { exactState, flexible } = commandActionScope(command.action)
  if (command.task_version !== state.task_version || (exactState && command.expected_revision !== state.revision) || (flexible && command.expected_revision > state.revision)) return 'version_changed'
  if (exactState && taskTerminal(state.phase)) return 'terminal'
  if (exactState && command.expected_state !== state.phase) return 'state_changed'
  return null
}
