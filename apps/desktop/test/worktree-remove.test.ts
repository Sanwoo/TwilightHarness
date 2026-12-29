import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { ProcessPolicy, ProcessResult } from '@workspace/shared/capabilities'
import type { WorktreeBinding } from '@workspace/shared/sessions'
import type { TaskState } from '@workspace/shared/tasks'
import { createWorktreeContext } from '../src/capabilities/worktrees/worktree-context.ts'
import { createWorktrees, type Worktrees } from '../src/capabilities/worktrees/worktree-service.ts'
import type { ProcessHost } from '../src/platform/process/process-host.ts'
import { openInboxProfile, type InboxProfile } from './fixtures/inbox.ts'
import { createTestProject } from './fixtures/projects.ts'

const runGit = (cwd: string, args: string[]): string => {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' })
  assert.equal(result.status, 0, `git ${args.join(' ')} failed: ${result.stderr}`)
  return result.stdout.trim()
}

const branchExists = (cwd: string, branch: string): boolean => spawnSync('git', ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], { cwd, encoding: 'utf8' }).status === 0

interface NodeCall {
  program: string
  cwd: string
  policyMode: string
}

interface NodeHostHooks {
  onStart?: (program: string, options: { cwd: string; policy: ProcessPolicy }) => void
  onFinish?: (program: string, options: { cwd: string; policy: ProcessPolicy }) => void
}

interface TestNodeHost extends ProcessHost {
  calls: NodeCall[]
}

const createNodeHost = (hooks: NodeHostHooks = {}): TestNodeHost => {
  const calls: NodeCall[] = []
  return {
    calls,
    start: async () => {
      throw new Error('ProcessHost.start is not used by worktree tests')
    },
    support: async () => ({
      platform: process.platform,
      arch: process.arch,
      runner: 'unrestricted',
      enforcement: 'none',
      available: true,
      missing: [],
      shells: { bash: false, pwsh: false, pty: false },
      boundary: '',
    }),
    close: async () => {},
    startNode: async (program, options, signal, _rpc, guard) => {
      guard?.()
      calls.push({ program, cwd: options.cwd, policyMode: options.policy.mode })
      hooks.onStart?.(program, options)
      if (signal.aborted) {
        const result = Promise.resolve<ProcessResult>({
          id: 'worktree-test-node',
          pid: null,
          status: 'cancelled',
          runner: 'unrestricted',
          enforcement: 'none',
          exitCode: null,
          signal: null,
          error: null,
          cancellationReason: 'aborted',
          stdout: '',
          stderr: '',
          truncated: false,
        })
        return {
          id: 'worktree-test-node',
          result,
          read: () => ({ cursor: 0, truncated: false, chunks: [] }),
          input: (): void => {},
          end: (): void => {},
          cancel: async () => result,
          revokeTools: async (): Promise<void> => {},
          release: async (): Promise<void> => {},
        }
      }
      const child = spawn(process.execPath, ['--input-type=module', '--eval', program], { cwd: options.cwd, stdio: ['ignore', 'pipe', 'pipe'] })
      let stdout = ''
      let stderr = ''
      const result = new Promise<ProcessResult>((resolve) => {
        const abort = (): void => {
          child.kill()
        }
        const finish = (status: ProcessResult['status'], exitCode: number | null, exitSignal: string | null, error: ProcessResult['error'] = null): void => {
          signal.removeEventListener('abort', abort)
          resolve({
            id: 'worktree-test-node',
            pid: child.pid ?? null,
            status,
            runner: 'unrestricted',
            enforcement: 'none',
            exitCode,
            signal: exitSignal,
            error,
            cancellationReason: null,
            stdout,
            stderr,
            truncated: false,
          })
        }
        child.stdout?.on('data', (chunk: Buffer): void => {
          stdout += chunk.toString('utf8')
        })
        child.stderr?.on('data', (chunk: Buffer): void => {
          stderr += chunk.toString('utf8')
        })
        child.once('error', (error): void => finish('failed', null, null, { code: 'PROCESS_HOST_FAILED', message: error.message }))
        child.once('close', (code, exitSignal): void => {
          hooks.onFinish?.(program, options)
          finish(signal.aborted ? 'cancelled' : code === 0 ? 'completed' : 'failed', code, exitSignal)
        })
        if (signal.aborted) abort()
        else signal.addEventListener('abort', abort, { once: true })
      })
      return {
        id: 'worktree-test-node',
        result,
        read: () => ({ cursor: 0, truncated: false, chunks: [] }),
        input: (): void => {},
        end: (): void => {},
        cancel: async () => {
          child.kill()
          return result
        },
        revokeTools: async (): Promise<void> => {},
        release: async (): Promise<void> => {},
      }
    },
  }
}

