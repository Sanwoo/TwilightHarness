/**
 * Module: execution/agent/pi-tool-batch-state
 * Responsibility: shared mutable state for one admitted Pi tool batch and its tool resources.
 * Boundary: commits and authorization remain host callbacks; state holds only batch-local coordination.
 */
import type { BrowserSession } from '../../capabilities/browser/browser-session.ts'
import type { PiReply } from '../runtime/runtime-protocol.ts'
import type { Call, ToolExecutionOptions } from '../tools/pi-tool-execution.ts'
import type { ToolDefinition } from '../tools/tool-registry.ts'
import { createToolResources } from '../tools/tool-resources.ts'
import type { ToolBatchOptions } from './pi-tool-batch.ts'

/** Durable intent identity bound to one admitted tool call. */
export interface ToolBatchIntent {
  id: string
  name: string
  args: string
}

/** Mutable batch coordination state shared by intent, preparation and execution helpers. */
export interface ToolBatchState {
  options: ToolBatchOptions
  browser: { current?: BrowserSession | undefined }
  intents: Map<string, ToolBatchIntent>
  stepTools: ReadonlyMap<string, ToolDefinition> | undefined
  calls: Call[]
  batch: Promise<void> | undefined
  batchActive: boolean
  stoppedBatch: boolean
  results: Map<string, PiReply>
  attachments: ReturnType<typeof createToolResources>
  toolExecution: ToolExecutionOptions
}

/** Create initial idle batch state and per-profile tool resources. */
export const createToolBatchState = (options: ToolBatchOptions): ToolBatchState => {
  const attachments = createToolResources(options.resources, options.task.projectId, () => options.permissions().file)
  return {
    options,
    browser: {},
    intents: new Map(),
    stepTools: undefined,
    calls: [],
    batch: undefined,
    batchActive: false,
    stoppedBatch: false,
    results: new Map(),
    attachments,
    toolExecution: { ...options, attachments },
  }
}
