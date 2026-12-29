/**
 * Module: app/profile-resources-storage
 * Responsibility: profile storage state machine for writable admission, sealing, reconciliation and retryable release.
 * Boundary: owns storage teardown cursor and delegates resource repair to execution/resource helpers.
 */
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { readBlob } from '../storage/local-files.ts'
import type { DurableStore } from '../storage/durable-store.ts'
import { referenceAllowed } from '../execution/control/task-validation.ts'
import { repairInterruptedTasks } from '../execution/agent/pi-tail-repair.ts'
import { isReadOnlyFakeSession } from '../execution/control/legacy-fake.ts'
import { userQuestions } from '../execution/control/user-questions.ts'
import { operationApprovals } from '../execution/approvals/operation-approvals.ts'
import { cancelProfileConfirmation } from './profile-confirmation.ts'
import { clearResourceFacts } from '../resources/resource-service.ts'
import { createWorkspaceChanges } from '../resources/workspace/workspace-changes.ts'
import type { WorkspaceFiles } from '../resources/workspace/workspace-tools.ts'
import type { ProjectsState } from '../storage/profile-storage-schema.ts'
import type { ProfileStoreHandle, OpenedProfile, ProfileResources, ProfileResourceScope, ProfileResourceState, ProfileScopeGuard } from './profile-resources-types.ts'
import type { ProfileHistoryStores } from './profile-resources-stores.ts'

/** Inputs needed to create the profile storage lifecycle object. */
export interface ProfileStorageInput {
  state: ProfileResourceState
  handles: ProfileStoreHandle[]
  checkpoints: ProfileHistoryStores['checkpoints']
  workspace: WorkspaceFiles
  scope: ProfileResourceScope
  guard: ProfileScopeGuard
  projects: DurableStore<ProjectsState>
  artifacts: string
  resources: ProfileResources
  allowFakeModel?: boolean | undefined
}

interface ProfileStorageRuntime {
  input: ProfileStorageInput
  sealing: Promise<void> | undefined
  closing: Promise<void> | undefined
  releaseStage: number
}

const createProfileSealer = (runtime: ProfileStorageRuntime): (() => Promise<void>) => {
  return (): Promise<void> => {
    runtime.sealing ??= (async (): Promise<void> => {
      const { state, handles, checkpoints, resources } = runtime.input
      cancelProfileConfirmation(resources, true)
      await resources.automationApi.suspend()
      state.active = false
      for (const handle of handles) await handle.drain()
      await checkpoints.seal()
    })().catch((error: unknown): never => {
      runtime.sealing = undefined
      throw error
    })
    return runtime.sealing
  }
}

const createProfileReconciler = (runtime: ProfileStorageRuntime): (() => Promise<void>) => {
  return async (): Promise<void> => {
    runtime.input.guard(runtime.input.scope, true)
    cancelProfileConfirmation(runtime.input.resources, false)
    await runtime.input.resources.automationApi.suspend()
    runtime.input.state.active = false
    await runtime.input.resources.workspaceChanges?.dispose()
    clearResourceFacts(runtime.input.resources)
    for (const handle of runtime.input.handles) await handle.recover()
    for (const row of runtime.input.projects.read().projects) {
      if (row.draft) readBlob(join(runtime.input.artifacts, row.id), row.draft)
      for (const file of row.files) if (referenceAllowed(row, file.blob)) readBlob(join(runtime.input.artifacts, row.id), file.blob)
    }
    runtime.input.scope.scopeId = randomUUID()
    runtime.input.scope.generation = randomUUID()
    runtime.sealing = undefined
    runtime.input.state.recoveryRequired = false
    runtime.input.state.active = true
    await repairProfileExecution(runtime.input.resources, { allowFakeModel: runtime.input.allowFakeModel })
    runtime.input.resources.workspaceChanges = createWorkspaceChanges(runtime.input.resources)
  }
}

const createProfileReleaser = (runtime: ProfileStorageRuntime): (() => Promise<void>) => {
  return (): Promise<void> => {
    runtime.closing ??= (async (): Promise<void> => {
      const { resources, handles, workspace, state } = runtime.input
      cancelProfileConfirmation(resources, true)
      await resources.automationApi.close()
      const releases = [() => resources.workspaceChanges?.dispose(), ...handles.map((handle) => () => handle.close())]
      while (runtime.releaseStage < releases.length) {
        await releases[runtime.releaseStage]!()
        runtime.releaseStage++
      }
      clearResourceFacts(resources)
      workspace.clearObservations()
      state.disposed = true
    })().catch((error: unknown): never => {
      runtime.closing = undefined
      throw error
    })
    return runtime.closing
  }
}

/** Build the writable/freeze/seal/reconcile/release storage handle for one opened profile. */
export const createProfileStorage = (input: ProfileStorageInput): OpenedProfile['storage'] => {
  const runtime: ProfileStorageRuntime = { input, sealing: undefined, closing: undefined, releaseStage: 0 }
  return {
    writable: (): boolean => input.state.active && !input.state.recoveryRequired && !input.state.disposed,
    freeze: (): void => {
      input.state.active = false
      cancelProfileConfirmation(input.resources, false)
    },
    seal: createProfileSealer(runtime),
    reconcile: createProfileReconciler(runtime),
    release: createProfileReleaser(runtime),
  }
}

/** Cancel matching session questions without touching legacy fake sessions in product composition. */
export const cancelProfileQuestions = async (resources: ProfileResources, allowFakeModel: boolean, outcome: 'cancelled' | 'unavailable' = 'unavailable'): Promise<void> => {
  const questions = userQuestions(resources)
  const identities = resources.conversations.identities()
  if (allowFakeModel || !identities.some((identity) => isReadOnlyFakeSession(resources, identity, allowFakeModel))) {
    await questions.cancel(undefined, outcome)
    return
  }
  for (const identity of identities) {
    if (isReadOnlyFakeSession(resources, identity, allowFakeModel)) continue
    await questions.cancel(identity.id, outcome)
  }
}

/** Cancel matching session approvals without touching legacy fake sessions in product composition. */
export const cancelProfileApprovals = async (resources: ProfileResources, allowFakeModel: boolean, outcome: 'cancelled' | 'unavailable' | 'rejected' = 'unavailable'): Promise<void> => {
  const approvals = operationApprovals(resources)
  const identities = resources.conversations.identities()
  if (allowFakeModel || !identities.some((identity) => isReadOnlyFakeSession(resources, identity, allowFakeModel))) {
    await approvals.cancel(undefined, outcome)
    return
  }
  for (const identity of identities) {
    if (isReadOnlyFakeSession(resources, identity, allowFakeModel)) continue
    await approvals.cancelConversation(identity.id, outcome)
  }
}

/** Cancel interrupted execution artifacts and clear approval/question prompts before a scope becomes usable. */
export const repairProfileExecution = async (resources: ProfileResources, options: { allowFakeModel?: boolean | undefined } = {}): Promise<void> => {
  const allowFakeModel = options.allowFakeModel === true
  await repairInterruptedTasks(resources, { allowFakeModel })
  await cancelProfileQuestions(resources, allowFakeModel, 'unavailable')
  await cancelProfileApprovals(resources, allowFakeModel, 'unavailable')
}