interface WorktreeFixture extends InboxProfile {
  directory: string
  repoDir: string
  projectId: string
  baseCommit: string
  taskId: string
  binding: WorktreeBinding
  worktrees: Worktrees
  host: TestNodeHost
  setPhase: (phase: TaskState['phase']) => Promise<void>
}

const fixture = async (context: TestContext, hooks: NodeHostHooks = {}): Promise<WorktreeFixture> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-worktree-remove-'))
  const opened = await openInboxProfile(directory)
  context.after(async (): Promise<void> => {
    await opened.close()
    await rm(directory, { recursive: true, force: true })
  })
  const repoDir = join(directory, 'repo')
  await mkdir(repoDir)
  runGit(repoDir, ['init', '-q'])
  runGit(repoDir, ['config', 'user.email', 'test@example.invalid'])
  runGit(repoDir, ['config', 'user.name', 'Worktree Test'])
  runGit(repoDir, ['config', 'core.autocrlf', 'false'])
  await writeFile(join(repoDir, '.gitignore'), 'ignored.txt\n')
  await writeFile(join(repoDir, 'README.md'), 'base\n')
  runGit(repoDir, ['add', '.gitignore', 'README.md'])
  runGit(repoDir, ['commit', '-qm', 'base'])
  const baseCommit = runGit(repoDir, ['rev-parse', 'HEAD'])
  const { project } = await createTestProject(opened.resources, directory, 'Worktree Repo', { folder: repoDir })
  const permissions = opened.resources.snapshot().projects.find((row) => row.id === project.id)!.permissions
  await opened.resources.permissions({ ...opened.resources.scope, projectId: project.id, expectedRevision: opened.resources.revision(), permissions: { ...permissions, fileAccess: true } })
  const host = createNodeHost(hooks)
  const worktrees = createWorktrees(opened.resources, host)
  opened.resources.worktrees = worktrees
  const { taskId } = await opened.controller.create(project.id, { mode: 'fake', prompt: 'Cleanup test' })
  const plan = await worktrees.prepare(taskId, { repository: repoDir, from: baseCommit }, new AbortController().signal)
  const binding = await plan.execute()
  const conversation = opened.resources.conversations.find(taskId)
  assert.equal(conversation?.worktree?.path, binding.path, 'fixture must create a verified worktree binding')
  return {
    ...opened,
    directory,
    repoDir,
    projectId: project.id,
    baseCommit,
    taskId,
    binding,
    worktrees,
    host,
    setPhase: async (phase) => {
      await opened.resources.updateTask(taskId, (saved) => ({ ...saved, phase }))
    },
  }
}

test('remove deletes a clean terminal worktree and branch, restores cwd and clears bindings', async (context) => {
  const f = await fixture(context)
  await f.setPhase('completed')
  const conversation = f.resources.conversations.find(f.taskId)!
  await f.resources.conversations.update(conversation.id, (saved) => ({ ...saved, pendingWorktree: { repository: f.repoDir, from: f.baseCommit } }))
  assert.deepEqual(await f.worktrees.remove(f.taskId, new AbortController().signal), { removed: true })
  assert.equal(existsSync(f.binding.path), false)
  assert.equal(branchExists(f.repoDir, f.binding.branch), false)
  assert.equal(runGit(f.repoDir, ['worktree', 'list', '--porcelain']).replaceAll('\\', '/').toLowerCase().includes(f.binding.path.replaceAll('\\', '/').toLowerCase()), false)
  const removed = f.resources.conversations.find(f.taskId)!
  assert.equal(removed.cwd, f.binding.originalDirectory)
  assert.equal(removed.worktree, undefined)
  assert.equal(removed.pendingWorktree, undefined)
  assert.equal((await f.worktrees.inspect(f.taskId)).status, 'none')
  const repeat = await f.worktrees.remove(f.taskId)
  assert.equal(repeat.removed, false)
  assert.match(repeat.reason ?? '', /没有 Worktree/)
  assert.equal(f.resources.conversations.find(f.taskId)!.cwd, f.binding.originalDirectory)
})

