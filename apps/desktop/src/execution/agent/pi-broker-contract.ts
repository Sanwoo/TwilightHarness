/** Shared contracts and runtime context for the Pi broker execution boundary. */
import type { ExecutionSettings, LifecycleEvent, TaskState } from '@workspace/shared/tasks'
import type { CapabilityRole, TrustedSkills } from '../../extensions/skills/trusted-skills.ts'
import type { SkillProvider } from '../../extensions/skills/skill-provider.ts'
import type { BrowserSession } from '../../capabilities/browser/browser-session.ts'
import type { PiActor } from './pi-actor.ts'
import type { PiLifecycle } from './pi-lifecycle.ts'
import type { PiResources } from './pi-resources.ts'
import type { actorActivations } from './actor-activations.ts'
import type { ToolRegistry } from '../tools/tool-registry.ts'
import type { RetryTiming } from '../models/pi-request-retry.ts'
import type { PiModelRequests } from '../models/pi-model-requests-contract.ts'
import type { PiToolBatch } from './pi-tool-batch.ts'
import type { PiOperation, PiResponse } from '../runtime/runtime-protocol.ts'

/** Evaluation-only policy injection; never exposed to Runtime, renderer or remote commands. */
export interface PiEvaluationPolicy {
  runId?: string
  stall?: 'detect' | 'budget-only'
  requestLimit?: number
}

/** External broker operations consumed by the Runtime host. */
export interface PiBroker {
  appendEvent: (event: BrokerEvent) => Promise<void>
  prepare: () => Promise<void>
  handle: (operation: PiOperation) => Promise<PiResponse>
  close: (force?: boolean) => Promise<void>
}

/** Lifecycle facts appended by broker commits without Host-owned envelope fields. */
export type BrokerEvent = Omit<LifecycleEvent, 'namespace' | 'id' | 'sessionId' | 'turnId'>

/** Construction options accepted by one bound main or child broker. */
export interface PiBrokerOptions {
  resources: PiResources
  task: TaskState
  admit: () => Promise<void>
  signal: AbortSignal
  childId?: string | undefined
  skills?: TrustedSkills | undefined
  closeBrowser?: (() => Promise<void>) | undefined
  browserFactory?: ((signal: AbortSignal) => Promise<BrowserSession>) | undefined
  evaluation?: PiEvaluationPolicy | undefined
  lifecycle?: PiLifecycle | undefined
  registry?: ToolRegistry | undefined
  retryTiming?: RetryTiming | undefined
}

/** Mutable execution latches shared across broker requests. */
export interface BrokerFlags {
  fatal: boolean
  concluded: boolean
  prepared: boolean
  lastTime: number
  stopContinuedTurn?: string | undefined
}

/** Derived identity, configuration and latches bound to one broker lifetime. */
export interface PiBrokerContext {
  resources: PiResources
  task: TaskState
  admit: () => Promise<void>
  childId?: string | undefined
  initialChild?: TaskState['children'][number] | undefined
  builtinSkills: TrustedSkills
  skills: SkillProvider
  closing: AbortController
  signal: AbortSignal
  runId: string
  questionConfig: NonNullable<ExecutionSettings['userQuestions']>
  allowParallelInProgress: boolean
  activations: ReturnType<typeof actorActivations>
  role: CapabilityRole
  sessionId: string
  turnId: string
  actorId: string
  actorAttempt: number
  step: number
  allowedInputs: string[]
  binding: PiActor
  browserFactory?: ((signal: AbortSignal) => Promise<BrowserSession>) | undefined
  closeBrowser?: (() => Promise<void>) | undefined
  evaluation: PiEvaluationPolicy
  registry: ToolRegistry
  lifecycle: PiLifecycle
  retryTiming?: RetryTiming | undefined
  flags: BrokerFlags
  requests?: PiModelRequests | undefined
  tools?: PiToolBatch | undefined
}
