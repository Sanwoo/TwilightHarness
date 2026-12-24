import { Type, type Static } from 'typebox'
import { exact, LocalId, PositiveRevision, Revision } from '../common/identity.js'

export const GoalRefSchema = Type.Object({ id: LocalId, revision: PositiveRevision }, exact)
export const GoalBlockReasonSchema = Type.Object({ code: Type.String({ pattern: '^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$' }), message: Type.String({ minLength: 1 }) }, exact)
export const GoalStateSchema = Type.Object(
  {
    ...GoalRefSchema.properties,
    objective: Type.String({ minLength: 1 }),
    phase: Type.Enum(['active', 'paused', 'blocked', 'complete']),
    blockedReason: Type.Optional(GoalBlockReasonSchema),
    maxGoalRounds: PositiveRevision,
    roundsStarted: Revision,
    createdAt: Revision,
    updatedAt: Revision,
    lastOperation: Type.Enum(['create', 'edit', 'pause', 'resume', 'complete', 'block']),
  },
  exact,
)
export const GoalViewSchema = Type.Object({ ...GoalStateSchema.properties, activation: Type.Enum(['armed', 'disarmed']) }, exact)
export const GoalSourceSchema = Type.Object({ kind: Type.Literal('goal'), ...GoalRefSchema.properties, round: PositiveRevision }, exact)
export const GoalMutationSchema = Type.Union([
  Type.Object({ operation: Type.Literal('create'), objective: Type.String({ minLength: 1, maxLength: 8000 }), maxGoalRounds: Type.Optional(PositiveRevision) }, exact),
  Type.Object({ operation: Type.Literal('edit'), ref: GoalRefSchema, objective: Type.Optional(Type.String({ minLength: 1, maxLength: 8000 })), maxGoalRounds: Type.Optional(PositiveRevision) }, exact),
  Type.Object({ operation: Type.Enum(['pause', 'resume', 'complete']), ref: GoalRefSchema }, exact),
  Type.Object({ operation: Type.Literal('block'), ref: GoalRefSchema, reason: GoalBlockReasonSchema }, exact),
])
export const GoalActionSchema = Type.Object({ kind: Type.Literal('manage_goal'), change: GoalMutationSchema }, exact)
export const GoalEventSchema = Type.Union([
  Type.Object({ namespace: Type.Literal('harness.goal'), type: Type.Enum(['goal/change', 'goal/inherited']), goal: GoalStateSchema }, exact),
  Type.Object({ namespace: Type.Literal('harness.goal'), type: Type.Literal('goal/round'), source: GoalSourceSchema, messageId: LocalId, taskId: LocalId, stepId: LocalId }, exact),
])
export const goalToolSchemas = {
  get_goal: Type.Object({}, exact),
  create_goal: Type.Object({ objective: Type.String({ minLength: 1, maxLength: 8000 }), max_goal_rounds: Type.Optional(PositiveRevision) }, exact),
  update_goal: Type.Object(
    {
      goal_id: LocalId,
      revision: PositiveRevision,
      action: Type.Enum(['edit', 'pause', 'resume', 'complete', 'blocked']),
      objective: Type.Optional(Type.String({ maxLength: 8000 })),
      max_goal_rounds: Type.Optional(PositiveRevision),
      blocked_reason: Type.Optional(Type.String()),
    },
    exact,
  ),
}
export type GoalRef = Static<typeof GoalRefSchema>
export type GoalState = Static<typeof GoalStateSchema>
export type GoalView = Static<typeof GoalViewSchema>
export type GoalSource = Static<typeof GoalSourceSchema>
export type GoalMutation = Static<typeof GoalMutationSchema>
export type GoalActivation = GoalView['activation']

export const goalPolicy = `create_goal may infer a continuing objective from a direct human request in any language; use it for work across rounds. Ordinary Turn completion never completes the goal. After session resume or fork an active goal is disarmed: when a human asks to continue or resume, use update_goal action resume to rearm it. The model cannot resume a paused goal; the user must resume it in the Goal controls. edit, pause and resume require a direct top-level human turn. Mark complete only when the whole objective is actually achieved and verified. Mark blocked only after the same blocking condition persists for at least 3 consecutive goal rounds, with the concrete condition in blocked_reason; difficulty, uncertainty or remaining useful work is not blocked.`
