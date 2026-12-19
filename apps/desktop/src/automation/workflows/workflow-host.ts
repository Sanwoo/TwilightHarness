import { WorkflowError, type JobSource, type WorkflowInput, type WorkflowOutput, type WorkflowResult } from '@workspace/shared/capabilities'
import { randomUUID } from 'node:crypto'
import type { PiResources } from '../../execution/agent/pi-resources.ts'
import type { SubagentParent } from '../../execution/agent/subagent-host.ts'
import type { ProcessHost } from '../../platform/process/process-host.ts'
import type { JobOutcome } from '../jobs/job-registry.ts'
import type { ToolContext } from '../../execution/tools/tool-registry.ts'
import { validateWorkflow } from './workflow-validation.ts'
import { startWorkflowRun } from './workflow-host-run.ts'

export interface WorkflowHost {
  execute: (input: WorkflowInput, parent: SubagentParent, source: JobSource, signal: AbortSignal) => Promise<WorkflowOutput>
}

const backgroundWorkflowOutcome = (runId: string, result: WorkflowResult): JobOutcome =>
  result.stopReason === 'completed'
    ? { status: 'completed', detail: `${result.agentsStarted} agents`, result: JSON.stringify({ runId, agentsStarted: result.agentsStarted, result: result.value }) }
    : result.stopReason === 'cancelled'
      ? { status: 'killed' }
      : { status: 'failed', detail: result.error }

const executeWorkflow = async (resources: PiResources, processes: ProcessHost, raw: WorkflowInput, parent: SubagentParent, source: JobSource, signal: AbortSignal): Promise<WorkflowOutput> => {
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
        const active = startWorkflowRun(resources, processes, input, runId, parent, source, signal, job)
        return {
          cancel: active.cancel,
          result: active.result.then((result): JobOutcome => backgroundWorkflowOutcome(runId, result)),
        }
      },
    })
    return { kind: 'background', jobId, runId }
  }
  const result = await startWorkflowRun(resources, processes, input, runId, parent, source, signal).result
  if (result.stopReason !== 'completed') throw new WorkflowError(result.stopReason === 'cancelled' ? 'CANCELLED' : 'AGENT_RESULT', result.error ?? 'Workflow failed')
  return { kind: 'foreground', runId, agentsStarted: result.agentsStarted, result: result.value }
}

/** Each main-owned run has one supervised process; all real work goes through the existing Pi child Host. */
export const createWorkflowHost = (resources: PiResources, processes: ProcessHost): WorkflowHost => ({
  execute: async (raw, parent, source, signal): Promise<WorkflowOutput> => executeWorkflow(resources, processes, raw, parent, source, signal),
})

export const bindWorkflowTool = (host: WorkflowHost, parent: SubagentParent, source: JobSource, signal: AbortSignal): NonNullable<ToolContext['workflow']> => ({
  execute: (input) => host.execute(input, parent, source, signal),
})
