import type { CreateWorktree, OperationApprovalScope, ProcessPolicy, WorktreeBinding, WorktreeView } from '@workspace/shared'
import { canonicalJson } from '@workspace/shared/common'
import { randomBytes } from 'node:crypto'
import { delimiter, join } from 'node:path'
import type { ProfileResources } from '../../app/profile-resources.ts'
import type { ProcessHost } from '../../platform/process/process-host.ts'
import { probeWorkspaceFile } from '../../resources/workspace/workspace-fs.ts'
import { executablePath, systemPath } from '../../platform/sandbox/sandbox.ts'
import { LocalOperationError } from '../../storage/local-error.ts'
import { containsPath } from '../../storage/path-containment.ts'
import { verifyWorktreeIdentity } from './worktree-identity.ts'

interface WorktreePlan {
  approval: OperationApprovalScope
  execute: () => Promise<WorktreeBinding>
}
export interface Worktrees {
  prepare: (taskId: string, request: CreateWorktree | 'restore' | 'enter', signal: AbortSignal) => Promise<WorktreePlan>
  inspect: (taskId: string) => Promise<WorktreeView>
  leave: (taskId: string, signal?: AbortSignal) => Promise<WorktreeView>
}

/** Retained checkouts use workspace authority, supervised processes and the existing Session journal. */
export const createWorktrees = (resources: ProfileResources, host: ProcessHost, gitCommand = 'git'): Worktrees => {
  const session = (taskId: string): NonNullable<ReturnType<ProfileResources['conversations']['find']>> => {
    const value = resources.conversations.find(taskId)
    if (!value || !resources.projectSnapshot(value.projectId)) throw new LocalOperationError('会话工作区不可用。')
    return value
  }
  const context = (
    taskId: string,
    directory: string,
    signal: AbortSignal,
  ): {
    cwd: string
    policy: ProcessPolicy
    guard: () => void
    path: (value: string) => string
    node: (program: string, cwd?: string) => Promise<string>
    git: (cwd: string, args: string[], allowed?: number[], overrides?: Record<string, string>) => Promise<{ stdout: string; code: number }>
  } => {
    const saved = session(taskId)
    const task = resources.readTask(taskId)
    const sessionId = task.agent!.sessionId
    const launch = resources.workspace.processPolicy(saved.projectId, taskId, sessionId, directory)
    const targets = new Set([launch.cwd])
    const path = (value: string): string => {
      const target = resources.workspace.authorizePath(saved.projectId, taskId, sessionId, value).path
      targets.add(target)
      return target
    }
    const guard = (): void => {
      signal.throwIfAborted()
      if (!resources.readTask(taskId).authorization?.fileAccess) throw new LocalOperationError('会话文件许可已撤销。')
      if (canonicalJson(resources.workspace.processPolicy(saved.projectId, taskId, sessionId, directory)) !== canonicalJson(launch)) throw new LocalOperationError('工作区许可已改变，请重新操作。')
      targets.forEach((target) => {
        if (resources.workspace.authorizePath(saved.projectId, taskId, sessionId, target).path !== target) throw new LocalOperationError('工作区路径已改变。')
      })
    }
    const node = async (program: string, cwd = launch.cwd, readOnly = false): Promise<string> => {
      guard()
      const process = await host
        .startNode(program, { cwd, policy: readOnly ? { ...launch.policy, mode: 'read-only' } : launch.policy, timeoutMs: 60000 }, signal, undefined, guard)
        .catch((error: unknown) => {
          throw new LocalOperationError(`Worktree 执行宿主不可用：${error instanceof Error ? error.message : '进程启动失败。'}`, { cause: error })
        })
      try {
        const result = await process.result
        signal.throwIfAborted()
        if (result.status !== 'completed' || result.truncated)
          throw new LocalOperationError(
            `Worktree 进程失败：${result.error?.message ?? (result.stderr.slice(-1500) || result.cancellationReason || result.status)}${result.truncated ? '（输出超限）' : ''}`,
          )
        guard()
        return result.stdout
      } finally {
        await process.release()
      }
    }
    const git = async (cwd: string, args: string[], allowed = [0], overrides: Record<string, string> = {}): Promise<{ stdout: string; code: number }> => {
      const executable = await executablePath(
        gitCommand,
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
      return JSON.parse(await node(program, cwd, !args.includes('add') && !args.includes('remove') && !args.includes('reset'))) as { stdout: string; code: number }
    }
    return { cwd: launch.cwd, policy: launch.policy, guard, path, node, git }
  }
  const inspect: Worktrees['inspect'] = async (taskId) => {
    const saved = session(taskId)
    const worktree = saved.worktree ?? null
    const view = { cwd: saved.cwd ?? null, worktree }
    if (!worktree)
      return { ...view, status: saved.pendingWorktree ? 'unavailable' : 'none', message: saved.pendingWorktree ? 'Worktree 尚未创建成功。请返回新会话输入重试；此会话不会在原目录执行。' : '' }
    try {
      const ctx = context(taskId, worktree.repositoryRoot, new AbortController().signal)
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
  return {
    inspect,
    leave: async (taskId, signal = new AbortController().signal) => {
      const saved = session(taskId)
      if (!saved.worktree) throw new LocalOperationError('此会话没有 Worktree。')
      const ctx = context(taskId, saved.worktree.originalDirectory, signal)
      await resources.conversations.update(saved.id, (current) => ({ ...current, cwd: saved.worktree!.originalDirectory }), ctx.guard)
      return inspect(taskId)
    },
    prepare: async (taskId, request, signal) => {
      const saved = session(taskId)
      const record = typeof request === 'string' ? saved.worktree : undefined
      if (typeof request === 'string' && !record) throw new LocalOperationError('此会话没有已记录的 Worktree。')
      const directory = record?.repositoryRoot ?? (request as CreateWorktree).repository
      const ctx = context(taskId, directory, signal)
      if (request === 'enter') {
        ctx.path(record!.path)
        ctx.path(record!.gitCommonDir)
        ctx.path(record!.gitDirectory)
        verifyWorktreeIdentity(record!)
        return {
          approval: { operation: '进入 Worktree', target: record!.path, scope: `Session ${saved.id}`, permissions: ['file:read'], reason: '只改变当前会话 cwd，不扩大许可。' },
          execute: async () => {
            await resources.conversations.update(
              saved.id,
              (current) => ({ ...current, cwd: record!.path }),
              (): void => {
                ctx.guard()
                verifyWorktreeIdentity(record!)
              },
            )
            return record!
          },
        }
      }
      const root = ctx.path((await ctx.git(ctx.cwd, ['rev-parse', '--show-toplevel'])).stdout.trimEnd())
      const common = ctx.path((await ctx.git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).stdout.trimEnd())
      ctx.path(join(common, 'worktrees'))
      const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.exec(saved.id)?.[0]
      const branch = record?.branch ?? (request as CreateWorktree).name ?? `dsh-${uuid ? `${uuid.slice(0, 8).toLowerCase()}-${randomBytes(2).toString('hex')}` : randomBytes(4).toString('hex')}`
      if (branch.startsWith('-') || branch.includes('\\') || branch.includes(':') || branch.split('/').some((part) => !part || part === '.' || part === '..'))
        throw new LocalOperationError('Worktree 名称必须是合法的相对 Git 分支名。')
      await ctx.git(root, ['check-ref-format', `refs/heads/${branch}`])
      const pool = ctx.path(join(root, '.agents/worktrees'))
      const path = ctx.path(record?.path ?? join(pool, branch))
      if (path === pool || !containsPath(pool, path) || !containsPath(root, pool) || (record && (record.repositoryRoot !== root || record.path !== path || record.gitCommonDir !== common)))
        throw new LocalOperationError('Worktree 路径或仓库身份已改变。')
      const baseCommit = (await ctx.git(root, ['rev-parse', '--verify', '--end-of-options', `${record?.baseCommit ?? (request as CreateWorktree).from}^{commit}`])).stdout.trim()
      const present = probeWorkspaceFile(path)
      if (ctx.policy.mode === 'read-only') throw new LocalOperationError('当前会话为只读，不能创建或恢复 Worktree。')
      if (present) throw new LocalOperationError(`Worktree 目标目录已存在：${path}`)
      const exists = (await ctx.git(root, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], [0, 1])).code === 0
      if (!record && exists) throw new LocalOperationError(`Worktree 分支已存在：${branch}`)
      const originalDirectory = record?.originalDirectory ?? saved.cwd ?? resources.workspace.cwd(saved.projectId, taskId, resources.readTask(taskId).agent!.sessionId) ?? root
      return {
        approval: {
          operation: record ? '恢复缺失的 Worktree' : '创建并进入 Worktree',
          target: path,
          scope: `Session ${saved.id}; repository ${root}; Git ${common}; branch ${branch}; base ${baseCommit}`,
          permissions: ['file:write', 'process:execute'],
          reason: '仅在现有许可范围内检出指定提交；保留源目录未提交文件和失败时产生的文件。',
        },
        execute: async () => {
          try {
            ctx.guard()
            if (probeWorkspaceFile(path)) throw new LocalOperationError(`Worktree 目标目录已存在：${path}`)
            if (record) {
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
            await ctx.node(`import fs from 'node:fs/promises'; import path from 'node:path';
const pool = ${JSON.stringify(pool)}, target = ${JSON.stringify(path)};
await fs.mkdir(path.dirname(pool), { recursive: true });
let created = false;
try { await fs.mkdir(pool); created = true; } catch (error) { if (error.code !== 'EEXIST' || !(await fs.stat(pool)).isDirectory()) throw error; }
if (created) await fs.writeFile(path.join(pool, '.gitignore'), '*\\n', { flag: 'wx' });
await fs.mkdir(path.dirname(target), { recursive: true }); await fs.mkdir(target);`)
            await ctx.git(root, ['--work-tree', root, 'worktree', 'add', '--no-checkout', ...(!record || !exists ? ['-b', branch, '--', path, baseCommit] : ['--', path, branch])])
            const gitDirectory = ctx.path((await ctx.git(path, ['rev-parse', '--absolute-git-dir'])).stdout.trimEnd())
            const binding = { repositoryRoot: root, path, branch, baseCommit, originalDirectory, gitCommonDir: common, gitDirectory }
            verifyWorktreeIdentity(binding)
            const keys = (await ctx.git(path, ['config', '--null', '--name-only', '--get-regexp', '^filter\\.'], [0, 1])).stdout.split('\0')
            const drivers = [...new Set(keys.filter((key) => /\.(clean|smudge|process|required)$/.test(key)).map((key) => key.slice(7, key.lastIndexOf('.'))))]
            const overrides = Object.fromEntries(
              drivers.flatMap((driver) => ['clean', 'smudge', 'process', 'required'].map((attribute) => [`filter.${driver}.${attribute}`, attribute === 'required' ? 'false' : ''])),
            )
            await ctx.git(path, ['--work-tree', path, 'reset', '--hard', '--no-recurse-submodules', 'HEAD'], [0], overrides)
            // Restore retains the current cwd; only create/enter publish a new one.
            await resources.conversations.update(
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
        },
      }
    },
  }
}
