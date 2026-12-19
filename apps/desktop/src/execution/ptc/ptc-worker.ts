import { type JsonValue, createSerialQueue, parseDto } from '@workspace/shared/common'
import { AsyncLocalStorage } from 'node:async_hooks'
import { createRequire } from 'node:module'
import { Socket } from 'node:net'
import { resolve } from 'node:path'
import { start, type REPLServer } from 'node:repl'
import { PassThrough, Writable } from 'node:stream'
import { Script, constants, createContext, type Context } from 'node:vm'
import { Value } from 'typebox/value'
import { readJsonLines } from '../../platform/process/json-lines.ts'
import { PtcEvaluationSchema, PtcInvocationReplySchema, PtcResultChunkReplySchema, type PtcCompletion, type PtcEvaluation } from './ptc-protocol.ts'
import { processTopLevelAwait } from './ptc-script-await.ts'

// This bootstrap runs only in the primary runtime's supervised Node process. VM/REPL contexts are evaluators, never sandboxes.
const maxBytes = Number(process.argv[2])
const channel = new Socket({ fd: 7, readable: true, writable: true })
const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
const evaluations = new AsyncLocalStorage<{ token: string; active: boolean; reject?: ((error: Error) => void) | undefined }>()
const toolCalls = createSerialQueue()
let activeOutput: { token: string; bytes: number; limit: number; overflowed: boolean } | undefined
let sequence = 0
let queuedBytes = 0
let context: Context | undefined
let repl: REPLServer | undefined
let activeTools: readonly string[] = []
const nativeChdir = process.chdir.bind(process)
const nativeExit = process.exit.bind(process)
const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) => ['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR'].includes(name)))
Object.keys(process.env).forEach((key) => {
  delete process.env[key]
})
Object.assign(process.env, environment)
Object.defineProperty(process, 'env', { value: Object.create(null), writable: true, configurable: true })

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
// Synchronous writers must be metered before Node buffers a flood without yielding to the host.
;[process.stdout, process.stderr].forEach((stream): void => {
  const write = stream.write.bind(stream)
  stream.write = (chunk: string | Uint8Array, encoding?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void): boolean => {
    const output = activeOutput
    if (output) {
      const size = typeof chunk === 'string' ? Buffer.byteLength(chunk, typeof encoding === 'string' ? encoding : undefined) : chunk.byteLength
      if (output.overflowed || output.bytes + size > output.limit - Math.min(4096, Math.floor(output.limit / 4))) {
        if (!output.overflowed) {
          output.overflowed = true
          void rpc('ptc_output_limit', { token: output.token }).catch((): void => {})
        }
        throw new Error('PTC output limit exceeded')
      }
      output.bytes += size
    }
    return typeof encoding === 'function' ? write(chunk, encoding) : write(chunk, encoding, callback)
  }
})
readJsonLines(
  channel,
  maxBytes,
  (line): void => {
    const raw = JSON.parse(line) as { type: string; id: number; result: unknown }
    const wait = pending.get(raw.id)
    if (raw.type !== 'result' || !wait) return nativeExit(72)
    pending.delete(raw.id)
    wait.resolve(raw.result)
  },
  (): never => nativeExit(72),
)
channel.on('error', (): never => nativeExit(72))
channel.on('close', (): never => nativeExit(72))

class ToolCallError extends Error {
  readonly code: string
  readonly toolName: string
  constructor(name: string, code: string, message: string) {
    super(message)
    this.name = 'ToolCallError'
    this.code = code
    this.toolName = name
  }
}
// Accept plain JSON from any evaluator realm without invoking accessors or silently dropping values.
const assertPlainJsonObject = (value: object): void => {
  const prototype: object | null = Object.getPrototypeOf(value)
  if (!Array.isArray(value) && prototype !== null && Object.getPrototypeOf(prototype) !== null) throw new Error('Expected a plain JSON object')
}

const assertJsonProperties = (value: object, descriptors: PropertyDescriptorMap): void => {
  if (Reflect.ownKeys(value).some((key) => typeof key !== 'string' || (key !== 'length' && (!descriptors[key]?.enumerable || !('value' in descriptors[key]!)))))
    throw new Error('JSON cannot contain accessors or hidden properties')
}

const assertJsonArrayShape = (value: unknown[]): void => {
  if (Object.keys(value).length !== value.length || Object.keys(value).some((key) => !/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= value.length))
    throw new Error('JSON cannot contain sparse or decorated arrays')
}