test('remove refuses dirty, untracked and ignored files while keeping the worktree intact', async (context) => {
  const f = await fixture(context)
  await f.setPhase('cancelled')
  const untracked = join(f.binding.path, 'untracked.txt')
  await writeFile(untracked, 'untracked\n')
  const untrackedResult = await f.worktrees.remove(f.taskId)
  assert.equal(untrackedResult.removed, false)
  assert.match(untrackedResult.reason ?? '', /未提交|未跟踪/)
  assert.equal(await readFile(untracked, 'utf8'), 'untracked\n')
  assert.equal(existsSync(f.binding.path), true)
  assert.equal(branchExists(f.repoDir, f.binding.branch), true)
  assert.deepEqual(f.resources.conversations.find(f.taskId)!.worktree, f.binding)
  await rm(untracked)

  const ignored = join(f.binding.path, 'ignored.txt')
  await writeFile(ignored, 'ignored\n')
  const ignoredResult = await f.worktrees.remove(f.taskId)
  assert.equal(ignoredResult.removed, false)
  assert.match(ignoredResult.reason ?? '', /忽略|未跟踪|未提交/)
  assert.equal(await readFile(ignored, 'utf8'), 'ignored\n')
  assert.equal(existsSync(f.binding.path), true)
  assert.equal(branchExists(f.repoDir, f.binding.branch), true)
  await rm(ignored)

  await writeFile(join(f.binding.path, 'README.md'), 'changed\n')
  const dirtyResult = await f.worktrees.remove(f.taskId)
  assert.equal(dirtyResult.removed, false)
  assert.match(dirtyResult.reason ?? '', /未提交|未跟踪/)
  assert.equal(await readFile(join(f.binding.path, 'README.md'), 'utf8'), 'changed\n')
  assert.equal(existsSync(f.binding.path), true)
  assert.equal(branchExists(f.repoDir, f.binding.branch), true)
  assert.deepEqual(f.resources.conversations.find(f.taskId)!.worktree, f.binding)
})

test('remove refuses a worktree with new commits and preserves branch and site', async (context) => {
  const f = await fixture(context)
  await f.setPhase('completed')
  await writeFile(join(f.binding.path, 'new.txt'), 'new commit\n')
  runGit(f.binding.path, ['add', 'new.txt'])
  runGit(f.binding.path, ['commit', '-qm', 'worktree commit'])
  const head = runGit(f.binding.path, ['rev-parse', 'HEAD'])
  assert.notEqual(head, f.baseCommit)
  const result = await f.worktrees.remove(f.taskId)
  assert.equal(result.removed, false)
  assert.match(result.reason ?? '', /baseCommit|HEAD|提交/)
  assert.equal(existsSync(join(f.binding.path, 'new.txt')), true)
  assert.equal(branchExists(f.repoDir, f.binding.branch), true)
  assert.equal(runGit(f.repoDir, ['rev-parse', `refs/heads/${f.binding.branch}`]), head)
  assert.deepEqual(f.resources.conversations.find(f.taskId)!.worktree, f.binding)
})

test('remove refuses non-terminal or missing tasks and sessions without a worktree', async (context) => {
  const f = await fixture(context)
  for (const phase of ['ready', 'running', 'paused', 'waiting', 'requires_review'] as const) {
    await f.setPhase(phase)
    const result = await f.worktrees.remove(f.taskId)
    assert.equal(result.removed, false, `${phase} must not be cleaned`)
    assert.match(result.reason ?? '', /任务尚未结束/)
    assert.deepEqual(f.resources.conversations.find(f.taskId)!.worktree, f.binding)
    assert.equal(existsSync(f.binding.path), true)
    assert.equal(branchExists(f.repoDir, f.binding.branch), true)
  }
  const { taskId: plainTaskId } = await f.controller.create(f.projectId, { mode: 'fake', prompt: 'No worktree' })
  await f.resources.updateTask(plainTaskId, (saved) => ({ ...saved, phase: 'completed' }))
  const plain = await f.worktrees.remove(plainTaskId)
  assert.equal(plain.removed, false)
  assert.match(plain.reason ?? '', /没有 Worktree/)
  const missing = await f.worktrees.remove('missing-worktree-task')
  assert.equal(missing.removed, false)
  assert.ok((missing.reason ?? '').length > 0)
})

