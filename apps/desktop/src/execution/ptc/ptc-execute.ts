/** PTC execution orchestration: environment ownership, evaluation setup and bounded result assembly. */
import { canonicalJson } from '@workspace/shared/common'
import { ptcMode, type PtcRunResult, type RunCodeInput } from '@workspace/shared/capabilities'
import { ToolExecutionError, type ToolContext } from '../tools/tool-registry.ts'
import { stopPtcEnvironment, runPtcEnvironment } from './ptc-environment.ts'
import { abortPtcEvaluation, createPtcEvaluation, preparePtcCode, releasePtcEvaluation } from './ptc-evaluation.ts'
import type { Environment, Evaluation, PtcBindingState, PtcCompletionPayload, PtcEvaluationRuntime, PtcHostContext } from './ptc-types.ts'

const preparePtcEnvironment = async (context: PtcHostContext, binding: PtcBindingState, mode: ReturnType<typeof ptcMode>, key: string): Promise<Environment> => {
  const input = binding.input
  const prior = context.owners.get(input.sessionId)
  if (prior?.busy) throw new ToolExecutionError('PTC_OWNER_BUSY', 'This actor already owns an active evaluation or pending cleanup')
  if (prior && (prior.key !== key || prior.closing)) await stopPtcEnvironment(context, prior)
  const environment: Environment = (!binding.temporary && mode.retainsState ? context.owners.get(input.sessionId) : undefined) ?? {
    projectId: input.projectId,
    sessionId: input.sessionId,
    key,
    abort: new AbortController(),
    busy: false,
    closing: false,
  }
  context.environments.add(environment)
  if (mode.retainsState) context.owners.set(input.sessionId, environment)
  environment.busy = true
  return environment
}

const finalizePtcResult = async (
  context: PtcHostContext,
  environment: Environment,
  evaluation: Evaluation,
  runtime: PtcEvaluationRuntime,
  mode: ReturnType<typeof ptcMode>,
  startedAt: number,
  initialSandbox: PtcRunResult['sandbox'],
  result: Promise<PtcCompletionPayload>,
): Promise<PtcRunResult> => {
  let completion: PtcCompletionPayload = await result
  if (evaluation.bytes + Buffer.byteLength(JSON.stringify(completion)) > evaluation.data.maxOutputBytes) {
    completion = { error: { kind: 'output-limit', message: 'Program completion exceeds its output budget; retained JSON state was cleared' } }
    runtime.discard = true
  }
  if (completion.error?.kind === 'output-limit' || completion.error?.kind === 'timeout') runtime.discard = true
  // Revoke in-flight tool authority and await the tool broker's durable nested commits before returning.
  runtime.deadline.abort()
  if (runtime.discard || !mode.retainsState || environment.exit || !environment.handle) {
    try {
      await stopPtcEnvironment(context, environment)
    } catch (error: unknown) {
      completion = { error: { kind: 'process-exit', message: String(error).slice(0, 2000) } }
    }
  }
  return {
    ...mode,
    ...completion,
    logs: evaluation.logs,
    content: evaluation.content.slice(0, 100),
    toolCalls: evaluation.calls,
    durationMs: Date.now() - startedAt,
    dispatched: evaluation.dispatched,
    sandbox: environment.sandbox ?? initialSandbox,
  }
}

/** Execute one bound PTC request using its owner environment and bounded RPC lifecycle. */
export const executePtcBinding = async (context: PtcHostContext, binding: PtcBindingState, args: RunCodeInput, toolContext: ToolContext): Promise<PtcRunResult> => {
  binding.guard()
  const startedAt = Date.now()
  const config = binding.config
  const mode: ReturnType<typeof ptcMode> = { ...ptcMode(config), retainsState: ptcMode(config).retainsState && !binding.temporary }
  const key = canonicalJson({ config, policy: binding.standing!.policy, authority: binding.authority })
  const environment = await preparePtcEnvironment(context, binding, mode, key)
  const deadline = new AbortController()
  const { promise: result, resolve: finishResult } = Promise.withResolvers<PtcCompletionPayload>()
  const runtime: PtcEvaluationRuntime = { deadline, discard: false, finishResult }
  const timeoutMs = Math.min(args.timeoutMs ?? config.timeoutMs, config.maxTimeoutMs)
  const evaluation = createPtcEvaluation(binding, mode, config, environment, toolContext, deadline, runtime)
  evaluation.data.timeoutMs = timeoutMs
  const onAbort = (): void => abortPtcEvaluation(evaluation, runtime)
  runtime.onAbort = onAbort
  environment.active = evaluation
  evaluation.signal.addEventListener('abort', onAbort, { once: true })
  runtime.timer = setTimeout(() => deadline.abort(), timeoutMs)
  const initialSandbox: PtcRunResult['sandbox'] = { mode: binding.launch!.policy.mode, runner: 'unavailable', enforcement: 'none' }
  try {
    if (evaluation.signal.aborted) onAbort()
    if (!evaluation.settled) preparePtcCode(evaluation, args, mode)
    await runPtcEnvironment(context, binding, environment, evaluation, runtime, config)
    return await finalizePtcResult(context, environment, evaluation, runtime, mode, startedAt, initialSandbox, result)
  } finally {
    releasePtcEvaluation(environment, evaluation, runtime)
  }
}
