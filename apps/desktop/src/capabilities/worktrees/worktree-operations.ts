/**
 * Module: capabilities/worktrees/worktree-operations
 * Responsibility: worktree inspect/leave/remove/prepare plan generation and guarded Git create/restore/cleanup execution.
 * Boundary: delegates authorization and Git process calls to worktree-context; no Electron policy.
 */
import { canonicalJson } from '@workspace/shared/common'
import type { CreateWorktree, ProjectWorktreeOptions, WorktreeBinding, WorktreeView } from '@workspace/shared/sessions'
import type { OperationApprovalScope, TaskState } from '@workspace/shared/tasks'
import { randomBytes } from 'node:crypto'
import { lstatSync, realpathSync } from 'node:fs'
import { delimiter, join, resolve } from 'node:path'
import { probeWorkspaceFile } from '../../resources/workspace/workspace-fs.ts'
import { executablePath, systemPath } from '../../platform/sandbox/sandbox.ts'
import { LocalOperationError } from '../../kernel/errors/domain-error.ts'
import { containsPath } from '../../storage/path-containment.ts'
import { verifyWorktreeIdentity } from './worktree-identity.ts'
import { assertWorktreeProjectAccess, createWorktreeContext, worktreeProcessFailure, worktreeRemovalBlocker, worktreeSession, type WorktreeContext, type WorktreeRuntime } from './worktree-context.ts'

/** Result of a guarded worktree cleanup attempt; failures retain the persisted binding. */
export interface WorktreeRemoval {
  removed: boolean
  reason?: string
  forceRequired?: boolean
}

/** Optional removal authority snapshot compared under the per-task removal lock. */
export interface WorktreeRemovalOptions {
  force?: boolean
  expected?: WorktreeBinding
}

/** Planned worktree operation with its trusted approval scope and executor. */
export interface WorktreePlan {
  approval: OperationApprovalScope
  execute: () => Promise<WorktreeBinding>
}

interface WorktreeCreationDetails {
  root: string
  common: string
  branch: string
  pool: string
  path: string
  baseCommit: string
  exists: boolean
  originalDirectory: string
}

type WorktreeSession = ReturnType<typeof worktreeSession>
type WorktreeRecord = NonNullable<WorktreeSession['worktree']>

// Keep each Node wrapper JSON payload below the 131072-byte ProcessHost stdout schema cap while
// covering the schema maxima (500 branches x 1024 chars, 100 worktrees x 32768 chars, UTF-8 worst case).
const PROJECT_GIT_MAX_BUFFER = 16 * 1024 * 1024
const PROJECT_GIT_PAGE_BYTES = 120_000
const PROJECT_GIT_ITEM_BYTES = 96_000

