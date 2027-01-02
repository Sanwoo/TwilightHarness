import { WorkflowError, type JobSource, type WorkflowInput, type WorkflowOutput, type WorkflowResult } from '@workspace/shared/capabilities'
import { randomUUID } from 'node:crypto'
import type { PiResources } from '../../execution/agent/pi-resources.ts'
import type { SubagentParent } from '../../execution/agent/subagent-host.ts'
import type { ProcessHost } from '../../platform/process/process-host.ts'
import type { JobHandle, JobOutcome } from '../jobs/job-registry.ts'
import type { ToolContext } from '../../execution/tools/tool-registry.ts'
import { validateWorkflow } from './workflow-validation.ts'
import { startWorkflowRun, type WorkflowRunHandle } from './workflow-host-run.ts'

export interface WorkflowCancelFilter {
  projectId?: string | undefined
  taskId?: string | undefined
  sessionId?: string | undefined
}

export interface WorkflowHost {
  execute: (input: WorkflowInput, parent: SubagentParent, source: JobSource, signal: AbortSignal) => Promise<WorkflowOutput>
  cancel: (filter?: WorkflowCancelFilter, reason?: string) => void
}

interface ActiveWorkflow {
  projectId: string
  taskId: string
  sessionId: string
  cancel: (reason: string) => void
}

const backgroundWorkflowOutcome = (runId: string, result: WorkflowResult): JobOutcome =>
  result.stopReason === 'completed'
    ? { status: 'completed', detail: `${result.agentsStarted} agents`, result: JSON.stringify({ runId, agentsStarted: result.agentsStarted, result: result.value }) }
    : result.stopReason === 'cancelled'
      ? { status: 'killed' }
      : { status: 'failed', detail: result.error }

const executeWorkflow = async (
  resources: PiResources,
  start: (input: WorkflowInput, runId: string, parent: SubagentParent, source: JobSource, signal: AbortSignal, job?: JobHandle) => WorkflowRunHandle,
  raw: WorkflowInput,
  parent: SubagentParent,
  source: JobSource,
  signal: AbortSignal,
): Promise<WorkflowOutput> => {
  signal.throwIfAborted()
  const input = structuredClone(raw)
  validateWorkflow(input)
  const runId = randomUUID()
  if (input.run_in_background) {
    if (!resources.jobs) throw new WorkflowError('INVALID_ARGUMENT', 'Background Job registry unavailable')
    const jobId = resources.jobs.start({
      owner: parent.sessionId,
      source,
      kind: 'workflow',
      label: input.meta.name,
      run: (job) => {
        const active = start(input, runId, parent, source, signal, job)
        return {
          cancel: active.cancel,
          result: active.result.then((result): JobOutcome => backgroundWorkflowOutcome(runId, result)),
        }
      },
    })
    return { kind: 'background', jobId, runId }
  }
  const result = await start(input, runId, parent, source, signal).result
  if (result.stopReason !== 'completed') throw new WorkflowError(result.stopReason === 'cancelled' ? 'CANCELLED' : 'AGENT_RESULT', result.error ?? 'Workflow failed')
  return { kind: 'foreground', runId, agentsStarted: result.agentsStarted, result: result.value }
}

/** Each main-owned run has one supervised process; all real work goes through the existing Pi child Host. */
export const createWorkflowHost = (resources: PiResources, processes: ProcessHost): WorkflowHost => {
  const active = new Set<ActiveWorkflow>()
  const start = (input: WorkflowInput, runId: string, parent: SubagentParent, source: JobSource, signal: AbortSignal, job?: JobHandle): WorkflowRunHandle => {
    const handle = startWorkflowRun(resources, processes, input, runId, parent, source, signal, job)
    const entry: ActiveWorkflow = { projectId: source.projectId, taskId: parent.taskId, sessionId: parent.sessionId, cancel: handle.cancel }
    active.add(entry)
    const release = (): void => {
      active.delete(entry)
    }
    void handle.result.then(release, release)
    return handle
  }
  const cancel = (filter: WorkflowCancelFilter = {}, reason = 'Workflow cancelled'): void => {
    for (const run of [...active]) {
      if (filter.projectId !== undefined && run.projectId !== filter.projectId) continue
      if (filter.taskId !== undefined && run.taskId !== filter.taskId) continue
      if (filter.sessionId !== undefined && run.sessionId !== filter.sessionId) continue
      run.cancel(reason)
    }
  }
  return {
    execute: async (raw, parent, source, signal): Promise<WorkflowOutput> => executeWorkflow(resources, start, raw, parent, source, signal),
    cancel,
  }
}

export const bindWorkflowTool = (host: WorkflowHost, parent: SubagentParent, source: JobSource, signal: AbortSignal): NonNullable<ToolContext['workflow']> => ({
  execute: (input) => host.execute(input, parent, source, signal),
})
