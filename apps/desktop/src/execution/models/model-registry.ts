import {
  ModelProviderSchema,
  ModelSelectionSchema,
  type CatalogModel,
  type ModelCatalogChange,
  type ModelInput,
  type ModelProviderView,
  type ModelRoute,
  type ModelSelection,
  type ModelSettings,
} from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'
import { Type, type Static } from 'typebox'
import { createCredentials, type SecretCrypto } from '../../storage/credential-storage.ts'
import { openDurableStore } from '../../storage/durable-store.ts'
import { LocalOperationError, ModelUnavailableError } from '../../storage/local-error.ts'
import { createModelListingCache, type ModelListingCache } from './model-listing-cache.ts'
import { loadModelListing, modelEndpoint } from './model-listing.ts'

const StateSchema = Type.Object(
  {
    revision: Type.Integer(),
    selection: Type.Union([ModelSelectionSchema, Type.Null()]),
    providers: Type.Array(Type.Object({ ...ModelProviderSchema.properties, encrypted: Type.Union([Type.String(), Type.Null()]) }, { additionalProperties: false })),
  },
  { additionalProperties: false },
)
export interface ModelSelectionPlan {
  selection: ModelSelection
  route: Pick<ModelRoute, 'provider' | 'id' | 'baseURL' | 'api'>
}
export interface ModelRegistry {
  view: () => ModelSettings
  save: (input: ModelInput<'saveModelProvider'>) => Promise<ModelSettings>
  remove: (id: string) => Promise<ModelSettings>
  select: (selection: ModelSelection, guard?: () => void) => Promise<ModelSettings>
  /** Commit a previously prepared selection only when its current route still matches the confirmed route. */
  selectPrepared: (selection: ModelSelection, expected: Pick<ModelRoute, 'provider' | 'id' | 'baseURL' | 'api'>, guard?: () => void) => Promise<ModelSettings>
  resolve: (selection?: ModelSelection) => { model: ModelRoute }
  /** Compute a route from saved configuration without loading credentials or fetching a catalog. */
  planSelection: (selection?: ModelSelection) => ModelSelectionPlan
  readKey: (selection?: ModelSelection) => Promise<string>
  prepare: (selection?: ModelSelection) => Promise<{ model: ModelRoute }>
  catalog: (id: string, refresh?: boolean) => Promise<Omit<ModelCatalogChange, 'scopeId' | 'generation'>>
  discover: (input: ModelInput<'discoverModels'>) => Promise<string[]>
  close: () => Promise<void>
  drain: () => Promise<void>
  recover: () => Promise<void>
}
/** Provider metadata and credentials stay on this profile's Host; the renderer only gets redacted views. */
export const openModelRegistry = async (
  directory: string,
  crypto: SecretCrypto,
  platform: string,
  freeze: () => void,
  changed: (change: Omit<ModelCatalogChange, 'scopeId' | 'generation'>) => void = (): void => {},
): Promise<ModelRegistry> => {
  const credentials = await createCredentials(crypto, platform)
  const protectedStorage = credentials.protectedStorage
  const store = await openDurableStore({
    directory,
    name: 'models',
    limit: 2 * 1024 * 1024,
    initial: { revision: 0, selection: null, providers: [] },
    validate: (value) => parseDto(StateSchema, value),
    onWriteFailure: freeze,
  })
  const savedProvider = (id: string): ReturnType<typeof store.read>['providers'][number] | undefined => store.select((state) => state.providers.find((row) => row.id === id))
  const key = async (id: string): Promise<string> => {
    if (closed) throw new LocalOperationError('模型目录已关闭。')
    const revision = store.revision()
    const provider = savedProvider(id)
    let value: string
    try {
      value = await credentials.read(id, provider?.encrypted ?? null)
    } catch {
      throw new LocalOperationError('模型凭据读取失败，请重新保存 Key 后重试。')
    }
    if (closed || store.revision() !== revision) throw new LocalOperationError('模型配置已更新或关闭，请重试。')
    return value
  }
  let closed = false
  let revision = 0
  const revisions = new Map<string, number>()
  const caches = new Map<string, ModelListingCache>()
  const discoveries = new Map<Promise<CatalogModel[]>, { id: string; controller: AbortController }>()
  const cache = (id: string): ModelListingCache => {
    const existing = caches.get(id)
    if (existing) return existing
    const created = createModelListingCache({
      settings: async () => {
        const provider = savedProvider(id)
        return !closed && provider && provider.listing !== false ? { api: provider.api, baseURL: provider.baseURL, key: await key(id), maxAgeMs: provider.modelsMaxAgeMs ?? 600000 } : undefined
      },
      changed: () => publish(id),
    })
    caches.set(id, created)
    return created
  }
  const providerView = (saved: Static<typeof StateSchema>['providers'][number] | undefined): ModelProviderView | null => {
    if (!saved) return null
    const { encrypted, ...provider } = saved
    const id = provider.id
    const listing = provider.listing === false ? { status: 'disabled' as const, updatedAt: null, error: null } : cache(id).current()
    const listed = new Map(('models' in listing ? listing.models : undefined)?.map((model) => [model.id, model]))
    const manualIds = new Set(provider.models.map((model) => model.id))
    return {
      ...provider,
      hasKey: credentials.hasMemory(id) || (!!encrypted && protectedStorage),
      persistence: credentials.hasMemory(id) ? 'memory' : protectedStorage ? 'protected' : 'unavailable',
      catalog: {
        ...listing,
        revision: revisions.get(id) ?? 0,
        models: [...provider.models.map((model) => ({ ...listed.get(model.id), ...model })), ...[...listed.values()].filter((model) => !manualIds.has(model.id))],
      },
    }
  }
  const change = (id: string): Omit<ModelCatalogChange, 'scopeId' | 'generation'> => ({
    providerId: id,
    revision: revisions.get(id) ?? 0,
    provider: providerView(savedProvider(id)),
  })
  const publish = (id: string): void => {
    if (closed) return
    revisions.set(id, ++revision)
    changed(change(id))
  }
  const catalog: ModelRegistry['catalog'] = async (id, refresh = false) => {
    if (closed) throw new LocalOperationError('模型目录已关闭。')
    const provider = providerView(savedProvider(id))
    if (!provider) throw new ModelUnavailableError('模型接口已删除，请重新选择模型。')
    if (provider.listing !== false) await cache(id).read(refresh)
    if (closed) throw new LocalOperationError('模型目录已关闭。')
    return change(id)
  }
  const view = (): ModelSettings => {
    const saved = store.read()
    return { selection: saved.selection, providers: saved.providers.map((provider) => providerView(provider)!) }
  }
  const planSelection: ModelRegistry['planSelection'] = (selection) => {
    if (closed) throw new LocalOperationError('模型目录已关闭。')
    const saved = store.read()
    const resolved = selection ?? saved.selection ?? undefined
    if (!resolved) throw new ModelUnavailableError('请选择可用的模型。')
    const record = saved.providers.find((row) => row.id === resolved.provider)
    if (!record) throw new ModelUnavailableError(`模型 ${resolved.provider} / ${resolved.model} 已不可用，请刷新目录或重新选择模型。`)
    modelEndpoint(record.baseURL)
    const provider = providerView(record)
    if (!provider) throw new ModelUnavailableError('模型接口已删除，请重新选择模型。')
    const known = provider.catalog.models.find((row) => row.id === resolved.model)
    if (!known && (record.listing === false || provider.catalog.status === 'ready'))
      throw new ModelUnavailableError(`模型 ${resolved.provider} / ${resolved.model} 已不可用，请刷新目录或重新选择模型。`)
    if (known && resolved.reasoningEffort && !known.reasoning) throw new LocalOperationError('所选模型未声明推理能力。')
    return { selection: resolved, route: { provider: record.id, id: resolved.model, baseURL: record.baseURL, api: record.api } }
  }
  const resolve = (selection?: ModelSelection): { model: ModelRoute } => {
    if (closed) throw new LocalOperationError('模型目录已关闭。')
    const saved = store.read()
    selection ??= saved.selection ?? undefined
    const record = saved.providers.find((row) => row.id === selection?.provider)
    const provider = providerView(record)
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
        retryPolicy: provider.retryPolicy ?? { mode: 'normal' },
      },
    }
  }
  const prepare: ModelRegistry['prepare'] = async (selection = store.select((state) => state.selection) ?? undefined) => {
    if (selection) await catalog(selection.provider)
    return resolve(selection)
  }
  return {
    view,
    resolve,
    planSelection,
    readKey: async (selection) => key(resolve(selection).model.provider),
    prepare,
    catalog,
    save: async (input) => {
      if (closed) throw new LocalOperationError('模型目录已关闭。')
      const provider = input.provider
      if (provider.listing === false && !provider.models.length) throw new LocalOperationError('请至少配置一个手工模型。')
      modelEndpoint(provider.baseURL)
      if (new Set(provider.models.map((model) => model.id)).size !== provider.models.length) throw new LocalOperationError('模型 ID 不能重复。')
      if (input.key && input.persistence === 'protected' && !protectedStorage) throw new LocalOperationError('系统安全存储不可用，请选择仅本次会话。')
      const expectedRevision = store.revision()
      const previous = store.select((state) => state.providers.find((row) => row.id === provider.id))
      const encrypted = input.key ? await credentials.encode(input.key, input.persistence) : (previous?.encrypted ?? null)
      await store.commit(
        expectedRevision,
        (): void => {
          if (closed) throw new LocalOperationError('模型目录已关闭。')
        },
        (saved) => ({ ...saved, revision: saved.revision + 1, providers: [...saved.providers.filter((row) => row.id !== provider.id), { ...provider, encrypted }] }),
      )
      if (input.key) credentials.remember(provider.id, input.key, input.persistence)
      if (previous?.api !== provider.api || previous?.baseURL !== provider.baseURL || previous?.listing !== provider.listing || previous?.modelsMaxAgeMs !== provider.modelsMaxAgeMs || input.key) {
        for (const discovery of discoveries.values()) if (discovery.id === provider.id) discovery.controller.abort()
        caches.get(provider.id)?.invalidate()
      }
      publish(provider.id)
      return view()
    },
    remove: async (id) => {
      await store.commit(
        store.revision(),
        (): void => {
          if (closed) throw new LocalOperationError('模型目录已关闭。')
        },
        (saved) => ({ ...saved, revision: saved.revision + 1, providers: saved.providers.filter((row) => row.id !== id) }),
      )
      const owned = caches.get(id)
      caches.delete(id)
      const probes = [...discoveries].filter(([, value]) => value.id === id)
      probes.forEach(([, value]) => value.controller.abort())
      publish(id)
      await Promise.allSettled([...(owned ? [owned.dispose()] : []), ...probes.map(([task]) => task)])
      credentials.remove(id)
      return view()
    },
    select: async (selection, guard) => {
      if (closed) throw new LocalOperationError('模型目录已关闭。')
      await prepare(selection)
      await store.commit(
        store.revision(),
        (): void => {
          if (closed) throw new LocalOperationError('模型目录已关闭。')
          guard?.()
        },
        (saved) => ({ ...saved, revision: saved.revision + 1, selection }),
      )
      return view()
    },
    selectPrepared: async (selection, expected, guard) => {
      if (closed) throw new LocalOperationError('模型目录已关闭。')
      await store.commit(
        store.revision(),
        (): void => {
          if (closed) throw new LocalOperationError('模型目录已关闭。')
          const current = resolve(selection).model
          if (current.provider !== expected.provider || current.id !== expected.id || current.baseURL !== expected.baseURL || current.api !== expected.api)
            throw new LocalOperationError('Model endpoint changed during confirmation')
          guard?.()
        },
        (saved) => ({ ...saved, revision: saved.revision + 1, selection }),
      )
      return view()
    },
    discover: async (input) => {
      if (closed || input.provider.listing === false) throw new LocalOperationError('此接口使用手工模型配置。')
      const saved = store.select((state) => state.providers.find((row) => row.id === input.provider.id))
      const credential = input.key || (saved?.baseURL === input.provider.baseURL && saved.api === input.provider.api ? await key(saved.id) : '')
      if (closed) throw new LocalOperationError('模型目录已关闭。')
      const controller = new AbortController()
      const task = loadModelListing({ ...input.provider, key: credential, maxAgeMs: 0 }, AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]))
      discoveries.set(task, { id: input.provider.id, controller })
      try {
        return (await task).map((row) => row.id)
      } finally {
        discoveries.delete(task)
      }
    },
    close: async () => {
      closed = true
      discoveries.forEach(({ controller }) => controller.abort())
      await Promise.allSettled(
        [...caches.values()]
          .map((owned) => owned.dispose())
          .concat(
            [...discoveries.keys()].map(async (task): Promise<void> => {
              await task
            }),
          ),
      )
      caches.clear()
      credentials.close()
      await store.close()
    },
    drain: store.drain,
    recover: async () => {
      await store.recover()
      caches.forEach((owned) => owned.invalidate())
    },
  }
}
