/**
 * Module: app/profile-controller-actions
 * Responsibility: controller action factories for admission reads, maintenance, disconnect, resume, recovery, use and shutdown.
 * Boundary: serializes lifecycle mutations through the controller state machine and profile service table.
 */
import type { ModelCatalogChange } from '@workspace/shared/capabilities'
import type { LocalScopeInput, LocalSnapshot } from '@workspace/shared/shell'
import type { createSerialQueue } from '@workspace/shared/common'
import type { LocalIdentity } from '../profile/directory.ts'
import { localDirectory } from '../profile/directory.ts'
import { actorActivations } from '../execution/agent/actor-activations.ts'
import { LocalOperationError } from '../storage/local-error.ts'
import type { ProfileControllerContext, ProfileSerial, ProfileServiceTable } from './profile-controller-types.ts'
import { activateProfile, assembleProfile, detachProfile, retireProfileRuntime } from './profile-controller-lifecycle.ts'
import { openProfileResources, type ProfileResources } from './profile-resources.ts'
import { quiesceProfile } from './profile-controller-services.ts'
import { bindProfileConfirmation, suspendProfileConfirmation } from './profile-confirmation.ts'

type ProfileQueue = ReturnType<typeof createSerialQueue>

const emitCatalogChange = (context: ProfileControllerContext, change: ModelCatalogChange): void => {
  if (!context.profileState.quitting && context.profileState.phase === 'ready' && context.profileState.connection === 'online') context.catalogListeners.forEach((listener) => listener(change))
}

/** Build the profile scope/generation verification check shared by reads and Runtime-facing services. */
export const createProfileVerifier = (context: ProfileControllerContext): (() => Promise<void>) => {
  return async (): Promise<void> => {
    if (context.profileState.quitting || !context.current || context.profileState.phase !== 'ready' || context.profileState.connection !== 'online')
      throw new LocalOperationError('Profile scope or Runtime generation expired')
    context.current.resources.revision()
  }
}

/** Create the model catalog subscription action scoped to this controller's listeners. */
export const createModelCatalogAction = (context: ProfileControllerContext): ((listener: (change: ModelCatalogChange) => void) => () => void) => {
  return (listener) => {
    context.catalogListeners.add(listener)
    return (): void => {
      context.catalogListeners.delete(listener)
    }
  }
}

/** Create a read-only transient projection action under a verified scope without hydrating or side effects. */
export const createReadTransientAction = (context: ProfileControllerContext, serial: ProfileSerial, verify: () => Promise<void>) => {
  return <T>(scope: LocalScopeInput, read: (resources: ProfileResources) => T): Promise<T> =>
    serial(async (): Promise<T> => {
      await verify()
      const resources = context.current!.resources
      resources.assertScope(scope)
      return read(resources)
    })
}

/** Create the exit-time active schedule count action; reading never hydrates a closed profile. */
export const createActiveScheduleCountAction = (context: ProfileControllerContext): (() => number) => {
  return (): number => {
    const state = context.current?.resources.scheduleStore.read()
    return state ? state.tasks.filter((task) => task.status === 'active').length + (state.eventTriggers ?? []).filter((trigger) => trigger.status === 'active').length : 0
  }
}

/** Create the maintenance action that detaches ownership before touching profile files exclusively. */
export const createMaintainAction = (context: ProfileControllerContext, serial: ProfileSerial, services: ProfileServiceTable) => {
  return <T>(operation: (directory: string, identity: LocalIdentity, historyRoot: string) => Promise<T>): Promise<T> =>
    serial(async (): Promise<T> => {
      if (!context.current) throw new Error('Open the original profile before maintenance')
      const directory = localDirectory(context.options.userData, context.options.identity)
      const historyRoot = context.current.resources.historyRoot
      await detachProfile(context, services)
      return operation(directory, context.options.identity, historyRoot)
    })
}

const suspendRunningProfile = async (context: ProfileControllerContext, resources: ProfileResources): Promise<void> => {
  suspendProfileConfirmation(resources)
  try {
    await resources.automationApi?.suspend()
    resources.schedules?.suspend()
    await context.options.native?.suspend()
    await resources.taskControl?.disconnect()
    await resources.workspace.cancelSearches()
    await resources.ptc?.invalidate()
    if (context.profileState.connection === 'lost') {
      if (!context.stopped.has('jobs')) {
        await resources.jobs?.close()
        context.stopped.add('jobs')
      }
      actorActivations(resources.scope).detach()
    }
  } catch (error: unknown) {
    context.profileState.send({ type: 'connection', connection: 'lost' })
    throw error
  }
}

/** Revoke execution immediately, then serialize cleanup with any in-progress profile transition. */
export const createDisconnectAction = (context: ProfileControllerContext, serial: ProfileSerial): ((runtimeLost?: boolean) => Promise<void>) => {
  return (runtimeLost = false): Promise<void> => {
    if (runtimeLost && context.profileState.retiringRuntime) return Promise.resolve()
    context.profileState.send({ type: 'connection', connection: runtimeLost || context.profileState.connection === 'lost' ? 'lost' : 'sleeping' })
    return serial(async (): Promise<void> => {
      if (!context.current || context.profileState.phase === 'closing' || context.profileState.phase === 'releasing') return
      context.profileState.send({ type: 'suspended' })
      await suspendRunningProfile(context, context.current.resources)
    })
  }
}

