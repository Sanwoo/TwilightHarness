import { Type, type Static } from 'typebox'
import { LocalId } from '../common/identity.js'
import type { IpcMethod, IpcMethodsBridge } from '../common/ipc-contract.js'

export const quitChannels = { changed: 'harness:quit-preparation' } as const
export const QuitPreparationSchema = Type.Object({ requestId: LocalId, phase: Type.Enum(['prepare', 'cancel']) }, { additionalProperties: false })
export const QuitPreparationResultSchema = Type.Object(
  { requestId: LocalId, status: Type.Enum(['ready', 'blocked', 'failed']), message: Type.String({ maxLength: 300 }) },
  { additionalProperties: false },
)
export type QuitPreparation = Static<typeof QuitPreparationSchema>
export type QuitPreparationResult = Static<typeof QuitPreparationResultSchema>
export const quitMethods = {
  completeQuitPreparation: { channel: 'harness:complete-quit-preparation', input: QuitPreparationResultSchema, output: Type.Void(), voidOutput: true },
} as const satisfies Record<string, IpcMethod>
export interface QuitBridge extends IpcMethodsBridge<typeof quitMethods> {
  onQuitPreparation: (listener: (request: QuitPreparation) => void) => () => void
}
