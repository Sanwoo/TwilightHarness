/** Shared Pi runtime contracts: options, host handle, request latch and per-activation mutable state. */
import type { Agent, StreamFn } from '@earendil-works/pi-agent-core'
import type { ModelRoute } from '@workspace/shared/capabilities'
import type { Static } from 'typebox'
import type { ToolDeclarationsSchema } from '@workspace/shared/capabilities'
import type { PiLoad, PiOperation, PiResponse } from './runtime-protocol.ts'

/** Declaration metadata materialized into registered typed proxy tools. */
export type ToolDeclaration = Static<typeof ToolDeclarationsSchema>[number]

/** Options supplied to one desktop Pi runtime activation. */
export interface PiRuntimeOptions {
  mode: 'fake' | 'real'
  request: (operation: PiOperation) => Promise<PiResponse>
  signal: AbortSignal
  partial: (text: string, requestId: string) => void
  stream?: StreamFn | undefined
}

/** Runtime host exposing one activation run. */
export interface PiRuntimeHost {
  run: () => Promise<void>
}

/** Minimal latch used before a full run state exists so main acknowledgement failures stay fatal. */
export interface PiRequestState {
  options: PiRuntimeOptions
  fatal: boolean
  stopped: boolean
}

/** Mutable state shared by Pi hooks, streaming retries and turn settlement for one activation. */
export interface PiRunState extends PiRequestState {
  loaded: PiLoad
  activeTools: string[]
  declarations: ToolDeclaration[]
  modelStream: StreamFn
  key?: string | undefined
  requestNumber: number
  requestId?: string | undefined
  stepId: string
  messagesCommitted: Promise<void>
  route?: ModelRoute | undefined
  agent?: Agent | undefined
}
