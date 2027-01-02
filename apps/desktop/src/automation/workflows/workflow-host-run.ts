/**
 * Module: automation/workflows/workflow-host-run
 * Responsibility: one supervised workflow run lifecycle, process execution, cleanup and outcome mapping.
 * Boundary: main-process orchestration only; members and child Host calls go through workflow-host-channel.
 */
import { WorkflowError, type JobSource, type WorkflowInput, type WorkflowRecord, type WorkflowResult } from '@workspace/shared/capabilities'
import { canonicalJson } from '@workspace/shared/common'
import { defaultExecutionSettings } from '@workspace/shared/tasks'
import { availableParallelism } from 'node:os'
import type { PiResources } from '../../execution/agent/pi-resources.ts'
import { verifyPiInputs } from '../../execution/agent/pi-verifier.ts'
import { subagentHost, type SubagentParent } from '../../execution/agent/subagent-host.ts'
import { workerResources } from '../../platform/resources/packaged-resources.ts'
import type { ManagedProcess, ProcessHost } from '../../platform/process/process-host.ts'
import { unpackedFileUrl } from '../../storage/asar-path.ts'
import type { JobHandle } from '../jobs/job-registry.ts'
import { createWorkflowInvoke, disposeWorkflowMember, endWorkflowMember, type WorkflowChannelContext, type WorkflowChannelState, type WorkflowEventData } from './workflow-host-channel.ts'

interface WorkflowRunState extends WorkflowChannelState {
  handle?: ManagedProcess
  cancellation?: string
}

/** Runtime context shared by all phases of one supervised workflow run. */
interface WorkflowRunContext extends Omit<WorkflowChannelContext, 'state'> {
  processes: ProcessHost
  runId: string
  source: JobSource
  ownerSignal: AbortSignal
  onAbort: () => void
  events: Promise<void>
  info: Omit<WorkflowRecord, 'revision' | 'event'>
  state: WorkflowRunState
  expectedLaunch?: string
}

/** Result handle and cancellation entry point for a started workflow run. */
export interface WorkflowRunHandle {
  result: Promise<WorkflowResult>
  cancel: (reason: string) => void
}

type WorkflowProcessResult = Awaited<ManagedProcess['result']>

const emitWorkflowEvent = (context: WorkflowRunContext, data: WorkflowEventData): Promise<void> => {
  const event = { namespace: 'harness.workflow' as const, runId: context.runId, time: Date.now(), ...data }
  context.events = context.events.then(async (): Promise<void> => {
    await context.resources.workflowHistory!.record(context.info, event)
    context.job?.append(`${JSON.stringify(event)}\n`)
    if (event.type === 'workflow/phase') context.job?.progress(event.title)
  })
  return context.events
}

const workflowGuard = (resources: PiResources, parent: SubagentParent, abortSignal: AbortSignal, expectedLaunch?: string): void => {
  abortSignal.throwIfAborted()
  const task = resources.readTask(parent.taskId)
  const child = parent.id === task.taskId ? undefined : task.children.find((row) => row.id === parent.id)
  const agent = child?.work?.agent ?? task.agent
  const project = resources.projectSnapshot(task.projectId)
  if (
    !resources.taskControl?.confirmed() ||
    agent?.sessionId !== parent.sessionId ||
    !project?.permissions.fileAccess ||
    (child?.work?.subagent?.authorization ?? task.authorization)?.fileAccess === false
  )
    throw new WorkflowError('CANCELLED', 'Workflow owner or file authority is unavailable')
  if (expectedLaunch !== undefined) {
    const current = resources.workspace?.processPolicy(task.projectId, task.taskId, parent.sessionId)
    if (!current || canonicalJson(current) !== expectedLaunch) throw new WorkflowError('CANCELLED', 'Workflow network or workspace policy changed')
  }
  verifyPiInputs(resources.registry, task, agent, project)
}

const executeWorkflowProcess = async (context: WorkflowRunContext): Promise<WorkflowProcessResult> => {
  const task = context.resources.readTask(context.parent.taskId)
  const settings = context.resources.executionSettings?.().settings ?? defaultExecutionSettings()
  const concurrency = Math.min(settings.maxActiveSubagents, Math.min(16, Math.max(1, availableParallelism() - 2)))
  const launch = context.resources.workspace!.processPolicy(task.projectId, task.taskId, context.parent.sessionId)
  context.expectedLaunch = canonicalJson(launch)
  const bootstrap = unpackedFileUrl(new URL(`../../${workerResources.workflow.file}`, import.meta.url))
  context.state.handle = await context.processes.start(
    {
      executable: 'node',
      args: ['--max-old-space-size=128', '--input-type=module', '--eval', `await import(${JSON.stringify(bootstrap)});`],
      cwd: launch.cwd,
      policy: { ...launch.policy, mode: 'read-only' },
      timeoutMs: 300000,
      pty: false,
    },
    context.abort.signal,
    {
      tools: ['workflow', 'workflow_result'],
      concurrentReads: ['workflow_result'],
      maxMessageBytes: 1048576,
      maxPendingCalls: 64,
      invoke: createWorkflowInvoke(context, concurrency),
    },
    context.guard,
  )
  return context.state.handle.result
}

