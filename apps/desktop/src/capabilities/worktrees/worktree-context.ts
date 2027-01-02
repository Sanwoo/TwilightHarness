/**
 * Module: capabilities/worktrees/worktree-context
 * Responsibility: worktree session lookup, authority guards, Git execution and path authorization.
 * Boundary: runs Git through the supervised ProcessHost; no Electron or app-layer policy.
 */
import type { ProcessPolicy, ProcessResult } from '@workspace/shared/capabilities'
import { canonicalJson } from '@workspace/shared/common'
import type { TaskState } from '@workspace/shared/tasks'
import { delimiter, join } from 'node:path'
import type { ConversationResources, ProfileScopeResources, TaskApi, WorkspaceResources } from '../../kernel/contracts/profile.ts'
import type { ProcessHost } from '../../platform/process/process-host.ts'
import { executablePath, systemPath } from '../../platform/sandbox/sandbox.ts'
import { LocalOperationError } from '../../kernel/errors/domain-error.ts'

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
  git: (cwd: string, args: string[], allowed?: number[], overrides?: Record<string, string>, write?: boolean) => Promise<{ stdout: string; code: number }>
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

/** Require the project's current file access permission before touching worktree files or Git state. */
export const assertWorktreeProjectAccess = (resources: Pick<WorktreeResources, 'projectSnapshot'>, projectId: string): void => {
  const project = resources.projectSnapshot(projectId)
  if (!project) throw new LocalOperationError('项目不可访问。')
  if (!project.permissions.fileAccess) throw new LocalOperationError('项目文件访问许可已撤销。')
}

/** Refuse worktree removal unless the task is its conversation's idle, terminal head with no queued input. */
export const worktreeRemovalBlocker = (conversation: { latestTaskId: string; turns: readonly { status: string }[] }, task: TaskState | undefined, taskId: string): string | undefined => {
  if (conversation.latestTaskId !== taskId) return '任务不是会话最新任务，未清理 Worktree。'
  if (!task) return '任务不存在，未清理 Worktree。'
  if (task.phase !== 'completed' && task.phase !== 'cancelled') return '任务尚未结束，未清理 Worktree。'
  if (task.control?.in_flight || (task.agent?.execution && !task.agent.execution.outcome) || (task.agent?.pendingInputs.length ?? 0) > 0) return '任务仍在执行或存在待处理输入，未清理 Worktree。'
  if (conversation.turns.some((turn) => ['waiting', 'claimed', 'processing'].includes(turn.status))) return '会话仍有待执行输入，未清理 Worktree。'
  return undefined
}

// Keep each wrapper JSON page well below the shared ProcessHost stdout/stderr cap.
const WORKTREE_GIT_MAX_BUFFER = 16 * 1024 * 1024
const WORKTREE_GIT_PAGE_BYTES = 60_000

/** Prefer real Git stderr while keeping fallback failures classified and user-readable. */
export const worktreeProcessFailure = (result: Pick<ProcessResult, 'stderr' | 'error' | 'cancellationReason' | 'status'>): string => {
  const stderr = result.stderr.trim()
  if (stderr) return stderr.slice(-1500)
  if (result.cancellationReason) return '操作已取消。'
  if (result.status === 'policy-denied' || result.error?.code === 'SANDBOX_POLICY_DENIED') return 'Git 执行被许可策略拒绝。'
  if (result.status === 'sandbox-unavailable' || result.status === 'runner-failed' || result.error?.code === 'PROCESS_HOST_FAILED') return '执行宿主不可用。'
  if (result.status === 'failed' || result.error?.code === 'PROCESS_EXIT_FAILED') return 'Git 执行失败。'
  return '进程执行失败。'
}

const guardWorktreeContext = (state: WorktreeContextState): void => {
  state.signal.throwIfAborted()
  if (!state.resources.readTask(state.taskId).authorization?.fileAccess) throw new LocalOperationError('会话文件许可已撤销。')
  assertWorktreeProjectAccess(state.resources, state.projectId)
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
      state.signal.throwIfAborted()
      if (error instanceof Error && error.name === 'AbortError') throw error
      throw new LocalOperationError('Worktree 执行宿主不可用。', { cause: error })
    })
  try {
    const result = await process.result
    state.signal.throwIfAborted()
    if (result.status !== 'completed' || result.truncated) throw new LocalOperationError(`Worktree 进程失败：${worktreeProcessFailure(result)}${result.truncated ? '（输出超限）' : ''}`)
    guardWorktreeContext(state)
    return result.stdout
  } finally {
    await process.release()
  }
}

