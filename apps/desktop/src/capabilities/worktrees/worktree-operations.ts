/**
 * Module: capabilities/worktrees/worktree-operations
 * Responsibility: worktree inspect/leave/prepare plan generation and guarded Git create/restore execution.
 * Boundary: delegates authorization and Git process calls to worktree-context; no Electron policy.
 */
import type { CreateWorktree, WorktreeBinding, WorktreeView } from '@workspace/shared/sessions'
import type { OperationApprovalScope } from '@workspace/shared/tasks'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { probeWorkspaceFile } from '../../resources/workspace/workspace-fs.ts'
import { LocalOperationError } from '../../storage/local-error.ts'
import { containsPath } from '../../storage/path-containment.ts'
import { verifyWorktreeIdentity } from './worktree-identity.ts'
import { createWorktreeContext, worktreeSession, type WorktreeContext, type WorktreeRuntime } from './worktree-context.ts'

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
    return { ...view, status: 'unavailable', message: error instanceof Error ? error.message : '检出身份或授权无法核验。' }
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

const resolveWorktreeBranch = (savedId: string, record: WorktreeRecord | undefined, request: CreateWorktree | 'restore'): string => {
  const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.exec(savedId)?.[0]
  const branch = record?.branch ?? (request as CreateWorktree).name ?? `dsh-${uuid ? `${uuid.slice(0, 8).toLowerCase()}-${randomBytes(2).toString('hex')}` : randomBytes(4).toString('hex')}`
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
  const branch = resolveWorktreeBranch(saved.id, record, request)
  await ctx.git(root, ['check-ref-format', `refs/heads/${branch}`])
  const { pool, path } = resolveWorktreeLayout(ctx, root, common, branch, record)
  const baseCommit = (await ctx.git(root, ['rev-parse', '--verify', '--end-of-options', `${record?.baseCommit ?? (request as CreateWorktree).from}^{commit}`])).stdout.trim()
  const present = probeWorkspaceFile(path)
  if (ctx.policy.mode === 'read-only') throw new LocalOperationError('当前会话为只读，不能创建或恢复 Worktree。')
  if (present) throw new LocalOperationError(`Worktree 目标目录已存在：${path}`)
  const exists = (await ctx.git(root, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], [0, 1])).code === 0
  if (!record && exists) throw new LocalOperationError(`Worktree 分支已存在：${branch}`)
  const originalDirectory = record?.originalDirectory ?? saved.cwd ?? runtime.resources.workspace.cwd(saved.projectId, taskId, runtime.resources.readTask(taskId).agent!.sessionId) ?? root
  return { root, common, branch, pool, path, baseCommit, exists, originalDirectory }
}

const restoreWorktreeRegistration = async (ctx: WorktreeContext, root: string, path: string, branch: string): Promise<void> => {
  const entries = (await ctx.git(root, ['worktree', 'list', '--porcelain', '-z'])).stdout.split('\0\0')
  for (const entry of entries) {
    const fields = entry.split('\0')
    if (!fields.includes(`worktree ${path.replaceAll('\\', '/')}`)) continue
    if (fields.some((field) => field === 'locked' || field.startsWith('locked '))) throw new LocalOperationError('Worktree 注册已锁定，无法恢复。')
    if (!fields.includes(`branch refs/heads/${branch}`)) throw new LocalOperationError('Worktree 注册分支已改变。')
    if (probeWorkspaceFile(path)) throw new LocalOperationError('Worktree 目录已重新出现，未进行恢复。')
    await ctx.git(root, ['worktree', 'remove', '--', path])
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
    if (probeWorkspaceFile(path)) throw new LocalOperationError(`Worktree 目标目录已存在：${path}`)
    if (record) await restoreWorktreeRegistration(ctx, root, path, branch)
    await createWorktreeDirectories(ctx, pool, path)
    await ctx.git(root, ['--work-tree', root, 'worktree', 'add', '--no-checkout', ...(!record || !exists ? ['-b', branch, '--', path, baseCommit] : ['--', path, branch])])
    const gitDirectory = ctx.path((await ctx.git(path, ['rev-parse', '--absolute-git-dir'])).stdout.trimEnd())
    const binding: WorktreeBinding = { repositoryRoot: root, path, branch, baseCommit, originalDirectory, gitCommonDir: common, gitDirectory }
    verifyWorktreeIdentity(binding)
    const overrides = await worktreeFilterOverrides(ctx, path)
    await ctx.git(path, ['--work-tree', path, 'reset', '--hard', '--no-recurse-submodules', 'HEAD'], [0], overrides)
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
    throw new LocalOperationError(`Worktree 未完成 (${branch}, ${path})。已产生的文件和分支均保留。${error instanceof Error ? error.message : 'Git 执行失败。'}`, { cause: error })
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
