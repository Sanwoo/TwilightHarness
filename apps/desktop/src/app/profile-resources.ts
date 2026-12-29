import type { ModelCatalogChange } from '@workspace/shared/capabilities'
import { createSerialQueue } from '@workspace/shared/common'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { createWorkspaceChanges } from '../resources/workspace/workspace-changes.ts'
import { localDirectory, type LocalIdentity } from '../profile/directory.ts'
import type { SecretCrypto } from '../storage/credential-storage.ts'
import type { PluginRuntime } from './plugin-runtime.ts'
import {
  createProfileChangeAction,
  createProfileCheckSequenceAction,
  createProfileImageAccess,
  createProfileRevisionAction,
  createProfileScopeGuard,
  createProfileSnapshotAction,
  createProjectAccessors,
  createReadProjectSnapshotAction,
} from './profile-resources-access.ts'
import { buildProfileResources } from './profile-resources-assembly.ts'
import {
  closeProfileHandles,
  createProfileWriteFreeze,
  openProfileCapabilityStores,
  openProfileHistoryStores,
  openProfilePreferenceStores,
  openProfileProjectStore,
} from './profile-resources-stores.ts'
import { createProfileStorage, repairProfileExecution } from './profile-resources-storage.ts'
import type { OpenedProfile, ProfileResourceHost, ProfileResourceScope, ProfileResourceState, ProfileStoreHandle } from './profile-resources-types.ts'

export type {
  AutomationApiResources,
  CapabilityResources,
  ConversationResources,
  ExecutionResources,
  ModelChatResources,
  PluginRuntime,
  ProfileScopeResources,
  ProjectResources,
  TaskApi,
  WorkspaceResources,
} from '../kernel/contracts/profile.ts'
export type { OpenedProfile, ProfileResources } from './profile-resources-types.ts'

const createProfileResourceHost = (
  input: {
    plugins: PluginRuntime
    userData: string
    identity: LocalIdentity
    crypto: SecretCrypto
    platform: string
    publish: (notice: import('@workspace/shared/shell').LocalNotice) => void
  },
  options: { publishCatalog?: ((change: ModelCatalogChange) => void) | undefined; allowFakeModel?: boolean | undefined },
): ProfileResourceHost => ({
  ...input,
  publishCatalog: options.publishCatalog ?? ((): void => {}),
  allowFakeModel: options.allowFakeModel === true,
})

const openProfileRuntime = async (input: {
  host: ProfileResourceHost
  directory: string
  artifacts: string
  scope: ProfileResourceScope
  state: ProfileResourceState
  freeze: ReturnType<typeof createProfileWriteFreeze>
  handles: ProfileStoreHandle[]
}) => {
  const { host, directory, artifacts, scope, state, freeze, handles } = input
  const projects = await openProfileProjectStore(directory, artifacts, freeze, handles)
  const preferences = await openProfilePreferenceStores(directory, freeze, handles)
  const capabilities = await openProfileCapabilityStores(host, directory, scope, state, freeze, handles)
  const guard = createProfileScopeGuard(scope, state)
  const { project, readProject } = createProjectAccessors(projects)
  const imageAccess = createProfileImageAccess(directory, scope, guard, readProject)
  const history = await openProfileHistoryStores(host, directory, artifacts, scope, projects, readProject, guard, freeze, handles)
  const readProjectSnapshot = createReadProjectSnapshotAction(scope, guard, projects)
  const snapshot = createProfileSnapshotAction({ scope, guard, projects, models: capabilities.models, execution: preferences.execution, protectedStorage: capabilities.protectedStorage })
  const change = createProfileChangeAction({ scope, guard, projects, publish: host.publish, snapshot })
  const revision = createProfileRevisionAction(scope, guard, projects)
  const checkSequence = createProfileCheckSequenceAction(scope, guard, projects)
  const resources = buildProfileResources({
    host,
    directory,
    artifacts,
    scope,
    guard,
    freeze,
    projects,
    preferences: preferences.preferences,
    execution: preferences.execution,
    capabilities,
    history,
    project,
    readProject,
    readProjectSnapshot,
    snapshot,
    change,
    revision,
    checkSequence,
    imageAccess,
    modelTransactions: createSerialQueue(),
  })
  return { resources, history, projects, guard }
}

/** Hydrate profile-local stores without reading or importing the old shell probe snapshot. */
export const openProfileResources = async (
  plugins: PluginRuntime,
  userData: string,
  identity: LocalIdentity,
  crypto: SecretCrypto,
  platform: string,
  publish: (notice: import('@workspace/shared/shell').LocalNotice) => void,
  options: { publishCatalog?: ((change: ModelCatalogChange) => void) | undefined; allowFakeModel?: boolean | undefined } = {},
): Promise<OpenedProfile> => {
  const host = createProfileResourceHost({ plugins, userData, identity, crypto, platform, publish }, options)
  const directory = localDirectory(userData, identity)
  const artifacts = join(directory, 'artifacts')
  const scope: ProfileResourceScope = { scopeId: randomUUID(), generation: randomUUID() }
  const state: ProfileResourceState = { active: true, recoveryRequired: false, disposed: false }
  const handles: ProfileStoreHandle[] = []
  const freeze = createProfileWriteFreeze(state)
  try {
    const { resources, history, projects, guard } = await openProfileRuntime({ host, directory, artifacts, scope, state, freeze, handles })
    const storage = createProfileStorage({
      state,
      handles,
      checkpoints: history.checkpoints,
      workspace: resources.workspace,
      scope,
      guard,
      projects,
      artifacts,
      resources,
      allowFakeModel: host.allowFakeModel,
    })
    resources.workspaceChanges = createWorkspaceChanges(resources)
    await repairProfileExecution(resources, { allowFakeModel: host.allowFakeModel })
    return { resources, storage }
  } catch (error: unknown) {
    await closeProfileHandles(handles)
    throw error
  }
}
