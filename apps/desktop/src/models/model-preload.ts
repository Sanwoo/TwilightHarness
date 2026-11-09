import { modelChannels, modelInputs, modelOutputs, modelCatalogChangedChannel, ModelCatalogChangeSchema, parseDto, type ModelBridge } from '@workspace/shared'
import { validatedMethods, validatedSubscribe } from '../ipc/preload-invoke.ts'

export const modelBridge: ModelBridge = {
  ...validatedMethods(modelChannels, modelInputs, modelOutputs),
  onModelCatalogChange: validatedSubscribe(modelCatalogChangedChannel, (value) => parseDto(ModelCatalogChangeSchema, value)),
}
