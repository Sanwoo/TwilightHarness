/** PTC program RPC broker: readiness handoff, result chunking, completion and tool invocation bridge. */
import { parseDto, type JsonValue } from '@workspace/shared/common'
import { type PtcSettings, type ToolResult } from '@workspace/shared/capabilities'
import { randomUUID } from 'node:crypto'
import { PtcCompletionSchema, PtcInvocationSchema, PtcResultChunkInputSchema, type PtcEvaluation } from './ptc-protocol.ts'
import type { Environment, Evaluation } from './ptc-types.ts'

const nextPtcEvaluation = async (environment: Environment, rpcSignal: AbortSignal): Promise<PtcEvaluation | null> => {
  if (environment.next) throw new Error('Duplicate program readiness')
  if (environment.closing || rpcSignal.aborted) return null
  const active = environment.active
  if (active && !active.settled && !active.dispatched) {
    active.dispatched = true
    return active.data
  }
  return await new Promise<PtcEvaluation | null>((resolve) => {
    const finish = (data: PtcEvaluation | null): void => {
      rpcSignal.removeEventListener('abort', abort)
      environment.next = undefined
      resolve(data)
    }
    const abort = (): void => finish(null)
    environment.next = finish
    rpcSignal.addEventListener('abort', abort, { once: true })
    if (rpcSignal.aborted) abort()
  })
}

const requireActiveEvaluation = (environment: Environment): Evaluation => {
  const active = environment.active
  if (!active || active.settled || active.completed || !active.dispatched) throw new Error('Program traffic arrived outside its active evaluation')
  active.signal.throwIfAborted()
  active.guard()
  return active
}

const readPtcResultChunk = (config: PtcSettings, active: Evaluation, raw: unknown): JsonValue => {
  const request = parseDto(PtcResultChunkInputSchema, raw)
  const transfer = active.transfer
  if (request.token !== active.data.token || !transfer || request.transferId !== transfer.id || request.offset !== transfer.offset)
    throw new Error('Program result transfer is unavailable or out of sequence')
  const end = Math.min(transfer.buffer.length, transfer.offset + Math.floor((config.maxMessageBytes - 1024) / 4) * 3)
  const response = { offset: transfer.offset, data: transfer.buffer.subarray(transfer.offset, end).toString('base64'), done: end === transfer.buffer.length }
  transfer.offset = end
  if (response.done) active.transfer = undefined
  return response
}

const handlePtcOutputLimit = (active: Evaluation, raw: unknown): JsonValue => {
  const notice = parseDto(PtcCompletionSchema, raw)
  if (notice.token !== active.data.token) throw new Error('Output limit belongs to another evaluation')
  active.finish({ error: { kind: 'output-limit', message: 'Program output limit exceeded; retained state was cleared' } }, true)
  return null
}

const handlePtcCompletion = (active: Evaluation, raw: unknown): JsonValue => {
  const completion = parseDto(PtcCompletionSchema, raw)
  if (completion.token !== active.data.token) throw new Error('Completion belongs to another evaluation')
  const { logs, ...outcome } = completion
  logs?.forEach((text): void => active.admit(text, false))
  active.completed = true
  const clear = completion.error?.kind === 'output-limit' || completion.error?.kind === 'timeout'
  setImmediate((): void => active.finish(outcome, clear))
  return null
}

const packagePtcToolValue = (config: PtcSettings, active: Evaluation, toolName: string, value: JsonValue): JsonValue => {
  if (toolName === 'glob' || toolName === 'grep') {
    const buffer = Buffer.from(JSON.stringify(value))
    if (buffer.length + 1024 > config.maxMessageBytes) {
      active.transfer = { id: randomUUID(), buffer, offset: 0 }
      return { transfer: { id: active.transfer.id, bytes: buffer.length } }
    }
  }
  return { value }
}

const invokeActivePtcTool = async (environment: Environment, active: Evaluation, name: string, args: unknown): Promise<ToolResult | undefined> => {
  const outcome = await active.context.invoke(name, args, active.signal)
  active.signal.throwIfAborted()
  active.guard()
  if (active.settled || active.completed || environment.active !== active) throw new Error('Program evaluation ended before tool delivery')
  active.calls.completed++
  if (outcome.error) active.calls.failed++
  const references = outcome.content.filter((part) => part.type !== 'text')
  if (active.content.length + references.length > 99) {
    active.finish({ error: { kind: 'output-limit', message: 'Too many program content references' } }, true)
    return undefined
  }
  active.content.push(...references)
  return outcome
}

const handlePtcToolCall = async (environment: Environment, config: PtcSettings, active: Evaluation, raw: unknown): Promise<JsonValue> => {
  const call = parseDto(PtcInvocationSchema, raw)
  if (call.token !== active.data.token || !active.data.tools.includes(call.name)) throw new Error('Program requested a tool outside its actor snapshot')
  if (active.transfer) throw new Error('Consume the pending program result before invoking another tool')
  const outcome = await invokeActivePtcTool(environment, active, call.name, call.args)
  if (!outcome) return null
  if (outcome.error) return { error: outcome.error }
  return packagePtcToolValue(config, active, call.name, outcome.value ?? null)
}

/** Dispatch one program RPC frame and convert protocol failures into bounded errors. */
export const invokePtcRpc = async (environment: Environment, config: PtcSettings, name: string, raw: unknown, rpcSignal: AbortSignal): Promise<JsonValue> => {
  try {
    if (name === 'ptc_next') return await nextPtcEvaluation(environment, rpcSignal)
    const active = requireActiveEvaluation(environment)
    if (name === 'ptc_result_chunk') return readPtcResultChunk(config, active, raw)
    if (name === 'ptc_output_limit') return handlePtcOutputLimit(active, raw)
    if (name === 'ptc_complete') return handlePtcCompletion(active, raw)
    return await handlePtcToolCall(environment, config, active, raw)
  } catch (error: unknown) {
    environment.active?.finish({ error: { kind: 'protocol', message: (error instanceof Error ? error.message : String(error)).slice(0, 2000) } }, true)
    throw error
  }
}
