/** PTC evaluation lifecycle helpers: output admission, cancellation, code preparation and cleanup. */
import type { PtcSettings, RunCodeInput } from '@workspace/shared/capabilities'
import type { ToolContext } from '../tools/tool-registry.ts'
import { randomUUID } from 'node:crypto'
import { stripTypeScriptTypes } from 'node:module'
import { ToolExecutionError } from '../tools/tool-registry.ts'
import type { Evaluation, Environment, PtcBindingState, PtcCompletionPayload, PtcEvaluationRuntime } from './ptc-types.ts'

const finishPtcEvaluation = (evaluation: Evaluation, environment: Environment, runtime: PtcEvaluationRuntime, completion: PtcCompletionPayload, clear = false): void => {
  if (evaluation.settled) return
  evaluation.settled = true
  evaluation.transfer = undefined
  runtime.discard = clear
  if (runtime.timer) clearTimeout(runtime.timer)
  if (runtime.onAbort) evaluation.signal.removeEventListener('abort', runtime.onAbort)
  const { value, error } = completion
  runtime.finishResult({ ...(value === undefined ? {} : { value }), ...(error ? { error } : {}) })
  if (clear) environment.abort.abort()
}

/** Finish one evaluation from its abort signal while clearing retained state. */
export const abortPtcEvaluation = (evaluation: Evaluation, runtime: PtcEvaluationRuntime): void => {
  evaluation.finish(
    {
      error: {
        kind: runtime.deadline.signal.aborted ? 'timeout' : 'abort',
        message: runtime.deadline.signal.aborted
          ? 'Program elapsed deadline reached; retained variables were cleared'
          : 'Program cancelled; earlier effects remain and retained variables were cleared',
      },
    },
    true,
  )
}

/** Admit one program log chunk after checking settled state and output budgets. */
export const admitPtcOutput = (evaluation: Evaluation, config: PtcSettings, text: string, truncated: boolean): void => {
  if (evaluation.settled) return
  const size = Buffer.byteLength(JSON.stringify(text)) + 1
  if (truncated || evaluation.bytes + size > config.maxOutputBytes - Math.min(4096, Math.floor(config.maxOutputBytes / 4)) || evaluation.logs.length >= 2048) {
    evaluation.finish({ error: { kind: 'output-limit', message: 'Program output limit exceeded; retained variables were cleared' } }, true)
    return
  }
  evaluation.logs.push(text)
  evaluation.bytes += size
}

/** Construct the live evaluation record for one actor request. */
export const createPtcEvaluation = (
  binding: PtcBindingState,
  mode: { programFormat: 'function-body' | 'repl' | 'script' },
  config: PtcSettings,
  environment: Environment,
  context: ToolContext,
  deadline: AbortController,
  runtime: PtcEvaluationRuntime,
): Evaluation => {
  const evaluation: Evaluation = {
    data: {
      token: randomUUID(),
      code: '',
      cwd: binding.launch!.cwd,
      programFormat: mode.programFormat,
      tools: binding.input.tools.filter((name) => name !== 'run_code'),
      maxOutputBytes: config.maxOutputBytes,
    },
    signal: AbortSignal.any([binding.input.signal, deadline.signal, environment.abort.signal]),
    guard: binding.guard,
    context,
    dispatched: false,
    settled: false,
    logs: [],
    bytes: 0,
    content: [],
    calls: { completed: 0, failed: 0 },
    admit: (text, truncated): void => admitPtcOutput(evaluation, config, text, truncated),
    finish: (completion, clear = false): void => finishPtcEvaluation(evaluation, environment, runtime, completion, clear),
  }
  return evaluation
}

/** Strip program types or record the exception as a bounded evaluation error. */
export const preparePtcCode = (evaluation: Evaluation, args: RunCodeInput, mode: { programFormat: 'function-body' | 'repl' | 'script' }): void => {
  try {
    const prefix = 'async function __ptc_program__() {\n'
    const stripped = stripTypeScriptTypes(mode.programFormat === 'function-body' ? `${prefix}${args.code}\n}` : args.code)
    evaluation.data.code = mode.programFormat === 'function-body' ? stripped.slice(prefix.length, -2) : stripped
  } catch (error: unknown) {
    evaluation.finish({ error: { kind: 'exception', message: (error instanceof Error ? error.message : String(error)).slice(0, 2000) } })
  }
}

/** Release listeners, timers and active ownership at the end of one execution. */
export const releasePtcEvaluation = (environment: Environment, evaluation: Evaluation, runtime: PtcEvaluationRuntime): void => {
  if (runtime.timer) clearTimeout(runtime.timer)
  if (runtime.onAbort) evaluation.signal.removeEventListener('abort', runtime.onAbort)
  evaluation.transfer = undefined
  environment.active = undefined
  environment.busy = false
}

/** Map a failed environment startup into the protocol's bounded error kind. */
export const finishPtcStartFailure = (evaluation: Evaluation, runtime: PtcEvaluationRuntime, error: unknown): void => {
  const kind = evaluation.signal.aborted
    ? runtime.deadline.signal.aborted
      ? 'timeout'
      : 'abort'
    : error instanceof ToolExecutionError && error.code.startsWith('SANDBOX_')
      ? 'sandbox-unavailable'
      : 'process-exit'
  evaluation.finish({ error: { kind, message: String(error).slice(0, 2000) } }, true)
}