/** Create the OS resume action preserving existing storage and Runtime generation. */
export const createResumeAction = (context: ProfileControllerContext, serial: ProfileSerial): (() => Promise<void>) => {
  return (): Promise<void> =>
    serial(async (): Promise<void> => {
      if (!context.current && context.profileState.phase === 'closed') {
        context.profileState.send({ type: 'connection', connection: 'online' })
        return
      }
      if (context.profileState.phase === 'ready' && context.profileState.connection === 'online') return
      if (!context.current || context.profileState.phase !== 'suspended' || context.profileState.connection === 'lost' || !context.current.storage.writable())
        throw new LocalOperationError('Profile lifecycle requires recovery or shutdown retry')
      context.profileState.send({ type: 'connection', connection: 'online' })
      try {
        await context.current.resources.taskControl?.reconnect()
        if (context.controller) bindProfileConfirmation(context.controller, context.current.resources)
        try {
          await context.current.resources.automationApi.resume()
        } catch (error: unknown) {
          console.warn('Automation API listener failed to start:', error instanceof Error ? error.message : 'unknown error')
        }
        context.profileState.send({ type: 'activated' })
        if (context.profileState.connection === 'online') context.current.resources.schedules?.requestDrive()
      } catch (error: unknown) {
        context.profileState.send({ type: 'connection', connection: 'lost' })
        throw error
      }
    })
}

const recoverProfileServices = async (context: ProfileControllerContext, services: ProfileServiceTable, current: NonNullable<ProfileControllerContext['current']>): Promise<void> => {
  const { resources, storage } = current
  await quiesceProfile(context, services, 'recover')
  storage.freeze()
  await retireProfileRuntime(context)
  actorActivations(resources.scope).detach()
  await storage.reconcile()
  if (!context.stopped.has('browser')) {
    await context.options.closeBrowser?.()
    context.stopped.add('browser')
  }
  // close() may have retired its driver before a frozen store rejected the durable pause.
  if (context.profileState.taskCloseStarted && !context.stopped.has('task-close')) {
    await resources.taskControl?.close()
    context.stopped.add('task-close')
  }
  context.stopped.delete('approvals')
  context.stopped.delete('confirmation')
  context.stopped.delete('searches')
  await assembleProfile(context, services, resources)
  await activateProfile(context, services, resources)
}

/** Retain the original recovery request across a generation change until the entire rebuild succeeds. */
export const createRecoverAction = (context: ProfileControllerContext, serial: ProfileSerial, services: ProfileServiceTable): ((input: LocalScopeInput) => Promise<LocalSnapshot>) => {
  return (input: LocalScopeInput): Promise<LocalSnapshot> =>
    serial(async (): Promise<LocalSnapshot> => {
      const current = context.current
      if (!current) throw new LocalOperationError('Profile scope or Runtime generation expired')
      if (context.profileState.phase === 'releasing') throw new LocalOperationError('Profile stores are being released; retry shutdown and restart the application')
      const expected = context.recoveryScope ?? current.resources.scope
      if (input.scopeId !== expected.scopeId || input.generation !== expected.generation) throw new LocalOperationError('Profile scope or Runtime generation expired')
      context.recoveryScope ??= { ...input }
      context.profileState.send({ type: 'recover-start' })
      context.profileState.send({ type: 'connection', connection: 'online' })
      try {
        await recoverProfileServices(context, services, current)
        const restored = current.resources.snapshot()
        context.recoveryScope = undefined
        return restored
      } catch (error: unknown) {
        context.profileState.send({ type: 'recover-start' })
        current.storage.freeze()
        throw error
      }
    })
}

const openAndActivateProfile = async (context: ProfileControllerContext, services: ProfileServiceTable): Promise<void> => {
  context.profileState.send({ type: 'open' })
  try {
    const options = context.options
    context.current = await openProfileResources(options, options.userData, options.identity, options.crypto, options.platform, options.publish, {
      publishCatalog: (change): void => {
        emitCatalogChange(context, change)
      },
      allowFakeModel: options.allowFakeModel === true,
    })
    context.current.resources.native = options.native
    context.current.resources.plugins = options.plugins
    await assembleProfile(context, services, context.current.resources)
    await activateProfile(context, services, context.current.resources)
  } catch (error: unknown) {
    try {
      await detachProfile(context, services)
    } catch (cleanup: unknown) {
      throw new AggregateError([error, cleanup], 'Profile startup and cleanup failed', { cause: cleanup })
    }
    throw error
  }
}

/** Only an unopened profile is hydrated implicitly; suspension and failed boundaries need explicit action. */
export const createUseAction = (context: ProfileControllerContext, serial: ProfileSerial, services: ProfileServiceTable, verify: () => Promise<void>) => {
  return <T>(operation: (resources: ProfileResources) => Promise<T> | T): Promise<T> =>
    serial(async (): Promise<T> => {
      if (context.profileState.phase === 'closed') await openAndActivateProfile(context, services)
      if (context.profileState.phase !== 'ready') throw new LocalOperationError('Profile lifecycle requires recovery or shutdown retry')
      await verify()
      return operation(context.current!.resources)
    })
}

/** Concurrent/repeated quits share progress, and failed quits keep ownership for an explicit retry. */
export const createShutdownAction = (context: ProfileControllerContext, queue: ProfileQueue, services: ProfileServiceTable): (() => Promise<void>) => {
  const detach = (): Promise<void> => detachProfile(context, services)
  return (): Promise<void> => {
    context.profileState.send({ type: 'quit-begin' })
    context.shutdownWork ??= queue.run(detach).catch((error: unknown): never => {
      context.profileState.send({ type: 'quit-cancel' })
      context.shutdownWork = undefined
      throw error
    })
    return context.shutdownWork
  }
}
