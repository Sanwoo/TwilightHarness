/** Tolerant external `/models` response schemas shared by provider adapters. */
import { Type, type Static, type TSchema, type TOptional, type TUnion, type TNull } from 'typebox'
import { matchesSchema } from '@workspace/shared/common'
import { ModelBadgeSchema, modelListingModelsMax } from '@workspace/shared/capabilities'

const optional = <T extends TSchema>(schema: T): TOptional<TUnion<[T, TNull]>> => Type.Optional(Type.Union([schema, Type.Null()]))
const text = Type.String()
const reasoningToken = Type.String({ maxLength: 80 })
const capabilitySupport = Type.Object({ supported: optional(Type.Boolean()) }, { additionalProperties: true })
const reasoningValues = optional(Type.Array(Type.Union([reasoningToken, Type.Null()]), { maxItems: 100 }))
const ListedReasoningDefaultSchema = Type.Object(
  {
    type: optional(Type.String({ maxLength: 40 })),
    value: Type.Optional(Type.Unknown()),
  },
  { additionalProperties: true },
)

export const ListedReasoningSchema = Type.Union([
  Type.Boolean(),
  Type.Null(),
  Type.Object(
    {
      supported: optional(Type.Boolean()),
      mandatory: optional(Type.Boolean()),
      default_enabled: optional(Type.Boolean()),
      supported_efforts: reasoningValues,
      effort: reasoningValues,
      toggle: optional(Type.Boolean()),
      default_effort: Type.Optional(Type.Union([reasoningToken, Type.Null()])),
      default: optional(Type.Union([ListedReasoningDefaultSchema, reasoningToken, Type.Boolean()])),
      control: Type.Optional(Type.Union([reasoningToken, Type.Null()])),
    },
    { additionalProperties: true },
  ),
])

const ListedReasoningOptionSchema = Type.Object(
  {
    type: optional(Type.String({ maxLength: 40 })),
    values: optional(Type.Array(Type.Union([reasoningToken, Type.Null()]), { maxItems: 100 })),
    min: optional(Type.Number()),
    max: optional(Type.Number()),
    budget_tokens: Type.Optional(Type.Unknown()),
  },
  { additionalProperties: true },
)

const ListedAnthropicEffortSchema = Type.Object(
  {
    supported: optional(Type.Boolean()),
    minimal: optional(capabilitySupport),
    low: optional(capabilitySupport),
    medium: optional(capabilitySupport),
    high: optional(capabilitySupport),
    xhigh: optional(capabilitySupport),
    max: optional(capabilitySupport),
  },
  { additionalProperties: true },
)

const ListedAnthropicThinkingSchema = Type.Object(
  {
    supported: optional(Type.Boolean()),
    types: optional(
      Type.Object(
        {
          disabled: optional(capabilitySupport),
          enabled: optional(capabilitySupport),
          adaptive: optional(capabilitySupport),
        },
        { additionalProperties: true },
      ),
    ),
  },
  { additionalProperties: true },
)

const ListedCapabilitiesSchema = Type.Object(
  {
    reasoning: Type.Optional(ListedReasoningSchema),
    reasoning_effort: reasoningValues,
    default_reasoning_effort: Type.Optional(Type.Union([reasoningToken, Type.Null()])),
    supports: optional(
      Type.Object(
        {
          reasoning_effort: reasoningValues,
          adaptive_thinking: optional(Type.Boolean()),
        },
        { additionalProperties: true },
      ),
    ),
    effort: optional(ListedAnthropicEffortSchema),
    thinking: optional(ListedAnthropicThinkingSchema),
  },
  { additionalProperties: true },
)

const optionalCapacity = Type.Optional(Type.Unknown())
export const ListingRowSchema = Type.Object(
  {
    id: optional(text),
    name: optional(text),
    display_name: optional(text),
    displayName: optional(text),
    context_window: optionalCapacity,
    context_length: optionalCapacity,
    max_input_tokens: optionalCapacity,
    inputTokenLimit: optionalCapacity,
    max_context_length: optionalCapacity,
    max_context_window_tokens: optionalCapacity,
    max_output_tokens: optionalCapacity,
    max_tokens: optionalCapacity,
    outputTokenLimit: optionalCapacity,
    limit: Type.Optional(Type.Unknown()),
    input_modalities: Type.Optional(Type.Unknown()),
    modalities: Type.Optional(Type.Unknown()),
    modality: Type.Optional(Type.Unknown()),
    architecture: Type.Optional(Type.Unknown()),
    reasoning: Type.Optional(ListedReasoningSchema),
    capabilities: optional(ListedCapabilitiesSchema),
    reasoning_options: optional(Type.Array(ListedReasoningOptionSchema, { maxItems: 20 })),
    reasoning_efforts: reasoningValues,
    default_reasoning_effort: Type.Optional(Type.Union([reasoningToken, Type.Null()])),
    tags: Type.Optional(Type.Unknown()),
    thinking: optional(Type.Boolean()),
    api: Type.Optional(Type.Unknown()),
    supported_parameters: Type.Optional(Type.Unknown()),
    badge: optional(ModelBadgeSchema),
  },
  { additionalProperties: true },
)

