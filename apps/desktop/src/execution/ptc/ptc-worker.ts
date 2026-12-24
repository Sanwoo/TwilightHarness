import { type JsonValue, matchesSchema } from '@workspace/shared/common'
import { PtcEvaluationSchema, type PtcCompletion, type PtcEvaluation } from './ptc-protocol.ts'
import { createWorkerControl, parseWorkerLimits, type PtcWorkerControl } from './ptc-worker-support.ts'
import { evaluatePtcProgram } from './ptc-worker-evaluate.ts'

const nativeChdir = process.chdir.bind(process)
const nativeExit = process.exit.bind(process)
const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) => ['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR'].includes(name)))
Object.keys(process.env).forEach((key) => {
  delete process.env[key]
})
Object.assign(process.env, environment)
Object.defineProperty(process, 'env', { value: Object.create(null), writable: true, configurable: true })

const limits = parseWorkerLimits(process.argv[2])
let activeAbort: AbortController | undefined
const control: PtcWorkerControl = createWorkerControl(limits.maxMessageBytes, (): never => {
  activeAbort?.abort()
  return nativeExit(72)
})

const textLogs = (result: { output: readonly { type: string; text?: string }[] }): string[] =>
  result.output.flatMap((item) => (item.type === 'text' && typeof item.text === 'string' ? [item.text] : []))

const outputWithinBudget = (data: PtcEvaluation, logs: readonly string[]): boolean => {
  const limit = data.maxOutputBytes - Math.min(4096, Math.floor(data.maxOutputBytes / 4))
  const bytes = logs.reduce((total, text) => total + Buffer.byteLength(JSON.stringify(text)) + 1, 0)
  return logs.length <= 2048 && bytes <= limit
}

const mapError = (error: { kind: string; message: string }): NonNullable<PtcCompletion['error']> => {
  if (error.kind === 'timeout') return { kind: 'timeout', message: 'Program elapsed deadline reached; retained state was cleared' }
  if (error.kind === 'aborted') return { kind: 'abort', message: 'Program cancelled; earlier effects remain and retained state was cleared' }
  if (error.kind === 'sandbox') return { kind: 'process-exit', message: error.message.slice(0, 2000) }
  return { kind: 'exception', message: error.message.slice(0, 2000) }
}

const applyStoreWrites = (store: Record<string, unknown>, writes: { set: Record<string, unknown>; delete: string[] }): void => {
  for (const key of writes.delete) delete store[key]
  Object.assign(store, writes.set)
}

const completionPayload = (data: PtcEvaluation, result: Awaited<ReturnType<typeof evaluatePtcProgram>>, store: Record<string, unknown>): Omit<PtcCompletion, 'token'> => {
  const logs = textLogs(result)
  if (!outputWithinBudget(data, logs)) return { error: { kind: 'output-limit', message: 'Program output limit exceeded' } }
  if (result.ok) applyStoreWrites(store, result.storeWrites)
  const completion: Omit<PtcCompletion, 'token'> = result.ok ? { ...(result.value === undefined ? {} : { value: result.value as JsonValue }), logs } : { error: mapError(result.error), logs }
  return Buffer.byteLength(JSON.stringify({ token: data.token, ...completion })) > data.maxOutputBytes
    ? { error: { kind: 'output-limit', message: 'Program completion exceeds its output budget' } }
    : completion
}

const executeEvaluation = async (data: PtcEvaluation, store: Record<string, unknown>): Promise<PtcCompletion> => {
  const abort = new AbortController()
  activeAbort = abort
  let active = true
  try {
    nativeChdir(data.cwd)
    const result = await evaluatePtcProgram({ data, limits, store, rpc: control.rpc, isActive: () => active, signal: abort.signal })
    return { token: data.token, ...completionPayload(data, result, store) }
  } catch (error: unknown) {
    return { token: data.token, error: { kind: 'exception', message: (error instanceof Error ? error.message : String(error)).slice(0, 2000) } }
  } finally {
    active = false
    activeAbort = undefined
  }
}

const run = async (): Promise<void> => {
  const store: Record<string, unknown> = Object.create(null) as Record<string, unknown>
  for (;;) {
    const raw = await control.rpc('ptc_next', null)
    if (raw === null) return
    if (!matchesSchema(PtcEvaluationSchema, raw)) return nativeExit(72)
    const completion = await executeEvaluation(raw as PtcEvaluation, store)
    await control.rpc('ptc_complete', completion)
  }
}

void run().then(
  (): never => nativeExit(0),
  (): never => nativeExit(72),
)
