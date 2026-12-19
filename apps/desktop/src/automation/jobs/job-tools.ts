import { type JobOutput, type JobView, JobCancelResultSchema, JobOutputSchema, jobToolSchemas, JobViewSchema } from '@workspace/shared/capabilities'
import type { TaskState } from '@workspace/shared/tasks'
import { Type } from 'typebox'
import type { PiResources } from '../../execution/agent/pi-resources.ts'
import { defineTool, type ToolRegistry } from '../../execution/tools/tool-registry.ts'

type Resources = Pick<PiResources, 'jobs' | 'readTask' | 'conversations' | 'scope'>

import { actorActivations } from '../../execution/agent/actor-activations.ts'

export interface JobToolExecution {
  list: () => JobView[]
  output: (id: string, wait?: boolean, timeoutMs?: number) => Promise<JobOutput>
  kill: (id: string, reason?: string) => Promise<{ outcome: 'requested' | 'already-finished'; job: JobView }>
}

export const bindJobTools = (resources: Resources, task: TaskState, owner: string, signal: AbortSignal, childId?: string): JobToolExecution => {
  const jobs = resources.jobs!
  return {
    list: () => jobs.list(owner),
    kill: async (id, reason) => ({ outcome: await jobs.cancel(id, owner, reason ?? 'cancelled by the model', 'model'), job: jobs.get(id, owner) }),
    output: async (id, wait, timeoutMs) => {
      const steer = new AbortController()
      const check = (): void => {
        const current = resources.readTask(task.taskId)
        const child = childId ? current.children.find((row) => row.id === childId)?.work : undefined
        const pending = childId
          ? child?.inputs?.some((input) => input.delivery === 'steer' && child.agent.pendingInputs.some((ref) => ref.id === input.content.id))
          : resources.conversations.find(task.taskId)?.turns.some((input) => input.source.kind === 'user' && input.target === 'next-step' && input.status === 'waiting')
        if (pending) steer.abort(new Error('user steered'))
      }
      const unsubscribe = childId ? actorActivations(resources.scope).subscribe(check) : resources.conversations.subscribe(owner, check)
      try {
        check()
        return await jobs.collect(id, owner, { wait, timeoutMs, signal, steer: steer.signal })
      } finally {
        unsubscribe?.()
      }
    },
  }
}

export const registerJobTools = (registry: Pick<ToolRegistry, 'register'>): (() => void) => {
  const releases = [
    registry.register(
      defineTool({
        name: 'job_list',
        version: '1.0.0',
        description: 'List your live registry Jobs and their actual state. Historical Jobs from previous hosts cannot be controlled.',
        roles: ['main', 'agent'],
        initial: true,
        parameters: jobToolSchemas.job_list,
        output: { schema: Type.Array(JobViewSchema), render: (_args, jobs) => [{ type: 'text', text: JSON.stringify(jobs) }] },
        execute: async (_args, context) => context.jobs!.list(),
      }),
    ),
    registry.register(
      defineTool({
        name: 'job_output',
        permission: 'file',
        version: '1.0.0',
        description:
          'Consume output since your previous read, and collect the final result once. wait:true blocks up to timeout_ms (default 30s, maximum 10min). Timeout or user steering releases only this wait. Track ids; continue independent work and collect relevant Jobs before answering.',
        roles: ['main', 'agent'],
        initial: true,
        parameters: jobToolSchemas.job_output,
        output: {
          schema: JobOutputSchema,
          render: (_args, value) => [
            {
              type: 'text',
              text: `${value.lossy ? '[output truncated]\n' : ''}${value.text}${value.result ? `\n${value.result}` : ''}\n[status: ${value.job.status}${value.releasedBy ? `; ${value.releasedBy}` : ''}${value.job.progress ? `; ${value.job.progress}` : ''}${value.job.detail ? `; ${value.job.detail}` : ''}${value.job.resourcesMayRemain ? '; cleanup unconfirmed; resources may remain' : ''}]`,
            },
          ],
        },
        execute: (args, context) => context.jobs!.output(args.job_id, args.wait, args.timeout_ms),
      }),
    ),
    registry.register(
      defineTool({
        name: 'job_kill',
        version: '1.0.0',
        description:
          'Request cancellation of an unneeded Job. stopping still occupies capacity; only the actual producer outcome establishes completion. Your kill suppresses its completion notice; user cancellation does not.',
        roles: ['main', 'agent'],
        initial: true,
        parameters: jobToolSchemas.job_kill,
        output: { schema: JobCancelResultSchema, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
        execute: (args, context) => context.jobs!.kill(args.job_id, args.reason),
      }),
    ),
  ]
  return (): void => releases.reverse().forEach((release) => release())
}
