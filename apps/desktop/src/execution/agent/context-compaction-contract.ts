/** Shared contracts, resource slices and error type for Host-owned Pi context compaction. */
import type { AgentMessage } from '@earendil-works/pi-agent-core'
import type { normalizeContext } from '@earendil-works/pi-ai'
import type { ModelRoute } from '@workspace/shared/capabilities'
import type { BlobRef } from '@workspace/shared/common'
import type { CompactionEvent, resolveCompactionPolicy } from '@workspace/shared/tasks'
import { LocalOperationError } from '../../kernel/errors/domain-error.ts'
import type { PiActorChange, PiActorState } from './pi-actor.ts'
import type { PiResources } from './pi-resources.ts'

/** Minimal storage, model and runtime resource surface required by context compaction. */
export type CompactionResources = Pick<
  PiResources,
  'readArtifact' | 'writeArtifact' | 'scope' | 'models' | 'runtimeKey' | 'readImageAttachment' | 'requestImageAttachment' | 'registry' | 'projectSnapshot' | 'plugins'
>

/** Resolved token budgets and retry limits for one model route. */
export type ResolvedCompactionPolicy = ReturnType<typeof resolveCompactionPolicy>

/** Error raised when a compaction attempt is cancelled or cannot safely replace context. */
export class ContextCompactionError extends LocalOperationError {}

/** Host callbacks and identity bindings supplied by the caller owning a compaction transaction. */
export interface CompactionHost {
  resources: CompactionResources
  state: () => PiActorState
  save: (update: (state: PiActorState) => PiActorChange, beforeCommit?: () => void) => Promise<PiActorState>
  boundary: () => Promise<void>
  signal: AbortSignal
  sessionId: string
  turnId: string
  actorId: string
}

/** Confirmed model endpoints pinned before a model-switch compaction may call the summary route. */
export interface ConfirmedCompactionRoute {
  provider: string
  model: string
  baseURL: string
  api: string
  summary: { provider: string; model: string; baseURL?: string; api?: string }
}

/** Derived helpers shared by compaction transaction stages. */
export interface CompactionExecutionContext extends CompactionHost {
  blob: (text: string) => BlobRef
  segments: (text: string) => BlobRef[]
  check: () => void
}

/** Mutable transaction facts published together with one compaction event. */
export interface CompactionTransaction {
  event: CompactionEvent
  messages: AgentMessage[]
  expectedContext: string
  expectedCursor: number
  expectedMessages: number
}

/** One summary attempt plan validated against the current model route and context budget. */
export interface SummaryPlan {
  start: number
  end: number
  selected: AgentMessage[]
  route: ModelRoute
  summaryModel: ModelRoute
  summaryContext: ReturnType<typeof normalizeContext>
  requestId: string
  requestContext: BlobRef[]
  maxTokens: number
  summaryTarget: { provider: string; model: string }
  assertSummaryRoute: () => void
}
