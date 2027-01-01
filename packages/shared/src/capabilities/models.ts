import { Type, type Static } from 'typebox'
import { Sha256Schema } from '../common/hash.js'
import { type IpcMethod, type IpcMethodsBridge } from '../common/ipc-contract.js'
import { ImagePolicySchema } from '../resources/images.js'
import { CompactionPolicySchema } from '../tasks/compaction.js'
import { RetryPolicySchema } from '../tasks/model-retry.js'
import { exact } from '../common/identity.js'

export const defaultModelCatalogMaxAgeMs = 600000
export const modelProviderModelsMax = 1000
export const modelListingModelsMax = 10000
export const modelCatalogModelsMax = 11000
const id = Type.String({ minLength: 1, maxLength: 160 })
const scope = { scopeId: id, generation: id }
export const PI_THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export const PiThinkingLevelSchema = Type.Enum(PI_THINKING_LEVELS)
const providerLevelValue = Type.Union([Type.String({ minLength: 1, maxLength: 80 }), Type.Null()])
export const ThinkingLevelMapSchema = Type.Object(
  {
    off: Type.Optional(providerLevelValue),
    minimal: Type.Optional(providerLevelValue),
    low: Type.Optional(providerLevelValue),
    medium: Type.Optional(providerLevelValue),
    high: Type.Optional(providerLevelValue),
    xhigh: Type.Optional(providerLevelValue),
    max: Type.Optional(providerLevelValue),
  },
  exact,
)
/** Cross-field invariants: every level must agree with Pi's thinkingLevelMap semantics. */
export const isConsistentModelReasoningCapability = (capability: {
  levels: readonly PiThinkingLevel[]
  map: Record<string, string | null | undefined>
  default?: PiThinkingLevel | undefined
}): boolean => {
  if (new Set(capability.levels).size !== capability.levels.length) return false
  if (capability.default !== undefined && !capability.levels.includes(capability.default)) return false
  return PI_THINKING_LEVELS.every((level) => {
    const included = capability.levels.includes(level)
    const mapped = capability.map[level]
    if (!included) return mapped === null
    if (mapped === null) return false
    if (level === 'xhigh' || level === 'max') return typeof mapped === 'string'
    return typeof mapped === 'string' || mapped === undefined
  })
}
export const ModelReasoningCapabilitySchema = Type.Refine(
  Type.Object(
    {
      levels: Type.Array(PiThinkingLevelSchema, { maxItems: 7, uniqueItems: true }),
      map: ThinkingLevelMapSchema,
      default: Type.Optional(PiThinkingLevelSchema),
    },
    exact,
  ),
  (value) => isConsistentModelReasoningCapability(value),
)
const consistentModelReasoning = (value: { reasoning: boolean; reasoningCapability?: Static<typeof ModelReasoningCapabilitySchema> | undefined }): boolean =>
  value.reasoningCapability === undefined || (value.reasoning && isConsistentModelReasoningCapability(value.reasoningCapability))
