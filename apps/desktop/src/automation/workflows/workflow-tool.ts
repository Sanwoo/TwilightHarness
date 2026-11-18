import type { WorkflowInput, WorkflowOutput } from '@workspace/shared'
import { WorkflowInputSchema, WorkflowOutputSchema, WorkflowError } from '@workspace/shared/capabilities'
import { defineTool, ToolExecutionError, type ToolRegistry } from '../../execution/tools/tool-registry.ts'

export interface WorkflowExecution {
  execute: (input: WorkflowInput) => Promise<WorkflowOutput>
}
export const registerWorkflowTool = (registry: Pick<ToolRegistry, 'register'>): (() => void) =>
  registry.register(
    defineTool({
      name: 'workflow',
      version: '1.0.0',
      roles: ['main', 'agent'],
      permission: 'file',
      initial: true,
      description:
        'Use ONLY for explicit Workflow or large multi-agent orchestration; prefer spawn_agent for one or two delegations. Execute a JavaScript body with agent/parallel/pipeline/phase/log hooks. See script parameter for semantics. Foreground Stop drains the run; run_in_background returns an owned Job for job_output/job_kill.',
      parameters: WorkflowInputSchema,
      output: {
        schema: WorkflowOutputSchema,
        render: (args, value) => [
          {
            type: 'text',
            text:
              value.kind === 'background' ? `workflow "${args.meta.name}" started as Job ${value.jobId} (run ${value.runId}). Collect with job_output; cancel with job_kill.` : JSON.stringify(value),
          },
        ],
      },
      execute: async (args, context) => {
        if (!context.workflow) throw new WorkflowError('INVALID_ARGUMENT', 'Workflow process Host unavailable')
        try {
          return await context.workflow.execute(args)
        } catch (error: unknown) {
          if (error instanceof WorkflowError) throw new ToolExecutionError(error.code, error.message)
          throw error
        }
      },
    }),
  )