const workflowExitOutcome = (context: WorkflowRunContext, exit: WorkflowProcessResult): WorkflowResult => {
  const cancellation = context.state.cancellation
  if (cancellation) return { value: null, stopReason: 'cancelled', agentsStarted: context.members.size, error: cancellation }
  const completion = context.state.completion
  if (exit.status !== 'completed' || !completion)
    return {
      value: null,
      stopReason: 'error',
      agentsStarted: context.members.size,
      error: `${exit.error?.code ?? 'AGENT_RESULT'}: ${exit.error?.message ?? exit.stderr ?? 'Workflow process failed'}`,
    }
  return { ...completion, agentsStarted: Math.max(completion.agentsStarted, context.members.size) }
}

const workflowErrorOutcome = (context: WorkflowRunContext, error: unknown): WorkflowResult => ({
  value: null,
  stopReason: context.state.cancellation ? 'cancelled' : 'error',
  agentsStarted: context.members.size,
  error: context.state.cancellation ?? String(error),
})

const cleanupWorkflowOutcome = async (context: WorkflowRunContext, outcome: WorkflowResult): Promise<WorkflowResult> => {
  context.abort.abort(new Error('Workflow disposal'))
  let next = outcome
  try {
    // Closing the control channel first drains any member admission already in flight.
    const processCleanup = await Promise.allSettled([context.state.handle?.release()])
    const memberCleanup = await Promise.allSettled(
      [...context.members.entries()].map(async ([id, member]): Promise<void> => {
        const drained = await Promise.allSettled([disposeWorkflowMember(context, id, member), member.done])
        const failed = drained.find((result) => result.status === 'rejected')
        await endWorkflowMember(context, member, failed ? 'failed' : 'cancelled')
        if (failed) throw failed.reason
      }),
    )
    await context.events
    const failed = [...processCleanup, ...memberCleanup].find((result) => result.status === 'rejected')
    if (failed) next = { value: null, stopReason: 'error', agentsStarted: context.members.size, error: `AGENT_RESULT: Workflow cleanup failed: ${String(failed.reason)}` }
  } catch (error: unknown) {
    next = { value: null, stopReason: 'error', agentsStarted: context.members.size, error: `AGENT_RESULT: Workflow cleanup failed: ${String(error)}` }
  }
  context.ownerSignal.removeEventListener('abort', context.onAbort)
  return next
}

const runWorkflow = async (context: WorkflowRunContext): Promise<WorkflowResult> => {
  let outcome: WorkflowResult
  try {
    context.guard()
    await context.emit({ type: 'workflow/start' })
    const exit = await executeWorkflowProcess(context)
    outcome = workflowExitOutcome(context, exit)
  } catch (error: unknown) {
    outcome = workflowErrorOutcome(context, error)
  }
  outcome = await cleanupWorkflowOutcome(context, outcome)
  const cancellation = context.state.cancellation
  if (cancellation && outcome.stopReason === 'completed') outcome = { value: null, stopReason: 'cancelled', agentsStarted: outcome.agentsStarted, error: cancellation }
  try {
    await context.emit({ type: 'workflow/end', result: outcome })
  } catch (error: unknown) {
    return { value: null, stopReason: 'error', agentsStarted: context.members.size, error: `Workflow recording failed: ${String(error)}` }
  }
  return outcome
}

/** Start one supervised workflow run and return its result/cancellation handle. */
export const startWorkflowRun = (
  resources: PiResources,
  processes: ProcessHost,
  input: WorkflowInput,
  runId: string,
  parent: SubagentParent,
  source: JobSource,
  signal: AbortSignal,
  job?: JobHandle,
): WorkflowRunHandle => {
  const abort = new AbortController()
  const ownerSignal = job?.signal ?? signal
  const state: WorkflowRunState = { eventBytes: 0, narrations: 0 }
  const cancel = (reason: string): void => {
    state.cancellation ??= reason
    abort.abort(new Error(reason))
  }
  const onAbort = (): void => cancel(ownerSignal.reason instanceof Error ? ownerSignal.reason.message : 'Workflow cancelled')
  ownerSignal.addEventListener('abort', onAbort, { once: true })
  if (ownerSignal.aborted) onAbort()
  const info: Omit<WorkflowRecord, 'revision' | 'event'> = { runId, owner: parent.sessionId, source, meta: input.meta, ...(job ? { jobId: job.id } : {}) }
  const context: WorkflowRunContext = {
    resources,
    processes,
    parent,
    input,
    source,
    runId,
    job,
    abort,
    ownerSignal,
    onAbort,
    guard: (): void => {
      try {
        workflowGuard(resources, parent, abort.signal, context.expectedLaunch)
      } catch (error: unknown) {
        if (error instanceof WorkflowError && error.code === 'CANCELLED') cancel(error.message)
        throw error
      }
    },
    emit: (data) => emitWorkflowEvent(context, data),
    events: Promise.resolve(),
    info,
    members: new Map(),
    children: subagentHost(resources),
    state,
  }
  return { result: runWorkflow(context), cancel }
}
