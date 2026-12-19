import { Type, type Static } from 'typebox'
import type { IpcMethod, IpcMethodsBridge } from '../common/ipc-contract.js'
import { LocalId, Revision } from '../common/identity.js'
import { ChatScopeSchema } from '../sessions/chat.js'

const exact = { additionalProperties: false }
const pcm = { sampleRate: 16000, channels: 1, bitsPerSample: 16, headerBytes: 44 } as const
export const speechFormat = {
  ...pcm,
  bytesPerSample: pcm.bitsPerSample / 8,
  blockAlign: (pcm.channels * pcm.bitsPerSample) / 8,
  bytesPerSecond: (pcm.sampleRate * pcm.channels * pcm.bitsPerSample) / 8,
  sampleScale: 2 ** (pcm.bitsPerSample - 1),
} as const
const maximumSeconds = 60
export const speechLimits = {
  sampleRate: speechFormat.sampleRate,
  seconds: maximumSeconds,
  audioBytes: speechFormat.headerBytes + maximumSeconds * speechFormat.bytesPerSecond,
  maxPending: 4,
  queueMs: 120000,
  prepareMs: 120000,
  inferenceMs: 120000,
  idleMs: 300000,
} as const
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
export const SpeechTranscriptSchema = Type.Object({ text: Type.String({ maxLength: 8000 }), audioSeconds: Type.Number({ minimum: 0, maximum: speechLimits.seconds }) }, exact)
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
export const speechMethods = {
  getSpeechStatus: { channel: speechChannels.status, input: Type.Object({}, exact), output: SpeechStatusSchema, noInput: true },
  inspectSpeech: { channel: speechChannels.inspect, input: Type.Object({}, exact), output: SpeechStatusSchema, noInput: true },
  configureSpeech: { channel: speechChannels.configure, input: SpeechConfigureInput, output: SpeechStatusSchema },
  chooseSpeechDirectory: { channel: speechChannels.choose, input: Type.Object({}, exact), output: Type.Union([Type.String(), Type.Null()]), noInput: true },
  prepareSpeech: { channel: speechChannels.prepare, input: Type.Object({}, exact), output: SpeechStatusSchema, noInput: true },
  cancelSpeechPreparation: { channel: speechChannels.cancelPreparation, input: Type.Object({}, exact), output: SpeechStatusSchema, noInput: true },
  transcribeSpeech: { channel: speechChannels.transcribe, input: SpeechTranscribeInput, output: SpeechTranscriptSchema },
} as const satisfies Record<string, IpcMethod>
export type SpeechBridge = IpcMethodsBridge<typeof speechMethods> & {
  wakeSpeech: (input: SpeechTask) => Promise<void>
  cancelSpeech: (input: SpeechTask) => Promise<void>
  onSpeechChanged: (listener: (status: SpeechStatus) => void) => () => void
}

const wavTag = (audio: Uint8Array, offset: number): string => String.fromCharCode(...audio.subarray(offset, offset + 4))

const wavTagsValid = (audio: Uint8Array): boolean => wavTag(audio, 0) === 'RIFF' && wavTag(audio, 8) === 'WAVE' && wavTag(audio, 12) === 'fmt ' && wavTag(audio, 36) === 'data'

const wavFormatValid = (view: DataView): boolean =>
  view.getUint32(16, true) === 16 &&
  view.getUint16(20, true) === 1 &&
  view.getUint16(22, true) === speechFormat.channels &&
  view.getUint32(24, true) === speechFormat.sampleRate &&
  view.getUint32(28, true) === speechFormat.bytesPerSecond &&
  view.getUint16(32, true) === speechFormat.blockAlign &&
  view.getUint16(34, true) === speechFormat.bitsPerSample

const wavDataValid = (audio: Uint8Array, view: DataView): boolean =>
  view.getUint32(4, true) === audio.byteLength - 8 && view.getUint32(40, true) === audio.byteLength - speechFormat.headerBytes && audio.byteLength % speechFormat.blockAlign === 0

/** The microphone emits canonical mono PCM16 WAV; reject other containers before native code. */
export const validateSpeechWav = (audio: Uint8Array): number => {
  if (audio.byteLength <= speechFormat.headerBytes) throw new Error('空音频：请重新录音。')
  if (audio.byteLength > speechLimits.audioBytes) throw new Error('录音最多 60 秒。')
  const view = new DataView(audio.buffer, audio.byteOffset, audio.byteLength)
  if (!wavTagsValid(audio) || !wavFormatValid(view) || !wavDataValid(audio, view)) throw new Error('音频格式无效：需要 16 kHz、单声道 PCM16 WAV。')
  const seconds = (audio.byteLength - speechFormat.headerBytes) / speechFormat.bytesPerSecond
  if (seconds < 0.25) throw new Error('空音频：录音不足 0.25 秒，请重新录音。')
  return seconds
}
