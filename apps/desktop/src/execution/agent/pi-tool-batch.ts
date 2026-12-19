import type { AgentMessage } from '@earendil-works/pi-agent-core'
import type { CapabilityState } from '@workspace/shared/capabilities'
import type { BrowserSession } from '../../capabilities/browser/browser-session.ts'
import type { PiOperation, PiReply } from '../runtime/runtime-protocol.ts'
import type { BuiltinContext } from '../tools/pi-builtin-execution.ts'
import type { ToolExecutionOptions } from '../tools/pi-tool-execution.ts'
import type { ToolDefinition } from '../tools/tool-registry.ts'
import { acceptAssistantMessage, admitToolIntent, beforeBatchMessage, closeBatchBrowser, drainToolBatch, executeToolCall, pinStepTools, readToolResult } from './pi-tool-batch-runtime.ts'
import { createToolBatchState } from './pi-tool-batch-state.ts'

/** Options binding one admitted tool batch to its host callbacks and per-call resources. */
export interface ToolBatchOptions
  extends
    Omit<ToolExecutionOptions, 'attachments'>,
    Pick<BuiltinContext, 'rootState' | 'permissions' | 'skills' | 'step' | 'actorId' | 'actorAttempt' | 'activations' | 'childId' | 'questionConfig' | 'allowParallelInProgress'> {
  runId: string
  capabilities: () => Promise<CapabilityState>
  browserFactory?: ((signal: AbortSignal) => Promise<BrowserSession>) | undefined
}
export interface PiToolBatch {
  pinStepTools: (enabled: string[]) => readonly ToolDefinition[]
  admitIntent: (operation: Extract<PiOperation, { kind: 'intent' }>, enabled: string[]) => Promise<PiReply>
  beforeMessage: (message: AgentMessage) => Promise<void>
  acceptAssistant: (message: Extract<AgentMessage, { role: 'assistant' }>) => Promise<void>
  execute: (callId: string) => Promise<PiReply>
  readResult: (callId: string) => Promise<PiReply>
  active: () => boolean
  drain: () => Promise<void>
  closeBrowser: () => Promise<void>
}
/** Own batch admission, nested dispatch and durable acknowledgements; commits/authorization remain host callbacks. */
export const createPiToolBatch = (options: ToolBatchOptions): PiToolBatch => {
  const state = createToolBatchState(options)
  return {
    pinStepTools: (enabled) => pinStepTools(state, enabled),
    admitIntent: (operation, enabled) => admitToolIntent(state, operation, enabled),
    beforeMessage: (message) => beforeBatchMessage(state, message),
    acceptAssistant: (message) => acceptAssistantMessage(state, message),
    execute: (callId) => executeToolCall(state, callId),
    readResult: (callId) => readToolResult(state, callId),
    active: () => state.batchActive,
    drain: () => drainToolBatch(state),
    closeBrowser: () => closeBatchBrowser(state),
  }
}
