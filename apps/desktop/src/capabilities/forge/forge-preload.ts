import { type ForgeBridge, forgeChannels, forgeMethods } from '@workspace/shared/capabilities'
import { validatedMethods, validatedSubscribe } from '../../platform/ipc/preload-invoke.ts'

export const forgeBridge: ForgeBridge = {
  ...validatedMethods(forgeMethods),
  onForgeChanged: validatedSubscribe(forgeChannels.changed, () => undefined),
}