const projectGitExecutable = (runtime: WorktreeRuntime): Promise<string> =>
  executablePath(
    runtime.gitCommand,
    [systemPath(), ...(process.platform === 'win32' ? [join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git/cmd')] : ['/opt/homebrew/bin', '/usr/local/bin'])].join(delimiter),
  ).catch((error: unknown) => {
    throw new LocalOperationError('宿主 Git 不可用，请安装 Git 后重试。', { cause: error })
  })

const projectGitProgram = (executable: string, args: string[], allowed: number[], output: string): string => `import { spawnSync } from 'node:child_process';
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
Object.assign(env, { GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', GIT_LFS_SKIP_SMUDGE: '1', GIT_OPTIONAL_LOCKS: '0', GIT_ALLOW_PROTOCOL: '', LC_ALL: 'C' });
const result = spawnSync(${JSON.stringify(executable)}, ${JSON.stringify(['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'protocol.allow=never', ...args])}, { env, encoding: 'utf8', maxBuffer: ${PROJECT_GIT_MAX_BUFFER} });
if (result.error || !${JSON.stringify(allowed)}.includes(result.status)) { console.error(result.error?.code === 'ENOBUFS' ? 'Git 输出超过限制' : ((result.stderr || '').trim() || 'Git 执行失败')); process.exitCode = 1; }
else {
${output}
}`

const runProjectGitProgram = async (runtime: WorktreeRuntime, directory: string, program: string, signal: AbortSignal, write = false): Promise<string> => {
  const worker = await runtime.host
    .startNode(program, { cwd: directory, policy: { mode: write ? 'workspace-write' : 'read-only', workspaceRoot: directory, additionalWritableRoots: [] }, timeoutMs: 60000 }, signal, undefined, () =>
      signal.throwIfAborted(),
    )
    .catch((error: unknown) => {
      signal.throwIfAborted()
      if (error instanceof Error && error.name === 'AbortError') throw error
      throw new LocalOperationError('Worktree 执行宿主不可用。', { cause: error })
    })
  try {
    const result = await worker.result
    signal.throwIfAborted()
    if (result.status !== 'completed' || result.truncated) throw new LocalOperationError(`Worktree 探测失败：${worktreeProcessFailure(result)}${result.truncated ? '（输出超限）' : ''}`)
    return result.stdout
  } finally {
    await worker.release()
  }
}

const runProjectGit = async (
  runtime: WorktreeRuntime,
  directory: string,
  args: string[],
  allowed = [0],
  signal: AbortSignal = new AbortController().signal,
  write = false,
): Promise<{ stdout: string; code: number; stderr: string }> => {
  const executable = await projectGitExecutable(runtime)
  const program = projectGitProgram(
    executable,
    args,
    allowed,
    `process.stdout.write(JSON.stringify({ stdout: result.stdout ?? '', code: result.status, stderr: String(result.stderr ?? '').slice(0, 1500) }));`,
  )
  return JSON.parse(await runProjectGitProgram(runtime, directory, program, signal, write)) as { stdout: string; code: number; stderr: string }
}

/** Read Git line/NUL-separated entries in pages that remain valid under the ProcessHost stdout cap. */
const runProjectGitItems = async (runtime: WorktreeRuntime, directory: string, args: string[], separator: string, maxItems: number, signal: AbortSignal): Promise<string[]> => {
  const executable = await projectGitExecutable(runtime)
  const items: string[] = []
  let offset = 0
  while (true) {
    const output = `const all = String(result.stdout ?? '').split(${JSON.stringify(separator)}).filter((entry) => entry.length > 0).slice(0, ${maxItems});
if (all.some((entry) => Buffer.byteLength(JSON.stringify(entry)) > ${PROJECT_GIT_ITEM_BYTES})) {
  process.stdout.write(JSON.stringify({ items: [], code: result.status, next: null, error: 'item-limit' }));
} else {
  const remaining = all.slice(${offset});
  let payload = '';
  for (let count = 1; count <= remaining.length; count++) {
    const candidate = JSON.stringify({ items: remaining.slice(0, count), code: result.status, next: count + ${offset} < all.length ? count + ${offset} : null });
    if (Buffer.byteLength(candidate) > ${PROJECT_GIT_PAGE_BYTES}) break;
    payload = candidate;
  }
  if (!payload && remaining.length > 0) payload = JSON.stringify({ items: remaining.slice(0, 1), code: result.status, next: ${offset} + 1 < all.length ? ${offset} + 1 : null });
  if (!payload) payload = JSON.stringify({ items: [], code: result.status, next: null });
  process.stdout.write(payload);
}`
    const program = projectGitProgram(executable, args, [0], output)
    const page = JSON.parse(await runProjectGitProgram(runtime, directory, program, signal)) as { items: string[]; code: number; next: number | null; error?: string }
    if (page.error === 'item-limit') throw new LocalOperationError('Git 列表包含超过安全长度上限的条目，无法读取。')
    if (page.error) throw new LocalOperationError('Git 列表输出无法解析。')
    items.push(...page.items)
    if (page.next === null) return items
    offset = page.next
  }
}

const comparablePath = (value: string): string => (process.platform === 'win32' ? value.replaceAll('\\', '/').toLowerCase() : value)

/** Read local Git and worktree inventory from the project's active folder grant without expanding access. */
export const projectWorktreeOptions = async (runtime: WorktreeRuntime, projectId: string): Promise<ProjectWorktreeOptions> => {
  const project = runtime.resources.projectSnapshot(projectId)
  const unavailable = (status: 'not-applicable' | 'failed', reason: string): ProjectWorktreeOptions => ({
    status,
    reason,
    repository: null,
    currentBranch: null,
    branches: [],
    worktrees: [],
  })
  if (!project) throw new LocalOperationError('项目不可访问。')
  if (!project.permissions.fileAccess) return unavailable('failed', '项目文件访问未授权。')
  if (!project.folder) return unavailable('failed', '请先在项目设置中授权项目文件夹。')
  let folderPath: string | undefined
  try {
    folderPath = runtime.resources.workspace.projectRoot(projectId)
  } catch {
    return unavailable('failed', '项目文件夹授权已失效或身份已改变，请重新授权。')
  }
  if (!folderPath || folderPath !== project.folder.path) return unavailable('failed', '项目文件夹授权已失效或身份已改变，请重新授权。')
  try {
    const topResult = await runProjectGit(runtime, folderPath, ['rev-parse', '--show-toplevel'], [0, 128])
    if (topResult.code === 128 && /must be run in a work tree/i.test(topResult.stderr)) return unavailable('not-applicable', '此文件夹不是 Git 工作树，仅使用原工作目录。')
    if (topResult.code === 128 && /not a git repository/i.test(topResult.stderr)) return unavailable('not-applicable', '此文件夹不是 Git 仓库，仅使用原工作目录。')
    if (topResult.code !== 0) return unavailable('failed', topResult.stderr.trim() || '无法读取项目的 Git 信息。')
    const top = topResult.stdout.trimEnd()
    if (!top) return unavailable('failed', '无法读取项目的 Git 信息。')
    if (comparablePath(realpathSync.native(top)) !== comparablePath(folderPath)) return unavailable('not-applicable', 'Git Worktree 仅支持以仓库根目录打开的项目。')
    const branch = await runProjectGit(runtime, folderPath, ['symbolic-ref', '--quiet', '--short', 'HEAD'], [0, 1])
    const branchName = branch.code === 0 ? branch.stdout.trim() : ''
    const currentBranch = branchName && branchName.length <= 1024 ? branchName : null
    const branches = (
      await runProjectGitItems(runtime, folderPath, ['for-each-ref', '--count=500', '--format=%(refname:short)', '--sort=-committerdate', 'refs/heads'], '\n', 500, new AbortController().signal)
    )
      .map((value) => value.trim())
      .filter((value) => value.length > 0 && value.length <= 1024)
      .slice(0, 500)
    const worktreeEntries = await runProjectGitItems(runtime, folderPath, ['worktree', 'list', '--porcelain', '-z'], '\0\0', 100, new AbortController().signal)
    const worktrees = worktreeEntries
      .flatMap((entry) => {
        const line = entry.split('\0').find((field) => field.startsWith('worktree '))
        return line ? [line.slice('worktree '.length)] : []
      })
      .filter((value) => value.length > 0 && value.length <= 32768)
      .map((value) => resolve(value))
      .filter((value) => comparablePath(value) !== comparablePath(folderPath))
      .slice(0, 100)
    let currentRoot: string | undefined
    try {
      currentRoot = runtime.resources.workspace.projectRoot(projectId)
    } catch {
      return unavailable('failed', '项目文件夹授权已失效或身份已改变，请重新授权。')
    }
    const currentProject = runtime.resources.projectSnapshot(projectId)
    if (currentRoot !== folderPath || !currentProject?.permissions.fileAccess || currentProject.folder?.path !== folderPath) return unavailable('failed', '项目文件夹授权已改变，请重新读取。')
    return { status: 'available', reason: '', repository: folderPath, currentBranch, branches, worktrees }
  } catch (error: unknown) {
    return unavailable('failed', error instanceof LocalOperationError ? error.message : '无法读取项目的 Git 信息。')
  }
}

/** Inspect the persisted worktree binding and current filesystem identity. */
export const inspectWorktree = async (runtime: WorktreeRuntime, taskId: string): Promise<WorktreeView> => {
  const saved = worktreeSession(runtime.resources, taskId)
  const worktree = saved.worktree ?? null
  const view = { cwd: saved.cwd ?? null, worktree }
  if (!worktree)
    return { ...view, status: saved.pendingWorktree ? 'unavailable' : 'none', message: saved.pendingWorktree ? 'Worktree 尚未创建成功。请返回新会话输入重试；此会话不会在原目录执行。' : '' }
  try {
    const ctx = createWorktreeContext(runtime.resources, runtime.host, runtime.gitCommand, taskId, worktree.repositoryRoot, new AbortController().signal)
    ctx.path(worktree.path)
    ctx.path(worktree.gitCommonDir)
    ctx.path(worktree.gitDirectory)
    if (!probeWorkspaceFile(worktree.path)) return { ...view, status: 'missing', message: '检出缺失。恢复只检出已提交内容，不恢复未提交文件，也不会重跑会话。' }
    verifyWorktreeIdentity(worktree)
    ctx.guard()
    return { ...view, status: 'ready', message: '' }
  } catch (error: unknown) {
    return { ...view, status: 'unavailable', message: error instanceof LocalOperationError ? error.message : '检出身份或授权无法核验。' }
  }
}

/** Leave the worktree by restoring the original cwd after guard verification. */
export const leaveWorktree = async (runtime: WorktreeRuntime, taskId: string, signal: AbortSignal = new AbortController().signal): Promise<WorktreeView> => {
  const saved = worktreeSession(runtime.resources, taskId)
  if (!saved.worktree) throw new LocalOperationError('此会话没有 Worktree。')
  const ctx = createWorktreeContext(runtime.resources, runtime.host, runtime.gitCommand, taskId, saved.worktree.originalDirectory, signal)
  await runtime.resources.conversations.update(saved.id, (current) => ({ ...current, cwd: saved.worktree!.originalDirectory }), ctx.guard)
  return inspectWorktree(runtime, taskId)
}

const resetWorktreeCheckout = async (ctx: WorktreeContext, record: WorktreeRecord): Promise<void> => {
  const overrides = await worktreeFilterOverrides(ctx, record.path)
  await ctx.git(record.path, ['--work-tree', record.path, 'reset', '--hard', '--no-recurse-submodules', 'HEAD'], [0], overrides, true)
}

const directoryIdentity = (path: string): string | undefined => {
  try {
    const stat = lstatSync(path, { bigint: true })
    return stat.isDirectory() ? `${stat.dev}:${stat.ino}` : undefined
  } catch {
    return undefined
  }
}

const restoreRemovedWorktree = async (ctx: WorktreeContext, record: WorktreeRecord, artifacts: WorktreeRecoveryArtifacts, expectedTip: string): Promise<void> => {
  await ctx.git(record.repositoryRoot, ['--work-tree', record.repositoryRoot, 'worktree', 'add', '--no-checkout', '--', record.path, record.branch], [0], {}, true)
  artifacts.worktree = true
  artifacts.worktreeBranchTip = expectedTip
  const identity = directoryIdentity(record.path)
  if (identity !== undefined) artifacts.worktreeDirectory = identity
  const actualTip = (await ctx.git(record.repositoryRoot, ['rev-parse', '--verify', `refs/heads/${record.branch}`])).stdout.trim()
  if (actualTip !== expectedTip) throw new LocalOperationError(`Worktree 分支 ${record.branch} 已移动，未完成恢复。`)
  await resetWorktreeCheckout(ctx, record)
  verifyWorktreeIdentity(record)
}

const worktreeCheckoutClean = async (ctx: WorktreeContext, record: WorktreeRecord): Promise<boolean> => {
  const status = await ctx.git(record.path, ['status', '--porcelain', '--ignored', '--untracked-files=all'])
  return status.stdout.trim().length === 0
}

interface WorktreeRecoveryArtifacts {
  branch: boolean
  branchTip?: string
  worktree: boolean
  worktreeBranchTip?: string
  worktreeDirectory?: string
}

type RecoveryCleanup = 'none' | 'cleaned' | 'shared' | 'concurrent' | 'failed'

const ensureRecoveredWorktree = async (
  ctx: WorktreeContext,
  record: WorktreeRecord,
  options: { force: boolean; branchTip?: string; localChanges: boolean },
  artifacts: WorktreeRecoveryArtifacts,
  checkBinding: () => void,
): Promise<'restored' | 'retained'> => {
  checkBinding()
  const branchRef = `refs/heads/${record.branch}`
  const branch = await ctx.git(record.repositoryRoot, ['rev-parse', '--verify', '--quiet', branchRef], [0, 1])
  if (branch.code !== 0) {
    checkBinding()
    const branchTip = options.branchTip ?? record.baseCommit
    await ctx.git(record.repositoryRoot, ['branch', '--', record.branch, branchTip], [0], {}, true)
    artifacts.branch = true
    artifacts.branchTip = branchTip
  }
  const tip = (await ctx.git(record.repositoryRoot, ['rev-parse', '--verify', branchRef])).stdout.trim()
  if (!options.force && tip !== record.baseCommit) throw new LocalOperationError(`Worktree 分支 ${record.branch} 已移动，无法恢复原现场。`)
  if (probeWorkspaceFile(record.path)) {
    checkBinding()
    verifyWorktreeIdentity(record)
    if (options.force && options.localChanges) return 'retained'
    await resetWorktreeCheckout(ctx, record)
    verifyWorktreeIdentity(record)
    return (await worktreeCheckoutClean(ctx, record)) ? 'restored' : 'retained'
  }
  checkBinding()
  await restoreRemovedWorktree(ctx, record, artifacts, tip)
  return (await worktreeCheckoutClean(ctx, record)) ? 'restored' : 'retained'
}

type WorktreeRecoverySite = 'restored' | 'retained' | 'none'

interface WorktreeRecovery {
  site: WorktreeRecoverySite
  conversation: boolean
  localContentLost: boolean
  detail?: string
  bindingChanged?: boolean
  cleanup?: Exclude<RecoveryCleanup, 'none' | 'cleaned'>
}

const recoverySharedBindings = (runtime: WorktreeRuntime, record: WorktreeRecord): { path: boolean; branch: boolean } | undefined => {
  try {
    const bindings = runtime.resources.conversations.worktreeBindings()
    return {
      path: bindings.some(({ worktree }) => comparablePath(worktree.path) === comparablePath(record.path)),
      branch: bindings.some(({ worktree }) => comparablePath(worktree.repositoryRoot) === comparablePath(record.repositoryRoot) && worktree.branch === record.branch),
    }
  } catch {
    return undefined
  }
}

const recoveryWorktreeState = async (ctx: WorktreeContext, record: WorktreeRecord, artifacts: WorktreeRecoveryArtifacts): Promise<'ours' | 'changed' | 'missing'> => {
  if (!probeWorkspaceFile(record.path)) return 'missing'
  const identity = directoryIdentity(record.path)
  if (!identity || !artifacts.worktreeDirectory || identity !== artifacts.worktreeDirectory) return 'changed'
  try {
    verifyWorktreeIdentity(record)
  } catch {
    return 'changed'
  }
  if (!artifacts.worktreeBranchTip) return 'changed'
  const tip = await ctx.git(record.repositoryRoot, ['rev-parse', '--verify', '--quiet', `refs/heads/${record.branch}`], [0, 1])
  if (tip.code !== 0 || tip.stdout.trim() !== artifacts.worktreeBranchTip) return 'changed'
  const head = await ctx.git(record.path, ['rev-parse', '--verify', '--quiet', 'HEAD'], [0, 1])
  return head.code === 0 && head.stdout.trim() === artifacts.worktreeBranchTip ? 'ours' : 'changed'
}

const cleanupRecoveryArtifacts = async (runtime: WorktreeRuntime, taskId: string, projectId: string, record: WorktreeRecord, artifacts: WorktreeRecoveryArtifacts): Promise<RecoveryCleanup> => {
  if (!artifacts.branch && !artifacts.worktree) return 'none'
  let ctx: WorktreeContext
  const revalidate = (): void => {
    assertWorktreeProjectAccess(runtime.resources, projectId)
    ctx.path(record.repositoryRoot)
    ctx.path(record.path)
    ctx.path(record.gitCommonDir)
    ctx.path(record.gitDirectory)
    ctx.path(record.originalDirectory)
    ctx.guard()
  }
  try {
    assertWorktreeProjectAccess(runtime.resources, projectId)
    ctx = createWorktreeContext(runtime.resources, runtime.host, runtime.gitCommand, taskId, record.repositoryRoot, new AbortController().signal)
    revalidate()
  } catch {
    return 'failed'
  }
  let shared = false
  let concurrent = false
  let failed = false
  if (artifacts.worktree) {
    const bindings = recoverySharedBindings(runtime, record)
    if (!bindings) failed = true
    else if (bindings.path || bindings.branch) shared = true
    else {
      try {
        const state = await recoveryWorktreeState(ctx, record, artifacts)
        if (state === 'missing') failed = true
        else if (state === 'changed') concurrent = true
        else {
          const latest = recoverySharedBindings(runtime, record)
          if (!latest) failed = true
          else if (latest.path || latest.branch) shared = true
          else {
            revalidate()
            await ctx.git(record.repositoryRoot, ['worktree', 'remove', '--force', '--', record.path], [0], {}, true)
          }
        }
      } catch {
        failed = true
      }
    }
  }
  if (artifacts.branch && !shared && !concurrent && !failed) {
    if (!artifacts.branchTip) failed = true
    else {
      const bindings = recoverySharedBindings(runtime, record)
      if (!bindings) failed = true
      else if (bindings.path || bindings.branch) shared = true
      else {
        try {
          revalidate()
          const entries = (await ctx.git(record.repositoryRoot, ['worktree', 'list', '--porcelain', '-z'])).stdout.split('\0\0')
          const checkedOut = entries.some((entry) => entry.split('\0').includes(`branch refs/heads/${record.branch}`))
          if (checkedOut) shared = true
          else {
            revalidate()
            const tip = await ctx.git(record.repositoryRoot, ['rev-parse', '--verify', '--quiet', `refs/heads/${record.branch}`], [0, 1])
            if (tip.code === 0) {
              if (tip.stdout.trim() !== artifacts.branchTip) concurrent = true
              else {
                const latest = recoverySharedBindings(runtime, record)
                if (!latest) failed = true
                else if (latest.path || latest.branch) shared = true
                else {
                  revalidate()
                  await ctx.git(record.repositoryRoot, ['branch', '-D', '--', record.branch], [0], {}, true)
                }
              }
            }
          }
        } catch {
          failed = true
        }
      }
    }
  }
  return failed ? 'failed' : shared ? 'shared' : concurrent ? 'concurrent' : 'cleaned'
}

const recoverySummary = (recovery: WorktreeRecovery): string => {
  const lost = recovery.localContentLost
    ? recovery.site === 'retained'
      ? '强制移除可能已丢弃未提交、未跟踪或被忽略文件，目录中剩余内容未经核验。'
      : recovery.site === 'restored'
        ? '强制移除可能已丢弃未提交、未跟踪或被忽略文件，仅已提交内容已恢复。'
        : '强制移除可能已丢弃未提交、未跟踪或被忽略文件，且 Worktree 现场尚未恢复。'
    : ''
  if (recovery.bindingChanged) {
    if (recovery.cleanup === 'failed') return `Worktree 绑定已改变，本次重建产物未能完全清理，请人工检查。${lost}`
    if (recovery.cleanup === 'shared') return `Worktree 绑定已改变，重建产物仍被其他会话使用，未清理。${lost}`
    if (recovery.cleanup === 'concurrent') return `Worktree 绑定已改变，重建产物已被并发创建或修改，已保留未清理。${lost}`
    return `Worktree 绑定已改变，未重建现场。${lost}`
  }
  if (recovery.site === 'restored' && recovery.conversation) return `Worktree 现场已恢复。${lost}`
  if (recovery.site === 'restored') return `Worktree 现场已恢复，但会话工作状态未能恢复（${recovery.detail ?? '未知错误'}）。${lost}`
  if (recovery.site === 'retained') {
    if (recovery.conversation) return `Worktree 目录仍保留，但工作树内容未恢复为已核验现场，请人工检查。${lost}`
    return `Worktree 目录仍保留，但工作树内容未恢复为已核验现场，且会话工作状态未能恢复（${recovery.detail ?? '未知错误'}）。${lost}`
  }
  return `Worktree 现场未能恢复，请人工处理（${recovery.detail ?? '未知错误'}）。${lost}`
}

const removalTails = new Map<string, Promise<void>>()

const awaitRemovalTurn = (previous: Promise<void>, signal: AbortSignal): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason)
      return
    }
    const onAbort = (): void => {
      signal.removeEventListener('abort', onAbort)
      reject(signal.reason)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    previous.then((): void => {
      signal.removeEventListener('abort', onAbort)
      if (signal.aborted) reject(signal.reason)
      else resolve()
    })
  })