test('remove rejects branch, path and authorization drift then succeeds after recovery', async (context) => {
  const f = await fixture(context)
  await f.setPhase('completed')
  const conversation = f.resources.conversations.find(f.taskId)!
  await f.resources.conversations.update(conversation.id, (saved) => ({ ...saved, worktree: { ...f.binding, branch: `${f.binding.branch}-wrong` } }))
  const wrongBranch = await f.worktrees.remove(f.taskId)
  assert.equal(wrongBranch.removed, false)
  assert.match(wrongBranch.reason ?? '', /身份|分支|Git/)
  assert.equal(existsSync(f.binding.path), true)
  assert.equal(branchExists(f.repoDir, f.binding.branch), true)
  await f.resources.conversations.update(conversation.id, (saved) => ({ ...saved, worktree: f.binding }))

  await f.resources.conversations.update(conversation.id, (saved) => ({ ...saved, worktree: { ...f.binding, path: `${f.binding.path}-missing` } }))
  const wrongPath = await f.worktrees.remove(f.taskId)
  assert.equal(wrongPath.removed, false)
  assert.match(wrongPath.reason ?? '', /检出缺失|目录已改变/)
  assert.equal(existsSync(f.binding.path), true)
  await f.resources.conversations.update(conversation.id, (saved) => ({ ...saved, worktree: f.binding }))

  const task = f.resources.readTask(f.taskId)
  await f.resources.updateTask(f.taskId, (saved) => ({ ...saved, authorization: { ...saved.authorization!, fileAccess: false } }))
  const revoked = await f.worktrees.remove(f.taskId)
  assert.equal(revoked.removed, false)
  assert.match(revoked.reason ?? '', /许可|授权/)
  assert.deepEqual(f.resources.conversations.find(f.taskId)!.worktree, f.binding)
  assert.equal(existsSync(f.binding.path), true)
  assert.equal(branchExists(f.repoDir, f.binding.branch), true)

  await f.resources.updateTask(f.taskId, (saved) => ({ ...saved, authorization: task.authorization! }))
  assert.deepEqual(await f.worktrees.remove(f.taskId), { removed: true })
})

test('remove keeps the worktree when the branch is not merged into repository HEAD', async (context) => {
  const f = await fixture(context)
  await f.setPhase('completed')
  runGit(f.repoDir, ['checkout', '-q', '--orphan', 'diverged'])
  runGit(f.repoDir, ['commit', '-q', '--allow-empty', '-m', 'diverged commit'])
  const result = await f.worktrees.remove(f.taskId)
  assert.equal(result.removed, false)
  assert.match(result.reason ?? '', /尚未合并|未强制删除/)
  assert.equal(existsSync(f.binding.path), true)
  assert.equal(branchExists(f.repoDir, f.binding.branch), true)
  assert.deepEqual(f.resources.conversations.find(f.taskId)!.worktree, f.binding)
})

test('remove retains the binding and site when worktree removal fails, then succeeds on retry', async (context) => {
  const f = await fixture(context)
  await f.setPhase('completed')
  runGit(f.repoDir, ['worktree', 'lock', '--', f.binding.path])
  const locked = await f.worktrees.remove(f.taskId)
  assert.equal(locked.removed, false)
  assert.match(locked.reason ?? '', /移除失败|保留现场/)
  assert.deepEqual(f.resources.conversations.find(f.taskId)!.worktree, f.binding)
  assert.equal(existsSync(f.binding.path), true)
  assert.equal(branchExists(f.repoDir, f.binding.branch), true)
  const worktreeList = runGit(f.repoDir, ['worktree', 'list', '--porcelain']).replaceAll('\\', '/').toLowerCase()
  assert.equal(worktreeList.includes(f.binding.path.replaceAll('\\', '/').toLowerCase()), true)
  runGit(f.repoDir, ['worktree', 'unlock', '--', f.binding.path])
  assert.deepEqual(await f.worktrees.remove(f.taskId), { removed: true })
})

