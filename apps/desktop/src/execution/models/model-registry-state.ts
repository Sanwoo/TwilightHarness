/**
 * Module: execution/models/model-registry-state
 * Responsibility: provider metadata, credential lookup, catalog cache, route resolution and views.
 * Boundary: provider metadata and credentials stay on this profile's Host; renderer gets redacted views.
 */
import {
  defaultModelCatalogMaxAgeMs,
  ModelProviderSchema,
  ModelSelectionSchema,
  type CatalogModel,
  type ModelCatalogChange,
  type ModelProviderView,
  type ModelRoute,
  type ModelSelection,
  type ModelSettings,
} from '@workspace/shared/capabilities'
import { Type, type Static } from 'typebox'
import type { DurableStore } from '../../storage/durable-store.ts'
import { LocalOperationError, ModelUnavailableError } from '../../storage/local-error.ts'
import { createModelListingCache, type ModelListingCache } from './model-listing-cache.ts'
import { modelEndpoint } from './model-listing.ts'
import type { ModelSelectionPlan } from './model-registry.ts'

/** Persisted profile model settings schema including encrypted credential references. */
export const StateSchema = Type.Object(
  {
    revision: Type.Integer(),
    selection: Type.Union([ModelSelectionSchema, Type.Null()]),
    providers: Type.Array(Type.Object({ ...ModelProviderSchema.properties, encrypted: Type.Union([Type.String(), Type.Null()]) }, { additionalProperties: false })),
  },
  { additionalProperties: false },
)

/** Validated persisted profile model settings snapshot. */
export type ModelRegistrySnapshot = Static<typeof StateSchema>

const normalizeStoredProvider = (value: unknown): unknown => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  const provider = { ...(value as Record<string, unknown>) }
  delete provider.listing
  delete provider.retryPolicy
  delete provider.modelsMaxAgeMs
  return provider
}

/** Remove retired provider options from older profiles before exact validation; catalog behavior is automatic. */
export const normalizeModelRegistryState = (value: unknown): unknown => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  const state = value as Record<string, unknown>
  if (!Array.isArray(state.providers)) return value
  return { ...state, providers: state.providers.map(normalizeStoredProvider) }
}

/** Credential operations required by registry flows. */
export interface RegistryCredentials {
  protectedStorage: boolean
  encode: (value: string, persistence: 'protected' | 'memory') => Promise<string | null>
  remember: (id: string, value: string, persistence: 'protected' | 'memory') => void
  read: (id: string, encrypted: string | null) => Promise<string>
  hasMemory: (id: string) => boolean
  remove: (id: string) => void
  close: () => void
}

/** Mutable state owned by one profile model registry instance. */
export interface ModelRegistryContext {
  credentials: RegistryCredentials
  protectedStorage: boolean
  store: DurableStore<ModelRegistrySnapshot>
  closed: boolean
  revision: number
  revisions: Map<string, number>
  caches: Map<string, ModelListingCache>
  discoveries: Map<Promise<CatalogModel[]>, { id: string; controller: AbortController }>
  changed: (change: Omit<ModelCatalogChange, 'scopeId' | 'generation'>) => void
}

/** Read one persisted provider record from the confirmed store snapshot. */
export const savedProvider = (context: ModelRegistryContext, id: string): ModelRegistrySnapshot['providers'][number] | undefined =>
  context.store.select((state) => state.providers.find((row) => row.id === id))

/** Read a provider credential with closed/revision checks around the async secret backend. */
export const readRegistryKey = async (context: ModelRegistryContext, id: string): Promise<string> => {
  if (context.closed) throw new LocalOperationError('模型目录已关闭。')
  const revision = context.store.revision()
  const provider = savedProvider(context, id)
  let value: string
  try {
    value = await context.credentials.read(id, provider?.encrypted ?? null)
  } catch {
    throw new LocalOperationError('模型凭据读取失败，请重新保存 Key 后重试。')
  }
  if (context.closed || context.store.revision() !== revision) throw new LocalOperationError('模型配置已更新或关闭，请重试。')
  return value
}

const listingCache = (context: ModelRegistryContext, id: string): ModelListingCache => {
  const existing = context.caches.get(id)
  if (existing) return existing
  const created = createModelListingCache({
    settings: async () => {
      const provider = savedProvider(context, id)
      return !context.closed && provider ? { api: provider.api, baseURL: provider.baseURL, key: await readRegistryKey(context, id), maxAgeMs: defaultModelCatalogMaxAgeMs } : undefined
    },
    changed: () => publishRegistryChange(context, id),
  })
  context.caches.set(id, created)
  return created
}

