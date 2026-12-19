/** Public facade for Host-owned Pi context compaction and committed transcript projections. */
import type { AgentMessage } from '@earendil-works/pi-agent-core'
import type { PiActorState } from './pi-actor.ts'
import type { PiResources } from './pi-resources.ts'
import { committedPiTranscript, restorePiTranscript } from './pi-recovery.ts'

export { ContextCompactionError } from './context-compaction-contract.ts'
/** Confirmed model endpoints pinned before a model-switch compaction may call the summary route. */
export type { ConfirmedCompactionRoute } from './context-compaction-contract.ts'
export { createContextCompactor } from './context-compaction-executor.ts'

/** Build the committed model-visible transcript from persisted messages and Host artifact references. */
export const modelTranscript = (resources: Pick<PiResources, 'readArtifact'>, state: PiActorState): AgentMessage[] =>
  committedPiTranscript(restorePiTranscript(state.agent, state.messages, (ref) => resources.readArtifact(state.projectId, ref)))

/** Report whether committed user or tool-result content still carries inline image parts. */
export const transcriptHasImages = (resources: Pick<PiResources, 'readArtifact'>, state: PiActorState): boolean =>
  modelTranscript(resources, state).some(
    (message) => (message.role === 'user' || message.role === 'toolResult') && Array.isArray(message.content) && message.content.some((part) => part.type === 'image'),
  )
