import {
  NativeAppsSchema,
  NativeConsentInput,
  NativeDiscoverInput,
  NativeExecuteInput,
  NativeImageInput,
  NativeImageSchema,
  NativeInspectInput,
  NativePermissionInput,
  NativeResultSchema,
  NativeRevokeInput,
  NativeSelectionSchema,
  NativeSessionViewSchema,
  NativeStatusSchema,
  ResourceScopeSchema,
  nativeChannels,
  type NativeBridge,
} from '@workspace/shared'
import { validatedInvoke, validatedSubscribe, validatedNoInput, validatedVoid } from '../ipc/preload-invoke.ts'

export const nativeBridge: NativeBridge = {
  getNativeStatus: validatedNoInput(nativeChannels.status, NativeStatusSchema),
  discoverNativeApps: validatedInvoke(nativeChannels.discover, NativeDiscoverInput, NativeAppsSchema),
  inspectNativeApp: validatedInvoke(nativeChannels.inspect, NativeInspectInput, NativeSelectionSchema),
  decideNativeConsent: validatedInvoke(nativeChannels.consent, NativeConsentInput, NativeStatusSchema),
  revokeNativeConsent: validatedInvoke(nativeChannels.revoke, NativeRevokeInput, NativeStatusSchema),
  setNativeOsPermission: validatedInvoke(nativeChannels.permission, NativePermissionInput, NativeStatusSchema),
  executeNative: validatedInvoke(nativeChannels.execute, NativeExecuteInput, NativeResultSchema),
  getNativeView: validatedInvoke(nativeChannels.view, ResourceScopeSchema, NativeSessionViewSchema),
  getNativeImage: validatedInvoke(nativeChannels.image, NativeImageInput, NativeImageSchema),
  cancelNative: validatedVoid(nativeChannels.cancel, ResourceScopeSchema),
  onNativeChanged: validatedSubscribe(nativeChannels.changed, () => undefined),
}
