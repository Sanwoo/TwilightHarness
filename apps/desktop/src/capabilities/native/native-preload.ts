import type { NativeBridge } from '@workspace/shared'
import { ResourceScopeSchema } from '@workspace/shared/resources'
import { nativeChannels, nativeMethods } from '@workspace/shared/capabilities'
import { validatedMethods, validatedSubscribe, validatedVoid } from '../../app/ipc/preload-invoke.ts'

export const nativeBridge: NativeBridge = {
  ...validatedMethods(nativeMethods),
  cancelNative: validatedVoid(nativeChannels.cancel, ResourceScopeSchema),
  onNativeChanged: validatedSubscribe(nativeChannels.changed, () => undefined),
}
