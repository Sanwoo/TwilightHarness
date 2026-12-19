/**
 * Module: automation/workflows/workflow-hooks
 * Responsibility: script-realm workflow hooks and strict JSON encoding behind the supervised bridge.
 * Boundary: runs in the workflow worker realm through installWorkflowHooks; no Electron or storage access.
 */
import type { JsonValue } from '@workspace/shared/common'
import type { WorkflowErrorCode } from '@workspace/shared/capabilities'
import type { validateWorkflowAgentOptions } from './workflow-validation.ts'

type WorkflowHookFail = (code: WorkflowErrorCode, message: string) => never

interface WorkflowHookState {
  transport: (text: string) => Promise<string>
  input: { args?: Record<string, JsonValue>; concurrency: number }
  validateOptions: typeof validateWorkflowAgentOptions
  fail: WorkflowHookFail
  isFatal: (error: object) => boolean
  started: number
  slots: number
  phase?: string
  narrationFault: unknown
  waiting: (() => void)[]
  narration: Set<Promise<unknown>>
}

/** Public handle returned by the script-realm hook installation. */
export interface WorkflowHookInstallation {
  finish: (value: unknown) => Promise<string>
  failure: (message: string) => string
}

const plainJsonPrototype = (value: object, array: boolean): boolean => {
  const prototype = Object.getPrototypeOf(value)
  return prototype === (array ? Array.prototype : Object.prototype) || prototype === null
}

const denseJsonArray = (value: unknown[]): boolean => {
  const keys = Object.keys(value)
  return keys.length === value.length && keys.every((key) => /^(0|[1-9][0-9]*)$/.test(key) && Number(key) < value.length)
}

const checkedJsonDescriptors = (value: object, code: WorkflowErrorCode, fail: WorkflowHookFail): PropertyDescriptorMap => {
  const array = Array.isArray(value)
  if (!plainJsonPrototype(value, array)) return fail(code, 'Expected plain JSON data')
  const descriptors = Object.getOwnPropertyDescriptors(value)
  if (Reflect.ownKeys(value).some((key) => typeof key !== 'string' || (array && key === 'length' ? false : !descriptors[key]?.enumerable || !('value' in descriptors[key]!))))
    return fail(code, 'JSON cannot contain accessors or hidden properties')
  if (array && !denseJsonArray(value)) return fail(code, 'JSON arrays must be dense and undecorated')
  return descriptors
}

const encodeWorkflowValue = (value: unknown, code: WorkflowErrorCode, fail: WorkflowHookFail, seen: Set<object>): JsonValue => {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number' && Number.isFinite(value) && !Object.is(value, -0)) return value
  if (!value || typeof value !== 'object' || seen.has(value)) return fail(code, 'Expected lossless plain JSON data')
  const descriptors = checkedJsonDescriptors(value, code, fail)
  seen.add(value)
  const result: JsonValue = Array.isArray(value)
    ? value.map((entry) => encodeWorkflowValue(entry, code, fail, seen))
    : Object.fromEntries(Object.entries(descriptors).map(([key, entry]) => [key, encodeWorkflowValue(entry.value, code, fail, seen)]))
  seen.delete(value)
  return result
}

const encodeWorkflowJson = (value: unknown, code: WorkflowErrorCode, fail: WorkflowHookFail): JsonValue => encodeWorkflowValue(value, code, fail, new Set())

const workflowCall = async (state: WorkflowHookState, method: string, args: JsonValue): Promise<JsonValue> => {
  let response: { value: JsonValue; error?: { code: WorkflowErrorCode; message: string } }
  try {
    response = JSON.parse(await state.transport(JSON.stringify({ method, args }))) as typeof response
  } catch {
    return state.fail('AGENT_RESULT', 'Workflow control channel failed')
  }
  if (response.error) return state.fail(response.error.code, response.error.message)
  return response.value
}

const containWorkflowPromise = <T>(work: Promise<T>): Promise<T> => {
  void work.catch(() => {})
  return work
}

const announceWorkflow = (state: WorkflowHookState, method: string, args: JsonValue): void => {
  const work = workflowCall(state, method, args)
  state.narration.add(work)
  void work
    .catch((error: unknown) => {
      state.narrationFault = error
    })
    .finally(() => state.narration.delete(work))
}

const runWorkflowAgent = (state: WorkflowHookState, prompt: unknown, raw?: unknown): Promise<JsonValue> =>
  containWorkflowPromise(
    (async (): Promise<JsonValue> => {
      if (typeof prompt !== 'string' || !prompt.length) return state.fail('INVALID_ARGUMENT', 'agent() requires a non-empty prompt')
      const opts = state.validateOptions(raw === undefined ? {} : encodeWorkflowJson(raw, 'INVALID_ARGUMENT', state.fail), state.fail)
      if (state.started >= 1000) return state.fail('AGENT_CAP', 'Total agent cap (1000) reached')
      const seq = ++state.started
      const group = opts.phase ?? state.phase
      await new Promise<void>((resolve) => {
        if (state.slots < state.input.concurrency) {
          state.slots++
          resolve()
        } else state.waiting.push(resolve)
      })
      try {
        const child = (await workflowCall(state, 'agent', { prompt, opts, seq, ...(group === undefined ? {} : { phase: group }) })) as { childId: string }
        const result = (await workflowCall(state, 'result', child.childId)) as { value: JsonValue }
        return result.value
      } finally {
        const next = state.waiting.shift()
        if (next) next()
        else state.slots--
      }
    })(),
  )

