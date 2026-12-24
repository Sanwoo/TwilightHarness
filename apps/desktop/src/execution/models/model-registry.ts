import { type ModelCatalogChange, type ModelInput, type ModelRoute, type ModelSelection, type ModelSettings } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'
import { createCredentials, type SecretCrypto } from '../../storage/credential-storage.ts'
import { openDurableStore } from '../../storage/durable-store.ts'
import {
  StateSchema,
  normalizeModelRegistryState,
  planRegistrySelection,
  prepareModelRegistry,
  readRegistryKey,
  registryCatalog,
  registryView,
  resolveModelRegistry,
  type ModelRegistryContext,
} from './model-registry-state.ts'
import {
  closeModelRegistry,
  discoverRegistryModels,
  recoverModelRegistry,
  removeRegistryProvider,
  saveRegistryProvider,
  selectPreparedRegistryModel,
  selectRegistryModel,
} from './model-registry-mutations.ts'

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
    validate: (value) => parseDto(StateSchema, normalizeModelRegistryState(value)),
    onWriteFailure: freeze,
  })
  const context: ModelRegistryContext = {
    credentials,
    protectedStorage,
    store,
    closed: false,
    revision: 0,
    revisions: new Map(),
    caches: new Map(),
    discoveries: new Map(),
    changed,
  }
  return {
    view: () => registryView(context),
    resolve: (selection) => resolveModelRegistry(context, selection),
    planSelection: (selection) => planRegistrySelection(context, selection),
    readKey: (selection) => readRegistryKey(context, resolveModelRegistry(context, selection).model.provider),
    prepare: (selection) => prepareModelRegistry(context, selection),
    catalog: (id, refresh) => registryCatalog(context, id, refresh),
    save: (input) => saveRegistryProvider(context, input),
    remove: (id) => removeRegistryProvider(context, id),
    select: (selection, guard) => selectRegistryModel(context, selection, guard),
    selectPrepared: (selection, expected, guard) => selectPreparedRegistryModel(context, selection, expected, guard),
    discover: (input) => discoverRegistryModels(context, input),
    close: () => closeModelRegistry(context),
    drain: () => store.drain(),
    recover: () => recoverModelRegistry(context),
  }
}