const worktreeGitProgram = (
  executable: string,
  args: string[],
  allowed: number[],
  overrides: Record<string, string>,
  write: boolean,
  offset: number,
): string => `import { spawnSync } from 'node:child_process';
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
Object.assign(env, { GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', GIT_LFS_SKIP_SMUDGE: '1', GIT_OPTIONAL_LOCKS: '0', GIT_ALLOW_PROTOCOL: '', GIT_CONFIG_COUNT: '${Object.keys(overrides).length}' });
Object.entries(${JSON.stringify(overrides)}).forEach(([key, value], index) => { env['GIT_CONFIG_KEY_' + index] = key; env['GIT_CONFIG_VALUE_' + index] = value; });
const result = spawnSync(${JSON.stringify(executable)}, ${JSON.stringify(['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'protocol.allow=never', ...args])}, { env, encoding: 'utf8', maxBuffer: ${WORKTREE_GIT_MAX_BUFFER} });
if (result.error || !${JSON.stringify(allowed)}.includes(result.status)) {
  console.error(result.error?.code === 'ENOBUFS' ? 'Git 输出超过限制' : ((result.stderr || '').trim() || 'Git 执行失败'));
  process.exitCode = 1;
} else if (${write ? 'true' : 'false'}) {
  process.stdout.write(JSON.stringify({ stdout: '', code: result.status, next: null }));
} else {
  const text = String(result.stdout ?? '');
  let end = ${offset}, bytes = 0, chunk = '';
  while (end < text.length) {
    const cp = text.codePointAt(end);
    const step = cp !== undefined && cp > 0xffff ? 2 : 1;
    const ch = text.slice(end, end + step);
    const size = Buffer.byteLength(JSON.stringify(ch)) - 2;
    if (chunk && bytes + size > ${WORKTREE_GIT_PAGE_BYTES}) break;
    chunk += ch; bytes += size; end += step;
  }
  process.stdout.write(JSON.stringify({ stdout: chunk, code: result.status, next: end < text.length ? end : null }));
}`

const runWorktreeGit = async (
  state: WorktreeContextState,
  cwd: string,
  args: string[],
  allowed = [0],
  overrides: Record<string, string> = {},
  write = false,
): Promise<{ stdout: string; code: number }> => {
  const executable = await executablePath(
    state.gitCommand,
    [systemPath(), ...(process.platform === 'win32' ? [join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git/cmd')] : ['/opt/homebrew/bin', '/usr/local/bin'])].join(delimiter),
  ).catch((error: unknown) => {
    throw new LocalOperationError('宿主 Git 不可用，请安装 Git 后重试。', { cause: error })
  })
  // No shell, inherited Git selectors, hooks, fsmonitor, filters or automatic network fetch.
  // Protocol denial also protects Git versions predating GIT_NO_LAZY_FETCH.
  let offset = 0
  let stdout = ''
  for (;;) {
    const program = worktreeGitProgram(executable, args, allowed, overrides, write, offset)
    const page = JSON.parse(await runWorktreeNode(state, program, cwd, !write)) as { stdout: string; code: number; next: number | null }
    stdout += page.stdout
    if (page.next === null) return { stdout, code: page.code }
    offset = page.next
  }
}

/** Create one authorized execution context for a task directory and abort signal. */
export const createWorktreeContext = (resources: WorktreeResources, host: ProcessHost, gitCommand: string, taskId: string, directory: string, signal: AbortSignal): WorktreeContext => {
  const saved = worktreeSession(resources, taskId)
  assertWorktreeProjectAccess(resources, saved.projectId)
  const sessionId = saved.id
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
    git: (cwd, args, allowed = [0], overrides = {}, write = false): Promise<{ stdout: string; code: number }> => runWorktreeGit(state, cwd, args, allowed, overrides, write),
  }
}