const workflowItems = (state: WorkflowHookState, value: unknown): unknown[] => {
  if (!Array.isArray(value)) return state.fail('INVALID_ARGUMENT', 'Expected an array')
  if (value.length > 4096) return state.fail('ITEM_CAP', 'Per-call item cap (4096) reached')
  return value
}

const ordinaryWorkflowCall = async (state: WorkflowHookState, work: () => unknown): Promise<unknown> => {
  try {
    return await work()
  } catch (error: unknown) {
    if (error && typeof error === 'object' && state.isFatal(error)) throw error
    return null
  }
}

const runWorkflowParallel = (state: WorkflowHookState, thunks: unknown): Promise<unknown[]> =>
  containWorkflowPromise(
    (async (): Promise<unknown[]> => {
      const calls = workflowItems(state, thunks)
      if (calls.some((thunk) => typeof thunk !== 'function')) return state.fail('INVALID_ARGUMENT', 'parallel() requires functions')
      return Promise.all(calls.map((thunk) => ordinaryWorkflowCall(state, thunk as () => unknown)))
    })(),
  )

const runWorkflowPipeline = (state: WorkflowHookState, values: unknown, stages: unknown[]): Promise<unknown[]> =>
  containWorkflowPromise(
    (async (): Promise<unknown[]> => {
      const entries = workflowItems(state, values)
      if (!stages.length || stages.some((stage) => typeof stage !== 'function')) return state.fail('INVALID_ARGUMENT', 'pipeline() requires stage functions')
      return Promise.all(
        entries.map((item, index) =>
          ordinaryWorkflowCall(state, async (): Promise<unknown> => {
            let value = item
            for (const stage of stages) value = await (stage as (previous: unknown, original: unknown, index: number) => unknown)(value, item, index)
            return value
          }),
        ),
      )
    })(),
  )

const setWorkflowPhase = (state: WorkflowHookState, title: unknown): void => {
  if (typeof title !== 'string' || !title.length) return state.fail('INVALID_ARGUMENT', 'phase() requires a non-empty title')
  state.phase = title
  announceWorkflow(state, 'phase', title)
}

const logWorkflowMessage = (state: WorkflowHookState, message: unknown): void => {
  if (typeof message !== 'string') return state.fail('INVALID_ARGUMENT', 'log() requires a string')
  announceWorkflow(state, 'log', message)
}

const workflowFailure = (state: WorkflowHookState, message: string): string => JSON.stringify({ value: null, stopReason: 'error', agentsStarted: state.started, error: message })

const finishWorkflow = async (state: WorkflowHookState, value: unknown): Promise<string> => {
  await Promise.all(state.narration)
  if (state.narrationFault) throw state.narrationFault
  return JSON.stringify({ value: value === undefined ? null : encodeWorkflowJson(value, 'RESULT_UNSERIALIZABLE', state.fail), stopReason: 'completed', agentsStarted: state.started })
}

/** Install the script-realm hooks and return the finish/failure reporting handle. */
export const createWorkflowHooks = (
  transport: (text: string) => Promise<string>,
  input: { args?: Record<string, JsonValue>; concurrency: number },
  validateOptions: typeof validateWorkflowAgentOptions,
): WorkflowHookInstallation => {
  const fatal = new WeakSet<object>()
  const fail = (code: WorkflowErrorCode, message: string): never => {
    const error = Object.assign(new Error(message), { name: 'WorkflowError', code })
    fatal.add(error)
    throw error
  }
  const state: WorkflowHookState = {
    transport,
    input,
    validateOptions,
    fail,
    isFatal: (error) => fatal.has(error),
    started: 0,
    slots: 0,
    narrationFault: undefined,
    waiting: [],
    narration: new Set(),
  }
  const agent = (prompt: unknown, raw?: unknown): Promise<JsonValue> => runWorkflowAgent(state, prompt, raw)
  Object.assign(globalThis, {
    args: input.args,
    agent,
    parallel: (thunks: unknown): Promise<unknown[]> => runWorkflowParallel(state, thunks),
    pipeline: (values: unknown, ...stages: unknown[]): Promise<unknown[]> => runWorkflowPipeline(state, values, stages),
    phase: (title: unknown): void => setWorkflowPhase(state, title),
    log: (message: unknown): void => logWorkflowMessage(state, message),
  })
  return {
    failure: (message) => workflowFailure(state, message),
    finish: (value) => finishWorkflow(state, value),
  }
}