const ListingRawRowsSchema = Type.Array(Type.Unknown(), { maxItems: modelListingModelsMax })

export const ListingSchema = Type.Refine(
  Type.Object(
    {
      data: Type.Optional(ListingRawRowsSchema),
      models: Type.Optional(ListingRawRowsSchema),
    },
    { additionalProperties: true },
  ),
  (value) => {
    const total = (value.data?.length ?? 0) + (value.models?.length ?? 0)
    return total > 0 && total <= modelListingModelsMax
  },
)

export type ListedRow = Static<typeof ListingRowSchema>
export type ListedReasoningOption = Static<typeof ListedReasoningOptionSchema>
export type ListedCapabilities = NonNullable<ListedRow['capabilities']>
export type ListedAnthropicEffort = NonNullable<NonNullable<ListedCapabilities['effort']>>
export type ListedAnthropicThinking = NonNullable<ListedCapabilities['thinking']>
type ListedReasoningValue = ListedRow['reasoning']

const recordValue = (value: unknown): Record<string, unknown> | undefined => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined)

const boundedToken = (value: unknown, maxLength = 80): string | undefined => {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed && trimmed.length <= maxLength ? trimmed : undefined
}

const tokenOrNull = (value: unknown, maxLength = 80): string | null | undefined => {
  if (value === null) return null
  return boundedToken(value, maxLength)
}

const tokenList = (value: unknown): string[] | undefined => {
  if (!Array.isArray(value)) return undefined
  const tokens: string[] = []
  for (const entry of value) {
    const token = boundedToken(entry)
    if (token === undefined) continue
    tokens.push(token)
    if (tokens.length >= 100) break
  }
  return tokens
}

const tokenListOrNull = (value: unknown): string[] | null | undefined => {
  if (value === null) return null
  return tokenList(value)
}

const normalizeReasoningValue = (value: unknown): ListedReasoningValue | undefined => {
  if (typeof value === 'boolean' || value === null) return value
  const info = recordValue(value)
  if (!info) return undefined
  const result: Record<string, unknown> = {}
  for (const key of ['supported', 'mandatory', 'default_enabled', 'toggle'] as const) {
    if (typeof info[key] === 'boolean') result[key] = info[key]
  }
  for (const key of ['supported_efforts', 'effort'] as const) {
    const list = tokenListOrNull(info[key])
    if (list !== undefined) result[key] = list
  }
  const defaultEffort = boundedToken(info.default_effort)
  if (defaultEffort !== undefined) result.default_effort = defaultEffort
  const control = boundedToken(info.control)
  if (control !== undefined) result.control = control
  if (typeof info.default === 'boolean' || typeof info.default === 'string') {
    const fallback = typeof info.default === 'string' ? boundedToken(info.default) : info.default
    if (fallback !== undefined) result.default = fallback
  } else {
    const nested = recordValue(info.default)
    if (nested) {
      const cleaned: Record<string, unknown> = {}
      const type = boundedToken(nested.type, 40)
      if (type !== undefined) cleaned.type = type
      if (Object.hasOwn(nested, 'value')) cleaned.value = nested.value
      if (Object.keys(cleaned).length > 0) result.default = cleaned
    }
  }
  return Object.keys(result).length > 0 ? (result as ListedReasoningValue) : undefined
}

const normalizeSupport = (value: unknown): Record<string, unknown> | undefined => {
  const entry = recordValue(value)
  if (!entry) return undefined
  const result: Record<string, unknown> = {}
  if (typeof entry.supported === 'boolean') result.supported = entry.supported
  return result
}

const normalizeAnthropicEffort = (value: unknown): Record<string, unknown> | undefined => {
  const effort = recordValue(value)
  if (!effort) return undefined
  const result: Record<string, unknown> = {}
  if (typeof effort.supported === 'boolean') result.supported = effort.supported
  for (const level of ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const) {
    const support = normalizeSupport(effort[level])
    if (support !== undefined) result[level] = support
  }
  return result
}

const normalizeAnthropicThinking = (value: unknown): Record<string, unknown> | undefined => {
  const thinking = recordValue(value)
  if (!thinking) return undefined
  const result: Record<string, unknown> = {}
  if (typeof thinking.supported === 'boolean') result.supported = thinking.supported
  const types = recordValue(thinking.types)
  if (types) {
    const normalized: Record<string, unknown> = {}
    for (const key of ['disabled', 'enabled', 'adaptive'] as const) {
      const support = normalizeSupport(types[key])
      if (support !== undefined) normalized[key] = support
    }
    result.types = normalized
  }
  return result
}

