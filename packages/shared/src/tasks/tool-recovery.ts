import { Type, type Static } from 'typebox'
import { LocalId, Revision } from '../common/identity.js'

export const TOOL_NOT_STARTED = 'TOOL_NOT_STARTED'
export const TOOL_OUTCOME_UNKNOWN = 'TOOL_OUTCOME_UNKNOWN'
export const ToolRecoverySchema = Type.Object(
  {
    code: Type.Enum([TOOL_NOT_STARTED, TOOL_OUTCOME_UNKNOWN]),
    cause: Type.Enum(['interrupted', 'forked']),
    callId: Type.String({ minLength: 1, maxLength: 256 }),
    messageId: LocalId,
    sourceMessageId: LocalId,
    sourceIndex: Revision,
  },
  { additionalProperties: false },
)
export type ToolRecovery = Static<typeof ToolRecoverySchema>

/** Both causes describe the recorded prefix; a fork cannot rule out later parent effects. */
export const toolRecoveryText = (recovery: Pick<ToolRecovery, 'code' | 'cause'>): string => {
  const fact = recovery.code === TOOL_NOT_STARTED ? '工具尚无开始记录。' : '工具调用已记录，但没有持久结果；结果未知。'
  return `${recovery.code}：${fact}${
    recovery.cause === 'forked'
      ? '父分支可能已在截点后执行或完成该调用。仅在只读或幂等时按需重试；可能有副作用时先核验外部状态或取得用户决定，禁止盲目重试。'
      : recovery.code === TOOL_NOT_STARTED
        ? '本次恢复没有执行工具；后续新轮可按需重新请求。'
        : '本次恢复没有重放。仅在只读或幂等时按需重试；可能有副作用时先核验外部状态或取得用户决定，禁止盲目重试。'
  }`
}
