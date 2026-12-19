import type { SpeechBridge, SpeechTranscribe } from '@workspace/shared/capabilities'
import { openDurableStore } from '../../storage/durable-store.ts'
import {
  cancelSpeechModelPreparation,
  closeSpeechService,
  configureSpeech,
  createSpeechServiceRuntime,
  initialSpeechStatus,
  inspectSpeech,
  prepareSpeechModel,
  speechCacheDirectory,
  suspendSpeechService,
  transcribeSpeechService,
  validateSpeechSettings,
  wakeSpeechService,
  type SpeechSettingsState,
  type SpeechServiceOptions,
  type SpeechServiceState,
} from './speech-service-operations.ts'

export interface SpeechService {
  status: SpeechBridge['getSpeechStatus']
  inspect: SpeechBridge['inspectSpeech']
  configure: SpeechBridge['configureSpeech']
  prepare: SpeechBridge['prepareSpeech']
  cancelPreparation: SpeechBridge['cancelSpeechPreparation']
  wake: (id: string) => Promise<void>
  transcribe: (input: SpeechTranscribe) => ReturnType<SpeechBridge['transcribeSpeech']>
  cancel: (id: string) => Promise<void>
  suspend: () => Promise<void>
  close: () => Promise<void>
}

/** Persist configuration through the existing durable store; readiness always comes from actual files. */
export const openSpeechService = async (options: SpeechServiceOptions): Promise<SpeechService> => {
  const store = await openDurableStore<SpeechSettingsState>({
    directory: options.directory,
    name: 'speech',
    limit: 65536,
    initial: { revision: 0, config: { source: 'huggingface', offlineDirectory: '', language: 'auto' } },
    validate: validateSpeechSettings,
  })
  const cache = speechCacheDirectory(options.directory)
  const state: SpeechServiceState = { options, store, cache, current: initialSpeechStatus(store, cache), closed: false }
  const runtime = createSpeechServiceRuntime(state)
  return {
    status: async () => structuredClone(state.current),
    inspect: () => inspectSpeech(state),
    configure: (input) => configureSpeech(state, runtime, input),
    prepare: () => prepareSpeechModel(state, runtime),
    cancelPreparation: () => cancelSpeechModelPreparation(state),
    wake: (id) => wakeSpeechService(state, runtime, id),
    transcribe: (input) => transcribeSpeechService(state, runtime, input),
    cancel: runtime.cancel,
    suspend: () => suspendSpeechService(state, runtime),
    close: () => closeSpeechService(state, runtime),
  }
}
