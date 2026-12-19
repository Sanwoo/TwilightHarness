/** Shared contracts and runtime state for the Pi actor scheduler. */
import type { ChildState, TaskState } from '@workspace/shared/tasks'
import type { BrowserSession } from '../../capabilities/browser/browser-session.ts'
import type { PiActor } from './pi-actor.ts'
import type { PiBroker, PiEvaluationPolicy } from './pi-broker.ts'
import type { actorActivations } from './actor-activations.ts'
import type { PiOperation, PiResponse, PiRun } from '../runtime/runtime-protocol.ts'
import type { PiResources } from './pi-resources.ts'

/** Construction options for one root-owned actor scheduler lifetime. */
export interface PiSchedulerOptions {
  releasePiAgent?: ((sessionId: string) => void) | undefined
  evaluation?: (PiEvaluationPolicy & { concurrency?: number }) | undefined
  closeBrowser?: ((task: TaskState, childId?: string) => Promise<void>) | undefined
  browser?: ((task: TaskState, childId: string | undefined, signal: AbortSignal) => Promise<BrowserSession>) | undefined
  resources: PiResources
  task: TaskState
  /** Host lifetime; accepted children inherit this signal independently of the root Turn. */
  signal: AbortSignal
  /** Ordinary Stop cancels the root's model/tools while its owner remains attached. */
  turnSignal?: AbortSignal | undefined
  onTurnIdle?: (() => void) | undefined
  admit: () => Promise<void>
  runPi: (run: PiRun, handle: (operation: PiOperation) => Promise<PiResponse>, signal: AbortSignal) => Promise<void>
}

/** One active scheduler actor abort handle and completion promise. */
export interface SchedulerRunning {
  abort: AbortController
  done: Promise<void>
}

/** Mutable latches shared across one scheduler loop and its actors. */
export interface SchedulerLatches {
  changed: PromiseWithResolvers<void>
  turnIdleReported: boolean
  mainBroker: PiBroker | undefined
}

/** Root-scoped scheduler state bound to one Host resource scope. */
export interface SchedulerRuntime {
  options: PiSchedulerOptions
  resources: PiResources
  task: TaskState
  signal: AbortSignal
  admit: () => Promise<void>
  runPi: PiSchedulerOptions['runPi']
  activations: ReturnType<typeof actorActivations>
  running: Map<string, SchedulerRunning>
  latches: SchedulerLatches
  notify: () => void
}

/** Mutable close hook shared between an actor run and its finalizer. */
export interface SchedulerCloseRef {
  close: () => Promise<void>
}

/** Identity, signals and close hook for one actor execution lifetime. */
export interface SchedulerActorRun {
  id: string
  child?: ChildState | undefined
  root: TaskState
  actor: PiActor
  abort: AbortController
  runSignal: AbortSignal
  settleOnly: boolean
  runId: string
  closeRef: SchedulerCloseRef
}