const json = (value: unknown, seen = new Set<object>()): JsonValue => {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number' && Number.isFinite(value) && !Object.is(value, -0)) return value
  if (!value || typeof value !== 'object' || seen.has(value)) throw new Error('Expected a lossless JSON value')
  assertPlainJsonObject(value)
  seen.add(value)
  const descriptors = Object.getOwnPropertyDescriptors(value)
  assertJsonProperties(value, descriptors)
  if (Array.isArray(value)) assertJsonArrayShape(value)
  const result = Array.isArray(value) ? value.map((entry) => json(entry, seen)) : Object.fromEntries(Object.entries(descriptors).map(([key, descriptor]) => [key, json(descriptor.value, seen)]))
  seen.delete(value)
  return result
}
const tools = new Proxy(Object.create(null) as Record<string, (args: unknown) => Promise<JsonValue>>, {
  ownKeys: () => [...activeTools],
  getOwnPropertyDescriptor: () => ({ configurable: true, enumerable: true }),
  get: (_target, name) => {
    if (typeof name !== 'string' || !activeTools.includes(name)) return undefined
    return async (args: unknown): Promise<JsonValue> => {
      const owner = evaluations.getStore()
      if (!owner?.active || !activeTools.includes(name)) throw new ToolCallError(name, 'ABORTED', 'This evaluation has ended or its tool was withdrawn')
      const input = json(args)
      return toolCalls.run(async (): Promise<JsonValue> => {
        if (!owner.active || !activeTools.includes(name)) throw new ToolCallError(name, 'ABORTED', 'This evaluation has ended or its tool was withdrawn')
        const result = parseDto(PtcInvocationReplySchema, await rpc('ptc_invoke', { token: owner.token, name, args: input }))
        if ('error' in result) throw new ToolCallError(name, result.error.code, result.error.message)
        if ('value' in result) return result.value
        const chunks: Buffer[] = []
        let offset = 0
        while (offset < result.transfer.bytes) {
          if (!owner.active) throw new ToolCallError(name, 'ABORTED', 'This evaluation has ended')
          const chunk = parseDto(PtcResultChunkReplySchema, await rpc('ptc_result_chunk', { token: owner.token, transferId: result.transfer.id, offset }))
          if ('error' in chunk) throw new ToolCallError(name, chunk.error.code, chunk.error.message)
          const bytes = Buffer.from(chunk.data, 'base64')
          if (chunk.offset !== offset || !bytes.length || offset + bytes.length > result.transfer.bytes || chunk.done !== (offset + bytes.length === result.transfer.bytes))
            throw new Error('Program result transfer has an invalid boundary')
          chunks.push(bytes)
          offset += bytes.length
        }
        return JSON.parse(Buffer.concat(chunks, result.transfer.bytes).toString('utf8')) as JsonValue
      })
    }
  },
})
const globals = (): Record<string, unknown> => ({
  console,
  process,
  Buffer,
  URL,
  URLSearchParams,
  TextEncoder,
  TextDecoder,
  AbortController,
  AbortSignal,
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  setImmediate,
  clearImmediate,
  queueMicrotask,
  tools,
  ToolCallError,
  require: createRequire(`${process.cwd()}/ptc-program.cjs`),
})
const evaluate = async (data: PtcEvaluation): Promise<unknown> => {
  nativeChdir(data.cwd)
  activeTools = data.tools
  if (data.programFormat === 'function-body') {
    const AsyncFunction = Object.getPrototypeOf(async (): Promise<void> => {}).constructor as new (...args: string[]) => (bindings: typeof tools) => Promise<unknown>
    return new AsyncFunction('tools', `"use strict";\n${data.code}`)(tools)
  }
  if (data.programFormat === 'repl') {
    if (!repl) {
      const input = new PassThrough()
      const output = new Writable({
        write: (chunk: Buffer, _encoding, callback): void => {
          const owner = evaluations.getStore()
          const message = chunk.toString().trim()
          if (owner?.active && message) owner.reject?.(new Error(message))
          callback()
        },
      })
      repl = start({ input, output, terminal: false, prompt: '', useGlobal: false, ignoreUndefined: true })
      Object.assign(repl.context, globals())
      ;['_', '_error'].forEach((name) => Object.defineProperty(repl!.context, name, { configurable: true, writable: true, value: undefined }))
    }
    const owner = evaluations.getStore()!
    return new Promise((resolve, reject) => {
      owner.reject = reject
      const code = data.code.trimStart().startsWith('{') ? `;${data.code}` : data.code
      repl!.eval(`${code}\n`, repl!.context, 'ptc-repl', (error: Error | null, value: unknown): void => {
        if (error) reject(error)
        else resolve(value)
      })
    }).finally((): void => {
      owner.reject = undefined
    })
  }
  context ??= createContext(globals())
  const source = `${data.code.replace(/^#![^\n]*/, '')}\n`
  const lowered = source.includes('await') ? processTopLevelAwait(source) : null
  const value: unknown = new Script(lowered ?? source, { filename: resolve(data.cwd, 'ptc-program.js'), importModuleDynamically: constants.USE_MAIN_CONTEXT_DEFAULT_LOADER }).runInContext(context)
  return lowered ? ((await value) as { value?: unknown } | undefined)?.value : value
}
const run = async (): Promise<void> => {
  for (;;) {
    const raw = await rpc('ptc_next', null)
    if (raw === null) return
    if (!Value.Check(PtcEvaluationSchema, raw)) return nativeExit(72)
    const owner = { token: raw.token, active: true }
    const output = { token: raw.token, bytes: 0, limit: raw.maxOutputBytes, overflowed: false }
    activeOutput = output
    let completion: PtcCompletion
    try {
      const value = await evaluations.run(owner, () => evaluate(raw))
      try {
        completion = { token: raw.token, ...(value === undefined ? {} : { value: json(value) }) }
      } catch (error: unknown) {
        completion = { token: raw.token, error: { kind: 'invalid-output', message: String(error).slice(0, 2000) } }
      }
    } catch (error: unknown) {
      completion = {
        token: raw.token,
        error: { kind: 'exception', message: error && typeof error === 'object' && 'message' in error ? String(error.message).slice(0, 2000) : String(error).slice(0, 2000) },
      }
    } finally {
      owner.active = false
      activeOutput = undefined
    }
    if (output.overflowed) completion = { token: raw.token, error: { kind: 'output-limit', message: 'Program output limit exceeded' } }
    if (Buffer.byteLength(JSON.stringify(completion)) > raw.maxOutputBytes) completion = { token: raw.token, error: { kind: 'output-limit', message: 'Program completion exceeds its output budget' } }
    await rpc('ptc_complete', json(completion))
  }
}
void run().then(
  (): never => nativeExit(0),
  (): never => nativeExit(72),
)
