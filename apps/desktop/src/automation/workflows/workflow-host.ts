import {
  WorkflowError,
  WorkflowResultSchema,
  type JobSource,
  type ModelSelection,
  type WorkflowEvent,
  type WorkflowInput,
  type WorkflowMember,
  type WorkflowOutput,
  type WorkflowRecord,
  type WorkflowResult,
} from '@workspace/shared/capabilities'
import { defaultExecutionSettings } from '@workspace/shared/tasks'
import { parseDto, snapshotJsonValue, type JsonValue } from '@workspace/shared/common'
import { randomUUID } from 'node:crypto'
import { availableParallelism } from 'node:os'
import { Type } from 'typebox'
import { Value } from 'typebox/value'
import type { PiResources } from '../../execution/agent/pi-resources.ts'
import { verifyPiInputs } from '../../execution/agent/pi-verifier.ts'
import { subagentHost, type SubagentParent } from '../../execution/agent/subagent-host.ts'
import { workerResources } from '../../app/packaged-resources.ts'
import type { JobHandle, JobOutcome } from '../jobs/job-registry.ts'
import type { ManagedProcess, ProcessHost } from '../../platform/process/process-host.ts'
import { unpackedFileUrl } from '../../storage/asar-path.ts'
import type { ToolContext } from '../../execution/tools/tool-registry.ts'
import { validateWorkflow, validateWorkflowAgentOptions } from './workflow-validation.ts'

export interface WorkflowHost {
  execute: (input: WorkflowInput, parent: SubagentParent, source: JobSource, signal: AbortSignal) => Promise<WorkflowOutput>
}
const CallSchema = Type.Object({ method: Type.Enum(['init', 'phase', 'log', 'agent', 'result', 'complete']), args: Type.Unknown() }, { additionalProperties: false })
const AgentSchema = Type.Object(
  { prompt: Type.String({ minLength: 1 }), seq: Type.Integer({ minimum: 1, maximum: 1000 }), phase: Type.Optional(Type.String()), opts: Type.Record(Type.String(), Type.Unknown()) },
  { additionalProperties: false },
)
type EventData = WorkflowEvent extends infer E ? (E extends WorkflowEvent ? Omit<E, 'namespace' | 'runId' | 'time'> : never) : never
interface Member {
  info: WorkflowMember
  done: Promise<void>
  ended: boolean
  cleanup?: Promise<void>
  value?: JsonValue
  error?: string
}

