/** PTC environment lifecycle: process start, RPC bridge wiring, cleanup and invalidation. */
import { type JsonValue } from '@workspace/shared/common'
import { type ProcessResult, type PtcSettings } from '@workspace/shared/capabilities'
import { workerResources } from '../../platform/resources/packaged-resources.ts'
import { unpackedFileUrl } from '../../storage/asar-path.ts'
import { ToolExecutionError } from '../tools/tool-registry.ts'
import { invokePtcRpc } from './ptc-broker.ts'
import { finishPtcStartFailure } from './ptc-evaluation.ts'
import type { Environment, Evaluation, PtcBindingState, PtcEvaluationRuntime, PtcHostContext } from './ptc-types.ts'

/** Release one owned environment, awaiting startup and confirmed managed-process cleanup. */
export const stopPtcEnvironment = (context: PtcHostContext, environment: Environment): Promise<void> => {
  environment.closing = true
  environment.abort.abort()
  environment.next?.(null)
  environment.next = undefined
  return (environment.cleanup ??= (async (): Promise<void> => {
    await environment.starting
    if (environment.handle) {
      const result = await environment.handle.cancel('ptc-environment-released')
      if (result.status === 'runner-failed') throw new ToolExecutionError('PTC_CLEANUP_FAILED', result.error?.message ?? 'Managed process cleanup was not confirmed; environment reuse is blocked')
      await environment.handle.release()
    }
    if (context.owners.get(environment.sessionId) === environment) context.owners.delete(environment.sessionId)
    context.environments.delete(environment)
  })())
}

/** Abort active evaluations and release environments matching the invalidation filter. */
export const invalidatePtcEnvironments = async (context: PtcHostContext, filter?: { projectId?: string; sessionId?: string }): Promise<void> => {
  const selected = [...context.environments].filter((entry) => (!filter?.projectId || entry.projectId === filter.projectId) && (!filter?.sessionId || entry.sessionId === filter.sessionId))
  selected.forEach((entry) => {
    entry.active?.finish({ error: { kind: 'abort', message: 'PTC authority, owner or configuration changed; retained JSON state was cleared' } }, true)
  })
  await Promise.all(selected.map((entry) => stopPtcEnvironment(context, entry)))
}

const handlePtcProcessExit = (context: PtcHostContext, environment: Environment, exit: ProcessResult): void => {
  environment.exit = exit
  environment.active?.finish(
    {
      error: {
        kind:
          exit.status === 'sandbox-unavailable' || exit.error?.code === 'SANDBOX_RUNNER_FAILED' ? 'sandbox-unavailable' : exit.error?.code === 'PROCESS_CONTROL_INVALID' ? 'protocol' : 'process-exit',
        message: `${exit.error?.message ?? 'Node process exited'}; exit=${exit.exitCode}; signal=${exit.signal ?? 'none'}; ${exit.stderr.slice(-1000)}`.slice(0, 2000),
      },
    },
    true,
  )
  if (!environment.active) void stopPtcEnvironment(context, environment).catch((): void => {})
}

const handlePtcProcessError = (environment: Environment, error: unknown): void => {
  environment.active?.finish({ error: { kind: 'process-exit', message: String(error).slice(0, 2000) } }, true)
}

const startPtcEnvironment = async (context: PtcHostContext, binding: PtcBindingState, environment: Environment, config: PtcSettings): Promise<void> => {
  const support = await context.processes.support()
  const launch = binding.launch!
  environment.sandbox = {
    mode: launch.policy.mode,
    runner: launch.policy.mode === 'danger-full-access' ? 'unrestricted' : support.runner,
    enforcement: launch.policy.mode === 'danger-full-access' ? 'none' : support.enforcement,
  }
  const bootstrap = unpackedFileUrl(new URL(`../../${workerResources.ptc.file}`, import.meta.url))
  const bootstrapConfiguration = JSON.stringify({
    maxMessageBytes: config.maxMessageBytes,
    maxOldGenerationSizeMb: config.maxOldGenerationSizeMb,
    timeoutMs: config.timeoutMs,
    maxTimeoutMs: config.maxTimeoutMs,
    maxOutputBytes: config.maxOutputBytes,
    maxPendingCalls: config.maxPendingCalls,
  })
  environment.handle = await context.processes.startNode(
    `process.argv[2]=${JSON.stringify(bootstrapConfiguration)}; await import(${JSON.stringify(bootstrap)});`,
    { ...launch, timeoutMs: 300000, heapMb: config.maxOldGenerationSizeMb },
    environment.abort.signal,
    {
      tools: ['ptc_next', 'ptc_invoke', 'ptc_result_chunk', 'ptc_complete', 'ptc_output_limit'],
      ownerDeadline: true,
      maxMessageBytes: config.maxMessageBytes,
      maxPendingCalls: config.maxPendingCalls,
      invoke: async (name, raw, rpcSignal): Promise<JsonValue> => invokePtcRpc(environment, config, name, raw, rpcSignal),
    },
    binding.guard,
    (chunk, truncated): void => environment.active?.admit(chunk.text, truncated),
  )
  void environment.handle.result.then(
    (exit): void => handlePtcProcessExit(context, environment, exit),
    (error: unknown): void => handlePtcProcessError(environment, error),
  )
}

/** Start the environment process once or dispatch the active evaluation to a waiting program. */
export const runPtcEnvironment = async (
  context: PtcHostContext,
  binding: PtcBindingState,
  environment: Environment,
  evaluation: Evaluation,
  runtime: PtcEvaluationRuntime,
  config: PtcSettings,
): Promise<void> => {
  if (!evaluation.settled && !environment.handle) {
    environment.starting = startPtcEnvironment(context, binding, environment, config).catch((error: unknown): void => {
      finishPtcStartFailure(evaluation, runtime, error)
    })
    await environment.starting
  } else if (!evaluation.settled && environment.next) {
    evaluation.dispatched = true
    environment.next(evaluation.data)
  }
}