export const ModelSelectionSchema = Type.Object({ provider: id, model: id, reasoningEffort: Type.Optional(PiThinkingLevelSchema) }, exact)
export const ModelDefinitionSchema = Type.Refine(
  Type.Object(
    {
      id,
      name: Type.String({ minLength: 1, maxLength: 160 }),
      contextWindow: Type.Integer({ minimum: 1 }),
      compaction: Type.Optional(CompactionPolicySchema),
      maxTokens: Type.Integer({ minimum: 1 }),
      input: Type.Array(Type.Union([Type.Literal('text'), Type.Literal('image')]), { minItems: 1, maxItems: 2, uniqueItems: true }),
      imagePolicy: Type.Optional(ImagePolicySchema),
      reasoning: Type.Boolean(),
      reasoningCapability: Type.Optional(ModelReasoningCapabilitySchema),
    },
    exact,
  ),
  consistentModelReasoning,
)
export const ModelProviderSchema = Type.Object(
  {
    id: Type.String({ pattern: '^[a-z][a-z0-9-]{0,63}$' }),
    name: Type.String({ minLength: 1, maxLength: 100 }),
    baseURL: Type.String({ minLength: 1, maxLength: 2048 }),
    api: Type.Union([Type.Literal('openai-completions'), Type.Literal('openai-responses'), Type.Literal('anthropic-messages')]),
    models: Type.Array(ModelDefinitionSchema, { maxItems: modelProviderModelsMax }),
  },
  exact,
)
export const ModelSummaryRouteSchema = Type.Object(
  {
    provider: id,
    model: id,
    baseURL: Type.Optional(ModelProviderSchema.properties.baseURL),
    api: Type.Optional(ModelProviderSchema.properties.api),
  },
  exact,
)
export const ModelRouteStateSchema = Type.Object(
  {
    provider: id,
    model: id,
    baseURL: ModelProviderSchema.properties.baseURL,
    api: ModelProviderSchema.properties.api,
    summary: ModelSummaryRouteSchema,
  },
  exact,
)
/** Routes keep the legacy retryPolicy field readable for historical journal facts; new routes never emit it. */
export const ModelRouteSchema = Type.Refine(
  Type.Object(
    { ...ModelDefinitionSchema.properties, provider: id, baseURL: ModelProviderSchema.properties.baseURL, api: ModelProviderSchema.properties.api, retryPolicy: Type.Optional(RetryPolicySchema) },
    exact,
  ),
  consistentModelReasoning,
)
export const ModelRouteSnapshotSchema = Type.Refine(Type.Object({ ...Type.Omit(ModelRouteSchema, ['baseURL']).properties, routeHash: Sha256Schema }, exact), consistentModelReasoning)
/** Existing full-route facts remain readable; new journal writes use snapshots. */
export const RecordedModelRouteSchema = Type.Union([ModelRouteSnapshotSchema, ModelRouteSchema])
export const ModelBadgeSchema = Type.Object({ text: Type.String({ minLength: 1, maxLength: 80 }), tone: Type.Optional(Type.Enum(['neutral', 'info', 'success', 'warning', 'danger'])) }, exact)
export const CatalogModelSchema = Type.Refine(Type.Object({ ...ModelDefinitionSchema.properties, badge: Type.Optional(ModelBadgeSchema) }, exact), consistentModelReasoning)
export const ModelCatalogSchema = Type.Object(
  {
    revision: Type.Integer({ minimum: 0 }),
    status: Type.Enum(['disabled', 'idle', 'loading', 'ready', 'error']),
    updatedAt: Type.Union([Type.Integer({ minimum: 0 }), Type.Null()]),
    error: Type.Union([Type.String({ maxLength: 500 }), Type.Null()]),
    models: Type.Array(CatalogModelSchema, { maxItems: modelCatalogModelsMax }),
  },
  exact,
)
export const ModelProviderViewSchema = Type.Object({ ...ModelProviderSchema.properties, hasKey: Type.Boolean(), catalog: ModelCatalogSchema }, exact)
export const ModelCatalogChangeSchema = Type.Object({ ...scope, providerId: id, revision: Type.Integer({ minimum: 0 }), provider: Type.Union([ModelProviderViewSchema, Type.Null()]) }, exact)
export const ModelSettingsSchema = Type.Object(
  {
    providers: Type.Array(ModelProviderViewSchema),
    selection: Type.Union([ModelSelectionSchema, Type.Null()]),
  },
  exact,
)
export type ModelSelection = Static<typeof ModelSelectionSchema>
export type ModelSummaryRoute = Static<typeof ModelSummaryRouteSchema>
export type ModelRouteState = Static<typeof ModelRouteStateSchema>
export type ModelProvider = Static<typeof ModelProviderSchema>
export type ModelRoute = Static<typeof ModelRouteSchema>
export type ModelRouteSnapshot = Static<typeof ModelRouteSnapshotSchema>
export type RecordedModelRoute = Static<typeof RecordedModelRouteSchema>
export type ModelSettings = Static<typeof ModelSettingsSchema>
export type CatalogModel = Static<typeof CatalogModelSchema>
export type ModelCatalog = Static<typeof ModelCatalogSchema>
export type ModelProviderView = Static<typeof ModelProviderViewSchema>
export type ModelCatalogChange = Static<typeof ModelCatalogChangeSchema>
export type PiThinkingLevel = Static<typeof PiThinkingLevelSchema>
export type ThinkingLevelMap = Static<typeof ThinkingLevelMapSchema>
export type ModelReasoningCapability = Static<typeof ModelReasoningCapabilitySchema>

