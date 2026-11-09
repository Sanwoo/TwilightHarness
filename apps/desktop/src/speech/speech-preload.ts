import { Type } from 'typebox'
import { parseDto, SpeechConfigureInput, SpeechTaskInput, SpeechTranscribeInput, SpeechTranscriptSchema, SpeechStatusSchema, speechChannels, type SpeechBridge } from '@workspace/shared'
import { validatedInvoke, validatedSubscribe, validatedNoInput, validatedVoid } from '../ipc/preload-invoke.ts'

export const speechBridge: SpeechBridge = {
  inspectSpeech: validatedNoInput(speechChannels.inspect, SpeechStatusSchema),
  getSpeechStatus: validatedNoInput(speechChannels.status, SpeechStatusSchema),
  configureSpeech: validatedInvoke(speechChannels.configure, SpeechConfigureInput, SpeechStatusSchema),
  chooseSpeechDirectory: validatedNoInput(speechChannels.choose, Type.Union([Type.String(), Type.Null()])),
  prepareSpeech: validatedNoInput(speechChannels.prepare, SpeechStatusSchema),
  cancelSpeechPreparation: validatedNoInput(speechChannels.cancelPreparation, SpeechStatusSchema),
  wakeSpeech: validatedVoid(speechChannels.wake, SpeechTaskInput),
  transcribeSpeech: validatedInvoke(speechChannels.transcribe, SpeechTranscribeInput, SpeechTranscriptSchema),
  cancelSpeech: validatedVoid(speechChannels.cancel, SpeechTaskInput),
  onSpeechChanged: validatedSubscribe(speechChannels.changed, (value) => parseDto(SpeechStatusSchema, value)),
}
