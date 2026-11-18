import type { JobSource, JobView, ShellInput, ShellName, ProcessLaunch, ProcessOutput, ProcessResult, OperationApprovalScope } from '@workspace/shared'
import { canonicalJson } from '@workspace/shared/common'
import { shellToolSchemas, ProcessResultSchema, JobViewSchema } from '@workspace/shared/capabilities'
import { defineTool, ToolExecutionError, type ToolRegistry } from '../../execution/tools/tool-registry.ts'
import { shellExecutable } from '../sandbox/sandbox.ts'
import type { ProcessHost, ManagedProcess } from './process-host.ts'
import type { WorkspaceFiles } from '../../resources/workspace/workspace-tools.ts'
import type { JobRegistry, JobOutcome } from '../../automation/jobs/job-registry.ts'
import { Type } from 'typebox'

export interface ProcessToolExecution {
  authorize: (name: ShellName, args: ShellInput) => Promise<void>
  approval: () => OperationApprovalScope
  execute: () => Promise<ProcessResult | { jobId: string; job: JobView }>
}
export interface ProcessTools {
  bind: (input: { projectId: string; taskId: string; sessionId: string; toolId: string; signal: AbortSignal; authorized: () => boolean; jobSource?: JobSource }) => ProcessToolExecution
  read: (toolId: string, after: number) => ProcessOutput | null
  cancel: (projectId: string) => Promise<void>
}

export const createProcessTools = (host: ProcessHost, workspace: WorkspaceFiles, jobs?: JobRegistry): ProcessTools => {
  const running = new Map<string, { projectId: string; control: { abort: AbortController; process?: ManagedProcess }; work: Promise<ProcessResult> }>()
  return {
    read: (toolId, after) => running.get(toolId)?.control.process?.read(after) ?? null,
    cancel: async (projectId): Promise<void> => {
      await Promise.allSettled(
        [...running.values()]
          .filter((entry) => entry.projectId === projectId)
          .map((entry) => {
            entry.control.abort.abort(new ToolExecutionError('PROCESS_ACCESS_DENIED', 'file-authority-revoked'))
            return entry.work
          }),
      )
    },
    bind: (input) => {
      let launch: ProcessLaunch
      let directory: string | undefined
      let background = false
      let delivery: 'wakeup' | 'quiet' = 'wakeup'
      let kind: ShellName
      const guard = (checkTurn = true, cwd: string | undefined = directory): void => {
        if (checkTurn) input.signal.throwIfAborted()
        if (!input.authorized()) throw new ToolExecutionError('PROCESS_ACCESS_DENIED', 'Calling task file authority was revoked')
        const current = workspace.processPolicy(input.projectId, input.taskId, input.sessionId, cwd)
        if (canonicalJson(current) !== canonicalJson({ cwd: launch.cwd, policy: launch.policy }))
          throw new ToolExecutionError('PROCESS_POLICY_CHANGED', 'Process cwd or file policy changed after approval')
      }
      return {
        authorize: async (name, args): Promise<void> => {
          kind = name
          background = args.background ?? false
          delivery = args.delivery ?? 'wakeup'
          if (background && args.pty) throw new ToolExecutionError('PROCESS_INVALID_MODE', 'Background Shell uses closed stdin; PTY is foreground only')
          if (background && (!jobs || !input.jobSource)) throw new ToolExecutionError('JOB_HOST_UNAVAILABLE', 'Background Job owner is unavailable')
          directory = args.cwd
          const resolved = workspace.processPolicy(input.projectId, input.taskId, input.sessionId, directory)
          launch = {
            executable: await shellExecutable(name),
            args: name === 'bash' ? ['--noprofile', '--norc', '-c', args.command] : ['-NoLogo', '-NoProfile', ...(!args.pty ? ['-NonInteractive'] : []), '-Command', args.command],
            ...resolved,
            timeoutMs: args.timeout_ms ?? 120000,
            pty: args.pty ?? false,
            ...(args.input !== undefined || !args.pty ? { input: args.input ?? '' } : {}),
          }
          guard()
        },
        approval: () => ({
          operation: background ? '执行后台 Shell Job' : launch.pty ? '执行终端命令（PTY）' : '执行 Shell 命令',
          target: launch.args.at(-1)!,
          scope: `Session ${input.sessionId}; ${launch.policy.mode}`,
          permissions: ['process:execute', `sandbox:${launch.policy.mode}`],
          reason: '仅允许本次准确命令、输入和文件策略。Host 文件可能可读，不提供网络隔离。',
          execution: launch,
        }),
        execute: async (): Promise<ProcessResult | { jobId: string; job: JobView }> => {
          guard()
          if (background) {
            const jobId = jobs!.start({
              owner: input.sessionId,
              source: input.jobSource!,
              kind,
              label: launch.args.at(-1)!.slice(0, 1000),
              delivery,
              authorizeRead: (): void => guard(false, launch.cwd),
              run: (job) => {
                const control: { abort: AbortController; process?: ManagedProcess } = { abort: new AbortController() }
                const signal = AbortSignal.any([job.signal, control.abort.signal])
                const work = (async (): Promise<ProcessResult> => {
                  const process = await host.start(
                    launch,
                    signal,
                    undefined,
                    () => guard(false),
                    (chunk, truncated): void => {
                      if (truncated) job.append('\n[producer output truncated]\n')
                      job.append(chunk.stream === 'stderr' ? `[stderr] ${chunk.text}` : chunk.text)
                      const progress = chunk.text.trimEnd().split('\n').at(-1)
                      if (progress) job.progress(progress)
                    },
                  )
                  control.process = process
                  try {
                    return await process.result
                  } finally {
                    await process.release()
                  }
                })().finally(() => {
                  running.delete(input.toolId)
                })
                running.set(input.toolId, { projectId: input.projectId, control, work })
                return {
                  cancel: (reason): void => {
                    control.abort.abort(new Error(reason))
                  },
                  result: work.then(
                    (result): JobOutcome => ({
                      status: result.status === 'completed' ? 'completed' : result.status === 'cancelled' ? 'killed' : 'failed',
                      detail: `${result.status}; exit: ${result.exitCode}; signal: ${result.signal ?? 'none'}${result.cancellationReason ? `; ${result.cancellationReason}` : ''}${result.error ? `; ${result.error.message}` : ''}`,
                      resourcesMayRemain: result.status === 'runner-failed',
                    }),
                    (error: unknown): JobOutcome => {
                      // Before spawning, ProcessHost rethrows the signal reason only after startup cleanup.
                      if (!control.process && signal.aborted && error === signal.reason) return { status: 'killed', detail: `cancelled before process start; ${String(error)}` }
                      throw error
                    },
                  ),
                }
              },
            })
            return { jobId, job: jobs!.get(jobId, input.sessionId) }
          }
          const control: { abort: AbortController; process?: ManagedProcess } = { abort: new AbortController() }
          const work = (async (): Promise<ProcessResult> => {
            const process = await host.start(launch, AbortSignal.any([input.signal, control.abort.signal]), undefined, guard)
            control.process = process
            try {
              return await process.result
            } finally {
              await process.release()
            }
          })().finally(() => {
            running.delete(input.toolId)
          })
          running.set(input.toolId, { projectId: input.projectId, control, work })
          return work
        },
      }
    },
  }
}