/** Serialize removals by conversation identity so historical task ids cannot bypass the removal lock. */
const serializeWorktreeRemoval = async <T>(key: string, signal: AbortSignal, operation: () => Promise<T>): Promise<T> => {
  signal.throwIfAborted()
  const previous = removalTails.get(key) ?? Promise.resolve()
  const gate = Promise.withResolvers<void>()
  const tail = previous.then(() => gate.promise)
  removalTails.set(key, tail)
  void tail.then((): void => {
    if (removalTails.get(key) === tail) removalTails.delete(key)
  })
  try {
    await awaitRemovalTurn(previous, signal)
    signal.throwIfAborted()
    return await operation()
  } finally {
    gate.resolve()
  }
}

const removalLockKey = (runtime: WorktreeRuntime, taskId: string): string => {
  try {
    const saved = runtime.resources.conversations.find(taskId)
    if (saved) return `conversation:${saved.id}`
  } catch {
    // The unlocked removal re-reads state and reports the read error.
  }
  return `task:${taskId}`
}

/** Refuse removal while another conversation still records the same worktree path or branch (forks copy bindings). */
export const assertWorktreeUnshared = (resources: Pick<WorktreeRuntime['resources'], 'conversations'>, sessionId: string, record: WorktreeBinding): void => {
  const conflicts = resources.conversations.worktreeBindings().filter((binding) => {
    if (binding.id === sessionId) return false
    const samePath = comparablePath(binding.worktree.path) === comparablePath(record.path)
    const sameBranch = comparablePath(binding.worktree.repositoryRoot) === comparablePath(record.repositoryRoot) && binding.worktree.branch === record.branch
    return samePath || sameBranch
  })
  if (conflicts.length > 0) throw new LocalOperationError(`Worktree 仍被其他会话使用（共 ${conflicts.length} 个会话），无法移除；请先处理或移除共享该 Worktree 的其他会话。`)
}

