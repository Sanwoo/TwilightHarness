import { createSerialQueue } from '@workspace/shared/common'
import { createProfileStateMachine } from '../profile/profile-state-machine.ts'
import {
  createActiveScheduleCountAction,
  createDisconnectAction,
  createMaintainAction,
  createModelCatalogAction,
  createReadTransientAction,
  createRecoverAction,
  createResumeAction,
  createShutdownAction,
  createUseAction,
  createProfileVerifier,
} from './profile-controller-actions.ts'
import { registerProfileShutdown } from './profile-controller-lifecycle.ts'
import { createProfileServices } from './profile-controller-services.ts'
import type { ProfileControllerContext, ProfileControllerOptions, ProfileSerial } from './profile-controller-types.ts'
import type { ProfileController } from '../kernel/contracts/controller.ts'

export type { ProfileController } from '../kernel/contracts/controller.ts'

/** Serialize profile boundaries and local actions so delayed work can never reach the next profile. */
export const createProfileController = (options: ProfileControllerOptions): ProfileController => {
  const queue = createSerialQueue()
  const context: ProfileControllerContext = {
    options,
    profileState: createProfileStateMachine(),
    controller: undefined,
    current: undefined,
    recoveryScope: undefined,
    stopped: new Set(),
    catalogListeners: new Set(),
    shutdownWork: undefined,
  }
  const verify = createProfileVerifier(context)
  const serial: ProfileSerial = <T>(operation: () => Promise<T>): Promise<T> =>
    queue.run((): Promise<T> => {
      if (context.profileState.quitting) throw new Error('Application is stopping')
      return operation()
    })
  const services = createProfileServices({ options: context.options, profileState: context.profileState, stopped: context.stopped, verify })
  const controller: ProfileController = {
    builtin: options.builtin,
    onModelCatalogChange: createModelCatalogAction(context),
    serial,
    readTransient: createReadTransientAction(context, serial, verify),
    activeScheduleCount: createActiveScheduleCountAction(context),
    maintain: createMaintainAction(context, serial, services),
    disconnect: createDisconnectAction(context, serial),
    resume: createResumeAction(context, serial),
    recover: createRecoverAction(context, serial, services),
    verify,
    use: createUseAction(context, serial, services, verify),
    shutdown: createShutdownAction(context, queue, services),
  }
  context.controller = controller
  registerProfileShutdown(context, controller)
  return controller
}
