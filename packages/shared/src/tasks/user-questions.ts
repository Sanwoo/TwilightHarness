import { Type, type Static } from 'typebox'
import { exact, LocalId, Revision } from '../common/identity.js'

export const QuestionTimeoutSchema = Type.Union([Type.Literal(-1), Type.Integer({ minimum: 1, maximum: 2_147_483 })])
/** Explicit per-call question timing remains available to the user-question service; global execution settings stay legacy. */
export const UserQuestionConfigSchema = Type.Object({ mode: Type.Enum(['legacy', 'timed']), timeout: Type.Optional(QuestionTimeoutSchema) }, exact)
export type UserQuestionConfig = Static<typeof UserQuestionConfigSchema>
export const defaultUserQuestionTimeoutSeconds = 120

const option = Type.Object({ label: Type.String({ minLength: 1, maxLength: 200 }), description: Type.Optional(Type.String({ maxLength: 2000 })) }, exact)
const question = {
  id: LocalId,
  question: Type.String({ minLength: 1, maxLength: 2000 }),
  header: Type.Optional(Type.String({ maxLength: 200 })),
  options: Type.Optional(Type.Array(option, { maxItems: 100 })),
}
export const AskUserQuestionSchema = Type.Object({ questions: Type.Array(Type.Object({ ...question, multi_select: Type.Optional(Type.Boolean()) }, exact), { minItems: 1, maxItems: 20 }) }, exact)
export const TimedAskUserQuestionSchema = Type.Object({ ...AskUserQuestionSchema.properties, timeout: Type.Optional(QuestionTimeoutSchema) }, exact)
export const UserQuestionItemSchema = Type.Object(
  {
    ...question,
    multiSelect: Type.Optional(Type.Boolean()),
    detail: Type.Optional(Type.String({ maxLength: 100000 })),
    intent: Type.Optional(Type.Object({ kind: Type.Literal('plan-review'), approve: Type.String(), callId: Type.Optional(Type.String()) }, exact)),
  },
  exact,
)
export const UserQuestionAnswerSchema = Type.Object(
  {
    answers: Type.Array(
      Type.Object({ id: LocalId, selected: Type.Array(Type.String({ maxLength: 200 }), { maxItems: 100, uniqueItems: true }), custom: Type.Optional(Type.String({ maxLength: 2000 })) }, exact),
      { maxItems: 20 },
    ),
  },
  exact,
)
export const PendingQuestionResultSchema = Type.Object({ pending: Type.Literal(true), callId: Type.String(), message: Type.String() }, exact)
export const UserQuestionResultSchema = Type.Union([UserQuestionAnswerSchema, PendingQuestionResultSchema])
export const ReviewSchema = Type.Object({ label: Type.String({ minLength: 1, maxLength: 200 }), body: Type.String({ minLength: 1, maxLength: 100000 }) }, exact)
export const ReviewResultSchema = Type.Object({ decision: Type.Enum(['approve', 'keep-planning', 'skipped']), ...UserQuestionAnswerSchema.properties }, exact)
export const UserQuestionStateSchema = Type.Object(
  {
    questionId: LocalId,
    sessionId: LocalId,
    taskId: LocalId,
    version: Revision,
    callId: Type.String({ minLength: 1, maxLength: 256 }),
    tool: Type.Enum(['ask_user_question', 'review', 'exit_plan_mode']),
    mode: Type.Enum(['legacy', 'timed']),
    status: Type.Enum(['open', 'pending', 'answered', 'skipped', 'cancelled', 'unavailable']),
    questions: Type.Array(UserQuestionItemSchema, { minItems: 1, maxItems: 20 }),
    createdAt: Revision,
    deadline: Type.Optional(Revision),
    timedOutAt: Type.Optional(Revision),
    settledAt: Type.Optional(Revision),
    answer: Type.Optional(UserQuestionAnswerSchema),
  },
  exact,
)
export type UserQuestionItem = Static<typeof UserQuestionItemSchema>
export type UserQuestionAnswer = Static<typeof UserQuestionAnswerSchema>
export type UserQuestionResult = Static<typeof UserQuestionResultSchema>
export type UserQuestionState = Static<typeof UserQuestionStateSchema>
export type Review = Static<typeof ReviewSchema>
export type ReviewResult = Static<typeof ReviewResultSchema>

/** A skip is a submitted empty item, never an unanswered request or a permission grant. */
export const questionAnswerSkipped = (answer: UserQuestionAnswer['answers'][number]): boolean => !answer.selected.length && !answer.custom?.trim()

/** Validate answer identities and offered labels against the Host's committed batch. */
export const questionAnswerRejection = (questions: UserQuestionItem[], answer: UserQuestionAnswer): string | null => {
  const ids = new Set(answer.answers.map((item) => item.id))
  if (ids.size !== answer.answers.length || questions.length !== answer.answers.length || !questions.every((item) => ids.has(item.id))) return 'bad_answer'
  return answer.answers.some((item) => {
    const asked = questions.find((entry) => entry.id === item.id)!
    return (
      (!asked.multiSelect && (item.selected.length > 1 || (!!item.selected.length && !!item.custom?.trim()))) || item.selected.some((label) => !asked.options?.some((entry) => entry.label === label))
    )
  })
    ? 'bad_answer'
    : null
}

export const questionAnswerText = (answer: UserQuestionAnswer): string =>
  answer.answers.map((item) => `${item.id}：${questionAnswerSkipped(item) ? '已跳过' : [...item.selected, ...(item.custom ? [item.custom] : [])].join('；')}`).join('\n')

export const questionParameters = (config: UserQuestionConfig): typeof AskUserQuestionSchema | typeof TimedAskUserQuestionSchema =>
  config.mode === 'timed'
    ? Type.Object(
        {
          ...TimedAskUserQuestionSchema.properties,
          timeout: Type.Optional({
            ...QuestionTimeoutSchema,
            description: `Wait seconds for the entire batch (default ${config.timeout ?? 120}); omit unless the user specifies a duration. Use -1 for an indefinite wait.`,
          }),
        },
        exact,
      )
    : AskUserQuestionSchema
