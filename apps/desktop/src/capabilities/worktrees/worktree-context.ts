/**
 * Module: capabilities/worktrees/worktree-context
 * Responsibility: worktree session lookup, authority guards, Git execution and path authorization.
 * Boundary: runs Git through the supervised ProcessHost; no Electron or app-layer policy.
 */
import type { ProcessPolicy } from '@workspace/shared/capabilities'
import { canonicalJson } from '@workspace/shared/common'
import { delimiter, join } from 'node:path'
import type { ConversationResources, ProfileScopeResources, TaskApi, WorkspaceResources } from '../../kernel/contracts/profile.ts'
import type { ProcessHost } from '../../platform/process/process-host.ts'
import { executablePath, systemPath } from '../../platform/sandbox/sandbox.ts'
import { LocalOperationError } from '../../storage/local-error.ts'

/** Resources required by worktree operations. */
export type WorktreeResources = Pick<ConversationResources, 'conversations'> & Pick<ProfileScopeResources, 'projectSnapshot'> & Pick<TaskApi, 'readTask'> & Pick<WorkspaceResources, 'workspace'>

/** Runtime dependencies shared by worktree operations. */
export interface WorktreeRuntime {
  resources: WorktreeResources
  host: ProcessHost
  gitCommand: string
}

/** Authorized worktree execution context scoped to one task and directory generation. */
export interface WorktreeContext {
  cwd: string
  policy: ProcessPolicy
  guard: () => void
  path: (value: string) => string
  node: (program: string, cwd?: string) => Promise<string>
  git: (cwd: string, args: string[], allowed?: number[], overrides?: Record<string, string>) => Promise<{ stdout: string; code: number }>
}

type WorktreeLaunch = ReturnType<WorktreeResources['workspace']['processPolicy']>

interface WorktreeContextState {
  resources: WorktreeResources
  host: ProcessHost
  gitCommand: string
  taskId: string
  directory: string
  signal: AbortSignal
  projectId: string
  sessionId: string
  launch: WorktreeLaunch
  targets: Set<string>
}

/** Resolve the conversation session and ensure its workspace is available. */
export const worktreeSession = (resources: WorktreeResources, taskId: string): NonNullable<ReturnType<ConversationResources['conversations']['find']>> => {
  const value = resources.conversations.find(taskId)
  if (!value || !resources.projectSnapshot(value.projectId)) throw new LocalOperationError('会话工作区不可用。')
  return value
}

const guardWorktreeContext = (state: WorktreeContextState): void => {
  state.signal.throwIfAborted()
  if (!state.resources.readTask(state.taskId).authorization?.fileAccess) throw new LocalOperationError('会话文件许可已撤销。')
  if (canonicalJson(state.resources.workspace.processPolicy(state.projectId, state.taskId, state.sessionId, state.directory)) !== canonicalJson(state.launch))
    throw new LocalOperationError('工作区许可已改变，请重新操作。')
  state.targets.forEach((target) => {
    if (state.resources.workspace.authorizePath(state.projectId, state.taskId, state.sessionId, target).path !== target) throw new LocalOperationError('工作区路径已改变。')
  })
}

const worktreeAuthorizePath = (state: WorktreeContextState, value: string): string => {
  const target = state.resources.workspace.authorizePath(state.projectId, state.taskId, state.sessionId, value).path
  state.targets.add(target)
  return target
}

const runWorktreeNode = async (state: WorktreeContextState, program: string, cwd = state.launch.cwd, readOnly = false): Promise<string> => {
  guardWorktreeContext(state)
  const process = await state.host
    .startNode(program, { cwd, policy: readOnly ? { ...state.launch.policy, mode: 'read-only' } : state.launch.policy, timeoutMs: 60000 }, state.signal, undefined, () => guardWorktreeContext(state))
    .catch((error: unknown) => {
      throw new LocalOperationError(`Worktree 执行宿主不可用：${error instanceof Error ? error.message : '进程启动失败。'}`, { cause: error })
    })
  try {
    const result = await process.result
    state.signal.throwIfAborted()
    if (result.status !== 'completed' || result.truncated)
      throw new LocalOperationError(
        `Worktree 进程失败：${result.error?.message ?? (result.stderr.slice(-1500) || result.cancellationReason || result.status)}${result.truncated ? '（输出超限）' : ''}`,
      )
    guardWorktreeContext(state)
    return result.stdout
  } finally {
    await process.release()
  }
}

const runWorktreeGit = async (state: WorktreeContextState, cwd: string, args: string[], allowed = [0], overrides: Record<string, string> = {}): Promise<{ stdout: string; code: number }> => {
  const executable = await executablePath(
    state.gitCommand,
    [systemPath(), ...(process.platform === 'win32' ? [join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git/cmd')] : ['/opt/homebrew/bin', '/usr/local/bin'])].join(delimiter),
  ).catch((error: unknown) => {
    throw new LocalOperationError('宿主 Git 不可用，请安装 Git 后重试。', { cause: error })
  })
  // No shell, inherited Git selectors, hooks, fsmonitor, filters or automatic network fetch.
  // Protocol denial also protects Git versions predating GIT_NO_LAZY_FETCH.
  const program = `import { spawnSync } from 'node:child_process';
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
Object.assign(env, { GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', GIT_LFS_SKIP_SMUDGE: '1', GIT_OPTIONAL_LOCKS: '0', GIT_ALLOW_PROTOCOL: '', GIT_CONFIG_COUNT: '${Object.keys(overrides).length}' });
Object.entries(${JSON.stringify(overrides)}).forEach(([key, value], index) => { env['GIT_CONFIG_KEY_' + index] = key; env['GIT_CONFIG_VALUE_' + index] = value; });
const result = spawnSync(${JSON.stringify(executable)}, ${JSON.stringify(['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'protocol.allow=never', ...args])}, { env, encoding: 'utf8', maxBuffer: 65536 });
if (result.error || !${JSON.stringify(allowed)}.includes(result.status)) { console.error(result.error?.message ?? result.stderr); process.exitCode = 1; }
else process.stdout.write(JSON.stringify({ stdout: result.stdout, code: result.status }));`
  return JSON.parse(await runWorktreeNode(state, program, cwd, !args.includes('add') && !args.includes('remove') && !args.includes('reset'))) as { stdout: string; code: number }
}

/** Create one authorized execution context for a task directory and abort signal. */
export const createWorktreeContext = (resources: WorktreeResources, host: ProcessHost, gitCommand: string, taskId: string, directory: string, signal: AbortSignal): WorktreeContext => {
  const saved = worktreeSession(resources, taskId)
  const task = resources.readTask(taskId)
  const sessionId = task.agent!.sessionId
  const launch = resources.workspace.processPolicy(saved.projectId, taskId, sessionId, directory)
  const state: WorktreeContextState = {
    resources,
    host,
    gitCommand,
    taskId,
    directory,
    signal,
    projectId: saved.projectId,
    sessionId,
    launch,
    targets: new Set([launch.cwd]),
  }
  return {
    cwd: launch.cwd,
    policy: launch.policy,
    guard: (): void => guardWorktreeContext(state),
    path: (value): string => worktreeAuthorizePath(state, value),
    node: (program, cwd): Promise<string> => runWorktreeNode(state, program, cwd),
    git: (cwd, args, allowed = [0], overrides = {}): Promise<{ stdout: string; code: number }> => runWorktreeGit(state, cwd, args, allowed, overrides),
  }
}
