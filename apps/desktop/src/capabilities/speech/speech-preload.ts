import type { SpeechBridge } from '@workspace/shared'
import { parseDto } from '@workspace/shared/common'
import { speechChannels, speechMethods, SpeechStatusSchema, SpeechTaskInput } from '@workspace/shared/capabilities'
import { validatedMethods, validatedSubscribe, validatedVoid } from '../../app/ipc/preload-invoke.ts'

export const speechBridge: SpeechBridge = {
  ...validatedMethods(speechMethods),
  wakeSpeech: validatedVoid(speechChannels.wake, SpeechTaskInput),
  cancelSpeech: validatedVoid(speechChannels.cancel, SpeechTaskInput),
  onSpeechChanged: validatedSubscribe(speechChannels.changed, (value) => parseDto(SpeechStatusSchema, value)),
}