/** Remove a terminal task's clean, unmodified worktree without force or branch loss. */
export const removeWorktree = (runtime: WorktreeRuntime, taskId: string, signal: AbortSignal = new AbortController().signal, options: WorktreeRemovalOptions = {}): Promise<WorktreeRemoval> =>
  serializeWorktreeRemoval(removalLockKey(runtime, taskId), signal, () => removeWorktreeUnlocked(runtime, taskId, signal, options))

const removeWorktreeUnlocked = async (runtime: WorktreeRuntime, taskId: string, signal: AbortSignal = new AbortController().signal, options: WorktreeRemovalOptions = {}): Promise<WorktreeRemoval> => {
  const force = options.force === true
  const errorMessage = (error: unknown): string => (error instanceof LocalOperationError ? error.message : 'Worktree 操作失败，请检查项目授权与 Git 状态后重试。')
  const abortAfterRecovery = (error: unknown, recovery: WorktreeRecovery): never => {
    if (recovery.site === 'restored' && recovery.conversation) throw error
    throw new LocalOperationError(`Worktree 清理已中止，且${recoverySummary(recovery)}`, { cause: error })
  }
  const readRemovalTask = (): TaskState | undefined => {
    try {
      return runtime.resources.readTask(taskId)
    } catch (error: unknown) {
      if (error instanceof Error && error.message === 'Unknown task') return undefined
      throw error
    }
  }
  try {
    signal.throwIfAborted()
    const saved = worktreeSession(runtime.resources, taskId)
    const record = saved.worktree
    if (!record) return { removed: false, reason: saved.pendingWorktree ? 'Worktree 尚未创建成功，未清理。' : '此会话没有 Worktree。' }
    if (options.expected && canonicalJson(record) !== canonicalJson(options.expected)) return { removed: false, reason: 'Worktree 绑定已改变，未清理。' }
    const blocker = worktreeRemovalBlocker(saved, readRemovalTask(), taskId)
    if (blocker) return { removed: false, reason: blocker }
    assertWorktreeProjectAccess(runtime.resources, saved.projectId)
    const assertStillUnshared = (): void => assertWorktreeUnshared(runtime.resources, saved.id, record)
    const assertRemovableNow = (): void => {
      const current = runtime.resources.conversations.find(taskId)
      if (!current) throw new LocalOperationError('会话工作区不可用。')
      const blocked = worktreeRemovalBlocker(current, readRemovalTask(), taskId)
      if (blocked) throw new LocalOperationError(blocked)
    }
    assertStillUnshared()
    const ctx = createWorktreeContext(runtime.resources, runtime.host, runtime.gitCommand, taskId, record.repositoryRoot, signal)
    const bindingGuard =
      (baseGuard: () => void): (() => void) =>
      (): void => {
        baseGuard()
        const current = runtime.resources.conversations.findById(saved.id)
        if (!current?.worktree || canonicalJson(current.worktree) !== canonicalJson(record)) throw new LocalOperationError('Worktree 绑定已改变，未清理会话状态。')
      }
    const removalGuard =
      (baseGuard: () => void): (() => void) =>
      (): void => {
        bindingGuard(baseGuard)()
        assertStillUnshared()
        assertRemovableNow()
      }
    const restoreGuard =
      (baseGuard: () => void): (() => void) =>
      (): void => {
        bindingGuard(baseGuard)()
        const current = runtime.resources.conversations.findById(saved.id)
        if (current?.cwd !== record.originalDirectory) throw new LocalOperationError('会话工作目录已改变，未恢复 Worktree 绑定。')
      }
    const restoreConversation = (guard: () => void): Promise<unknown> =>
      runtime.resources.conversations.update(
        saved.id,
        (current) => {
          const next = { ...current, worktree: record }
          if (saved.cwd === undefined) delete next.cwd
          else next.cwd = saved.cwd
          if (saved.pendingWorktree) next.pendingWorktree = saved.pendingWorktree
          else delete next.pendingWorktree
          return next
        },
        restoreGuard(guard),
      )
    const recoverAfterMutation = async (localContentLost: boolean): Promise<WorktreeRecovery> => {
      const bindingUnchanged = (): boolean => {
        const current = runtime.resources.conversations.findById(saved.id)
        return !!current?.worktree && canonicalJson(current.worktree) === canonicalJson(record)
      }
      if (!bindingUnchanged()) return { site: 'none', conversation: false, localContentLost, bindingChanged: true }
      let site: WorktreeRecoverySite = 'none'
      const artifacts: WorktreeRecoveryArtifacts = { branch: false, worktree: false }
      const bindingLost = async (): Promise<WorktreeRecovery> => {
        const cleanup = await cleanupRecoveryArtifacts(runtime, taskId, saved.projectId, record, artifacts)
        const retainedSite = (cleanup === 'failed' || cleanup === 'shared' || cleanup === 'concurrent') && artifacts.worktree
        return {
          site: retainedSite ? 'retained' : 'none',
          conversation: false,
          localContentLost,
          bindingChanged: true,
          ...(cleanup === 'failed' || cleanup === 'shared' || cleanup === 'concurrent' ? { cleanup } : {}),
        }
      }
      try {
        const recovery = createWorktreeContext(runtime.resources, runtime.host, runtime.gitCommand, taskId, record.repositoryRoot, new AbortController().signal)
        recovery.path(record.path)
        recovery.path(record.gitCommonDir)
        recovery.path(record.gitDirectory)
        recovery.path(record.originalDirectory)
        site = await ensureRecoveredWorktree(recovery, record, { force, localChanges, ...(branchTip ? { branchTip } : {}) }, artifacts, (): void => {
          if (!bindingUnchanged()) throw new LocalOperationError('Worktree 绑定已改变，未恢复现场。')
        })
        if (!bindingUnchanged()) return await bindingLost()
        await restoreConversation(recovery.guard)
        return { site, conversation: true, localContentLost }
      } catch (error: unknown) {
        if (!bindingUnchanged()) return await bindingLost()
        return { site, conversation: false, localContentLost, detail: errorMessage(error) }
      }
    }
    ctx.path(record.path)
    ctx.path(record.gitCommonDir)
    ctx.path(record.gitDirectory)
    ctx.path(record.originalDirectory)
    verifyWorktreeIdentity(record)
    ctx.guard()
    assertStillUnshared()
    const branchRef = `refs/heads/${record.branch}`
    await ctx.git(record.repositoryRoot, ['check-ref-format', branchRef])
    const branchExists = (await ctx.git(record.repositoryRoot, ['show-ref', '--verify', '--quiet', branchRef], [0, 1])).code === 0
    const branchTip = branchExists ? (await ctx.git(record.repositoryRoot, ['rev-parse', '--verify', branchRef])).stdout.trim() : undefined
    assertStillUnshared()
    const status = await ctx.git(record.path, ['status', '--porcelain', '--ignored', '--untracked-files=all'])
    const localChanges = status.stdout.trim().length > 0
    const head = (await ctx.git(record.path, ['rev-parse', '--verify', 'HEAD'])).stdout.trim()
    if (!force) {
      if (localChanges) return { removed: false, forceRequired: true, reason: 'Worktree 存在未提交、未跟踪或被忽略的文件，已保留现场。' }
      if (head !== record.baseCommit) return { removed: false, forceRequired: true, reason: 'Worktree HEAD 与记录的 baseCommit 不一致，存在新提交或分支移动，已保留分支与现场。' }
      if (branchExists) {
        const upstream = (await ctx.git(record.repositoryRoot, ['for-each-ref', '--format=%(upstream)', branchRef])).stdout.trim()
        const merged = (await ctx.git(record.repositoryRoot, ['merge-base', '--is-ancestor', branchRef, upstream || 'HEAD'], [0, 1])).code === 0
        if (!merged) return { removed: false, forceRequired: true, reason: `Worktree 分支 ${record.branch} 尚未合并到${upstream ? '上游分支' : '仓库当前 HEAD'}，未强制删除。` }
      }
    }
    // The workspace guard rejects a session cwd inside a missing checkout, so restore the original cwd before deletion.
    try {
      await runtime.resources.conversations.update(saved.id, (current) => ({ ...current, cwd: record.originalDirectory }), removalGuard(ctx.guard))
    } catch (error: unknown) {
      if (signal.aborted) throw error
      return { removed: false, reason: `无法恢复会话工作目录，未移除 Worktree：${errorMessage(error)}` }
    }
    try {
      removalGuard(ctx.guard)()
      await ctx.git(record.repositoryRoot, ['worktree', 'remove', ...(force ? ['--force'] : []), '--', record.path], [0], {}, true)
    } catch (error: unknown) {
      const recovery = await recoverAfterMutation(force && localChanges)
      if (signal.aborted) abortAfterRecovery(error, recovery)
      return { removed: false, reason: `Worktree 目录移除失败，${recoverySummary(recovery)}${errorMessage(error)}` }
    }
    if (branchExists) {
      try {
        removalGuard(ctx.guard)()
        const currentTip = await ctx.git(record.repositoryRoot, ['rev-parse', '--verify', branchRef], [0, 1])
        if (currentTip.code !== 0 || currentTip.stdout.trim() !== branchTip) throw new LocalOperationError(`Worktree 分支 ${record.branch} 已移动，未删除分支。`)
        removalGuard(ctx.guard)()
        await ctx.git(record.repositoryRoot, ['branch', force ? '-D' : '-d', '--', record.branch], [0], {}, true)
      } catch (error: unknown) {
        const recovery = await recoverAfterMutation(force && localChanges)
        if (signal.aborted) abortAfterRecovery(error, recovery)
        return { removed: false, reason: `Worktree 分支 ${record.branch} 未删除。${recoverySummary(recovery)}${errorMessage(error)}` }
      }
    }
    const beforeCommit = (): void => {
      removalGuard(ctx.guard)()
    }
    try {
      await runtime.resources.conversations.update(
        saved.id,
        (current) => {
          const next = { ...current, cwd: record.originalDirectory }
          delete next.worktree
          delete next.pendingWorktree
          return next
        },
        beforeCommit,
      )
    } catch (error: unknown) {
      const recovery = await recoverAfterMutation(force && localChanges)
      if (signal.aborted) abortAfterRecovery(error, recovery)
      return { removed: false, reason: `Worktree 已移除，但会话状态更新失败，${recoverySummary(recovery)}${errorMessage(error)}` }
    }
    return { removed: true }
  } catch (error: unknown) {
    if (signal.aborted) throw error
    return { removed: false, reason: errorMessage(error) }
  }
}

