import { Type, type Static } from 'typebox'
import {
  ForgeStateSchema,
  WorktreeBindingSchema,
  CreateWorktreeSchema,
  ConversationViewSchema,
  TaskReceiptSchema,
  LocalId,
  Revision,
  BlobRefSchema,
  OperationApprovalSchema,
  ApprovalPolicyFactSchema,
  PlanStateSchema,
  GoalStateSchema,
  TeamStateSchema,
} from '@workspace/shared'
const exact = { additionalProperties: false }
export const ConversationStateSchema = Type.Object(
  {
    ...ConversationViewSchema.properties,
    plan: Type.Optional(PlanStateSchema),
    goal: Type.Optional(GoalStateSchema),
    team: Type.Optional(TeamStateSchema),
    projectId: LocalId,
    ownerDeviceId: LocalId,
    cwd: Type.Optional(Type.String({ minLength: 1, maxLength: 32768 })),
    worktree: Type.Optional(WorktreeBindingSchema),
    forge: Type.Optional(ForgeStateSchema),
    pendingWorktree: Type.Optional(CreateWorktreeSchema),
    reviewWake: Type.Optional(Type.Object({ taskId: LocalId, version: Revision, attempt: Revision }, exact)),
    receipts: Type.Array(TaskReceiptSchema),
    operationApprovals: Type.Optional(Type.Array(OperationApprovalSchema)),
    approvalPolicies: Type.Optional(Type.Array(ApprovalPolicyFactSchema)),
  },
  exact,
)
export type ConversationState = Static<typeof ConversationStateSchema>

export const SavedChatDraftSchema = Type.Object({ projectId: LocalId, conversationId: LocalId, revision: Revision, blob: BlobRefSchema }, exact)
export const SavedChatInputSchema = Type.Object({ id: LocalId, projectId: LocalId, conversationId: LocalId, blob: BlobRefSchema, taskId: LocalId }, exact)
export type SavedChatDraft = Static<typeof SavedChatDraftSchema>
export type SavedChatInput = Static<typeof SavedChatInputSchema>