export const registerProcessTools = (registry: Pick<ToolRegistry, 'register'>): (() => void) => {
  const release = (Object.keys(shellToolSchemas) as ShellName[]).map((name) =>
    registry.register(
      defineTool({
        name,
        version: '1.0.0',
        description: `Execute ${name} through the OS-confined process host and exact-call approval. Set background:true to return a Job id immediately and continue independent work; collect with job_output, cancel with job_kill. Jobs survive Turn Stop and end with their owner. delivery defaults to wakeup; quiet injects without waking idle owners. PTY is foreground only. Host files may be readable; networking is not isolated.`,
        roles: ['main', 'agent'],
        permission: 'file',
        initial: true,
        parameters: shellToolSchemas[name],
        authorize: async (args, context): Promise<void> => {
          if (!context.process) throw new ToolExecutionError('PROCESS_HOST_UNAVAILABLE', 'Process host is unavailable')
          await context.process.authorize(name, args as ShellInput)
        },
        approval: (_args, context) => context.process!.approval(),
        output: {
          schema: Type.Union([ProcessResultSchema, Type.Object({ jobId: Type.String(), job: JobViewSchema }, { additionalProperties: false })]),
          render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
          failure: (value) =>
            'jobId' in value || value.status === 'completed'
              ? undefined
              : { code: value.error?.code ?? 'ABORTED', message: value.error?.message ?? `Process cancelled: ${value.cancellationReason}`, name: 'ProcessExecutionError' },
          presentation: (_args, value) => ({ renderer: 'general:json', data: value }),
        },
        execute: async (_args, context) => context.process!.execute(),
      }),
    ),
  )
  return (): void => release.reverse().forEach((dispose) => dispose())
}
