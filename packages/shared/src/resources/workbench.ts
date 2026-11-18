import { Type, type Static } from 'typebox'
import { Sha256Schema } from '../common/hash.js'
import { LocalId, Revision } from '../common/identity.js'
import type { IpcMethod, IpcMethodsBridge } from '../common/ipc-contract.js'
import { ScopeInput } from '../common/ipc-contract.js'
import { InboxSourceSchema } from '../sessions/inbox.js'
import { ReadingAnchorSchema } from '../shell/local.js'
import { PiMetricsSchema } from '../tasks/observability.js'
import { PiViewSchema } from '../tasks/pi-agent-contract.js'
import { TaskCommandSchema, TaskPhaseSchema, TaskViewSchema } from '../tasks/task-control.js'

import { SessionDirectorySchema, type SessionBridge } from '../sessions/session-api.js'
import { AgentRoleSchema, ChildAddressSchema } from '../tasks/delegation.js'
import { TurnExecutionSchema } from '../tasks/lifecycle.js'
import { ApprovalPolicyFactSchema, OperationApprovalSchema } from '../tasks/operation-approval.js'
import { TodosSchema } from '../tasks/todo.js'
import { WorkspaceChangesIndexSchema } from './workspace-changes.js'

const exact = { additionalProperties: false }
export const WorkbenchSnapshotInput = Type.Object({ ...ScopeInput.properties, projectId: Type.Optional(LocalId), taskId: Type.Optional(LocalId) }, exact)
export const WorkbenchSnapshotSchema = Type.Object(
  {
    ...ScopeInput.properties,
    revision: Revision,
    sessions: SessionDirectorySchema,
    projects: Type.Array(Type.Object({ id: LocalId, name: Type.String() }, exact)),
    projectAccess: Type.Record(LocalId, Sha256Schema, { maxProperties: 100 }),
    control: Type.Union([TaskViewSchema, Type.Null()]),
    localTasks: Type.Array(
      Type.Object(
        {
          taskId: LocalId,
          projectId: LocalId,
          version: Revision,
          revision: Revision,
          sequence: Revision,
          phase: Type.String({ maxLength: 30 }),
          owner: LocalId,
          attempt: Type.Optional(Revision),
          agentStatus: Type.Optional(Type.String()),
          failure: Type.Optional(Type.Boolean()),
        },
        exact,
      ),
    ),
    connected: Type.Boolean(),
  },
  exact,
)
export type WorkbenchSnapshot = Static<typeof WorkbenchSnapshotSchema>
export const WorkbenchDetailsInput = Type.Object({ ...ScopeInput.properties, projectId: LocalId, taskId: Type.Union([LocalId, Type.Null()]) }, exact)
export const ConversationTurnDisplaySchema = Type.Object(
  {
    workspaceChanges: Type.Optional(WorkspaceChangesIndexSchema),
    todos: Type.Optional(TodosSchema),
    execution: Type.Optional(TurnExecutionSchema),
    forkBoundary: Type.Optional(Revision),
    inherited: Type.Optional(Type.Boolean()),
    id: LocalId,
    taskId: LocalId,
    taskVersion: Revision,
    attempt: Revision,
    revision: Revision,
    order: Revision,
    phase: TaskPhaseSchema,
    elapsedMs: Type.Union([Revision, Type.Null()]),
    toolCount: Revision,
    completedTools: Revision,
    preview: Type.Optional(Type.String({ maxLength: 160 })),
  },
  exact,
)
export type ConversationTurnDisplay = Static<typeof ConversationTurnDisplaySchema>
export const TaskConversationSchema = Type.Object(
  {
    messages: Type.Array(
      Type.Object(
        {
          id: Type.String({ minLength: 1, maxLength: 160 }),
          role: Type.Union([Type.Literal('user'), Type.Literal('assistant')]),
          source: Type.Optional(InboxSourceSchema),
          text: Type.String({ maxLength: 16000 }),
          at: Revision,
          turnId: Type.Optional(LocalId),
          taskId: Type.Optional(LocalId),
          order: Type.Optional(Revision),
          interrupted: Type.Optional(Type.Boolean()),
          truncated: Type.Optional(Type.Boolean()),
          contentBytes: Type.Optional(Revision),
          contentVersion: Type.Optional(Sha256Schema),
          contentCursor: Type.Optional(Type.String({ maxLength: 2048 })),
          forkAtSeq: Type.Optional(Revision),
        },
        exact,
      ),
      {
        maxItems: 80,
      },
    ),
    truncated: Type.Boolean(),
    unavailable: Type.Boolean(),
    turns: Type.Optional(Type.Array(ConversationTurnDisplaySchema, { maxItems: 101 })),
    page: Type.Optional(
      Type.Object(
        {
          version: Type.String({ maxLength: 64 }),
          start: Revision,
          end: Revision,
          total: Revision,
          hasEarlier: Type.Boolean(),
          hasLater: Type.Boolean(),
          nextCursor: Type.Union([Type.String({ maxLength: 2048 }), Type.Null()]),
          newerCursor: Type.Union([Type.String({ maxLength: 2048 }), Type.Null()]),
          indexing: Type.Boolean(),
        },
        exact,
      ),
    ),
  },
  exact,
)
export type TaskConversationView = Static<typeof TaskConversationSchema>
export const ConversationHistoryInput = Type.Object(
  {
    ...ScopeInput.properties,
    taskVersion: Revision,
    projectId: LocalId,
    taskId: LocalId,
    conversationId: LocalId,
    child: Type.Optional(ChildAddressSchema),
    cursor: Type.Optional(Type.String({ minLength: 1, maxLength: 2048 })),
    anchor: Type.Optional(Type.Object({ taskId: LocalId, messageId: Type.Optional(Type.String({ maxLength: 160 })) }, exact)),
  },
  exact,
)
export type ConversationHistoryRequest = Static<typeof ConversationHistoryInput>
export const ConversationContentInput = Type.Object(
  { ...ConversationHistoryInput.properties, messageId: Type.String({ minLength: 1, maxLength: 160 }), contentCursor: Type.String({ minLength: 1, maxLength: 2048 }) },
  exact,
)
export const ConversationContentSchema = Type.Object(
  {
    messageId: Type.String({ maxLength: 160 }),
    text: Type.String({ maxLength: 16000 }),
    nextCursor: Type.Union([Type.String({ maxLength: 2048 }), Type.Null()]),
    offset: Revision,
    totalBytes: Revision,
  },
  exact,
)
export type ConversationContent = Static<typeof ConversationContentSchema>
export type ConversationContentRequest = Static<typeof ConversationContentInput>
export const conversationHistoryChannel = 'workbench:conversation-history'
export const conversationContentChannel = 'workbench:conversation-content'
export const ReadingAnchorInput = Type.Object({ ...ScopeInput.properties, anchor: ReadingAnchorSchema }, exact)
export const ReadingAnchorResult = Type.Union([ReadingAnchorSchema, Type.Null()])
export const readingAnchorChannel = 'workbench:reading-anchor'
export const saveReadingAnchorChannel = 'workbench:save-reading-anchor'
export const WorkbenchDetailsSchema = Type.Object(
  {
    ...WorkbenchDetailsInput.properties,
    pi: PiViewSchema,
    conversation: Type.Optional(TaskConversationSchema),
    failedSubmissions: Type.Optional(Type.Array(TaskCommandSchema, { maxItems: 100 })),
    pendingSubmissions: Type.Optional(Type.Array(TaskCommandSchema, { maxItems: 100 })),
    operationApprovals: Type.Optional(Type.Array(OperationApprovalSchema, { maxItems: 100 })),
    approvalPolicies: Type.Optional(Type.Array(ApprovalPolicyFactSchema, { maxItems: 100 })),
  },
  exact,
)
export type WorkbenchDetails = Static<typeof WorkbenchDetailsSchema>
export type WorkbenchSelection = Static<typeof WorkbenchDetailsInput>
export const TaskToolsInput = Type.Object(
  { ...ScopeInput.properties, projectId: LocalId, taskId: LocalId, taskVersion: Type.Optional(Revision), conversationId: Type.Optional(LocalId), child: Type.Optional(ChildAddressSchema) },
  exact,
)
export const TaskToolsSchema = PiMetricsSchema.properties.tools
export type TaskTools = Static<typeof TaskToolsSchema>
export const TaskStreamInput = Type.Object({ ...TaskToolsInput.properties, taskVersion: Revision }, exact)
export const StreamMessageSchema = Type.Object(
  {
    runId: LocalId,
    requestId: LocalId,
    text: Type.String({ maxLength: 10000 }),
    truncated: Type.Boolean(),
    committedId: Type.Union([Type.String({ maxLength: 160 }), Type.Null()]),
    id: Type.Optional(LocalId),
    interrupted: Type.Optional(Type.Boolean()),
    sequence: Type.Optional(Revision),
  },
  exact,
)
export const TaskStreamSchema = Type.Union([Type.Object({ ...StreamMessageSchema.properties, previous: Type.Optional(Type.Array(StreamMessageSchema, { maxItems: 30 })) }, exact), Type.Null()])
export type TaskStream = Static<typeof TaskStreamSchema>
export const taskStreamChannel = 'workbench:task-stream'
export const taskStreamWatchChannel = 'workbench:task-stream-watch'
export const taskStreamUnwatchChannel = 'workbench:task-stream-unwatch'
export const taskStreamChangedChannel = 'workbench:task-stream-changed'
export const TaskStreamWatchInput = Type.Object({ ...TaskStreamInput.properties, subscriptionId: LocalId }, exact)
export const TaskStreamUnwatchInput = Type.Object({ subscriptionId: LocalId }, exact)
export const TaskStreamNoticeSchema = Type.Object({ ...TaskStreamWatchInput.properties, sequence: Revision }, exact)
export type TaskStreamNotice = Static<typeof TaskStreamNoticeSchema>
export const CopyMessageInput = Type.Object({ text: Type.String({ maxLength: 2 * 1024 * 1024 }) }, exact)
export const copyMessageChannel = 'workbench:copy-message'
export const SubagentDirectoryInput = Type.Object({ ...ScopeInput.properties, projectId: LocalId, conversationId: LocalId, taskId: LocalId, taskVersion: Revision }, exact)
export type SubagentDirectoryRequest = Static<typeof SubagentDirectoryInput>
export const SubagentDirectorySchema = Type.Array(
  Type.Object(
    {
      ...ChildAddressSchema.properties,
      role: AgentRoleSchema,
      mode: Type.Optional(Type.Enum(['spawn', 'fork'])),
      title: Type.String({ maxLength: 2000 }),
      phase: TaskPhaseSchema,
      dependencies: Type.Array(LocalId),
      required: Type.Boolean(),
      attempts: Type.Array(Revision),
      elapsedMs: Type.Union([Revision, Type.Null()]),
      usage: Type.Union([Type.Object({ input: Revision, output: Revision }, exact), Type.Null()]),
      usageKind: Type.Union([Type.Literal('fake-placeholder'), Type.Literal('provider-reported')]),
      capability: Type.Object({ history: Type.Boolean(), continuable: Type.Boolean(), reason: Type.String({ maxLength: 300 }), parentAttempt: Revision, revision: Revision }, exact),
    },
    exact,
  ),
)
export type SubagentDirectory = Static<typeof SubagentDirectorySchema>
export const subagentDirectoryChannel = 'workbench:subagents'
export interface WorkbenchBridge extends SessionBridge, IpcMethodsBridge<typeof workbenchMethods> {
  onTaskStream: (input: Static<typeof TaskStreamInput>, listener: (notice: TaskStreamNotice) => void) => () => void
}
export const workbenchChannel = 'workbench:snapshot'
export const workbenchDetailsChannel = 'workbench:details'
export const taskToolsChannel = 'workbench:task-tools'