test('branch deletion failure after removal restores the worktree site and keeps the binding', { skip: process.platform === 'win32' }, async (context) => {
  const f = await fixture(context)
  await f.setPhase('completed')
  const realGit = spawnSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()
  assert.ok(realGit)
  const wrapper = join(f.directory, 'fail-branch-git')
  await writeFile(
    wrapper,
    `#!/bin/sh
prev=""
for arg in "$@"; do
  if [ "$prev" = "branch" ] && [ "$arg" = "-d" ]; then
    echo "simulated branch delete failure" >&2
    exit 1
  fi
  prev="$arg"
done
exec '${realGit.replaceAll("'", "'\\''")}' "$@"
`,
  )
  await chmod(wrapper, 0o755)
  const worktrees = createWorktrees(f.resources, f.host, wrapper)
  f.resources.worktrees = worktrees
  const result = await worktrees.remove(f.taskId)
  assert.equal(result.removed, false)
  assert.match(result.reason ?? '', /分支.*未删除/)
  assert.match(result.reason ?? '', /现场已恢复/)
  assert.equal(branchExists(f.repoDir, f.binding.branch), true)
  assert.equal(existsSync(f.binding.path), true)
  assert.equal(await readFile(join(f.binding.path, 'README.md'), 'utf8'), 'base\n')
  assert.deepEqual(f.resources.conversations.find(f.taskId)!.worktree, f.binding)
  assert.equal((await worktrees.inspect(f.taskId)).status, 'ready')
})

test('branch -d runs with writable launch policy while status and rev-parse stay read-only', async (context) => {
  const f = await fixture(context)
  await f.setPhase('completed')
  f.host.calls.length = 0
  assert.deepEqual(await f.worktrees.remove(f.taskId), { removed: true })
  const branchCall = f.host.calls.find((call) => call.program.includes('"branch","-d"'))
  assert.ok(branchCall)
  assert.equal(branchCall.policyMode, 'workspace-write')
  const removeCall = f.host.calls.find((call) => call.program.includes('"worktree","remove"'))
  assert.ok(removeCall)
  assert.equal(removeCall.policyMode, 'workspace-write')
  const statusCall = f.host.calls.find((call) => call.program.includes('"status","--porcelain"'))
  assert.ok(statusCall)
  assert.equal(statusCall.policyMode, 'read-only')
  const headCall = f.host.calls.find((call) => call.program.includes('"rev-parse","--verify","HEAD"'))
  assert.ok(headCall)
  assert.equal(headCall.policyMode, 'read-only')
  assert.ok(f.host.calls.some((call) => call.program.includes('"merge-base","--is-ancestor"') && call.policyMode === 'read-only'))
})

test('worktree context uses conversation session policy and blocks read-only prepare while default stays workspace-write', async (context) => {
  const f = await fixture(context)
  const defaultCtx = createWorktreeContext(f.resources, f.host, 'git', f.taskId, f.repoDir, new AbortController().signal)
  assert.equal(defaultCtx.policy.mode, 'workspace-write')
  const readOnlyTaskId = 'worktree-read-only-task'
  await f.controller.create(f.projectId, { mode: 'fake', prompt: 'Read only worktree' }, undefined, undefined, undefined, undefined, {
    taskId: readOnlyTaskId,
    sessionPolicy: { permissionPreset: 'read-only', approvalPolicy: 'never' },
  })
  const conversation = f.resources.conversations.find(readOnlyTaskId)!
  assert.equal(conversation.id, readOnlyTaskId)
  assert.equal(conversation.approvalPolicies?.findLast((row) => row.sessionId === conversation.id)?.preset, 'read-only')
  const ctx = createWorktreeContext(f.resources, f.host, 'git', readOnlyTaskId, f.repoDir, new AbortController().signal)
  assert.equal(ctx.policy.mode, 'read-only')
  await assert.rejects(f.worktrees.prepare(readOnlyTaskId, { repository: f.repoDir, from: f.baseCommit }, new AbortController().signal), /只读/)
  assert.equal(f.resources.conversations.find(readOnlyTaskId)?.worktree, undefined)
})

test('abort before branch deletion restores the worktree and binding for retry', async (context) => {
  const controller = new AbortController()
  let armed = false
  const f = await fixture(context, {
    onStart: (program) => {
      if (armed && program.includes('"branch","-d"')) controller.abort(new Error('cancelled before branch delete'))
    },
  })
  await f.setPhase('completed')
  armed = true
  await assert.rejects(f.worktrees.remove(f.taskId, controller.signal))
  armed = false
  assert.equal(existsSync(f.binding.path), true)
  assert.equal(branchExists(f.repoDir, f.binding.branch), true)
  const conversation = f.resources.conversations.find(f.taskId)!
  assert.deepEqual(conversation.worktree, f.binding)
  assert.equal(conversation.cwd, f.binding.path)
  assert.equal(await readFile(join(f.binding.path, 'README.md'), 'utf8'), 'base\n')
  assert.equal((await f.worktrees.inspect(f.taskId)).status, 'ready')
  assert.deepEqual(await f.worktrees.remove(f.taskId), { removed: true })
})

