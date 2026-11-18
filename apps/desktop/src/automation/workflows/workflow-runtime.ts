import type { JsonValue, WorkflowErrorCode } from '@workspace/shared'
import type { validateWorkflowAgentOptions } from './workflow-validation.ts'

/** Installed in a separate language realm in the supervised process. Only JSON strings cross its hidden bridge. */
export const installWorkflowHooks = (
  transport: (text: string) => Promise<string>,
  input: { args?: Record<string, JsonValue>; concurrency: number },
  validateOptions: typeof validateWorkflowAgentOptions,
): { finish: (value: unknown) => Promise<string>; failure: (message: string) => string } => {
  const fatal = new WeakSet<object>()
  const markFatal = fatal.add.bind(fatal)
  const isFatal = fatal.has.bind(fatal)
  let started = 0
  let slots = 0
  let phase: string | undefined
  let narrationFault: unknown
  const waiting: (() => void)[] = []
  const narration = new Set<Promise<unknown>>()
  const fail = (code: WorkflowErrorCode, message: string): never => {
    const error = Object.assign(new Error(message), { name: 'WorkflowError', code })
    markFatal(error)
    throw error
  }
  const json = (value: unknown, code: WorkflowErrorCode, seen = new Set<object>()): JsonValue => {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
    if (typeof value === 'number' && Number.isFinite(value) && !Object.is(value, -0)) return value
    if (!value || typeof value !== 'object' || seen.has(value)) return fail(code, 'Expected lossless plain JSON data')
    if (Object.getPrototypeOf(value) !== (Array.isArray(value) ? Array.prototype : Object.prototype) && Object.getPrototypeOf(value) !== null) return fail(code, 'Expected plain JSON data')
    const descriptors = Object.getOwnPropertyDescriptors(value)
    if (Reflect.ownKeys(value).some((key) => typeof key !== 'string' || (Array.isArray(value) && key === 'length' ? false : !descriptors[key]?.enumerable || !('value' in descriptors[key]!))))
      return fail(code, 'JSON cannot contain accessors or hidden properties')
    if (Array.isArray(value) && (Object.keys(value).length !== value.length || Object.keys(value).some((key) => !/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= value.length)))
      return fail(code, 'JSON arrays must be dense and undecorated')
    seen.add(value)
    const result = Array.isArray(value) ? value.map((entry) => json(entry, code, seen)) : Object.fromEntries(Object.entries(descriptors).map(([key, entry]) => [key, json(entry.value, code, seen)]))
    seen.delete(value)
    return result
  }
  const call = async (method: string, args: JsonValue): Promise<JsonValue> => {
    let response: { value: JsonValue; error?: { code: WorkflowErrorCode; message: string } }
    try {
      response = JSON.parse(await transport(JSON.stringify({ method, args }))) as typeof response
    } catch {
      return fail('AGENT_RESULT', 'Workflow control channel failed')
    }
    if (response.error) return fail(response.error.code, response.error.message)
    return response.value
  }
  const contain = <T>(work: Promise<T>): Promise<T> => {
    void work.catch(() => {})
    return work
  }
  const announce = (method: string, args: JsonValue): void => {
    const work = call(method, args)
    narration.add(work)
    void work
      .catch((error: unknown) => {
        narrationFault = error
      })
      .finally(() => narration.delete(work))
  }
  const agent = (prompt: unknown, raw?: unknown): Promise<JsonValue> =>
    contain(
      (async (): Promise<JsonValue> => {
        if (typeof prompt !== 'string' || !prompt.length) return fail('INVALID_ARGUMENT', 'agent() requires a non-empty prompt')
        const opts = validateOptions(raw === undefined ? {} : json(raw, 'INVALID_ARGUMENT'), fail)
        if (started >= 1000) return fail('AGENT_CAP', 'Total agent cap (1000) reached')
        const seq = ++started
        const group = opts.phase ?? phase
        await new Promise<void>((resolve) => {
          if (slots < input.concurrency) {
            slots++
            resolve()
          } else waiting.push(resolve)
        })
        try {
          const child = (await call('agent', { prompt, opts, seq, ...(group === undefined ? {} : { phase: group }) })) as { childId: string }
          const result = (await call('result', child.childId)) as { value: JsonValue }
          return result.value
        } finally {
          const next = waiting.shift()
          if (next) next()
          else slots--
        }
      })(),
    )
  const items = (value: unknown): unknown[] => {
    if (!Array.isArray(value)) return fail('INVALID_ARGUMENT', 'Expected an array')
    if (value.length > 4096) return fail('ITEM_CAP', 'Per-call item cap (4096) reached')
    return value
  }
  const ordinary = async (work: () => unknown): Promise<unknown> => {
    try {
      return await work()
    } catch (error: unknown) {
      if (error && typeof error === 'object' && isFatal(error)) throw error
      return null
    }
  }
  Object.assign(globalThis, {
    args: input.args,
    agent,
    parallel: (thunks: unknown): Promise<unknown[]> =>
      contain(
        (async (): Promise<unknown[]> => {
          const calls = items(thunks)
          if (calls.some((thunk) => typeof thunk !== 'function')) return fail('INVALID_ARGUMENT', 'parallel() requires functions')
          return Promise.all(calls.map((thunk) => ordinary(thunk as () => unknown)))
        })(),
      ),
    pipeline: (values: unknown, ...stages: unknown[]): Promise<unknown[]> =>
      contain(
        (async (): Promise<unknown[]> => {
          const entries = items(values)
          if (!stages.length || stages.some((stage) => typeof stage !== 'function')) return fail('INVALID_ARGUMENT', 'pipeline() requires stage functions')
          return Promise.all(
            entries.map((item, index) =>
              ordinary(async (): Promise<unknown> => {
                let value = item
                for (const stage of stages) value = await (stage as (previous: unknown, original: unknown, index: number) => unknown)(value, item, index)
                return value
              }),
            ),
          )
        })(),
      ),
    phase: (title: unknown): void => {
      if (typeof title !== 'string' || !title.length) return fail('INVALID_ARGUMENT', 'phase() requires a non-empty title')
      phase = title
      announce('phase', title)
    },
    log: (message: unknown): void => {
      if (typeof message !== 'string') return fail('INVALID_ARGUMENT', 'log() requires a string')
      announce('log', message)
    },
  })
  return {
    failure: (message): string => JSON.stringify({ value: null, stopReason: 'error', agentsStarted: started, error: message }),
    finish: async (value): Promise<string> => {
      await Promise.all(narration)
      if (narrationFault) throw narrationFault
      return JSON.stringify({ value: value === undefined ? null : json(value, 'RESULT_UNSERIALIZABLE'), stopReason: 'completed', agentsStarted: started })
    },
  }
}
