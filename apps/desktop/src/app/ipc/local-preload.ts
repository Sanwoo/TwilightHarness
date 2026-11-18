import { Type } from 'typebox'
import { validatedMethods, validatedSubscribe, validatedNoInput } from './preload-invoke.ts'
import type { LocalBridge } from '@workspace/shared'
import { localMethods, localChannels, windowVisibilityChannels, LocalNoticeSchema } from '@workspace/shared/shell'
import { parseDto } from '@workspace/shared/common'

/** Expose named operations only; generic IPC and storage methods stay inside preload. */
export const localBridge: LocalBridge = {
  ...validatedMethods(localMethods),
  getWindowVisible: validatedNoInput(windowVisibilityChannels.read, Type.Boolean()),
  onWindowVisibility: validatedSubscribe(windowVisibilityChannels.changed, (value) => parseDto(Type.Boolean(), value)),
  onLocalChange: validatedSubscribe(localChannels.changed, (value) => parseDto(LocalNoticeSchema, value)),
}
