import { randomUUID } from 'node:crypto'
import type { CapabilityState, TaskState, ToolResult } from '@workspace/shared'
import { parseDto } from '@workspace/shared/common'
import type { AgentMessage } from '@earendil-works/pi-agent-core'
import { PiReplySchema, type PiOperation, type PiReply } from '../runtime/runtime-protocol.ts'
import { bindPiToolContext } from '../tools/pi-tool-context.ts'
import { preparePiTool, dispatchPiTool, completePiTool, type ToolExecutionOptions, type Call, type PreparedTool } from '../tools/pi-tool-execution.ts'
import type { BuiltinContext, BuiltinEffects } from '../tools/pi-builtin-execution.ts'
import { toolReply as reply } from '../tools/pi-content-tools.ts'
import { concurrencySafe, toolFailure, type ToolDefinition } from '../tools/tool-registry.ts'
import { executeToolBatch } from '../tools/tool-scheduler.ts'
import { createToolResources } from '../tools/tool-resources.ts'
import { samePiArguments } from './pi-recovery.ts'
import type { BrowserSession } from '../../capabilities/browser/browser-session.ts'

interface ToolBatchOptions
  extends
    Omit<ToolExecutionOptions, 'attachments'>,
    Pick<BuiltinContext, 'rootState' | 'permissions' | 'skills' | 'step' | 'actorId' | 'actorAttempt' | 'activations' | 'childId' | 'questionConfig' | 'allowParallelInProgress'> {
  runId: string
  capabilities: () => Promise<CapabilityState>
  browserFactory?: (signal: AbortSignal) => Promise<BrowserSession>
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
  const {
    resources,
    task,
    state,
    save,
    gate,
    signal,
    corrections,
    role,
    allowedInputs,
    blob,
    sessionId,
    turnId,
    registry,
    permits,
    lifecycleContext,
    rootState,
    permissions,
    skills,
    step,
    actorId,
    actorAttempt,
    activations,
    childId,
    questionConfig,
    allowParallelInProgress,
    runId,
    capabilities,
    browserFactory,
  } = options
  const browser: { current?: BrowserSession } = {}
  const intents = new Map<string, { id: string; name: string; args: string }>()
  let stepTools: ReadonlyMap<string, ToolDefinition> | undefined
  let calls: Call[] = []
  let batch: Promise<void> | undefined
  let batchActive = false
  let stoppedBatch = false
  const results = new Map<string, PiReply>()
  const attachments = createToolResources(resources, task.projectId, () => permissions().file)
  const ensureIntent = async (call: Call): Promise<{ id: string; name: string; args: string }> => {
    const existing = intents.get(call.id)
    if (existing) {
      if (existing.name !== call.name || !samePiArguments(existing.args, call.arguments)) throw new Error('Tool call identity reused')
      return existing
    }
    const previous = state().tools.find((tool) => {
      if (tool.actorId !== actorId || tool.attempt !== actorAttempt) return false
      const old = JSON.parse(resources.readArtifact(task.projectId, tool.intent)) as PiOperation
      return old.kind === 'intent' && old.callId === call.id
    })
    const args = JSON.stringify(call.arguments)
    if (previous) {
      const old = JSON.parse(resources.readArtifact(task.projectId, previous.intent)) as Extract<PiOperation, { kind: 'intent' }>
      if (old.name !== call.name || !samePiArguments(old.args, call.arguments)) throw new Error('Tool call identity reused')
      const intent = { id: previous.id, name: call.name, args }
      intents.set(call.id, intent)
      return intent
    }
    const intent = { id: randomUUID(), name: call.name, args }
    const ref = blob(JSON.stringify({ kind: 'intent', callId: call.id, name: call.name, args }))
    const sourceIndex = calls.findIndex((entry) => entry.id === call.id)
    const later = new Set(
      sourceIndex < 0
        ? []
        : calls.slice(sourceIndex + 1).flatMap((entry) => {
            const intent = intents.get(entry.id)
            return intent ? [intent.id] : []
          }),
    )
    await save((value) => {
      const position = value.tools.findIndex((row) => later.has(row.id))
      const row: TaskState['tools'][number] = {
        id: intent.id,
        actorId,
        attempt: actorAttempt,
        ...(call.parentCallId ? { rootCallId: call.rootCallId, parentCallId: call.parentCallId } : {}),
        timing: { runId, startedAt: Date.now() },
        intent: ref,
        result: null,
      }
      return { ...value, tools: position < 0 ? [...value.tools, row] : [...value.tools.slice(0, position), row, ...value.tools.slice(position)], control: { ...value.control!, in_flight: true } }
    })
    intents.set(call.id, intent)
    return intent
  }
  const prepareTool = async (call: Call, skip = false): Promise<PreparedTool> => {
    const callSignal = call.signal ? AbortSignal.any([signal, call.signal]) : signal
    const intent = await ensureIntent(call)
    const tool = stepTools?.get(call.name)
    const effects: BuiltinEffects = { sources: [], draft: null, invalidDraft: false }
    const scope = Symbol(call.id)
    const nested = { accepting: false, work: Promise.resolve() }
    const context = bindPiToolContext({
      builtin: {
        resources,
        allowParallelInProgress,
        task,
        allowedInputs,
        blob,
        corrections,
        state,
        rootState,
        save,
        gate,
        permissions,
        skills,
        role,
        step,
        actorId,
        actorAttempt,
        activations,
        callId: call.id,
        childId,
        signal: callSignal,
        questionConfig,
      },
      sessionId,
      turnId,
      call,
      intent,
      tool,
      effects,
      scope,
      registry,
      stepTools,
      attachments,
      browser,
      browserFactory,
      permits,
      lifecycleContext,
      invoke: (name, args, invocationSignal) => {
        // A default-exclusive transport can invoke admitted tools through this same pipeline.
        // Parallel parents cannot introduce an exclusive operation across a sibling barrier.
        if (!nested.accepting || concurrencySafe(tool, call.arguments)) return Promise.resolve(toolFailure('TOOL_POLICY_REJECTED', 'Nested dispatch requires an active exclusive parent'))
        const work = nested.work.then(async (): Promise<ToolResult> => {
          const child = await prepareTool({
            id: randomUUID(),
            name,
            arguments: args,
            rootCallId: context.rootCallId,
            parentCallId: call.id,
            signal: AbortSignal.any([callSignal, ...(invocationSignal ? [invocationSignal] : [])]),
          })
          try {
            const outcome = await dispatch(child)
            const recorded = (await complete(child, outcome)).result!
            // A program receives the full value only after its bounded replay record is durable.
            return recorded.error || outcome.value === undefined ? recorded : { ...recorded, value: outcome.value }
          } finally {
            child.release()
          }
        })
        nested.work = work.then((): void => {})
        return work
      },
    })
    const prepared: PreparedTool = { call, intent, tool, args: call.arguments, context, scope, effects, executed: false, nested, release: (): void => {} }
    return preparePiTool(prepared, skip, { ...toolExecution, childId, actorId, actorAttempt, rootState, capabilities, questionConfig, stopped: () => stoppedBatch })
  }

  const toolExecution: ToolExecutionOptions = { ...options, attachments }
  const dispatch = (prepared: PreparedTool): Promise<ToolResult> => dispatchPiTool(prepared, toolExecution)
  const complete = async (prepared: PreparedTool, outcome: ToolResult): Promise<PiReply> => {
    const output = await completePiTool(prepared, outcome, toolExecution)
    results.set(prepared.call.id, output)
    stoppedBatch ||= output.stop
    prepared.release()
    return output
  }
  const runBatch = (): Promise<void> => {
    if (batch) return batch
    batchActive = true
    const prepared = new Map<string, PreparedTool>()
    batch = executeToolBatch(calls, {
      signal,
      limit: resources.executionSettings?.().settings.maxParallelToolCalls ?? 4,
      stopped: () => stoppedBatch,
      parallel: (call) => concurrencySafe(stepTools?.get(call.name), call.arguments),
      prepare: async (call) => {
        const entry = await prepareTool(call)
        prepared.set(call.id, entry)
        return entry
      },
      dispatch,
      complete: async (call, outcome): Promise<void> => {
        await complete(prepared.get(call.id)!, outcome)
      },
      skip: async (call) => {
        const entry = await prepareTool(call, true)
        prepared.set(call.id, entry)
        return entry.immediate!
      },
    }).finally((): void => {
      batchActive = false
      prepared.forEach((entry) => entry.release())
    })
    return batch
  }
  const readResult = async (callId: string): Promise<PiReply> => {
    if (batch) await batch
    const intent = intents.get(callId)
    const recorded = intent ? state().tools.find((tool) => tool.id === intent.id) : undefined
    // A durable result is the only ACK retry source, including after cancellation.
    if (recorded?.result) return parseDto(PiReplySchema, JSON.parse(resources.readArtifact(task.projectId, recorded.result)) as unknown)
    return reply('No committed result for this call', true, true)
  }
  const execute = async (callId: string): Promise<PiReply> => {
    if (!calls.some((call) => call.id === callId)) return reply('Tool call is outside the admitted assistant batch', true, true)
    await runBatch()
    return readResult(callId)
  }
  return {
    pinStepTools: (enabled) => {
      stepTools = registry.snapshot(enabled)
      return [...stepTools.values()]
    },
    admitIntent: async (operation, enabled) => {
      if (batch && results.size && !calls.some((call) => call.id === operation.callId)) {
        await batch
        calls = []
        batch = undefined
        stoppedBatch = false
      }
      const args: unknown = JSON.parse(operation.args)
      const planned = calls.find((call) => call.id === operation.callId)
      if (calls.length && (!planned || planned.name !== operation.name || !samePiArguments(JSON.stringify(planned.arguments), args)))
        throw new Error('Tool call is outside the admitted assistant batch')
      if (!registry.get(operation.name)) return { ...reply('Unregistered tool', false, true), result: toolFailure('UNKNOWN_TOOL', `Unknown tool "${operation.name}"`) }
      await ensureIntent({ id: operation.callId, name: operation.name, arguments: args })
      if (!calls.length) {
        calls = [{ id: operation.callId, name: operation.name, arguments: args }]
        batch = undefined
        stoppedBatch = false
      }
      stepTools ??= registry.snapshot(enabled)
      return reply('Intent committed')
    },
    beforeMessage: async (message): Promise<void> => {
      if (message.role === 'toolResult' && calls.length) await runBatch()
    },
    acceptAssistant: async (message): Promise<void> => {
      if (batch) await batch
      calls = message.content.flatMap((part): Call[] => (part.type === 'toolCall' ? [{ id: part.id, name: part.name, arguments: part.arguments }] : []))
      batch = undefined
      stoppedBatch = false
    },
    execute,
    readResult,
    active: () => batchActive,
    drain: async (): Promise<void> => {
      if (batch) await batch
    },
    closeBrowser: async (): Promise<void> => {
      await browser.current?.close()
    },
  }
}