const providerView = (context: ModelRegistryContext, saved: ModelRegistrySnapshot['providers'][number] | undefined): ModelProviderView | null => {
  if (!saved) return null
  const { encrypted, ...provider } = saved
  const id = provider.id
  const listing = listingCache(context, id).current()
  const listed = new Map(listing.models?.map((model) => [model.id, model]))
  const manualIds = new Set(provider.models.map((model) => model.id))
  return {
    ...provider,
    hasKey: context.credentials.hasMemory(id) || (!!encrypted && context.protectedStorage),
    persistence: context.credentials.hasMemory(id) ? 'memory' : context.protectedStorage ? 'protected' : 'unavailable',
    catalog: {
      ...listing,
      revision: context.revisions.get(id) ?? 0,
      models: [...provider.models.map((model) => ({ ...listed.get(model.id), ...model })), ...[...listed.values()].filter((model) => !manualIds.has(model.id))],
    },
  }
}

const registryChange = (context: ModelRegistryContext, id: string): Omit<ModelCatalogChange, 'scopeId' | 'generation'> => ({
  providerId: id,
  revision: context.revisions.get(id) ?? 0,
  provider: providerView(context, savedProvider(context, id)),
})

/** Publish a bounded provider catalog change unless the registry has closed. */
export const publishRegistryChange = (context: ModelRegistryContext, id: string): void => {
  if (context.closed) return
  context.revisions.set(id, ++context.revision)
  context.changed(registryChange(context, id))
}

/** Refresh or read one provider's catalog and return its redacted change payload. */
export const registryCatalog = async (context: ModelRegistryContext, id: string, refresh = false): Promise<Omit<ModelCatalogChange, 'scopeId' | 'generation'>> => {
  if (context.closed) throw new LocalOperationError('模型目录已关闭。')
  const provider = providerView(context, savedProvider(context, id))
  if (!provider) throw new ModelUnavailableError('模型接口已删除，请重新选择模型。')
  await listingCache(context, id).read(refresh)
  if (context.closed) throw new LocalOperationError('模型目录已关闭。')
  return registryChange(context, id)
}

/** Project the current redacted model settings view. */
export const registryView = (context: ModelRegistryContext): ModelSettings => {
  const saved = context.store.read()
  return { selection: saved.selection, providers: saved.providers.map((provider) => providerView(context, provider)!) }
}

/** Compute a route plan from saved configuration without reading credentials or fetching a catalog. */
export const planRegistrySelection = (context: ModelRegistryContext, selection?: ModelSelection): ModelSelectionPlan => {
  if (context.closed) throw new LocalOperationError('模型目录已关闭。')
  const saved = context.store.read()
  const resolved = selection ?? saved.selection ?? undefined
  if (!resolved) throw new ModelUnavailableError('请选择可用的模型。')
  const record = saved.providers.find((row) => row.id === resolved.provider)
  if (!record) throw new ModelUnavailableError(`模型 ${resolved.provider} / ${resolved.model} 已不可用，请刷新目录或重新选择模型。`)
  modelEndpoint(record.baseURL)
  const provider = providerView(context, record)
  if (!provider) throw new ModelUnavailableError('模型接口已删除，请重新选择模型。')
  const known = provider.catalog.models.find((row) => row.id === resolved.model)
  if (!known && provider.catalog.status === 'ready') throw new ModelUnavailableError(`模型 ${resolved.provider} / ${resolved.model} 已不可用，请刷新目录或重新选择模型。`)
  if (known && resolved.reasoningEffort && !known.reasoning) throw new LocalOperationError('所选模型未声明推理能力。')
  return { selection: resolved, route: { provider: record.id, id: resolved.model, baseURL: record.baseURL, api: record.api } }
}

/** Resolve a concrete route and endpoint validation for one saved selection. */
export const resolveModelRegistry = (context: ModelRegistryContext, selection?: ModelSelection): { model: ModelRoute } => {
  if (context.closed) throw new LocalOperationError('模型目录已关闭。')
  const saved = context.store.read()
  selection ??= saved.selection ?? undefined
  const record = saved.providers.find((row) => row.id === selection?.provider)
  const provider = providerView(context, record)
  const model = provider?.catalog.models.find((row) => row.id === selection?.model)
  if (!provider || !model) throw new ModelUnavailableError(selection ? `模型 ${selection.provider} / ${selection.model} 已不可用，请刷新目录或重新选择模型。` : '请选择可用的模型。')
  if (selection?.reasoningEffort && !model.reasoning) throw new LocalOperationError('所选模型未声明推理能力。')
  modelEndpoint(provider.baseURL)
  return {
    model: {
      id: model.id,
      name: model.name,
      contextWindow: model.contextWindow,
      ...(model.compaction ? { compaction: model.compaction } : {}),
      maxTokens: model.maxTokens,
      input: model.input,
      ...(model.imagePolicy ? { imagePolicy: model.imagePolicy } : {}),
      reasoning: model.reasoning,
      provider: provider.id,
      api: provider.api,
      baseURL: provider.baseURL,
    },
  }
}

/** Prepare one selection by refreshing its catalog when explicitly selected. */
export const prepareModelRegistry = async (context: ModelRegistryContext, selection = context.store.select((state) => state.selection) ?? undefined): Promise<{ model: ModelRoute }> => {
  if (selection) await registryCatalog(context, selection.provider)
  return resolveModelRegistry(context, selection)
}