const enterWorktreePlan = (runtime: WorktreeRuntime, saved: WorktreeSession, ctx: WorktreeContext, record: WorktreeRecord): WorktreePlan => {
  ctx.path(record.path)
  ctx.path(record.gitCommonDir)
  ctx.path(record.gitDirectory)
  verifyWorktreeIdentity(record)
  return {
    approval: { operation: '进入 Worktree', target: record.path, scope: `Session ${saved.id}`, permissions: ['file:read'], reason: '只改变当前会话 cwd，不扩大许可。' },
    execute: async (): Promise<WorktreeBinding> => {
      await runtime.resources.conversations.update(
        saved.id,
        (current) => ({ ...current, cwd: record.path }),
        (): void => {
          ctx.guard()
          verifyWorktreeIdentity(record)
        },
      )
      return record
    },
  }
}

const adjectives = [
  'brave',
  'calm',
  'clever',
  'cosmic',
  'crisp',
  'curious',
  'eager',
  'gentle',
  'glowing',
  'happy',
  'hidden',
  'jolly',
  'kind',
  'lucky',
  'mighty',
  'misty',
  'neon',
  'nimble',
  'playful',
  'proud',
  'quick',
  'quiet',
  'shiny',
  'silent',
  'stellar',
  'sunny',
  'swift',
  'tidy',
  'witty',
] as const
const nouns = [
  'cabin',
  'cactus',
  'canyon',
  'circuit',
  'comet',
  'eagle',
  'engine',
  'falcon',
  'forest',
  'garden',
  'harbor',
  'island',
  'knight',
  'lagoon',
  'meadow',
  'moon',
  'mountain',
  'nebula',
  'orchid',
  'otter',
  'panda',
  'pixel',
  'planet',
  'river',
  'rocket',
  'sailor',
  'squid',
  'star',
  'tiger',
  'wizard',
  'wolf',
] as const
const worktreeSlug = (): string => {
  const bytes = randomBytes(4)
  return `${adjectives[bytes.readUInt16BE(0) % adjectives.length]}-${nouns[bytes.readUInt16BE(2) % nouns.length]}`
}