export const workbenchMethods = {
  getSubagents: { channel: subagentDirectoryChannel, input: SubagentDirectoryInput, output: SubagentDirectorySchema },
  getReadingAnchor: { channel: readingAnchorChannel, input: ConversationHistoryInput, output: ReadingAnchorResult },
  saveReadingAnchor: { channel: saveReadingAnchorChannel, input: ReadingAnchorInput, output: Type.Void(), voidOutput: true },
  getConversationHistory: { channel: conversationHistoryChannel, input: ConversationHistoryInput, output: TaskConversationSchema },
  getConversationContent: { channel: conversationContentChannel, input: ConversationContentInput, output: ConversationContentSchema },
  copyMessage: { channel: copyMessageChannel, input: CopyMessageInput, output: Type.Void(), voidOutput: true },
  getTaskStream: { channel: taskStreamChannel, input: TaskStreamInput, output: TaskStreamSchema },
  getTaskTools: { channel: taskToolsChannel, input: TaskToolsInput, output: TaskToolsSchema },
  getWorkbenchDetails: { channel: workbenchDetailsChannel, input: WorkbenchDetailsInput, output: WorkbenchDetailsSchema },
  getWorkbenchSnapshot: { channel: workbenchChannel, input: WorkbenchSnapshotInput, output: WorkbenchSnapshotSchema },
} as const satisfies Record<string, IpcMethod>
