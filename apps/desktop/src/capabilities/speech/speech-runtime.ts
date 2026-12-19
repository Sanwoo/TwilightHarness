import type { SpeechTranscribe, SpeechTranscript } from '@workspace/shared/capabilities'
import { cancelSpeech, createSpeechRuntimeState, prepareSpeechWorker, runSpeechJob, suspendSpeech, transcribeSpeech, type SpeechRuntimeOptions } from './speech-runtime-operations.ts'

export { speechNativeSupport, type SpeechRuntimeOptions } from './speech-runtime-operations.ts'

export const createSpeechRuntime = (
  options: SpeechRuntimeOptions,
): { wake: (id: string) => Promise<void>; transcribe: (input: SpeechTranscribe) => Promise<SpeechTranscript>; cancel: (id: string) => Promise<void>; suspend: () => Promise<void> } => {
  const state = createSpeechRuntimeState(options)
  return {
    wake: (id) =>
      runSpeechJob(state, id, async (signal): Promise<void> => {
        await prepareSpeechWorker(state, signal)
      }),
    transcribe: (input) => transcribeSpeech(state, input),
    cancel: (id) => cancelSpeech(state, id),
    suspend: () => suspendSpeech(state),
  }
}