const resolveWorktreeBranch = (record: WorktreeRecord | undefined, request: CreateWorktree | 'restore'): string => {
  const branch = record?.branch ?? (typeof request === 'string' ? undefined : request.name) ?? worktreeSlug()
  if (branch.length > 200) throw new LocalOperationError('Worktree 分支名过长。')
  if (branch.startsWith('-') || branch.includes('\\') || branch.includes(':') || branch.split('/').some((part) => !part || part === '.' || part === '..'))
    throw new LocalOperationError('Worktree 名称必须是合法的相对 Git 分支名。')
  return branch
}

const resolveWorktreeLayout = (ctx: WorktreeContext, root: string, common: string, branch: string, record: WorktreeRecord | undefined): { pool: string; path: string } => {
  const pool = ctx.path(join(root, '.agents/worktrees'))
  const path = ctx.path(record?.path ?? join(pool, branch))
  if (path === pool || !containsPath(pool, path) || !containsPath(root, pool) || (record && (record.repositoryRoot !== root || record.path !== path || record.gitCommonDir !== common)))
    throw new LocalOperationError('Worktree 路径或仓库身份已改变。')
  return { pool, path }
}

const prepareWorktreeCreation = async (
  runtime: WorktreeRuntime,
  saved: WorktreeSession,
  taskId: string,
  record: WorktreeRecord | undefined,
  request: CreateWorktree | 'restore',
  ctx: WorktreeContext,
): Promise<WorktreeCreationDetails> => {
  const root = ctx.path((await ctx.git(ctx.cwd, ['rev-parse', '--show-toplevel'])).stdout.trimEnd())
  const common = ctx.path((await ctx.git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).stdout.trimEnd())
  ctx.path(join(common, 'worktrees'))
  const baseBranch = resolveWorktreeBranch(record, request)
  await ctx.git(root, ['check-ref-format', `refs/heads/${baseBranch}`])
  const baseCommit = (await ctx.git(root, ['rev-parse', '--verify', '--end-of-options', `${record?.baseCommit ?? (request as CreateWorktree).from}^{commit}`])).stdout.trim()
  if (ctx.policy.mode === 'read-only') throw new LocalOperationError('当前会话为只读，不能创建或恢复 Worktree。')
  const originalDirectory = record?.originalDirectory ?? saved.cwd ?? runtime.resources.workspace.cwd(saved.projectId, taskId, saved.id) ?? root
  let branch = baseBranch
  let layout = resolveWorktreeLayout(ctx, root, common, branch, record)
  let present = probeWorkspaceFile(layout.path)
  let exists = (await ctx.git(root, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], [0, 1])).code === 0
  for (let suffix = 2; !record && (present || exists) && suffix <= 10; suffix++) {
    const candidate = `${baseBranch}-${suffix}`
    if (candidate.length > 200) throw new LocalOperationError('Worktree 分支名过长，无法追加冲突后缀。')
    await ctx.git(root, ['check-ref-format', `refs/heads/${candidate}`])
    branch = candidate
    layout = resolveWorktreeLayout(ctx, root, common, branch, record)
    present = probeWorkspaceFile(layout.path)
    exists = (await ctx.git(root, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], [0, 1])).code === 0
  }
  if (present) throw new LocalOperationError('Worktree 目标目录已存在，请清理冲突目录后重试。')
  if (!record && exists) throw new LocalOperationError(`Worktree 分支已存在：${branch}`)
  return { root, common, branch, pool: layout.pool, path: layout.path, baseCommit, exists, originalDirectory }
}

