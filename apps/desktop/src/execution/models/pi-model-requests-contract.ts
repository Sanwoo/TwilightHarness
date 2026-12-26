/** Shared contracts and mutable runtime context for Pi model request preparation, admission and recovery. */
import type { AgentMessage } from '@earendil-works/pi-agent-core'
import type { CapabilityState, ModelRoute } from '@workspace/shared/capabilities'
import type { BlobRef } from '@workspace/shared/common'
import type { LifecycleEvent, TaskState, TurnOutcome } from '@workspace/shared/tasks'
import type { SkillProvider } from '../../extensions/skills/skill-provider.ts'
import type { CapabilityRole } from '../../extensions/skills/trusted-skills.ts'
import type { PiActorChange, PiActorState } from '../agent/pi-actor.ts'
import type { PiEvaluationPolicy } from '../agent/pi-broker.ts'
import type { PiLifecycle, RequestLifecycleContext } from '../agent/pi-lifecycle.ts'
import type { PiResources } from '../agent/pi-resources.ts'
import type { PiLoad, PiOperation, PiReply, PiResponse } from '../runtime/runtime-protocol.ts'
import type { RetryTiming } from './pi-request-retry.ts'

/** Minimal Host resource surface needed for request preparation, dispatch and recovery. */
export type ModelRequestResources = Pick<
  PiResources,
  | 'readArtifact'
  | 'writeArtifact'
  | 'scope'
  | 'models'
  | 'runtimeKey'
  | 'conversations'
  | 'web'
  | 'mcp'
  | 'plugins'
  | 'readImageAttachment'
  | 'requestImageAttachment'
  | 'registry'
  | 'projectSnapshot'
  | 'readTask'
  | 'readTaskVersion'
  | 'revision'
  | 'verifyChatInput'
  | 'buildChatContext'
>

/** Lifecycle facts appended by model request state transitions without Host-owned envelope fields. */
export type ModelRequestEvent = Omit<LifecycleEvent, 'namespace' | 'id' | 'sessionId' | 'turnId'>

/** Host callbacks and identity bindings supplied by the owning Pi broker. */
export interface ModelRequestOptions {
  resources: ModelRequestResources
  task: TaskState
  childId?: string | undefined
  initialChild?: TaskState['children'][number] | undefined
  actorId: string
  actorAttempt: number
  sessionId: string
  turnId: string
  runId: string
  signal: AbortSignal
  skills: SkillProvider
  role: CapabilityRole
  lifecycle: PiLifecycle
  evaluation: PiEvaluationPolicy
  retryTiming?: RetryTiming | undefined
  state: () => PiActorState
  save: (update: (value: PiActorState) => PiActorChange, event?: ModelRequestEvent, beforeCommit?: () => void) => Promise<PiActorState>
  record: (event: ModelRequestEvent) => Promise<void>
  gate: (completedStep?: boolean) => Promise<void>
  permissions: () => { file: boolean; browser: boolean }
  capabilities: () => Promise<CapabilityState>
  transcript: (value: PiActorState) => AgentMessage[]
  blob: (text: string) => BlobRef
  segments: (text: string) => BlobRef[]
  blocked: () => Promise<PiReply>
  cancellationOutcome: () => TurnOutcome
}

/** Inputs returned to a fresh Runtime load, including newly delivered Inbox entries. */
export interface LoadInputs extends Pick<PiLoad, 'context' | 'entryMode' | 'prompt' | 'promptMessages'> {
  inputIds: string[]
  contextChanged: boolean
}

/** Result of collecting steering inputs at a Step boundary. */
export type StepInputs = { kind: 'ready'; steering: NonNullable<PiReply['steering']>; inputIds: string[] } | { kind: 'blocked'; reply: PiReply }

/** Mutable per-broker state shared by request handlers and compaction listeners. */
export interface ModelRequestContext extends ModelRequestOptions {
  preparedModel: ModelRoute | undefined
  requestRoutes: Map<string, ModelRoute>
  selectedInputs: Set<string>
  pendingInboxMessages: NonNullable<PiReply['steering']>
  recovery: Promise<Awaited<ReturnType<PiLifecycle['requestError']>>> | undefined
}

/** Public request API exposed to the Pi broker for admission, dispatch, boundaries and lifecycle. */
export interface PiModelRequests {
  prepareModel: () => Promise<void>
  lifecycleContext: (context?: AgentMessage[], attemptId?: string) => RequestLifecycleContext
  admit: (operation: Extract<PiOperation, { kind: 'request' }>) => Promise<PiReply>
  requestError: (operation: Extract<PiOperation, { kind: 'request-error' }>) => Promise<PiReply>
  dispatch: (operation: Extract<PiOperation, { kind: 'dispatch' }>) => Promise<PiReply>
  credentials: () => Promise<PiResponse>
  prepareLoadInputs: () => Promise<LoadInputs>
  prepareStepInputs: (allowInbox: boolean) => Promise<StepInputs>
  commitMessage: (operation: Extract<PiOperation, { kind: 'message' }>, message: AgentMessage) => Promise<boolean>
  rejectOutput: (requestId: string) => Promise<void>
  recovering: () => boolean
  stopObserving: () => void
  drain: () => Promise<void>
}
