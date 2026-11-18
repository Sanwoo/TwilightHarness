import { Type } from 'typebox'
import { SpeechLanguageSchema, SpeechTranscriptSchema, speechLimits } from '@workspace/shared/capabilities'

const exact = { additionalProperties: false }
export const SpeechWorkerConfigSchema = Type.Object({ model: Type.String(), tokens: Type.String(), vad: Type.String(), library: Type.String() }, exact)
export const SpeechWorkerRequestSchema = Type.Object({ id: Type.String(), audio: Type.String({ maxLength: Math.ceil(speechLimits.audioBytes / 3) * 4 }), language: SpeechLanguageSchema }, exact)
export const SpeechWorkerResultSchema = Type.Object({ id: Type.String(), ...SpeechTranscriptSchema.properties }, exact)
