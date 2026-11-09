import { Type, type Static } from 'typebox'
import { ChatScopeSchema } from '../sessions/chat.js'
import { LocalId, Revision } from '../common/local.js'

const exact = { additionalProperties: false }
export const speechLimits = { sampleRate: 16000, seconds: 60, audioBytes: 1920044, maxPending: 4, queueMs: 120000, prepareMs: 120000, inferenceMs: 120000, idleMs: 300000 } as const
export const SpeechLanguageSchema = Type.Enum(['auto', 'zh', 'en', 'ja', 'ko', 'yue'])
export type SpeechLanguage = Static<typeof SpeechLanguageSchema>
export const SpeechConfigSchema = Type.Object({ source: Type.Enum(['huggingface', 'mirror', 'offline']), offlineDirectory: Type.String({ maxLength: 32768 }), language: SpeechLanguageSchema }, exact)
export type SpeechConfig = Static<typeof SpeechConfigSchema>
export const SpeechSettingsSchema = Type.Object({ revision: Revision, config: SpeechConfigSchema }, exact)
export const SpeechStatusSchema = Type.Object(
  {
    ...SpeechSettingsSchema.properties,
    phase: Type.Enum(['unprepared', 'checking', 'downloading', 'standby', 'failed', 'cancelled', 'unsupported']),
    worker: Type.Enum(['idle', 'loading', 'ready']),
    directory: Type.String(),
    cacheDirectory: Type.String(),
    platform: Type.String(),
    stage: Type.String({ maxLength: 300 }),
    completedBytes: Type.Integer({ minimum: 0 }),
    totalBytes: Type.Integer({ minimum: 0 }),
    error: Type.Union([Type.String({ maxLength: 1000 }), Type.Null()]),
    assets: Type.Array(Type.Object({ name: Type.String(), bytes: Type.Integer(), sha256: Type.String() }, exact), { maxItems: 3 }),
  },
  exact,
)
export type SpeechStatus = Static<typeof SpeechStatusSchema>
export const SpeechConfigureInput = Type.Object({ expectedRevision: Revision, config: SpeechConfigSchema }, exact)
export const SpeechTaskInput = Type.Object({ ...ChatScopeSchema.properties, id: LocalId }, exact)
export type SpeechTask = Static<typeof SpeechTaskInput>
export const SpeechTranscribeInput = Type.Object(
  { ...SpeechTaskInput.properties, language: SpeechLanguageSchema, audio: Type.String({ minLength: 1, maxLength: Math.ceil(speechLimits.audioBytes / 3) * 4, pattern: '^[A-Za-z0-9+/]*={0,2}$' }) },
  exact,
)
export type SpeechTranscribe = Static<typeof SpeechTranscribeInput>
export const SpeechTranscriptSchema = Type.Object({ text: Type.String({ maxLength: 8000 }), audioSeconds: Type.Number({ minimum: 0, maximum: 60 }) }, exact)
export type SpeechTranscript = Static<typeof SpeechTranscriptSchema>
export const speechChannels = {
  status: 'harness:speech:status',
  inspect: 'harness:speech:inspect',
  configure: 'harness:speech:configure',
  choose: 'harness:speech:choose',
  prepare: 'harness:speech:prepare',
  cancelPreparation: 'harness:speech:cancel-preparation',
  wake: 'harness:speech:wake',
  transcribe: 'harness:speech:transcribe',
  cancel: 'harness:speech:cancel',
  changed: 'harness:speech:changed',
} as const
export interface SpeechBridge {
  getSpeechStatus: () => Promise<SpeechStatus>
  inspectSpeech: () => Promise<SpeechStatus>
  configureSpeech: (input: Static<typeof SpeechConfigureInput>) => Promise<SpeechStatus>
  chooseSpeechDirectory: () => Promise<string | null>
  prepareSpeech: () => Promise<SpeechStatus>
  cancelSpeechPreparation: () => Promise<SpeechStatus>
  wakeSpeech: (input: SpeechTask) => Promise<void>
  transcribeSpeech: (input: SpeechTranscribe) => Promise<SpeechTranscript>
  cancelSpeech: (input: SpeechTask) => Promise<void>
  onSpeechChanged: (listener: (status: SpeechStatus) => void) => () => void
}

/** The microphone emits canonical mono PCM16 WAV; reject other containers before native code. */
export const validateSpeechWav = (audio: Uint8Array): number => {
  if (audio.byteLength <= 44) throw new Error('空音频：请重新录音。')
  if (audio.byteLength > speechLimits.audioBytes) throw new Error('录音最多 60 秒。')
  const view = new DataView(audio.buffer, audio.byteOffset, audio.byteLength)
  const tag = (offset: number): string => String.fromCharCode(...audio.subarray(offset, offset + 4))
  if (
    tag(0) !== 'RIFF' ||
    tag(8) !== 'WAVE' ||
    tag(12) !== 'fmt ' ||
    tag(36) !== 'data' ||
    view.getUint32(4, true) !== audio.byteLength - 8 ||
    view.getUint32(16, true) !== 16 ||
    view.getUint16(20, true) !== 1 ||
    view.getUint16(22, true) !== 1 ||
    view.getUint32(24, true) !== 16000 ||
    view.getUint32(28, true) !== 32000 ||
    view.getUint16(32, true) !== 2 ||
    view.getUint16(34, true) !== 16 ||
    view.getUint32(40, true) !== audio.byteLength - 44 ||
    audio.byteLength % 2
  )
    throw new Error('音频格式无效：需要 16 kHz、单声道 PCM16 WAV。')
  const seconds = (audio.byteLength - 44) / 32000
  if (seconds < 0.25) throw new Error('空音频：录音不足 0.25 秒，请重新录音。')
  return seconds
}
