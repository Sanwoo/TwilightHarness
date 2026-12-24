import { Type, type Static } from 'typebox'
import type { ChatDocument } from '../sessions/chat.js'
import { exact } from '../common/identity.js'

export const PlanProjectionSchema = Type.Object({ active: Type.Boolean(), pending: Type.Boolean() }, exact)
export const PlanStateSchema = Type.Object({ ...PlanProjectionSchema.properties, entered: Type.Boolean() }, exact)
export const PlanModeEventSchema = Type.Object({ namespace: Type.Literal('harness.plan'), type: Type.Literal('plan/mode'), active: Type.Boolean() }, exact)
export const PlanModeActionSchema = Type.Object({ kind: Type.Literal('set_plan_mode'), active: Type.Boolean() }, exact)
export const ExitPlanModeSchema = Type.Object({ plan: Type.String({ minLength: 1, maxLength: 100000, description: 'The complete Markdown plan, starting with a # heading naming it.' }) }, exact)
export const ExitPlanModeResultSchema = Type.Object({ approved: Type.Boolean() }, exact)
export type PlanState = Static<typeof PlanStateSchema>
export type PlanProjection = Static<typeof PlanProjectionSchema>

/** Only leading text can select a mode; reference labels never become command arguments. */
export const parsePlanCommand = (input: string | ChatDocument['parts']): { active: boolean; message: string } | undefined => {
  if (typeof input !== 'string' && input.find((part) => part.kind !== 'text' || part.text.trim())?.kind !== 'text') return undefined
  const text = typeof input === 'string' ? input : input.map((part) => (part.kind === 'text' ? part.text : ' ')).join('')
  const match = /^\/plan(?:\s+([\s\S]*))?$/.exec(text.trim())
  if (!match) return undefined
  const message = (match[1] ?? '').trim()
  return { active: message !== 'off', message: message === 'off' ? '' : message }
}

/** Pending always means the opposite of active; reselecting active cancels that intent. */
export const selectPlanMode = (current: PlanState | undefined, active: boolean, running: boolean): PlanState => {
  const state = current ?? { active: false, pending: false, entered: false }
  return running ? { ...state, pending: active !== state.active } : { active, pending: false, entered: state.entered || active }
}

export const planModeLabel = (plan: PlanProjection | undefined): string => (plan?.pending ? (plan.active ? '规划中 · 下步退出' : '执行中 · 下步进入规划') : plan?.active ? '规划模式' : '执行模式')