/** Available levels for a model; unknown/manual reasoning capabilities intentionally expose only the default state. */
export const modelReasoningLevels = (model: { reasoning: boolean; reasoningCapability?: ModelReasoningCapability | undefined }): PiThinkingLevel[] =>
  model.reasoning ? (model.reasoningCapability?.levels ?? []) : []

/** Match Pi's thinkingLevelMap semantics when projecting a static catalog entry into UI levels. */
export const reasoningLevelsFromPi = (reasoning: boolean, map?: ThinkingLevelMap | undefined): PiThinkingLevel[] =>
  reasoning
    ? PI_THINKING_LEVELS.filter((level) => {
        const mapped = map?.[level]
        if (mapped === null) return false
        return level === 'xhigh' || level === 'max' ? mapped !== undefined : true
      })
    : []

/** Validate a stored level; models without a resolved capability keep legacy permissive behavior. */
export const supportsReasoningLevel = (model: { reasoning: boolean; reasoningCapability?: ModelReasoningCapability | undefined }, level: PiThinkingLevel): boolean =>
  model.reasoning && (model.reasoningCapability ? model.reasoningCapability.levels.includes(level) : true)

export type ModelInput<M extends keyof typeof modelMethods> = Static<(typeof modelMethods)[M]['input']>
export type ModelOutput<M extends keyof typeof modelMethods> = Static<(typeof modelMethods)[M]['output']>

export const modelCatalogChangedChannel = 'models:catalogChanged'
export const modelMethods = {
  saveModelProvider: {
    channel: 'models:saveModelProvider',
    input: Type.Object({ ...scope, provider: ModelProviderSchema, key: Type.Optional(Type.String({ maxLength: 4096 })) }, exact),
    output: ModelSettingsSchema,
  },
  removeModelProvider: { channel: 'models:removeModelProvider', input: Type.Object({ ...scope, providerId: id }, exact), output: ModelSettingsSchema },
  setDefaultModel: { channel: 'models:setDefaultModel', input: Type.Object({ ...scope, selection: ModelSelectionSchema }, exact), output: ModelSettingsSchema },
  selectTaskModel: {
    channel: 'models:selectTaskModel',
    input: Type.Object({ ...scope, taskId: id, expectedModel: Type.Optional(ModelSelectionSchema), selection: ModelSelectionSchema, preserveProfileDefault: Type.Optional(Type.Boolean()) }, exact),
    output: ModelSettingsSchema,
  },
  discoverModels: {
    channel: 'models:discoverModels',
    input: Type.Object({ ...scope, provider: Type.Omit(ModelProviderSchema, ['models']), key: Type.Optional(Type.String({ maxLength: 4096 })) }, exact),
    output: Type.Array(Type.String()),
  },
  getModelCatalog: { channel: 'models:getModelCatalog', input: Type.Object({ ...scope, providerId: id, refresh: Type.Optional(Type.Boolean()) }, exact), output: ModelCatalogChangeSchema },
} as const satisfies Record<string, IpcMethod>

export type ModelBridge = IpcMethodsBridge<typeof modelMethods> & {
  onModelCatalogChange: (listener: (change: ModelCatalogChange) => void) => () => void
}
