import type { ForgeBridge } from '@workspace/shared'
import { forgeChannels, forgeMethods } from '@workspace/shared/capabilities'
import { validatedMethods, validatedSubscribe } from '../../app/ipc/preload-invoke.ts'

export const forgeBridge: ForgeBridge = {
  ...validatedMethods(forgeMethods),
  onForgeChanged: validatedSubscribe(forgeChannels.changed, () => undefined),
}
