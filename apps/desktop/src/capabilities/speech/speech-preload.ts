import { type SpeechBridge, speechChannels, speechMethods, SpeechStatusSchema, SpeechTaskInput } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'
import { validatedMethods, validatedSubscribe, validatedVoid } from '../../platform/ipc/preload-invoke.ts'

export const speechBridge: SpeechBridge = {
  ...validatedMethods(speechMethods),
  wakeSpeech: validatedVoid(speechChannels.wake, SpeechTaskInput),
  cancelSpeech: validatedVoid(speechChannels.cancel, SpeechTaskInput),
  onSpeechChanged: validatedSubscribe(speechChannels.changed, (value) => parseDto(SpeechStatusSchema, value)),
}
