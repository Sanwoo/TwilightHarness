import {
  defaultPtcSettings,
  ptcMode,
  validatePtcSettings,
  type ProcessPolicy,
  type ProcessResult,
  type PtcRunResult,
  type PtcSettings,
  type RunCodeInput,
  type ToolContent,
} from '@workspace/shared/capabilities'
import { canonicalJson, parseDto, type JsonValue } from '@workspace/shared/common'

import { type OperationApprovalScope } from '@workspace/shared/tasks'
import { randomUUID } from 'node:crypto'
import { stripTypeScriptTypes } from 'node:module'
import { workerResources } from '../../app/packaged-resources.ts'
import type { ManagedProcess, ProcessHost } from '../../platform/process/process-host.ts'
import { unpackedFileUrl } from '../../storage/asar-path.ts'
import { ToolExecutionError, type ToolContext } from '../tools/tool-registry.ts'
import type { WorkspaceFiles } from '../../resources/workspace/workspace-tools.ts'
import { PtcCompletionSchema, PtcInvocationSchema, PtcResultChunkInputSchema, type PtcCompletion, type PtcEvaluation } from './ptc-protocol.ts'

export interface PtcExecution {
  authorize: (args: RunCodeInput) => Promise<void>
  approval: () => OperationApprovalScope | undefined
  execute: (args: RunCodeInput, context: ToolContext) => Promise<PtcRunResult>
}
export interface PtcHost {
  bind: (input: { projectId: string; taskId: string; sessionId: string; signal: AbortSignal; authorized: () => boolean; authority: () => string; tools: readonly string[] }) => PtcExecution
  invalidate: (filter?: { projectId?: string; sessionId?: string }) => Promise<void>
  close: () => Promise<void>
}
interface Evaluation {
  data: PtcEvaluation
  signal: AbortSignal
  guard: () => void
  context: ToolContext
  dispatched: boolean
  settled: boolean
  completed?: boolean
  logs: string[]
  bytes: number
  content: ToolContent
  calls: PtcRunResult['toolCalls']
  transfer?: { id: string; buffer: Buffer; offset: number }
  admit: (text: string, truncated: boolean) => void
  finish: (completion: Omit<PtcCompletion, 'token'>, discard?: boolean) => void
}
interface Environment {
  projectId: string
  sessionId: string
  key: string
  abort: AbortController
  busy: boolean
  closing: boolean
  handle?: ManagedProcess
  starting?: Promise<void>
  cleanup?: Promise<void>
  active?: Evaluation
  next?: (data: PtcEvaluation | null) => void
  exit?: ProcessResult
  sandbox?: PtcRunResult['sandbox']
}
const hosts = new Set<PtcHost>()
export const disposePtcHosts = async (): Promise<void> => {
  await Promise.all([...hosts].map((host) => host.close()))
}

