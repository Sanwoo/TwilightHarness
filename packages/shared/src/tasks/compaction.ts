import { Type, type Static } from 'typebox'

const id = Type.String({ minLength: 1, maxLength: 160 })
const tokens = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })

const exact = { additionalProperties: false }
export const CompactionPolicySchema = Type.Object(
  {
    thresholdRatio: Type.Optional(Type.Number({ exclusiveMinimum: 0, maximum: 1 })),
    headroomTokens: Type.Optional(tokens),
    retainRatio: Type.Optional(Type.Number({ minimum: 0, exclusiveMaximum: 1 })),
    retainTokens: Type.Optional(tokens),
    maxTokens: Type.Optional(Type.Integer({ minimum: 1 })),
    compactionRetries: Type.Optional(tokens),
    maxOverflowRetries: Type.Optional(tokens),
    summaryTarget: Type.Optional(Type.Object({ provider: id, model: id }, exact)),
  },
  exact,
)
export type CompactionPolicy = Static<typeof CompactionPolicySchema>
export const compactionDefaults = { thresholdRatio: 0.8, retainRatio: 0.16, headroomTokens: 65536, compactionRetries: 1, maxOverflowRetries: 1 } as const

/** Reject cross-field budgets that would compress without headroom or retain beyond the threshold. */
const invalidCompactionBudget = (policy: CompactionPolicy, thresholdTokens: number, retainTokens: number, maxTokens: number, ratio: number, thresholdRatio: number): boolean =>
  thresholdTokens <= 0 ||
  maxTokens <= 0 ||
  retainTokens >= thresholdTokens ||
  (policy.retainTokens !== undefined && policy.retainRatio !== undefined) ||
  (policy.retainTokens === undefined && ratio >= thresholdRatio)

/** DSH 0.2.2-alpha.2 budgets. Small windows require an explicit route policy. */
export const resolveCompactionPolicy = (model: {
  provider: string
  id: string
  contextWindow: number
  maxTokens: number
  compaction?: CompactionPolicy
}): {
  thresholdTokens: number
  retainTokens: number
  maxTokens: number
  compactionRetries: number
  maxOverflowRetries: number
} => {
  const policy = model.compaction ?? {}
  const thresholdRatio = policy.thresholdRatio ?? compactionDefaults.thresholdRatio
  const headroom = policy.headroomTokens ?? compactionDefaults.headroomTokens
  const thresholdTokens = Math.floor(Math.min(model.contextWindow * thresholdRatio, model.contextWindow - model.maxTokens - headroom))
  const ratio = policy.retainRatio ?? compactionDefaults.retainRatio
  const retainTokens = policy.retainTokens ?? Math.floor((model.contextWindow - model.maxTokens) * ratio)
  const maxTokens = policy.maxTokens ?? headroom
  if (invalidCompactionBudget(policy, thresholdTokens, retainTokens, maxTokens, ratio, thresholdRatio))
    throw new Error(`模型 ${model.provider}/${model.id} 的压缩预算无效，请在模型设置中显式配置 headroom、保留预算及摘要输出上限。`)
  return {
    thresholdTokens,
    retainTokens,
    maxTokens,
    compactionRetries: policy.compactionRetries ?? compactionDefaults.compactionRetries,
    maxOverflowRetries: policy.maxOverflowRetries ?? compactionDefaults.maxOverflowRetries,
  }
}

export const CompactionEventSchema = Type.Object(
  {
    namespace: Type.Literal('harness.compaction'),
    type: Type.Literal('context/compaction'),
    id: id,
    sessionId: id,
    source: Type.Enum(['pressure', 'overflow', 'manual', 'model-switch']),
    status: Type.Enum(['running', 'completed', 'failed', 'cancelled']),
    startedAt: tokens,
    endedAt: Type.Optional(tokens),
    beforeTokens: tokens,
    afterTokens: tokens,
    messages: tokens,
    toolResults: tokens,
    images: tokens,
    summaries: tokens,
    generation: tokens,
    error: Type.Optional(Type.String({ maxLength: 500 })),
  },
  exact,
)
export type CompactionEvent = Static<typeof CompactionEventSchema>
export const isCompactCommand = (text: string): boolean => text.trim() === '/compact'
