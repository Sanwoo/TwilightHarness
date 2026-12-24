/**
 * Module: execution/ptc/ptc-worker-support
 * Responsibility: worker control transport, configuration parsing and nested tool RPC bridging.
 * Boundary: talks only over the host control channel and shared PTC protocol schemas.
 */
import { type JsonValue, createSerialQueue, parseDto } from '@workspace/shared/common'
import type { CodemodeTool } from '@earendil-works/pi-codemode'
import { connect, Socket } from 'node:net'
import { readJsonLines } from '../../platform/process/json-lines.ts'
import { PtcInvocationReplySchema, PtcResultChunkReplySchema, type PtcEvaluation } from './ptc-protocol.ts'

export interface PtcWorkerLimits {
  maxMessageBytes: number
  maxOldGenerationSizeMb: number
  timeoutMs: number
  maxOutputBytes: number
  maxPendingCalls: number
}

const defaultLimits: PtcWorkerLimits = {
  maxMessageBytes: 1_048_576,
  maxOldGenerationSizeMb: 512,
  timeoutMs: 120_000,
  maxOutputBytes: 131_072,
  maxPendingCalls: 128,
}

const numericArgument = (raw: string | undefined): PtcWorkerLimits => {
  const bytes = Number(raw)
  return Number.isFinite(bytes) && bytes > 0 ? { ...defaultLimits, maxMessageBytes: bytes } : defaultLimits
}

/** Parse the worker bootstrap argument as either the legacy byte limit or the full deployment limits. */
export const parseWorkerLimits = (raw: string | undefined): PtcWorkerLimits => {
  if (raw === undefined || raw.trim().length === 0) return defaultLimits
  if (!raw.trimStart().startsWith('{')) return numericArgument(raw)
  const value = JSON.parse(raw) as Partial<PtcWorkerLimits>
  return {
    maxMessageBytes: value.maxMessageBytes ?? defaultLimits.maxMessageBytes,
    maxOldGenerationSizeMb: value.maxOldGenerationSizeMb ?? defaultLimits.maxOldGenerationSizeMb,
    timeoutMs: value.timeoutMs ?? defaultLimits.timeoutMs,
    maxOutputBytes: value.maxOutputBytes ?? defaultLimits.maxOutputBytes,
    maxPendingCalls: value.maxPendingCalls ?? defaultLimits.maxPendingCalls,
  }
}

const controlPipePath = process.env['TWILIGHT_PROCESS_CONTROL_PIPE']

export interface PtcWorkerControl {
  rpc: (name: string, args: JsonValue) => Promise<unknown>
  channel: Socket
}

/** Implement the bounded JSONL control RPC used by the PTC host process. */
export const createWorkerControl = (maxBytes: number, onFatal: () => never): PtcWorkerControl => {
  const channel = controlPipePath ? connect(controlPipePath) : new Socket({ fd: 7, readable: true, writable: true })
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
  let sequence = 0
  let queuedBytes = 0
  const rpc = (name: string, args: JsonValue): Promise<unknown> => {
    const id = ++sequence
    const frame = `${JSON.stringify({ type: 'tool', id, name, args })}\n`
    const size = Buffer.byteLength(frame)
    if (size > maxBytes || queuedBytes + size > maxBytes) return Promise.reject(new Error('PTC control output limit exceeded'))
    queuedBytes += size
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject })
      channel.write(frame, (error): void => {
        queuedBytes -= size
        if (error) {
          pending.delete(id)
          reject(error)
        }
      })
    })
  }
  readJsonLines(
    channel,
    maxBytes,
    (line): void => {
      const raw = JSON.parse(line) as { type: string; id: number; result: unknown }
      const wait = pending.get(raw.id)
      if (raw.type !== 'result' || !wait) return onFatal()
      pending.delete(raw.id)
      wait.resolve(raw.result)
    },
    (): never => onFatal(),
  )
  channel.on('error', (): never => onFatal())
  channel.on('close', (): never => onFatal())
  return { rpc, channel }
}

const packageToolValue = async (data: PtcEvaluation, transfer: { id: string; bytes: number }, rpc: PtcWorkerControl['rpc'], isActive: () => boolean): Promise<JsonValue> => {
  const chunks: Buffer[] = []
  let offset = 0
  while (offset < transfer.bytes) {
    if (!isActive()) throw new Error('This evaluation has ended')
    const chunk = parseDto(PtcResultChunkReplySchema, await rpc('ptc_result_chunk', { token: data.token, transferId: transfer.id, offset }))
    if ('error' in chunk) throw new Error(chunk.error.message)
    const bytes = Buffer.from(chunk.data, 'base64')
    if (chunk.offset !== offset || !bytes.length || offset + bytes.length > transfer.bytes || chunk.done !== (offset + bytes.length === transfer.bytes)) {
      throw new Error('Program result transfer has an invalid boundary')
    }
    chunks.push(bytes)
    offset += bytes.length
  }
  return JSON.parse(Buffer.concat(chunks, transfer.bytes).toString('utf8')) as JsonValue
}

const invokeTool = async (data: PtcEvaluation, name: string, args: unknown, rpc: PtcWorkerControl['rpc'], isActive: () => boolean): Promise<JsonValue> => {
  if (!isActive() || !data.tools.includes(name)) throw new Error('This evaluation has ended or its tool was withdrawn')
  const input = (args === undefined ? {} : args) as JsonValue
  const result = parseDto(PtcInvocationReplySchema, await rpc('ptc_invoke', { token: data.token, name, args: input }))
  if ('error' in result) throw new Error(result.error.message)
  if ('value' in result) return result.value
  return packageToolValue(data, result.transfer, rpc, isActive)
}

/** Wrap the actor tool snapshot as pi-codemode tools whose calls stay serialized and authorized. */
export const createPtcTools = (data: PtcEvaluation, rpc: PtcWorkerControl['rpc'], isActive: () => boolean, maxPendingCalls: number): CodemodeTool[] => {
  const toolCalls = createSerialQueue()
  let pending = 0
  return data.tools.map((name) => ({
    name,
    execute: async (args: unknown, context): Promise<JsonValue> => {
      if (context.signal.aborted) throw new Error('This evaluation has ended or its tool was withdrawn')
      if (pending >= maxPendingCalls) throw new Error('PTC pending tool calls limit exceeded')
      pending += 1
      try {
        return (await toolCalls.run(() => invokeTool(data, name, args, rpc, isActive))) as JsonValue
      } finally {
        pending -= 1
      }
    },
  }))
}
