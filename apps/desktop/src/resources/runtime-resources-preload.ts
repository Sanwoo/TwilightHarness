import { validatedSubscribe, validatedNoInput } from '../ipc/preload-invoke.ts'
import { parseDto, runtimeResourceChannels, RuntimeResourcesSchema, type RuntimeResourcesBridge } from '@workspace/shared'

export const runtimeResourcesBridge: RuntimeResourcesBridge = {
  getRuntimeResources: validatedNoInput(runtimeResourceChannels.status, RuntimeResourcesSchema),
  prepareRuntimeResources: validatedNoInput(runtimeResourceChannels.prepare, RuntimeResourcesSchema),
  cancelRuntimeResources: validatedNoInput(runtimeResourceChannels.cancel, RuntimeResourcesSchema),
  onRuntimeResourcesChanged: validatedSubscribe(runtimeResourceChannels.changed, (value) => parseDto(RuntimeResourcesSchema, value)),
}
