import { type NativeBridge, nativeChannels, nativeMethods } from '@workspace/shared/capabilities'
import { ResourceScopeSchema } from '@workspace/shared/resources'
import { validatedMethods, validatedSubscribe, validatedVoid } from '../../platform/ipc/preload-invoke.ts'

export const nativeBridge: NativeBridge = {
  ...validatedMethods(nativeMethods),
  cancelNative: validatedVoid(nativeChannels.cancel, ResourceScopeSchema),
  onNativeChanged: validatedSubscribe(nativeChannels.changed, () => undefined),
}
