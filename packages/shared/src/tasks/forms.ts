import { Type, type Static } from 'typebox'
import { LocalId, Revision } from '../common/identity.js'
import { UserQuestionAnswerSchema } from './user-questions.js'

const exact = { additionalProperties: false }
export const FormSubmissionSchema = Type.Object(
  {
    kind: Type.Literal('submit_form'),
    task: LocalId,
    version: Revision,
    form: LocalId,
    sessionId: LocalId,
    values: UserQuestionAnswerSchema,
  },
  exact,
)
export type FormSubmission = Static<typeof FormSubmissionSchema>

/** Reject common secrets in text destined for the shared command queue; never treat text as capabilities. */
export const safeCommandText = (text: string): boolean =>
  !/(?:-----BEGIN [A-Z ]*PRIVATE KEY|\b(?:sk-[A-Za-z0-9_-]{16,}|Bearer\s+[A-Za-z0-9._-]+)|(?:cookie|api[_-]?key|password)\s*[:=]|(?:\/Users\/|\/home\/|[A-Za-z]:[\\/]))/i.test(text)