const normalizeCapabilities = (value: unknown): ListedCapabilities | undefined => {
  const capabilities = recordValue(value)
  if (!capabilities) return undefined
  const result: Record<string, unknown> = {}
  const reasoning = normalizeReasoningValue(capabilities.reasoning)
  if (reasoning !== undefined) result.reasoning = reasoning
  const reasoningEffort = tokenListOrNull(capabilities.reasoning_effort)
  if (reasoningEffort !== undefined) result.reasoning_effort = reasoningEffort
  const defaultReasoningEffort = tokenOrNull(capabilities.default_reasoning_effort)
  if (defaultReasoningEffort !== undefined) result.default_reasoning_effort = defaultReasoningEffort
  const supports = recordValue(capabilities.supports)
  if (supports) {
    const normalized: Record<string, unknown> = {}
    const supportEffort = tokenListOrNull(supports.reasoning_effort)
    if (supportEffort !== undefined) normalized.reasoning_effort = supportEffort
    if (typeof supports.adaptive_thinking === 'boolean') normalized.adaptive_thinking = supports.adaptive_thinking
    result.supports = normalized
  }
  const effort = normalizeAnthropicEffort(capabilities.effort)
  if (effort !== undefined) result.effort = effort
  const thinking = normalizeAnthropicThinking(capabilities.thinking)
  if (thinking !== undefined) result.thinking = thinking
  return result as ListedCapabilities
}

const normalizeOption = (value: unknown): ListedReasoningOption | undefined => {
  const option = recordValue(value)
  if (!option) return undefined
  const result: Record<string, unknown> = {}
  const type = boundedToken(option.type, 40)
  if (type !== undefined) result.type = type
  const values = tokenListOrNull(option.values)
  if (values !== undefined) result.values = values
  if (typeof option.min === 'number' && Number.isFinite(option.min)) result.min = option.min
  if (typeof option.max === 'number' && Number.isFinite(option.max)) result.max = option.max
  if (Object.hasOwn(option, 'budget_tokens')) result.budget_tokens = option.budget_tokens
  return result as ListedReasoningOption
}

const normalizeOptions = (value: unknown): ListedReasoningOption[] | undefined => {
  if (!Array.isArray(value)) return undefined
  const result: ListedReasoningOption[] = []
  for (const entry of value) {
    const option = normalizeOption(entry)
    if (!option) continue
    result.push(option)
    if (result.length >= 20) break
  }
  return result
}

const normalizeThinking = (value: unknown): boolean | undefined => {
  if (typeof value === 'boolean') return value
  if (typeof value !== 'string') return undefined
  const normalized = value.trim().toLowerCase()
  if (normalized === 'enabled' || normalized === 'true' || normalized === 'on') return true
  if (normalized === 'disabled' || normalized === 'false' || normalized === 'off' || normalized === 'none') return false
  return undefined
}

/** Read only recognized optional fields so extension values never discard a usable row. */
export const normalizeListedRow = (value: unknown): ListedRow | undefined => {
  const raw = recordValue(value)
  if (!raw) return undefined
  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  const name = typeof raw.name === 'string' ? raw.name.trim() : ''
  if (!id && !name) return undefined
  const result: Record<string, unknown> = {}
  if (typeof raw.id === 'string') result.id = raw.id
  if (typeof raw.name === 'string') result.name = raw.name
  for (const key of ['display_name', 'displayName'] as const) {
    if (typeof raw[key] === 'string') result[key] = raw[key]
  }
  for (const key of [
    'context_window',
    'context_length',
    'max_input_tokens',
    'inputTokenLimit',
    'max_context_length',
    'max_context_window_tokens',
    'max_output_tokens',
    'max_tokens',
    'outputTokenLimit',
    'limit',
    'input_modalities',
    'modalities',
    'modality',
    'architecture',
    'tags',
    'api',
    'supported_parameters',
  ] as const) {
    if (Object.hasOwn(raw, key)) result[key] = raw[key]
  }
  const reasoning = normalizeReasoningValue(raw.reasoning)
  if (reasoning !== undefined) result.reasoning = reasoning
  const capabilities = normalizeCapabilities(raw.capabilities)
  if (capabilities !== undefined) result.capabilities = capabilities
  const options = normalizeOptions(raw.reasoning_options)
  if (options !== undefined) result.reasoning_options = options
  const reasoningEfforts = tokenListOrNull(raw.reasoning_efforts)
  if (reasoningEfforts !== undefined) result.reasoning_efforts = reasoningEfforts
  const defaultReasoningEffort = tokenOrNull(raw.default_reasoning_effort)
  if (defaultReasoningEffort !== undefined) result.default_reasoning_effort = defaultReasoningEffort
  const thinking = normalizeThinking(raw.thinking)
  if (thinking !== undefined) result.thinking = thinking
  if (matchesSchema(ModelBadgeSchema, raw.badge)) result.badge = raw.badge
  return result as ListedRow
}

export { normalizeReasoningValue as normalizeListedReasoning }
