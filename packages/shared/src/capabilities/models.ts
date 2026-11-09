import type { IpcBridge } from '../common/ipc-contract.js'
import { Type, type Static } from 'typebox'
import { CompactionPolicySchema } from '../tasks/compaction.js'
import { RetryPolicySchema } from '../tasks/model-retry.js'
import { ImagePolicySchema } from '../resources/images.js'

const exact = { additionalProperties: false }
const id = Type.String({ minLength: 1, maxLength: 160 })
const scope = { scopeId: id, generation: id }
export const ModelSelectionSchema = Type.Object({ provider: id, model: id, reasoningEffort: Type.Optional(Type.Enum(['minimal', 'low', 'medium', 'high', 'xhigh', 'max'])) }, exact)
export const ModelDefinitionSchema = Type.Object(
  {
    id,
    name: Type.String({ minLength: 1, maxLength: 160 }),
    contextWindow: Type.Integer({ minimum: 1 }),
    compaction: Type.Optional(CompactionPolicySchema),
    maxTokens: Type.Integer({ minimum: 1 }),
    input: Type.Array(Type.Union([Type.Literal('text'), Type.Literal('image')]), { minItems: 1, maxItems: 2, uniqueItems: true }),
    imagePolicy: Type.Optional(ImagePolicySchema),
    reasoning: Type.Boolean(),
  },
  exact,
)
export const ModelProviderSchema = Type.Object(
  {
    id: Type.String({ pattern: '^[a-z][a-z0-9-]{0,63}$' }),
    name: Type.String({ minLength: 1, maxLength: 100 }),
    baseURL: Type.String({ minLength: 1, maxLength: 2048 }),
    api: Type.Union([Type.Literal('openai-completions'), Type.Literal('openai-responses'), Type.Literal('anthropic-messages')]),
    models: Type.Array(ModelDefinitionSchema, { maxItems: 1000 }),
    listing: Type.Optional(Type.Boolean()),
    retryPolicy: Type.Optional(RetryPolicySchema),
    modelsMaxAgeMs: Type.Optional(Type.Integer({ minimum: 0, maximum: 2_147_483_647 })),
  },
  exact,
)
export const ModelRouteSchema = Type.Object(
  { ...ModelDefinitionSchema.properties, provider: id, baseURL: ModelProviderSchema.properties.baseURL, api: ModelProviderSchema.properties.api, retryPolicy: Type.Optional(RetryPolicySchema) },
  exact,
)
export const ModelRouteSnapshotSchema = Type.Object({ ...Type.Omit(ModelRouteSchema, ['baseURL']).properties, routeHash: Type.String({ pattern: '^[a-f0-9]{64}$' }) }, exact)
/** Existing full-route facts remain readable; new journal writes use snapshots. */
export const RecordedModelRouteSchema = Type.Union([ModelRouteSnapshotSchema, ModelRouteSchema])
export const ModelBadgeSchema = Type.Object({ text: Type.String({ minLength: 1, maxLength: 80 }), tone: Type.Optional(Type.Enum(['neutral', 'info', 'success', 'warning', 'danger'])) }, exact)
export const CatalogModelSchema = Type.Object({ ...ModelDefinitionSchema.properties, badge: Type.Optional(ModelBadgeSchema) }, exact)
export const ModelCatalogSchema = Type.Object(
  {
    revision: Type.Integer({ minimum: 0 }),
    status: Type.Enum(['disabled', 'idle', 'loading', 'ready', 'error']),
    updatedAt: Type.Union([Type.Integer({ minimum: 0 }), Type.Null()]),
    error: Type.Union([Type.String({ maxLength: 500 }), Type.Null()]),
    models: Type.Array(CatalogModelSchema, { maxItems: 11000 }),
  },
  exact,
)
export const ModelProviderViewSchema = Type.Object(
  { ...ModelProviderSchema.properties, hasKey: Type.Boolean(), persistence: Type.Enum(['protected', 'memory', 'unavailable']), catalog: ModelCatalogSchema },
  exact,
)
export const ModelCatalogChangeSchema = Type.Object({ ...scope, providerId: id, revision: Type.Integer({ minimum: 0 }), provider: Type.Union([ModelProviderViewSchema, Type.Null()]) }, exact)
export const ModelSettingsSchema = Type.Object(
  {
    providers: Type.Array(ModelProviderViewSchema),
    selection: Type.Union([ModelSelectionSchema, Type.Null()]),
  },
  exact,
)
export type ModelSelection = Static<typeof ModelSelectionSchema>
export type ModelProvider = Static<typeof ModelProviderSchema>
export type ModelRoute = Static<typeof ModelRouteSchema>
export type ModelRouteSnapshot = Static<typeof ModelRouteSnapshotSchema>
export type RecordedModelRoute = Static<typeof RecordedModelRouteSchema>
export type ModelSettings = Static<typeof ModelSettingsSchema>
export type CatalogModel = Static<typeof CatalogModelSchema>
export type ModelCatalog = Static<typeof ModelCatalogSchema>
export type ModelProviderView = Static<typeof ModelProviderViewSchema>
export type ModelCatalogChange = Static<typeof ModelCatalogChangeSchema>
export const modelInputs = {
  saveModelProvider: Type.Object(
    { ...scope, provider: ModelProviderSchema, key: Type.Optional(Type.String({ maxLength: 4096 })), persistence: Type.Union([Type.Literal('protected'), Type.Literal('memory')]) },
    exact,
  ),
  removeModelProvider: Type.Object({ ...scope, providerId: id }, exact),
  setDefaultModel: Type.Object({ ...scope, selection: ModelSelectionSchema }, exact),
  selectTaskModel: Type.Object({ ...scope, taskId: id, expectedModel: Type.Optional(ModelSelectionSchema), selection: ModelSelectionSchema }, exact),
  discoverModels: Type.Object({ ...scope, provider: Type.Omit(ModelProviderSchema, ['models']), key: Type.Optional(Type.String({ maxLength: 4096 })) }, exact),
  getModelCatalog: Type.Object({ ...scope, providerId: id, refresh: Type.Optional(Type.Boolean()) }, exact),
} as const
export type ModelInput<M extends keyof typeof modelInputs> = Static<(typeof modelInputs)[M]>
export const modelChannels = Object.fromEntries(Object.keys(modelInputs).map((name) => [name, `models:${name}`])) as { [M in keyof typeof modelInputs]: string }
export const modelCatalogChangedChannel = 'models:catalogChanged'
export const modelOutputs = {
  saveModelProvider: ModelSettingsSchema,
  removeModelProvider: ModelSettingsSchema,
  setDefaultModel: ModelSettingsSchema,
  selectTaskModel: ModelSettingsSchema,
  discoverModels: Type.Array(Type.String()),
  getModelCatalog: ModelCatalogChangeSchema,
} as const
export type ModelBridge = IpcBridge<typeof modelInputs, typeof modelOutputs> & {
  onModelCatalogChange: (listener: (change: ModelCatalogChange) => void) => () => void
}
