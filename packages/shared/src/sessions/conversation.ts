import { Type, type Static } from 'typebox'
import { Sha256Schema } from '../common/hash.js'
import { LocalId, Revision } from '../common/identity.js'
import { GoalActionSchema, GoalViewSchema } from '../tasks/goal.js'
import { PlanModeActionSchema, PlanProjectionSchema } from '../tasks/plan-mode.js'
import { UserQuestionStateSchema } from '../tasks/user-questions.js'
import { InboxContentSchema, InboxInclusionSchema, InboxSendSchema } from './inbox.js'

const exact = { additionalProperties: false }
export const ConversationTurnSchema = Type.Object(
  {
    ...InboxSendSchema.properties,
    content: InboxContentSchema,
    inputHash: Sha256Schema,
    acceptedAt: Revision,
    acceptedRevision: Revision,
    queueOrder: Revision,
    claimedAt: Type.Optional(Revision),
    goalAdmission: Type.Optional(Type.Object({ stepId: LocalId, at: Revision }, exact)),
    included: Type.Array(InboxInclusionSchema),
    consumedAt: Type.Optional(Revision),
    taskId: Type.Optional(LocalId),
    submittedTaskId: LocalId,
    submittedTaskVersion: Revision,
    previousTaskId: Type.Union([LocalId, Type.Null()]),
    revision: Revision,
    text: Type.String({ maxLength: 2000 }),
    status: Type.Union([
      Type.Literal('waiting'),
      Type.Literal('claimed'),
      Type.Literal('processing'),
      Type.Literal('completed'),
      Type.Literal('consumed'),
      Type.Literal('failed'),
      Type.Literal('withdrawn'),
    ]),
    // Original claim provenance; later use is attributed through included request reservations.
    step: Type.Optional(Type.Object({ taskId: LocalId, version: Revision, attempt: Revision }, exact)),
    notice: Type.String({ maxLength: 300 }),
    createdAt: Revision,
    projectVersion: Revision,
  },
  exact,
)
export type ConversationTurn = Static<typeof ConversationTurnSchema>
export const ConversationViewSchema = Type.Object(
  {
    id: LocalId,
    rootTaskId: LocalId,
    firstTurnId: LocalId,
    latestTaskId: LocalId,
    revision: Revision,
    held: Type.Boolean(),
    turnCount: Type.Optional(Revision),
    turns: Type.Array(ConversationTurnSchema),
    questions: Type.Optional(Type.Array(UserQuestionStateSchema)),
    plan: Type.Optional(PlanProjectionSchema),
    goal: Type.Optional(GoalViewSchema),
  },
  exact,
)
export type ConversationView = Static<typeof ConversationViewSchema>
export const ConversationActionSchema = Type.Union([
  PlanModeActionSchema,
  GoalActionSchema,
  Type.Object(
    {
      kind: Type.Literal('submit_turn'),
      chatInputId: Type.Optional(LocalId),
      text: Type.String({ minLength: 1, maxLength: 2000 }),
      mode: Type.Union([Type.Literal('queue'), Type.Literal('steer')]),
      project_version: Revision,
      confirm: Type.Literal('inherit_authority'),
    },
    exact,
  ),
  Type.Object({ kind: Type.Literal('edit_turn'), turn_id: LocalId, turn_revision: Revision, text: Type.String({ minLength: 1, maxLength: 2000 }) }, exact),
  Type.Object({ kind: Type.Literal('steer_turn'), turn_id: LocalId, turn_revision: Revision }, exact),
  Type.Object({ kind: Type.Literal('withdraw_turn'), turn_id: LocalId, turn_revision: Revision }, exact),
  Type.Object({ kind: Type.Literal('resume_queue'), project_version: Revision, confirm: Type.Literal('inherit_authority') }, exact),
])
export type ConversationAction = Static<typeof ConversationActionSchema>

/** Recognize commands addressed to the durable conversation mailbox, independent of task execution revisions. */
export const isConversationAction = (action: { kind: string }): action is ConversationAction =>
  ['submit_turn', 'edit_turn', 'withdraw_turn', 'steer_turn', 'resume_queue', 'set_plan_mode', 'manage_goal'].includes(action.kind)
