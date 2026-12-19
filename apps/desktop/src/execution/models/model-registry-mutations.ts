/**
 * Module: execution/models/model-registry-mutations
 * Responsibility: provider persistence, selection commits, discovery and registry lifecycle operations.
 * Boundary: provider metadata and credentials stay on this profile's Host; renderer gets redacted views.
 */
import type { ModelInput, ModelRoute, ModelSelection, ModelSettings } from '@workspace/shared/capabilities'
import { LocalOperationError } from '../../storage/local-error.ts'
import { loadModelListing, modelEndpoint } from './model-listing.ts'
import {
  prepareModelRegistry,
  publishRegistryChange,
  readRegistryKey,
  registryView,
  resolveModelRegistry,
  savedProvider,
  type ModelRegistryContext,
  type ModelRegistrySnapshot,
} from './model-registry-state.ts'

type RegistryProvider = ModelInput<'saveModelProvider'>['provider']
type SavedProvider = ModelRegistrySnapshot['providers'][number]

const assertValidProviderInput = (provider: RegistryProvider, key: string | undefined, persistence: 'protected' | 'memory', protectedStorage: boolean): void => {
  if (provider.listing === false && !provider.models.length) throw new LocalOperationError('请至少配置一个手工模型。')
  modelEndpoint(provider.baseURL)
  if (new Set(provider.models.map((model) => model.id)).size !== provider.models.length) throw new LocalOperationError('模型 ID 不能重复。')
  if (key && persistence === 'protected' && !protectedStorage) throw new LocalOperationError('系统安全存储不可用，请选择仅本次会话。')
}

const providerRouteChanged = (previous: SavedProvider | undefined, provider: RegistryProvider, key: string | undefined): boolean =>
  previous?.api !== provider.api || previous?.baseURL !== provider.baseURL || previous?.listing !== provider.listing || previous?.modelsMaxAgeMs !== provider.modelsMaxAgeMs || !!key

/** Persist one provider update, remember its session credential and invalidate affected catalog state. */
export const saveRegistryProvider = async (context: ModelRegistryContext, input: ModelInput<'saveModelProvider'>): Promise<ModelSettings> => {
  if (context.closed) throw new LocalOperationError('模型目录已关闭。')
  const provider = input.provider
  assertValidProviderInput(provider, input.key, input.persistence, context.protectedStorage)
  const expectedRevision = context.store.revision()
  const previous = savedProvider(context, provider.id)
  const encrypted = input.key ? await context.credentials.encode(input.key, input.persistence) : (previous?.encrypted ?? null)
  await context.store.commit(
    expectedRevision,
    (): void => {
      if (context.closed) throw new LocalOperationError('模型目录已关闭。')
    },
    (saved) => ({ ...saved, revision: saved.revision + 1, providers: [...saved.providers.filter((row) => row.id !== provider.id), { ...provider, encrypted }] }),
  )
  if (input.key) context.credentials.remember(provider.id, input.key, input.persistence)
  if (providerRouteChanged(previous, provider, input.key)) {
    for (const discovery of context.discoveries.values()) if (discovery.id === provider.id) discovery.controller.abort()
    context.caches.get(provider.id)?.invalidate()
  }
  publishRegistryChange(context, provider.id)
  return registryView(context)
}

/** Remove one provider, abort its probes and dispose its owned catalog cache. */
export const removeRegistryProvider = async (context: ModelRegistryContext, id: string): Promise<ModelSettings> => {
  await context.store.commit(
    context.store.revision(),
    (): void => {
      if (context.closed) throw new LocalOperationError('模型目录已关闭。')
    },
    (saved) => ({ ...saved, revision: saved.revision + 1, providers: saved.providers.filter((row) => row.id !== id) }),
  )
  const owned = context.caches.get(id)
  context.caches.delete(id)
  const probes = [...context.discoveries].filter(([, value]) => value.id === id)
  probes.forEach(([, value]) => value.controller.abort())
  publishRegistryChange(context, id)
  await Promise.allSettled([...(owned ? [owned.dispose()] : []), ...probes.map(([task]) => task)])
  context.credentials.remove(id)
  return registryView(context)
}

/** Prepare and commit a default model selection with an optional pre-commit guard. */
export const selectRegistryModel = async (context: ModelRegistryContext, selection: ModelSelection, guard?: () => void): Promise<ModelSettings> => {
  if (context.closed) throw new LocalOperationError('模型目录已关闭。')
  await prepareModelRegistry(context, selection)
  await context.store.commit(
    context.store.revision(),
    (): void => {
      if (context.closed) throw new LocalOperationError('模型目录已关闭。')
      guard?.()
    },
    (saved) => ({ ...saved, revision: saved.revision + 1, selection }),
  )
  return registryView(context)
}

/** Commit a previously prepared selection only while its current route still matches the confirmed route. */
export const selectPreparedRegistryModel = async (
  context: ModelRegistryContext,
  selection: ModelSelection,
  expected: Pick<ModelRoute, 'provider' | 'id' | 'baseURL' | 'api'>,
  guard?: () => void,
): Promise<ModelSettings> => {
  if (context.closed) throw new LocalOperationError('模型目录已关闭。')
  await context.store.commit(
    context.store.revision(),
    (): void => {
      if (context.closed) throw new LocalOperationError('模型目录已关闭。')
      const current = resolveModelRegistry(context, selection).model
      if (current.provider !== expected.provider || current.id !== expected.id || current.baseURL !== expected.baseURL || current.api !== expected.api)
        throw new LocalOperationError('Model endpoint changed during confirmation')
      guard?.()
    },
    (saved) => ({ ...saved, revision: saved.revision + 1, selection }),
  )
  return registryView(context)
}

/** Probe a provider's model catalog before saving, reusing only a matching saved credential. */
export const discoverRegistryModels = async (context: ModelRegistryContext, input: ModelInput<'discoverModels'>): Promise<string[]> => {
  if (context.closed || input.provider.listing === false) throw new LocalOperationError('此接口使用手工模型配置。')
  const saved = savedProvider(context, input.provider.id)
  const credential = input.key || (saved?.baseURL === input.provider.baseURL && saved.api === input.provider.api ? await readRegistryKey(context, saved.id) : '')
  if (context.closed) throw new LocalOperationError('模型目录已关闭。')
  const controller = new AbortController()
  const task = loadModelListing({ ...input.provider, key: credential, maxAgeMs: 0 }, AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]))
  context.discoveries.set(task, { id: input.provider.id, controller })
  try {
    return (await task).map((row) => row.id)
  } finally {
    context.discoveries.delete(task)
  }
}

/** Close the registry, abort probes and dispose caches after draining accepted operations. */
export const closeModelRegistry = async (context: ModelRegistryContext): Promise<void> => {
  context.closed = true
  context.discoveries.forEach(({ controller }) => controller.abort())
  await Promise.allSettled(
    [...context.caches.values()]
      .map((owned) => owned.dispose())
      .concat(
        [...context.discoveries.keys()].map(async (task): Promise<void> => {
          await task
        }),
      ),
  )
  context.caches.clear()
  context.credentials.close()
  await context.store.close()
}

/** Recover the persisted store and invalidate all provider catalog caches. */
export const recoverModelRegistry = async (context: ModelRegistryContext): Promise<void> => {
  await context.store.recover()
  context.caches.forEach((owned) => owned.invalidate())
}
