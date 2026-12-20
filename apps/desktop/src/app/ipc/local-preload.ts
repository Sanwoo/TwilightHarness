import { Boolean } from 'typebox'
import { validatedMethods, validatedSubscribe, validatedNoInput } from '../../platform/ipc/preload-invoke.ts'
import { type LocalBridge, localMethods, localChannels, windowVisibilityChannels, LocalNoticeSchema } from '@workspace/shared/shell'
import { parseDto } from '@workspace/shared/common'

/** Expose named operations only; generic IPC and storage methods stay inside preload. */
export const localBridge: LocalBridge = {
  ...validatedMethods(localMethods),
  getWindowVisible: validatedNoInput(windowVisibilityChannels.read, Boolean()),
  onWindowVisibility: validatedSubscribe(windowVisibilityChannels.changed, (value) => parseDto(Boolean(), value)),
  onLocalChange: validatedSubscribe(localChannels.changed, (value) => parseDto(LocalNoticeSchema, value)),
}
