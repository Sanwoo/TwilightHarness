import {
  type JobSource,
  type JobView,
  type ShellInput,
  type ShellName,
  type ProcessLaunch,
  type ProcessOutput,
  type ProcessResult,
  shellToolSchemas,
  ProcessResultSchema,
  JobViewSchema,
} from '@workspace/shared/capabilities'
import type { OperationApprovalScope } from '@workspace/shared/tasks'
import { canonicalJson } from '@workspace/shared/common'
import { defineTool, ToolExecutionError, type ToolRegistry } from '../../execution/tools/tool-registry.ts'
import { shellExecutable } from '../sandbox/sandbox.ts'
import type { ProcessHost, ManagedProcess } from './process-host.ts'
import type { WorkspaceFiles } from '../../resources/workspace/workspace-tools.ts'
import type { JobRegistry, JobHandle, JobOutcome, JobProducer } from '../../automation/jobs/job-registry.ts'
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
  /** Whether this project currently owns a foreground or background process run. */
  isActive?: ((projectId: string) => boolean) | undefined
}

type ProcessBindInput = Parameters<ProcessTools['bind']>[0]
interface RunningProcess {
  projectId: string
  control: { abort: AbortController; process?: ManagedProcess }
  work: Promise<ProcessResult>
}
interface BoundProcessOperation {
  launch: ProcessLaunch
  directory: string | undefined
  background: boolean
  delivery: 'wakeup' | 'quiet'
  kind: ShellName
}

const assertProcessPolicy = (operation: BoundProcessOperation, workspace: WorkspaceFiles, input: ProcessBindInput, checkTurn = true, cwd: string | undefined = operation.directory): void => {
  if (checkTurn) input.signal.throwIfAborted()
  if (!input.authorized()) throw new ToolExecutionError('PROCESS_ACCESS_DENIED', 'Calling task file authority was revoked')
  const current = workspace.processPolicy(input.projectId, input.taskId, input.sessionId, cwd)
  if (canonicalJson(current) !== canonicalJson({ cwd: operation.launch.cwd, policy: operation.launch.policy }))
    throw new ToolExecutionError('PROCESS_POLICY_CHANGED', 'Process cwd or file policy changed after approval')
}

const authorizeProcessOperation = async (workspace: WorkspaceFiles, input: ProcessBindInput, jobs: JobRegistry | undefined, name: ShellName, args: ShellInput): Promise<BoundProcessOperation> => {
  const background = args.background ?? false
  const delivery = args.delivery ?? 'wakeup'
  if (background && args.pty) throw new ToolExecutionError('PROCESS_INVALID_MODE', 'Background Shell uses closed stdin; PTY is foreground only')
  if (background && (!jobs || !input.jobSource)) throw new ToolExecutionError('JOB_HOST_UNAVAILABLE', 'Background Job owner is unavailable')
  const directory = args.cwd
  const resolved = workspace.processPolicy(input.projectId, input.taskId, input.sessionId, directory)
  const launch: ProcessLaunch = {
    executable: await shellExecutable(name),
    args: name === 'bash' ? ['--noprofile', '--norc', '-c', args.command] : ['-NoLogo', '-NoProfile', ...(!args.pty ? ['-NonInteractive'] : []), '-Command', args.command],
    ...resolved,
    timeoutMs: args.timeout_ms ?? 120000,
    pty: args.pty ?? false,
    ...(args.input !== undefined || !args.pty ? { input: args.input ?? '' } : {}),
  }
  const operation: BoundProcessOperation = { launch, directory, background, delivery, kind: name }
  assertProcessPolicy(operation, workspace, input)
  return operation
}

const processApproval = (operation: BoundProcessOperation, input: ProcessBindInput): OperationApprovalScope => ({
  operation: operation.background ? '执行后台 Shell Job' : operation.launch.pty ? '执行终端命令（PTY）' : '执行 Shell 命令',
  target: operation.launch.args.at(-1)!,
  scope: `Session ${input.sessionId}; ${operation.launch.policy.mode}`,
  permissions: ['process:execute', `sandbox:${operation.launch.policy.mode}`],
  reason: '仅允许本次准确命令、输入和文件策略。受限模式写入受沙箱限制，敏感路径拒绝读取，网络默认断网且仅允许白名单域名。',
  execution: operation.launch,
})

const processStatusLabels: Record<ProcessResult['status'], string> = {
  completed: '已完成',
  failed: '执行失败',
  cancelled: '已取消',
  'sandbox-unavailable': '沙箱不可用',
  'runner-failed': '执行进程异常退出',
  'policy-denied': '许可策略拒绝执行',
}

const processJobDetail = (result: ProcessResult): string => {
  const parts = [processStatusLabels[result.status]]
  if (result.exitCode !== null) parts.push(`退出码 ${result.exitCode}`)
  if (result.signal) parts.push(`信号 ${result.signal}`)
  if (result.cancellationReason) parts.push(`取消原因：${result.cancellationReason}`)
  if (result.error && result.error.code === 'PROCESS_HOST_FAILED') parts.push('执行宿主异常中断，进程清理结果未确认')
  else if (result.error && result.error.code !== 'PROCESS_EXIT_FAILED') parts.push(`错误：${result.error.message}`)
  return parts.join('；')
}