test('abort after branch deletion restores branch, worktree and binding for retry', async (context) => {
  const controller = new AbortController()
  let armed = false
  const f = await fixture(context, {
    onFinish: (program) => {
      if (armed && program.includes('"branch","-d"')) controller.abort(new Error('cancelled after branch delete'))
    },
  })
  await f.setPhase('completed')
  armed = true
  await assert.rejects(f.worktrees.remove(f.taskId, controller.signal))
  armed = false
  assert.equal(branchExists(f.repoDir, f.binding.branch), true)
  assert.equal(existsSync(f.binding.path), true)
  const conversation = f.resources.conversations.find(f.taskId)!
  assert.deepEqual(conversation.worktree, f.binding)
  assert.equal(conversation.cwd, f.binding.path)
  assert.equal(await readFile(join(f.binding.path, 'README.md'), 'utf8'), 'base\n')
  assert.equal((await f.worktrees.inspect(f.taskId)).status, 'ready')
  assert.deepEqual(await f.worktrees.remove(f.taskId), { removed: true })
})

test('conversation update failure after removal restores branch, worktree and binding for retry', async (context) => {
  const f = await fixture(context)
  await f.setPhase('completed')
  const originalUpdate = f.resources.conversations.update
  let failClear = true
  f.resources.conversations.update = async (id, apply, beforeCommit) => {
    if (failClear) {
      const current = f.resources.conversations.findById(id)
      if (current) {
        const next = apply(structuredClone(current))
        if (current.worktree && !next.worktree) {
          failClear = false
          throw new Error('simulated conversation update failure')
        }
      }
    }
    return originalUpdate(id, apply, beforeCommit)
  }
  let result: { removed: boolean; reason?: string }
  try {
    result = await f.worktrees.remove(f.taskId)
  } finally {
    f.resources.conversations.update = originalUpdate
  }
  assert.equal(result.removed, false)
  assert.match(result.reason ?? '', /会话状态更新失败/)
  assert.match(result.reason ?? '', /现场已恢复/)
  assert.equal(branchExists(f.repoDir, f.binding.branch), true)
  assert.equal(existsSync(f.binding.path), true)
  const conversation = f.resources.conversations.find(f.taskId)!
  assert.deepEqual(conversation.worktree, f.binding)
  assert.equal(conversation.cwd, f.binding.path)
  assert.equal(await readFile(join(f.binding.path, 'README.md'), 'utf8'), 'base\n')
  assert.equal((await f.worktrees.inspect(f.taskId)).status, 'ready')
  assert.deepEqual(await f.worktrees.remove(f.taskId), { removed: true })
})

test('abort during conversation cleanup update restores branch, worktree and binding for retry', async (context) => {
  const controller = new AbortController()
  const f = await fixture(context)
  await f.setPhase('completed')
  const originalUpdate = f.resources.conversations.update
  let armed = true
  f.resources.conversations.update = async (id, apply, beforeCommit) => {
    if (armed) {
      const current = f.resources.conversations.findById(id)
      if (current) {
        const next = apply(structuredClone(current))
        if (current.worktree && !next.worktree) {
          armed = false
          controller.abort(new Error('cancelled during session update'))
        }
      }
    }
    return originalUpdate(id, apply, beforeCommit)
  }
  try {
    await assert.rejects(f.worktrees.remove(f.taskId, controller.signal))
  } finally {
    f.resources.conversations.update = originalUpdate
  }
  assert.equal(branchExists(f.repoDir, f.binding.branch), true)
  assert.equal(existsSync(f.binding.path), true)
  const conversation = f.resources.conversations.find(f.taskId)!
  assert.deepEqual(conversation.worktree, f.binding)
  assert.equal(conversation.cwd, f.binding.path)
  assert.equal((await f.worktrees.inspect(f.taskId)).status, 'ready')
  assert.deepEqual(await f.worktrees.remove(f.taskId), { removed: true })
})