const restoreWorktreeRegistration = async (ctx: WorktreeContext, root: string, path: string, branch: string): Promise<void> => {
  const entries = (await ctx.git(root, ['worktree', 'list', '--porcelain', '-z'])).stdout.split('\0\0')
  for (const entry of entries) {
    const fields = entry.split('\0')
    if (!fields.includes(`worktree ${path.replaceAll('\\', '/')}`)) continue
    if (fields.some((field) => field === 'locked' || field.startsWith('locked '))) throw new LocalOperationError('Worktree 注册已锁定，无法恢复。')
    if (!fields.includes(`branch refs/heads/${branch}`)) throw new LocalOperationError('Worktree 注册分支已改变。')
    if (probeWorkspaceFile(path)) throw new LocalOperationError('Worktree 目录已重新出现，未进行恢复。')
    await ctx.git(root, ['worktree', 'remove', '--', path], [0], {}, true)
  }
}

const createWorktreeDirectories = async (ctx: WorktreeContext, pool: string, path: string): Promise<void> => {
  await ctx.node(`import fs from 'node:fs/promises'; import path from 'node:path';
const pool = ${JSON.stringify(pool)}, target = ${JSON.stringify(path)};
await fs.mkdir(path.dirname(pool), { recursive: true });
let created = false;
try { await fs.mkdir(pool); created = true; } catch (error) { if (error.code !== 'EEXIST' || !(await fs.stat(pool)).isDirectory()) throw error; }
if (created) await fs.writeFile(path.join(pool, '.gitignore'), '*\\n', { flag: 'wx' });
await fs.mkdir(path.dirname(target), { recursive: true }); await fs.mkdir(target);`)
}

