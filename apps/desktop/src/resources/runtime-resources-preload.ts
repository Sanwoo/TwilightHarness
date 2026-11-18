import { validatedSubscribe, validatedNoInput } from '../app/ipc/preload-invoke.ts'
import type { RuntimeResourcesBridge } from '@workspace/shared'
import { parseDto } from '@workspace/shared/common'
import { runtimeResourceChannels, RuntimeResourcesSchema } from '@workspace/shared/capabilities'

export const runtimeResourcesBridge: RuntimeResourcesBridge = {
  getRuntimeResources: validatedNoInput(runtimeResourceChannels.status, RuntimeResourcesSchema),
  prepareRuntimeResources: validatedNoInput(runtimeResourceChannels.prepare, RuntimeResourcesSchema),
  cancelRuntimeResources: validatedNoInput(runtimeResourceChannels.cancel, RuntimeResourcesSchema),
  onRuntimeResourcesChanged: validatedSubscribe(runtimeResourceChannels.changed, (value) => parseDto(RuntimeResourcesSchema, value)),
}