/** Only this profile-local owner holds live actor environments. Programs and results use the ordinary session journal. */
export const createPtcHost = (processes: Pick<ProcessHost, 'startNode' | 'support'>, workspace: Pick<WorkspaceFiles, 'processPolicy'>, settings: () => PtcSettings): PtcHost => {
  const owners = new Map<string, Environment>()
  const environments = new Set<Environment>()
  let closed = false
  const stop = (environment: Environment): Promise<void> => {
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
      if (owners.get(environment.sessionId) === environment) owners.delete(environment.sessionId)
      environments.delete(environment)
    })())
  }
  const invalidate: PtcHost['invalidate'] = async (filter): Promise<void> => {
    const selected = [...environments].filter((entry) => (!filter?.projectId || entry.projectId === filter.projectId) && (!filter?.sessionId || entry.sessionId === filter.sessionId))
    selected.forEach((entry) => {
      entry.active?.finish({ error: { kind: 'abort', message: 'PTC authority, owner or configuration changed; retained variables were cleared' } }, true)
    })
    await Promise.all(selected.map(stop))
  }
  const host: PtcHost = {
    invalidate,
    close: async (): Promise<void> => {
      closed = true
      await invalidate()
      hosts.delete(host)
    },
    bind: (input) => {
      let config = defaultPtcSettings()
      let launch: { cwd: string; policy: ProcessPolicy }
      let standing: { cwd: string; policy: ProcessPolicy }
      let authority: string
      let temporary = false
      let justification = ''
      const guard = (): void => {
        input.signal.throwIfAborted()
        if (closed || !input.authorized()) throw new ToolExecutionError('PTC_ACCESS_DENIED', 'PTC owner or file authority is unavailable')
        if (
          input.authority() !== authority ||
          canonicalJson(workspace.processPolicy(input.projectId, input.taskId, input.sessionId)) !== canonicalJson(standing) ||
          canonicalJson(settings()) !== canonicalJson(config)
        )
          throw new ToolExecutionError('PTC_POLICY_CHANGED', 'PTC directory, configuration or authority changed before dispatch')
      }
      return {
        authorize: async (args): Promise<void> => {
          config = settings()
          validatePtcSettings(config)
          standing = workspace.processPolicy(input.projectId, input.taskId, input.sessionId)
          const ranks = { 'read-only': 0, 'workspace-write': 1, 'danger-full-access': 2 }
          if (args.sandbox_permissions && ranks[args.sandbox_permissions] <= ranks[standing.policy.mode])
            throw new ToolExecutionError('PTC_INVALID_ESCALATION', 'Request a strictly wider sandbox mode or omit sandbox_permissions')
          if (args.sandbox_permissions && !args.justification?.trim()) throw new ToolExecutionError('PTC_INVALID_ESCALATION', 'A one-time sandbox escalation requires justification')
          temporary = !!args.sandbox_permissions
          justification = args.justification ?? ''
          launch = { ...standing, policy: { ...standing.policy, mode: args.sandbox_permissions ?? standing.policy.mode } }
          authority = input.authority()
          guard()
        },
        approval: () =>
          temporary
            ? {
                operation: '单次扩大 Node 程序沙箱权限',
                target: launch.cwd,
                scope: `Session ${input.sessionId}; ${standing.policy.mode} → ${launch.policy.mode}`,
                permissions: [`sandbox:${launch.policy.mode}`],
                reason: `${justification}\n仅本次准确程序；使用独立环境，内层工具仍需各自授权与审批。`.slice(0, 2000),
              }
            : undefined,
        execute: async (args, context): Promise<PtcRunResult> => {
          guard()
          const startedAt = Date.now()
          const mode = { ...ptcMode(config), retainsState: ptcMode(config).retainsState && !temporary }
          const key = canonicalJson({ config, policy: standing.policy, authority })
          const prior = owners.get(input.sessionId)
          if (prior?.busy) throw new ToolExecutionError('PTC_OWNER_BUSY', 'This actor already owns an active evaluation or pending cleanup')
          if (prior && (prior.key !== key || prior.closing)) await stop(prior)
          const environment: Environment = (!temporary && mode.retainsState ? owners.get(input.sessionId) : undefined) ?? {
            projectId: input.projectId,
            sessionId: input.sessionId,
            key,
            abort: new AbortController(),
            busy: false,
            closing: false,
          }
          environments.add(environment)
          if (mode.retainsState) owners.set(input.sessionId, environment)
          environment.busy = true
          const deadline = new AbortController()
          const evaluationSignal = AbortSignal.any([input.signal, deadline.signal, environment.abort.signal])
          const { promise: result, resolve: finishResult } = Promise.withResolvers<Omit<PtcCompletion, 'token'>>()
          let discard = false
          const evaluation: Evaluation = {
            data: {
              token: randomUUID(),
              code: '',
              cwd: launch.cwd,
              programFormat: mode.programFormat,
              tools: input.tools.filter((name) => name !== 'run_code'),
              maxOutputBytes: config.maxOutputBytes,
            },
            signal: evaluationSignal,
            guard,
            context,
            dispatched: false,
            settled: false,
            logs: [],
            bytes: 0,
            content: [],
            calls: { completed: 0, failed: 0 },
            admit: (text, truncated): void => admit(text, truncated),
            finish: ({ value, error }, clear = false): void => {
              if (evaluation.settled) return
              evaluation.settled = true
              evaluation.transfer = undefined
              discard = clear
              clearTimeout(timer)
              evaluationSignal.removeEventListener('abort', onAbort)
              finishResult({ ...(value === undefined ? {} : { value }), ...(error ? { error } : {}) })
              if (clear) environment.abort.abort()
            },
          }
          const onAbort = (): void =>
            evaluation.finish(
              {
                error: {
                  kind: deadline.signal.aborted ? 'timeout' : 'abort',
                  message: deadline.signal.aborted
                    ? 'Program elapsed deadline reached; retained variables were cleared'
                    : 'Program cancelled; earlier effects remain and retained variables were cleared',
                },
              },
              true,
            )
          const admit = (text: string, truncated: boolean): void => {
            if (evaluation.settled) return
            const size = Buffer.byteLength(JSON.stringify(text)) + 1
            if (truncated || evaluation.bytes + size > config.maxOutputBytes - Math.min(4096, Math.floor(config.maxOutputBytes / 4)) || evaluation.logs.length >= 2048) {
              evaluation.finish({ error: { kind: 'output-limit', message: 'Program output limit exceeded; retained variables were cleared' } }, true)
              return
            }
            evaluation.logs.push(text)
            evaluation.bytes += size
          }
          environment.active = evaluation
          evaluationSignal.addEventListener('abort', onAbort, { once: true })
          const timer = setTimeout(() => deadline.abort(), Math.min(args.timeoutMs ?? config.timeoutMs, config.maxTimeoutMs))
          let sandbox: PtcRunResult['sandbox'] = { mode: launch.policy.mode, runner: 'unavailable', enforcement: 'none' }
          try {
            if (evaluationSignal.aborted) onAbort()
            if (!evaluation.settled) {
              try {
                const prefix = 'async function __ptc_program__() {\n'
                const stripped = stripTypeScriptTypes(mode.programFormat === 'function-body' ? `${prefix}${args.code}\n}` : args.code)
                evaluation.data.code = mode.programFormat === 'function-body' ? stripped.slice(prefix.length, -2) : stripped
              } catch (error: unknown) {
                evaluation.finish({ error: { kind: 'exception', message: (error instanceof Error ? error.message : String(error)).slice(0, 2000) } })
              }
            }
            if (!evaluation.settled && !environment.handle) {
              environment.starting = (async (): Promise<void> => {
                const support = await processes.support()
                sandbox = {
                  mode: launch.policy.mode,
                  runner: launch.policy.mode === 'danger-full-access' ? 'unrestricted' : support.runner,
                  enforcement: launch.policy.mode === 'danger-full-access' ? 'none' : support.enforcement,
                }
                environment.sandbox = sandbox
                const bootstrap = unpackedFileUrl(new URL(`../../${workerResources.ptc.file}`, import.meta.url))
                environment.handle = await processes.startNode(
                  `process.argv[2]=${JSON.stringify(String(config.maxMessageBytes))}; await import(${JSON.stringify(bootstrap)});`,
                  { ...launch, timeoutMs: 300000, heapMb: config.maxOldGenerationSizeMb },
                  environment.abort.signal,
                  {
                    tools: ['ptc_next', 'ptc_invoke', 'ptc_result_chunk', 'ptc_complete', 'ptc_output_limit'],
                    ownerDeadline: true,
                    maxMessageBytes: config.maxMessageBytes,
                    maxPendingCalls: config.maxPendingCalls,
                    invoke: async (name, raw, rpcSignal): Promise<JsonValue> => {
                      try {
                        if (name === 'ptc_next') {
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
                        const active = environment.active
                        if (!active || active.settled || active.completed || !active.dispatched) throw new Error('Program traffic arrived outside its active evaluation')
                        active.signal.throwIfAborted()
                        active.guard()
                        if (name === 'ptc_result_chunk') {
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
                        if (name === 'ptc_output_limit') {
                          const notice = parseDto(PtcCompletionSchema, raw)
                          if (notice.token !== active.data.token) throw new Error('Output limit belongs to another evaluation')
                          active.finish({ error: { kind: 'output-limit', message: 'Program output limit exceeded; retained variables were cleared' } }, true)
                          return null
                        }
                        if (name === 'ptc_complete') {
                          const completion = parseDto(PtcCompletionSchema, raw)
                          if (completion.token !== active.data.token) throw new Error('Completion belongs to another evaluation')
                          active.completed = true
                          setImmediate((): void => active.finish(completion, completion.error?.kind === 'output-limit'))
                          return null
                        }
                        const call = parseDto(PtcInvocationSchema, raw)
                        if (call.token !== active.data.token || !active.data.tools.includes(call.name)) throw new Error('Program requested a tool outside its actor snapshot')
                        if (active.transfer) throw new Error('Consume the pending program result before invoking another tool')
                        const outcome = await active.context.invoke(call.name, call.args, active.signal)
                        active.signal.throwIfAborted()
                        active.guard()
                        if (active.settled || active.completed || environment.active !== active) throw new Error('Program evaluation ended before tool delivery')
                        active.calls.completed++
                        if (outcome.error) active.calls.failed++
                        const references = outcome.content.filter((part) => part.type !== 'text')
                        if (active.content.length + references.length > 99) {
                          active.finish({ error: { kind: 'output-limit', message: 'Too many program content references' } }, true)
                          return null
                        }
                        active.content.push(...references)
                        if (outcome.error) return { error: outcome.error }
                        const value = outcome.value ?? null
                        if (call.name === 'glob' || call.name === 'grep') {
                          const buffer = Buffer.from(JSON.stringify(value))
                          if (buffer.length + 1024 > config.maxMessageBytes) {
                            active.transfer = { id: randomUUID(), buffer, offset: 0 }
                            return { transfer: { id: active.transfer.id, bytes: buffer.length } }
                          }
                        }
                        return { value }
                      } catch (error: unknown) {
                        environment.active?.finish({ error: { kind: 'protocol', message: (error instanceof Error ? error.message : String(error)).slice(0, 2000) } }, true)
                        throw error
                      }
                    },
                  },
                  guard,
                  (chunk, truncated): void => environment.active?.admit(chunk.text, truncated),
                )
                void environment.handle.result.then(
                  (exit): void => {
                    environment.exit = exit
                    environment.active?.finish(
                      {
                        error: {
                          kind:
                            exit.status === 'sandbox-unavailable' || exit.error?.code === 'SANDBOX_RUNNER_FAILED'
                              ? 'sandbox-unavailable'
                              : exit.error?.code === 'PROCESS_CONTROL_INVALID'
                                ? 'protocol'
                                : 'process-exit',
                          message: `${exit.error?.message ?? 'Node process exited'}; exit=${exit.exitCode}; signal=${exit.signal ?? 'none'}; ${exit.stderr.slice(-1000)}`.slice(0, 2000),
                        },
                      },
                      true,
                    )
                    if (!environment.active) void stop(environment).catch((): void => {})
                  },
                  (error: unknown): void => {
                    environment.active?.finish({ error: { kind: 'process-exit', message: String(error).slice(0, 2000) } }, true)
                  },
                )
              })().catch((error: unknown): void => {
                evaluation.finish(
                  {
                    error: {
                      kind: evaluationSignal.aborted
                        ? deadline.signal.aborted
                          ? 'timeout'
                          : 'abort'
                        : error instanceof ToolExecutionError && error.code.startsWith('SANDBOX_')
                          ? 'sandbox-unavailable'
                          : 'process-exit',
                      message: String(error).slice(0, 2000),
                    },
                  },
                  true,
                )
              })
              await environment.starting
            } else if (!evaluation.settled && environment.next) {
              evaluation.dispatched = true
              environment.next(evaluation.data)
            }
            let completion = await result
            if (evaluation.bytes + Buffer.byteLength(JSON.stringify(completion)) > config.maxOutputBytes) {
              completion = { error: { kind: 'output-limit', message: 'Program completion exceeds its output budget; retained variables were cleared' } }
              discard = true
            }
            // Revoke in-flight tool authority and await the tool broker's durable nested commits before returning.
            deadline.abort()
            if (discard || !mode.retainsState || environment.exit || !environment.handle) {
              try {
                await stop(environment)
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
              sandbox: environment.sandbox ?? sandbox,
            }
          } finally {
            clearTimeout(timer)
            evaluationSignal.removeEventListener('abort', onAbort)
            evaluation.transfer = undefined
            environment.active = undefined
            environment.busy = false
          }
        },
      }
    },
  }
  hosts.add(host)
  return host
}
