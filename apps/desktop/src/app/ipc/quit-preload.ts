import { parseDto } from '@workspace/shared/common'
import { quitChannels, quitMethods, QuitPreparationSchema, type QuitBridge } from '@workspace/shared/shell'
import { validatedMethods, validatedSubscribe } from '../../platform/ipc/preload-invoke.ts'

export const quitBridge: QuitBridge = {
  ...validatedMethods(quitMethods),
  onQuitPreparation: validatedSubscribe(quitChannels.changed, (value) => parseDto(QuitPreparationSchema, value)),
}
