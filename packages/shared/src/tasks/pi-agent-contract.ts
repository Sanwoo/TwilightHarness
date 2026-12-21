import { teamToolSchemas } from './agent-team.js'
import { scheduleToolSchemas } from '../schedules/schedule.js'
import { ModelSelectionSchema } from '../capabilities/models.js'
import { PiMetricsSchema } from './observability.js'
import { Type, type Static } from 'typebox'
import { LocalId, Revision } from '../common/identity.js'

import { DelegateBatchSchema, subagentToolSchemas } from './delegation.js'
import { TimedAskUserQuestionSchema, ReviewSchema } from './user-questions.js'

const exact = { additionalProperties: false }
export const PiModeSchema = Type.Union([Type.Literal('fake'), Type.Literal('real')])
const piSubmissionProperties = { model: Type.Optional(ModelSelectionSchema), prompt: Type.String({ minLength: 1, maxLength: 8000 }), chatInputId: Type.Optional(LocalId) }
/** Product task submission never chooses an execution adapter; main binds real-model execution. */
export const PiSubmissionSchema = Type.Object(piSubmissionProperties, exact)
export const PiCreateSchema = Type.Object({ mode: PiModeSchema, ...piSubmissionProperties }, exact)
export const piToolSchemas = {
  ...scheduleToolSchemas,
  ...teamToolSchemas,
  ...subagentToolSchemas,
  read_skill: Type.Object({ name: Type.String({ minLength: 1, maxLength: 64 }), file: Type.Optional(Type.String({ minLength: 1, maxLength: 4096 })) }, exact),
  discover_tools: Type.Object({ query: Type.String({ maxLength: 100 }) }, exact),
  enable_tools: Type.Object({ names: Type.Array(Type.String({ minLength: 1, maxLength: 64 }), { minItems: 1, maxItems: 20, uniqueItems: true }) }, exact),
  delegate_batch: DelegateBatchSchema,
  read_context: Type.Object({ id: LocalId, offset: Type.Integer({ minimum: 0 }), length: Type.Integer({ minimum: 1, maximum: 16000 }) }, exact),
  read_text: Type.Object({ fileId: LocalId, offset: Type.Integer({ minimum: 0 }), length: Type.Integer({ minimum: 1, maximum: 16000 }) }, exact),
  search_text: Type.Object({ query: Type.String({ minLength: 1, maxLength: 200 }) }, exact),
  ask_user_question: TimedAskUserQuestionSchema,
  review: ReviewSchema,
  submit_text_draft: Type.Object({ text: Type.String({ maxLength: 100000 }) }, exact),
} as const
export const PiViewSchema = Type.Array(
  Type.Object(
    {
      taskId: LocalId,
      mode: PiModeSchema,
      status: Type.String({ maxLength: 30 }),
      draft: Type.Union([Type.String({ maxLength: 100000 }), Type.Null()]),
      notice: Type.String({ maxLength: 500 }),
      requests: Revision,
      toolCount: Type.Optional(Revision),
      completedTools: Type.Optional(Revision),
      metrics: Type.Optional(PiMetricsSchema),
    },
    exact,
  ),
  {},
)
export type PiSubmission = Static<typeof PiSubmissionSchema>
export type PiCreate = Static<typeof PiCreateSchema>
export type PiView = Static<typeof PiViewSchema>
