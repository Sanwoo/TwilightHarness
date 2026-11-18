import type { ModelBridge } from '@workspace/shared'
import { modelMethods, modelCatalogChangedChannel, ModelCatalogChangeSchema } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'
import { validatedMethods, validatedSubscribe } from '../../app/ipc/preload-invoke.ts'

export const modelBridge: ModelBridge = {
  ...validatedMethods(modelMethods),
  onModelCatalogChange: validatedSubscribe(modelCatalogChangedChannel, (value) => parseDto(ModelCatalogChangeSchema, value)),
}
