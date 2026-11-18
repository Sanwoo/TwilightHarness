import { teamMessageLimit } from '../tasks/team-message.js'
import { Type, type Static } from 'typebox'
import { ChatReferenceSchema, chatInputItemLimit } from './chat.js'
import { LocalId, Revision } from '../common/identity.js'
import { SubagentSettlementSchema } from '../tasks/delegation.js'

import { GoalSourceSchema } from '../tasks/goal.js'

const exact = { additionalProperties: false }
export const InboxSourceSchema = Type.Union([
  Type.Object({ kind: Type.Literal('user') }, exact),
  Type.Object({ kind: Type.Literal('team'), id: LocalId }, exact),
  Type.Object({ kind: Type.Literal('user-question-reply'), questionId: LocalId, callId: Type.String({ minLength: 1, maxLength: 256 }), outcome: Type.Literal('answered') }, exact),
  Type.Object({ kind: Type.Literal('child'), id: LocalId, settlement: Type.Optional(SubagentSettlementSchema) }, exact),
  GoalSourceSchema,
  Type.Object({ kind: Type.Enum(['context', 'schedule', 'job']), id: LocalId }, exact),
])
export const InboxSendSchema = Type.Object(
  {
    id: LocalId,
    requestId: LocalId,
    source: InboxSourceSchema,
    content: Type.Array(Type.Union([Type.Object({ kind: Type.Literal('text'), text: Type.String({ maxLength: 8000 }) }, exact), ChatReferenceSchema]), { maxItems: chatInputItemLimit }),
    target: Type.Enum(['next-turn', 'next-step']),
    wakeup: Type.Boolean(),
    chatInputId: Type.Optional(LocalId),
  },
  exact,
)
/** Internal Team admission and durable storage must not widen ordinary Inbox sends. */
export const TeamInboxSendSchema = Type.Object(
  {
    ...InboxSendSchema.properties,
    source: Type.Object({ kind: Type.Literal('team'), id: LocalId }, exact),
    content: Type.Array(Type.Object({ kind: Type.Literal('text'), text: Type.String({ maxLength: teamMessageLimit }) }, exact), { minItems: 2, maxItems: 2 }),
  },
  exact,
)
export const InboxContentSchema = Type.Array(Type.Union([Type.Object({ kind: Type.Literal('text'), text: Type.String({ maxLength: teamMessageLimit }) }, exact), ChatReferenceSchema]), {
  maxItems: chatInputItemLimit,
})
export const InboxInclusionSchema = Type.Object({ requestId: LocalId, stepId: LocalId, attemptId: LocalId, at: Revision }, exact)
export const InboxReceiptSchema = Type.Object({ requestId: LocalId, messageId: LocalId, acceptedAt: Revision, revision: Revision }, exact)
export type InboxSource = Static<typeof InboxSourceSchema>
export type InboxSend = Static<typeof InboxSendSchema>
export type InboxReceipt = Static<typeof InboxReceiptSchema>

/** Delivery policy belongs to the source; inject alone never wakes an idle Agent. */
export const inboxDelivery = (mode: 'steer' | 'followup' | 'inject'): Pick<InboxSend, 'target' | 'wakeup'> => ({
  target: mode === 'followup' ? 'next-turn' : 'next-step',
  wakeup: mode !== 'inject',
})