/** Each main-owned run has one supervised process; all real work goes through the existing Pi child Host. */
export const createWorkflowHost = (resources: PiResources, processes: ProcessHost): WorkflowHost => ({
  execute: async (raw, parent, source, signal): Promise<WorkflowOutput> => {
    signal.throwIfAborted()
    const input = structuredClone(raw)
    validateWorkflow(input)
    const runId = randomUUID()
    const run = (job?: JobHandle): { result: Promise<WorkflowResult>; cancel: (reason: string) => void } => {
      const abort = new AbortController()
      let cancellation: string | undefined
      const cancel = (reason: string): void => {
        cancellation ??= reason
        abort.abort(new Error(reason))
      }
      const ownerSignal = job?.signal ?? signal
      const onAbort = (): void => cancel(ownerSignal.reason instanceof Error ? ownerSignal.reason.message : 'Workflow cancelled')
      ownerSignal.addEventListener('abort', onAbort, { once: true })
      if (ownerSignal.aborted) onAbort()
      const info: Omit<WorkflowRecord, 'revision' | 'event'> = { runId, owner: parent.sessionId, source, meta: input.meta, ...(job ? { jobId: job.id } : {}) }
      const members = new Map<string, Member>()
      const children = subagentHost(resources)
      let handle: ManagedProcess | undefined
      let completion: WorkflowResult | undefined
      let events = Promise.resolve()
      let eventBytes = 0
      let narrations = 0
      const emit = (data: EventData): Promise<void> => {
        const event = { namespace: 'harness.workflow' as const, runId, time: Date.now(), ...data }
        events = events.then(async (): Promise<void> => {
          await resources.workflowHistory!.record(info, event)
          job?.append(`${JSON.stringify(event)}\n`)
          if (event.type === 'workflow/phase') job?.progress(event.title)
        })
        return events
      }
      const guard = (): void => {
        abort.signal.throwIfAborted()
        const task = resources.readTask(parent.taskId)
        const child = parent.id === task.taskId ? undefined : task.children.find((child) => child.id === parent.id)
        const agent = child?.work?.agent ?? task.agent
        const project = resources.projectSnapshot(task.projectId)
        if (
          !resources.taskControl?.confirmed() ||
          agent?.sessionId !== parent.sessionId ||
          !project?.permissions.fileAccess ||
          (child?.work?.subagent?.authorization ?? task.authorization)?.fileAccess === false
        )
          throw new WorkflowError('CANCELLED', 'Workflow owner or file authority is unavailable')
        verifyPiInputs(resources.registry, task, agent, project)
      }
      const disposeMember = (id: string, member: Member): Promise<void> => (member.cleanup ??= children.dispose(parent, id))
      const endMember = async (member: Member, outcome: 'completed' | 'failed' | 'cancelled'): Promise<void> => {
        if (member.ended) return
        member.ended = true
        await emit({ type: 'workflow/agent-end', member: member.info, outcome })
      }
      const result = (async (): Promise<WorkflowResult> => {
        let outcome: WorkflowResult
        try {
          guard()
          await emit({ type: 'workflow/start' })
          const task = resources.readTask(parent.taskId)
          const settings = resources.executionSettings?.().settings ?? defaultExecutionSettings()
          const concurrency = Math.min(settings.maxActiveSubagents, Math.min(16, Math.max(1, availableParallelism() - 2)))
          const launch = resources.workspace!.processPolicy(task.projectId, task.taskId, parent.sessionId)
          const bootstrap = unpackedFileUrl(new URL(`../../${workerResources.workflow.file}`, import.meta.url))
          handle = await processes.start(
            {
              executable: 'node',
              args: ['--max-old-space-size=128', '--input-type=module', '--eval', `await import(${JSON.stringify(bootstrap)});`],
              cwd: launch.cwd,
              policy: { ...launch.policy, mode: 'read-only' },
              timeoutMs: 300000,
              pty: false,
            },
            abort.signal,
            {
              tools: ['workflow', 'workflow_result'],
              concurrentReads: ['workflow_result'],
              maxMessageBytes: 1048576,
              maxPendingCalls: 64,
              invoke: async (name, raw, rpcSignal): Promise<JsonValue> => {
                let method: string | undefined
                let starting = false
                try {
                  guard()
                  const call = parseDto(CallSchema, raw)
                  if ((name === 'workflow_result') !== (call.method === 'result')) throw new WorkflowError('INVALID_ARGUMENT', 'Invalid Workflow channel')
                  method = call.method
                  if (completion) throw new WorkflowError('INVALID_ARGUMENT', 'Workflow already completed')
                  if (call.method === 'init') return { value: snapshotJsonValue({ ...input, concurrency }) }
                  if (call.method === 'phase' || call.method === 'log') {
                    if (typeof call.args !== 'string' || (call.method === 'phase' && !call.args.length)) throw new WorkflowError('INVALID_ARGUMENT', 'Expected a progress string')
                    eventBytes += Buffer.byteLength(call.args)
                    if (eventBytes > 262144 || ++narrations > 2048) throw new WorkflowError('ITEM_CAP', 'Workflow narration exceeds 256 KiB or 2048 entries')
                    await emit(call.method === 'phase' ? { type: 'workflow/phase', title: call.args } : { type: 'workflow/log', message: call.args })
                    return { value: null }
                  }
                  if (call.method === 'complete') {
                    completion = parseDto(WorkflowResultSchema, call.args)
                    return { value: null }
                  }
                  if (call.method === 'result') {
                    if (typeof call.args !== 'string' || !members.has(call.args)) throw new WorkflowError('INVALID_ARGUMENT', 'Unknown Workflow member')
                    const member = members.get(call.args)!
                    rpcSignal.throwIfAborted()
                    let cancel = (): void => {}
                    await Promise.race([
                      member.done,
                      new Promise<never>((_resolve, reject) => {
                        cancel = (): void => reject(rpcSignal.reason)
                        rpcSignal.addEventListener('abort', cancel, { once: true })
                        if (rpcSignal.aborted) cancel()
                      }),
                    ]).finally(() => rpcSignal.removeEventListener('abort', cancel))
                    rpcSignal.throwIfAborted()
                    guard()
                    if (member.error) throw new WorkflowError('AGENT_RESULT', member.error)
                    return { value: { value: member.value ?? null } }
                  }
                  const args = parseDto(AgentSchema, call.args)
                  const opts = validateWorkflowAgentOptions(snapshotJsonValue(args.opts), (code, message): never => {
                    throw new WorkflowError(code, message)
                  })
                  if (members.size >= 1000 || [...members.values()].some((row) => row.info.seq === args.seq)) throw new WorkflowError('AGENT_CAP', 'Repeated sequence or total agent cap reached')
                  const parentTask = resources.readTask(parent.taskId)
                  const inheritedModel = parent.id === parentTask.taskId ? parentTask.agent?.model : parentTask.children.find((child) => child.id === parent.id)?.work?.agent.model
                  const model: ModelSelection | undefined =
                    opts.provider !== undefined || opts.model !== undefined
                      ? { provider: opts.provider ?? inheritedModel?.provider ?? '', model: opts.model ?? inheritedModel?.model ?? '' }
                      : undefined
                  starting = true
                  const receipt = await children.start(
                    parent,
                    { prompt: args.prompt, delivery: 'caller', ...(opts.schema ? { outputSchema: opts.schema } : {}), ...(model ? { model } : {}) },
                    'spawn',
                    abort.signal,
                  )
                  const firstLine = args.prompt.split('\n')[0]!
                  const member: Member = {
                    info: {
                      seq: args.seq,
                      childId: receipt.childId,
                      label: opts.label ?? (firstLine.length > 48 ? `${firstLine.slice(0, 47)}…` : firstLine),
                      ...(args.phase === undefined ? {} : { phase: args.phase }),
                    },
                    done: Promise.resolve(),
                    ended: false,
                  }
                  members.set(receipt.childId, member)
                  await emit({ type: 'workflow/agent-start', member: member.info })
                  member.done = (async (): Promise<void> => {
                    let settled: Awaited<ReturnType<typeof children.wait>>[number] | undefined
                    while (!settled) settled = (await children.wait(parent, [receipt.childId], abort.signal, 30000))[0]
                    const valid = settled.phase === 'completed' && (!opts.schema || (settled.structured !== undefined && Value.Check(opts.schema, settled.structured)))
                    const value = valid ? (opts.schema ? settled.structured! : settled.output) : null
                    await disposeMember(receipt.childId, member)
                    await endMember(member, valid ? 'completed' : 'failed')
                    member.value = value
                  })().catch(async (error: unknown): Promise<void> => {
                    member.error = String(error)
                    if (!abort.signal.aborted) await endMember(member, 'failed')
                  })
                  void member.done.catch(() => {})
                  return { value: { childId: receipt.childId } }
                } catch (error: unknown) {
                  return {
                    error: {
                      code: error instanceof WorkflowError ? error.code : starting ? 'AGENT_START' : method === 'result' ? 'AGENT_RESULT' : 'INVALID_ARGUMENT',
                      message: String(error).slice(0, 2000),
                    },
                  }
                }
              },
            },
            guard,
          )
          const exit = await handle.result
          outcome = cancellation
            ? { value: null, stopReason: 'cancelled', agentsStarted: members.size, error: cancellation }
            : exit.status !== 'completed' || !completion
              ? { value: null, stopReason: 'error', agentsStarted: members.size, error: `${exit.error?.code ?? 'AGENT_RESULT'}: ${exit.error?.message ?? exit.stderr ?? 'Workflow process failed'}` }
              : { ...completion, agentsStarted: Math.max(completion.agentsStarted, members.size) }
        } catch (error: unknown) {
          outcome = { value: null, stopReason: cancellation ? 'cancelled' : 'error', agentsStarted: members.size, error: cancellation ?? String(error) }
        } finally {
          // Revoke script authority, then drain every accepted member including dropped hook promises.
          abort.abort(new Error('Workflow disposal'))
          try {
            // Closing the control channel first drains any member admission already in flight.
            const processCleanup = await Promise.allSettled([handle?.release()])
            const memberCleanup = await Promise.allSettled(
              [...members.entries()].map(async ([id, member]): Promise<void> => {
                const drained = await Promise.allSettled([disposeMember(id, member), member.done])
                const failed = drained.find((result) => result.status === 'rejected')
                await endMember(member, failed ? 'failed' : 'cancelled')
                if (failed) throw failed.reason
              }),
            )
            await events
            const failed = [...processCleanup, ...memberCleanup].find((result) => result.status === 'rejected')
            if (failed) outcome = { value: null, stopReason: 'error', agentsStarted: members.size, error: `AGENT_RESULT: Workflow cleanup failed: ${String(failed.reason)}` }
          } catch (error: unknown) {
            outcome = { value: null, stopReason: 'error', agentsStarted: members.size, error: `AGENT_RESULT: Workflow cleanup failed: ${String(error)}` }
          }
          ownerSignal.removeEventListener('abort', onAbort)
        }
        if (cancellation && outcome.stopReason === 'completed') outcome = { value: null, stopReason: 'cancelled', agentsStarted: outcome.agentsStarted, error: cancellation }
        try {
          await emit({ type: 'workflow/end', result: outcome })
        } catch (error: unknown) {
          return { value: null, stopReason: 'error', agentsStarted: members.size, error: `Workflow recording failed: ${String(error)}` }
        }
        return outcome
      })()
      return { result, cancel }
    }
    if (input.run_in_background) {
      if (!resources.jobs) throw new WorkflowError('INVALID_ARGUMENT', 'Background Job registry unavailable')
      const jobId = resources.jobs.start({
        owner: parent.sessionId,
        source,
        kind: 'workflow',
        label: input.meta.name,
        run: (job) => {
          const active = run(job)
          return {
            cancel: active.cancel,
            result: active.result.then((result): JobOutcome =>
              result.stopReason === 'completed'
                ? { status: 'completed', detail: `${result.agentsStarted} agents`, result: JSON.stringify({ runId, agentsStarted: result.agentsStarted, result: result.value }) }
                : result.stopReason === 'cancelled'
                  ? { status: 'killed' }
                  : { status: 'failed', detail: result.error },
            ),
          }
        },
      })
      return { kind: 'background', jobId, runId }
    }
    const result = await run().result
    if (result.stopReason !== 'completed') throw new WorkflowError(result.stopReason === 'cancelled' ? 'CANCELLED' : 'AGENT_RESULT', result.error ?? 'Workflow failed')
    return { kind: 'foreground', runId, agentsStarted: result.agentsStarted, result: result.value }
  },
})

export const bindWorkflowTool = (host: WorkflowHost, parent: SubagentParent, source: JobSource, signal: AbortSignal): NonNullable<ToolContext['workflow']> => ({
  execute: (input) => host.execute(input, parent, source, signal),
})
