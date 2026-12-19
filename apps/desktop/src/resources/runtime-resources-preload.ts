import { validatedSubscribe, validatedNoInput } from '../platform/ipc/preload-invoke.ts'
import { type RuntimeResourcesBridge, runtimeResourceChannels, RuntimeResourcesSchema } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'

export const runtimeResourcesBridge: RuntimeResourcesBridge = {
  getRuntimeResources: validatedNoInput(runtimeResourceChannels.status, RuntimeResourcesSchema),
  prepareRuntimeResources: validatedNoInput(runtimeResourceChannels.prepare, RuntimeResourcesSchema),
  cancelRuntimeResources: validatedNoInput(runtimeResourceChannels.cancel, RuntimeResourcesSchema),
  onRuntimeResourcesChanged: validatedSubscribe(runtimeResourceChannels.changed, (value) => parseDto(RuntimeResourcesSchema, value)),
}