const worktreeFilterOverrides = async (ctx: WorktreeContext, path: string): Promise<Record<string, string>> => {
  const keys = (await ctx.git(path, ['config', '--null', '--name-only', '--get-regexp', '^filter\\.'], [0, 1])).stdout.split('\0')
  const drivers = [...new Set(keys.filter((key) => /\.(clean|smudge|process|required)$/.test(key)).map((key) => key.slice(7, key.lastIndexOf('.'))))]
  return Object.fromEntries(drivers.flatMap((driver) => ['clean', 'smudge', 'process', 'required'].map((attribute) => [`filter.${driver}.${attribute}`, attribute === 'required' ? 'false' : ''])))
}

const executeWorktreeCreation = async (
  runtime: WorktreeRuntime,
  ctx: WorktreeContext,
  saved: WorktreeSession,
  record: WorktreeRecord | undefined,
  details: WorktreeCreationDetails,
): Promise<WorktreeBinding> => {
  const { root, common, branch, pool, path, baseCommit, originalDirectory, exists } = details
  try {
    ctx.guard()
    if (probeWorkspaceFile(path)) throw new LocalOperationError('Worktree 目标目录已存在，请清理冲突目录后重试。')
    if (record) await restoreWorktreeRegistration(ctx, root, path, branch)
    await createWorktreeDirectories(ctx, pool, path)
    await ctx.git(root, ['--work-tree', root, 'worktree', 'add', '--no-checkout', ...(!record || !exists ? ['-b', branch, '--', path, baseCommit] : ['--', path, branch])], [0], {}, true)
    const gitDirectory = ctx.path((await ctx.git(path, ['rev-parse', '--absolute-git-dir'])).stdout.trimEnd())
    const binding: WorktreeBinding = { repositoryRoot: root, path, branch, baseCommit, originalDirectory, gitCommonDir: common, gitDirectory }
    verifyWorktreeIdentity(binding)
    const overrides = await worktreeFilterOverrides(ctx, path)
    await ctx.git(path, ['--work-tree', path, 'reset', '--hard', '--no-recurse-submodules', 'HEAD'], [0], overrides, true)
    // Restore retains the current cwd; only create/enter publish a new one.
    await runtime.resources.conversations.update(
      saved.id,
      (current) => ({ ...current, worktree: binding, ...(record ? {} : { cwd: path }) }),
      (): void => {
        ctx.guard()
        verifyWorktreeIdentity(binding)
      },
    )
    return binding
  } catch (error: unknown) {
    throw new LocalOperationError(`Worktree 未完成，已产生的文件和分支均保留。${error instanceof LocalOperationError ? error.message : '请检查项目授权、Git 状态或本机存储后重试。'}`, { cause: error })
  }
}

/** Build an approval-scoped plan for creating, restoring or entering a worktree. */
export const prepareWorktree = async (runtime: WorktreeRuntime, taskId: string, request: CreateWorktree | 'restore' | 'enter', signal: AbortSignal): Promise<WorktreePlan> => {
  const saved = worktreeSession(runtime.resources, taskId)
  const record = typeof request === 'string' ? saved.worktree : undefined
  if (typeof request === 'string' && !record) throw new LocalOperationError('此会话没有已记录的 Worktree。')
  const directory = record?.repositoryRoot ?? (request as CreateWorktree).repository
  const ctx = createWorktreeContext(runtime.resources, runtime.host, runtime.gitCommand, taskId, directory, signal)
  if (request === 'enter') return enterWorktreePlan(runtime, saved, ctx, record!)
  const details = await prepareWorktreeCreation(runtime, saved, taskId, record, request, ctx)
  return {
    approval: {
      operation: record ? '恢复缺失的 Worktree' : '创建并进入 Worktree',
      target: details.path,
      scope: `Session ${saved.id}; repository ${details.root}; Git ${details.common}; branch ${details.branch}; base ${details.baseCommit}`,
      permissions: ['file:write', 'process:execute'],
      reason: '仅在现有许可范围内检出指定提交；保留源目录未提交文件和失败时产生的文件。',
    },
    execute: () => executeWorktreeCreation(runtime, ctx, saved, record, details),
  }
}