const runBackgroundProcessJob = (
  operation: BoundProcessOperation,
  running: Map<string, RunningProcess>,
  host: ProcessHost,
  workspace: WorkspaceFiles,
  input: ProcessBindInput,
  job: JobHandle,
): JobProducer => {
  const control: RunningProcess['control'] = { abort: new AbortController() }
  const signal = AbortSignal.any([job.signal, control.abort.signal])
  const work = (async (): Promise<ProcessResult> => {
    const process = await host.start(
      operation.launch,
      signal,
      undefined,
      () => assertProcessPolicy(operation, workspace, input, false),
      (chunk, truncated): void => {
        if (truncated) job.append('\n[后台任务输出已截断]\n')
        job.append(chunk.stream === 'stderr' ? `[stderr] ${chunk.text}` : chunk.text)
        const trimmed = chunk.text.trimEnd()
        const newline = trimmed.lastIndexOf('\n')
        const progress = newline < 0 ? trimmed : trimmed.slice(newline + 1)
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
        detail: processJobDetail(result),
        resourcesMayRemain: result.status === 'runner-failed',
      }),
      (error: unknown): JobOutcome => {
        // Before spawning, ProcessHost rethrows the signal reason only after startup cleanup.
        if (!control.process && signal.aborted && error === signal.reason) return { status: 'killed', detail: '进程启动前已取消' }
        throw error
      },
    ),
  }
}

const startBackgroundProcessJob = (
  operation: BoundProcessOperation,
  running: Map<string, RunningProcess>,
  host: ProcessHost,
  workspace: WorkspaceFiles,
  jobs: JobRegistry,
  input: ProcessBindInput,
): { jobId: string; job: JobView } => {
  const jobId = jobs.start({
    owner: input.sessionId,
    source: input.jobSource!,
    kind: operation.kind,
    label: operation.launch.args.at(-1)!.slice(0, 1000),
    delivery: operation.delivery,
    authorizeRead: (): void => assertProcessPolicy(operation, workspace, input, false, operation.launch.cwd),
    run: (job) => runBackgroundProcessJob(operation, running, host, workspace, input, job),
  })
  return { jobId, job: jobs.get(jobId, input.sessionId) }
}

const runForegroundProcess = (
  operation: BoundProcessOperation,
  running: Map<string, RunningProcess>,
  host: ProcessHost,
  workspace: WorkspaceFiles,
  input: ProcessBindInput,
): Promise<ProcessResult> => {
  const control: RunningProcess['control'] = { abort: new AbortController() }
  const work = (async (): Promise<ProcessResult> => {
    const process = await host.start(operation.launch, AbortSignal.any([input.signal, control.abort.signal]), undefined, () => assertProcessPolicy(operation, workspace, input))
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
}

const executeProcessOperation = (
  operation: BoundProcessOperation,
  running: Map<string, RunningProcess>,
  host: ProcessHost,
  workspace: WorkspaceFiles,
  jobs: JobRegistry | undefined,
  input: ProcessBindInput,
): Promise<ProcessResult | { jobId: string; job: JobView }> => {
  assertProcessPolicy(operation, workspace, input)
  if (operation.background) return Promise.resolve(startBackgroundProcessJob(operation, running, host, workspace, jobs!, input))
  return runForegroundProcess(operation, running, host, workspace, input)
}

const createProcessBinding = (running: Map<string, RunningProcess>, host: ProcessHost, workspace: WorkspaceFiles, jobs: JobRegistry | undefined, input: ProcessBindInput): ProcessToolExecution => {
  let operation: BoundProcessOperation
  return {
    authorize: async (name, args): Promise<void> => {
      operation = await authorizeProcessOperation(workspace, input, jobs, name, args)
    },
    approval: () => processApproval(operation, input),
    execute: () => executeProcessOperation(operation, running, host, workspace, jobs, input),
  }
}

export const createProcessTools = (host: ProcessHost, workspace: WorkspaceFiles, jobs?: JobRegistry): ProcessTools => {
  const running = new Map<string, RunningProcess>()
  return {
    read: (toolId, after) => running.get(toolId)?.control.process?.read(after) ?? null,
    isActive: (projectId): boolean => [...running.values()].some((entry) => entry.projectId === projectId),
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
    bind: (input) => createProcessBinding(running, host, workspace, jobs, input),
  }
}

export const registerProcessTools = (registry: Pick<ToolRegistry, 'register'>): (() => void) => {
  const release = (Object.keys(shellToolSchemas) as ShellName[]).map((name) =>
    registry.register(
      defineTool({
        name,
        version: '1.0.0',
        description: `Execute ${name} through the OS-confined process host and exact-call approval. Set background:true to return a Job id; collect with job_output, cancel with job_kill. Jobs survive Turn Stop and end with their owner. delivery defaults to wakeup; quiet injects without waking idle owners. PTY is foreground only. Restricted modes limit writes to authorized roots and private temp, deny sensitive reads, and block network except allowlisted domains.`,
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
