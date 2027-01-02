import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, realpathSync, rmSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { worktreeMethods } from '@workspace/shared/sessions'
import type { ProcessPolicy, ProcessResult } from '@workspace/shared/capabilities'
import type { ProjectWorktreeOptions, WorktreeBinding, WorktreeView } from '@workspace/shared/sessions'
import type { TaskState } from '@workspace/shared/tasks'
import { createWorktreeContext, worktreeProcessFailure } from '../src/capabilities/worktrees/worktree-context.ts'
import { createWorktrees, type Worktrees } from '../src/capabilities/worktrees/worktree-service.ts'
import { openConversationStore } from '../src/sessions/conversation-store.ts'
import { openSessionJournal } from '../src/sessions/session-journal.ts'
import type { ProcessHost } from '../src/platform/process/process-host.ts'
import { openInboxProfile, type InboxProfile } from './fixtures/inbox.ts'
import { createTestProject } from './fixtures/projects.ts'
import { createFakeIpcMain, createFakeWindow, loadMainIpcBundle } from './fixtures/authorization.ts'
import type { TrustedConfirmationRequest } from '../src/kernel/policy/index.ts'
import { registerProfileConfirmation } from '../src/app/profile-confirmation.ts'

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

const PROCESS_OUTPUT_BYTES = 131072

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
      const cancellationReason = (): string => (signal.reason instanceof Error ? signal.reason.message.slice(0, 300) : 'aborted')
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
          cancellationReason: cancellationReason(),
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
      const chunks: Array<{ stream: 'stdout' | 'stderr'; text: string }> = []
      let truncated = false
      const append = (stream: 'stdout' | 'stderr', text: string): void => {
        if (!text) return
        chunks.push({ stream, text })
        let total = chunks.reduce((sum, chunk) => sum + Buffer.byteLength(chunk.text), 0)
        while (total > PROCESS_OUTPUT_BYTES && chunks.length > 0) {
          const first = chunks[0]!
          const bytes = Buffer.byteLength(first.text)
          const excess = total - PROCESS_OUTPUT_BYTES
          if (bytes <= excess) {
            chunks.shift()
            total -= bytes
          } else {
            first.text = Buffer.from(first.text).subarray(excess).toString('utf8')
            total -= excess
          }
          truncated = true
        }
      }
      const output = (stream: 'stdout' | 'stderr'): string =>
        chunks
          .filter((chunk) => chunk.stream === stream)
          .map((chunk) => chunk.text)
          .join('')
      const result = new Promise<ProcessResult>((resolve) => {
        const abort = (): void => {
          child.kill()
        }
        const finish = (status: ProcessResult['status'], exitCode: number | null, exitSignal: string | null, error: ProcessResult['error'] = null): void => {
          signal.removeEventListener('abort', abort)
          const effectiveStatus: ProcessResult['status'] = signal.aborted ? 'cancelled' : status
          const failure =
            effectiveStatus === 'failed' ? (error ?? { code: 'PROCESS_EXIT_FAILED', message: `Program exited with code ${exitCode ?? 'null'}` }) : effectiveStatus === 'cancelled' ? null : error
          resolve({
            id: 'worktree-test-node',
            pid: child.pid ?? null,
            status: effectiveStatus,
            runner: 'unrestricted',
            enforcement: 'none',
            exitCode,
            signal: exitSignal,
            error: failure,
            cancellationReason: effectiveStatus === 'cancelled' ? cancellationReason() : null,
            stdout: output('stdout'),
            stderr: output('stderr'),
            truncated,
          })
        }
        child.stdout?.on('data', (chunk: Buffer): void => {
          append('stdout', chunk.toString('utf8'))
        })
        child.stderr?.on('data', (chunk: Buffer): void => {
          append('stderr', chunk.toString('utf8'))
        })
        child.once('error', (error): void => finish('runner-failed', null, null, { code: 'PROCESS_HOST_FAILED', message: error.message }))
        child.once('close', (code, exitSignal): void => {
          hooks.onFinish?.(program, options)
          finish(code === 0 ? 'completed' : 'failed', code, exitSignal)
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
      if (phase === 'completed' || phase === 'cancelled') {
        const conversation = opened.resources.conversations.find(taskId)
        if (conversation)
          await opened.resources.conversations.update(conversation.id, (saved) => ({
            ...saved,
            turns: saved.turns.map((turn) => (turn.status === 'processing' || turn.status === 'claimed' ? { ...turn, status: 'completed' } : turn)),
          }))
      }
    },
  }
}

/** Append a second turn task to the fixture conversation so historical-task guards can be exercised. */
const addConversationHead = async (f: WorktreeFixture, options: { taskId: string; phase: TaskState['phase']; turnStatus?: 'completed' | 'processing'; pendingInput?: boolean }): Promise<void> => {
  const conversation = f.resources.conversations.find(f.taskId)!
  const rootTask = f.resources.readTask(f.taskId)
  await f.resources.createTask({
    ...f.resources.scope,
    expectedRevision: f.resources.revision(),
    projectId: f.projectId,
    taskId: options.taskId,
    control: { project_version: f.resources.revision(), question_id: null, in_flight: false, receipts: [] },
  })
  await f.resources.updateTask(options.taskId, (saved) => ({
    ...saved,
    phase: options.phase,
    ...(rootTask.authorization ? { authorization: structuredClone(rootTask.authorization) } : {}),
    ...(rootTask.agent ? { agent: structuredClone(rootTask.agent) } : {}),
  }))
  const template = conversation.turns[0]
  assert.ok(template, 'fixture conversation must have a turn template')
  const nextTurn = {
    ...structuredClone(template),
    id: `turn-${options.taskId}`,
    requestId: `request-${options.taskId}`,
    taskId: options.taskId,
    status: options.turnStatus ?? 'completed',
    submittedTaskId: options.taskId,
    submittedTaskVersion: 1,
    previousTaskId: f.taskId,
    revision: 1,
    step: { taskId: options.taskId, version: 1, attempt: 1 },
    notice: '',
  }
  const { taskId: _taskId, step: _step, claimedAt: _claimedAt, consumedAt: _consumedAt, ...pendingBase } = structuredClone(template)
  const pendingTurn = {
    ...pendingBase,
    id: `turn-${options.taskId}-pending`,
    requestId: `request-${options.taskId}-pending`,
    target: 'next-turn' as const,
    status: 'waiting' as const,
    submittedTaskId: options.taskId,
    submittedTaskVersion: 1,
    previousTaskId: f.taskId,
    revision: 1,
    notice: '',
  }
  await f.resources.conversations.update(conversation.id, (saved) => ({
    ...saved,
    latestTaskId: options.taskId,
    turns: [...saved.turns, nextTurn, ...(options.pendingInput ? [pendingTurn] : [])],
  }))
}

const appendWaitingTurn = async (f: WorktreeFixture, submittedTaskId: string): Promise<void> => {
  const conversation = f.resources.conversations.find(submittedTaskId)!
  const template = conversation.turns[0]
  assert.ok(template, 'fixture conversation must have a turn template')
  const { taskId: _taskId, step: _step, claimedAt: _claimedAt, consumedAt: _consumedAt, ...pendingBase } = structuredClone(template)
  await f.resources.conversations.update(conversation.id, (saved) => ({
    ...saved,
    turns: [
      ...saved.turns,
      {
        ...pendingBase,
        id: `turn-${submittedTaskId}-waiting`,
        requestId: `request-${submittedTaskId}-waiting`,
        target: 'next-turn' as const,
        status: 'waiting' as const,
        submittedTaskId,
        submittedTaskVersion: 1,
        previousTaskId: submittedTaskId,
        revision: 1,
        notice: '',
      },
    ],
  }))
}

const runRecoveryCleanupRevocation = async (f: WorktreeFixture, revoke: () => Promise<void>): Promise<{ removed: boolean; reason?: string }> => {
  await f.setPhase('completed')
  const conversation = f.resources.conversations.find(f.taskId)!
  const originalUpdate = f.resources.conversations.update
  let failClear = true
  f.resources.conversations.update = async (id, apply, beforeCommit) => {
    if (failClear) {
      const current = f.resources.conversations.findById(id)
      if (current) {
        const next = apply(structuredClone(current))
        if (current.worktree && !next.worktree) {
          failClear = false
          throw new Error('simulated cleanup update failure')
        }
      }
    }
    return originalUpdate(id, apply, beforeCommit)
  }
  const originalStartNode = f.host.startNode.bind(f.host)
  let statusCalls = 0
  let cleared = false
  let revoked = false
  let destructiveCalls = 0
  f.host.startNode = async (program, options, signal, rpc, guard) => {
    if (!cleared && program.includes('"status","--porcelain"')) {
      statusCalls += 1
      if (statusCalls === 2) {
        cleared = true
        await originalUpdate(conversation.id, (current) => {
          const next = { ...current, cwd: f.binding.originalDirectory }
          delete next.worktree
          delete next.pendingWorktree
          return next
        })
      }
    }
    if (cleared && (program.includes('"worktree","remove","--force"') || program.includes('"branch","-D"'))) destructiveCalls += 1
    if (cleared && !revoked && program.includes('"rev-parse","--verify","--quiet"')) {
      revoked = true
      const worker = await originalStartNode(program, options, signal, rpc, guard)
      const result = worker.result.then(async (value) => {
        await revoke()
        return value
      })
      return { ...worker, result }
    }
    return originalStartNode(program, options, signal, rpc, guard)
  }
  let result: { removed: boolean; reason?: string }
  try {
    result = await f.worktrees.remove(f.taskId)
  } finally {
    f.resources.conversations.update = originalUpdate
    f.host.startNode = originalStartNode
  }
  assert.equal(cleared, true)
  assert.equal(revoked, true)
  assert.equal(destructiveCalls, 0, 'revocation must stop before destructive recovery cleanup')
  assert.equal(result.removed, false)
  assert.match(result.reason ?? '', /绑定已改变/)
  assert.match(result.reason ?? '', /未能完全清理|人工检查/)
  assert.equal(existsSync(f.binding.path), true)
  assert.equal(branchExists(f.repoDir, f.binding.branch), true)
  assert.equal(f.resources.conversations.find(f.taskId)!.worktree, undefined)
  return result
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
  assert.match(result.reason ?? '', /simulated branch delete failure/)
  assert.doesNotMatch(result.reason ?? '', /Program exited with code/)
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

test('force remove discards dirty worktree files and unmerged branch when explicitly confirmed', async (context) => {
  const f = await fixture(context)
  await f.setPhase('completed')
  await writeFile(join(f.binding.path, 'untracked.txt'), 'discard me\n')
  await writeFile(join(f.binding.path, 'README.md'), 'changed\n')
  await writeFile(join(f.binding.path, 'commit.txt'), 'unmerged\n')
  runGit(f.binding.path, ['add', 'commit.txt'])
  runGit(f.binding.path, ['commit', '-qm', 'unmerged worktree commit'])
  const refused = await f.worktrees.remove(f.taskId)
  assert.equal(refused.removed, false)
  assert.equal(refused.forceRequired, true)
  assert.match(refused.reason ?? '', /强制|未提交|未跟踪/)
  assert.equal(existsSync(f.binding.path), true)
  assert.equal(branchExists(f.repoDir, f.binding.branch), true)
  assert.deepEqual(f.resources.conversations.find(f.taskId)!.worktree, f.binding)
  assert.deepEqual(await f.worktrees.remove(f.taskId, new AbortController().signal, { force: true }), { removed: true })
  assert.equal(existsSync(f.binding.path), false)
  assert.equal(branchExists(f.repoDir, f.binding.branch), false)
  const removed = f.resources.conversations.find(f.taskId)!
  assert.equal(removed.cwd, f.binding.originalDirectory)
  assert.equal(removed.worktree, undefined)
})

test('automatic worktree slugs use adjective-noun names and explicit names collide with numeric suffixes', async (context) => {
  const f = await fixture(context)
  assert.match(f.binding.branch, /^[a-z]+-[a-z]+$/)
  const firstTask = await f.controller.create(f.projectId, { mode: 'fake', prompt: 'Named worktree one' })
  const firstPlan = await f.worktrees.prepare(firstTask.taskId, { repository: f.repoDir, from: f.baseCommit, name: 'feature/pick' }, new AbortController().signal)
  const first = await firstPlan.execute()
  assert.equal(first.branch, 'feature/pick')
  const secondTask = await f.controller.create(f.projectId, { mode: 'fake', prompt: 'Named worktree two' })
  const secondPlan = await f.worktrees.prepare(secondTask.taskId, { repository: f.repoDir, from: f.baseCommit, name: 'feature/pick' }, new AbortController().signal)
  const second = await secondPlan.execute()
  assert.equal(second.branch, 'feature/pick-2')
  assert.notEqual(second.path, first.path)
  assert.equal((await f.worktrees.inspect(secondTask.taskId)).status, 'ready')
})

test('project worktree options derive checkout, current branch, branches and existing worktree inventory', async (context) => {
  const f = await fixture(context)
  const options = await f.worktrees.projectOptions!(f.projectId)
  assert.equal(options.status, 'available')
  assert.equal(options.reason, '')
  const repo = realpathSync.native(f.repoDir)
  assert.equal(options.repository, repo)
  assert.ok(options.currentBranch)
  assert.ok(options.branches.includes(options.currentBranch!))
  const comparable = (value: string): string => (process.platform === 'win32' ? value.replaceAll('\\', '/').toLowerCase() : value)
  assert.ok(options.worktrees.some((value) => comparable(value) === comparable(f.binding.path)))
  assert.equal(
    options.worktrees.some((value) => comparable(value) === comparable(repo)),
    false,
  )
  assert.equal(f.resources.snapshot().projects.find((row) => row.id === f.projectId)?.permissions.fileAccess, true)
})

test('project worktree options distinguish not-applicable folders from failed grants and unknown projects', async (context) => {
  const f = await fixture(context)
  await assert.rejects(f.worktrees.projectOptions!('missing-project'), /项目不可访问/)
  const permissions = f.resources.snapshot().projects.find((row) => row.id === f.projectId)!.permissions
  await f.resources.permissions({ ...f.resources.scope, projectId: f.projectId, expectedRevision: f.resources.revision(), permissions: { ...permissions, fileAccess: false } })
  const ungranted = await f.worktrees.projectOptions!(f.projectId)
  assert.equal(ungranted.status, 'failed')
  assert.match(ungranted.reason, /未授权/)
  assert.deepEqual(ungranted.branches, [])
  assert.deepEqual(ungranted.worktrees, [])

  const grant = async (projectId: string): Promise<void> => {
    const current = f.resources.snapshot().projects.find((row) => row.id === projectId)!.permissions
    await f.resources.permissions({ ...f.resources.scope, projectId, expectedRevision: f.resources.revision(), permissions: { ...current, fileAccess: true } })
  }
  const plain = join(f.directory, 'plain')
  await mkdir(plain)
  const plainProject = await createTestProject(f.resources, f.directory, 'Plain', { folder: plain })
  await grant(plainProject.project.id)
  const nonRepo = await f.worktrees.projectOptions!(plainProject.project.id)
  assert.equal(nonRepo.status, 'not-applicable')
  assert.match(nonRepo.reason, /不是 Git 仓库/)
  assert.doesNotMatch(nonRepo.reason, /请打开仓库根目录作为项目/)

  const nested = join(f.repoDir, 'nested')
  await mkdir(nested)
  const nestedProject = await createTestProject(f.resources, f.directory, 'Nested', { folder: nested })
  await grant(nestedProject.project.id)
  const nonRoot = await f.worktrees.projectOptions!(nestedProject.project.id)
  assert.equal(nonRoot.status, 'not-applicable')
  assert.match(nonRoot.reason, /仅支持以仓库根目录/)
  const bare = join(f.directory, 'bare.git')
  runGit(f.directory, ['init', '--bare', '-q', bare])
  const bareProject = await createTestProject(f.resources, f.directory, 'Bare', { folder: bare })
  await grant(bareProject.project.id)
  const bareOptions = await f.worktrees.projectOptions!(bareProject.project.id)
  assert.equal(bareOptions.status, 'not-applicable')
  assert.match(bareOptions.reason, /不是 Git 工作树/)
  assert.equal(f.resources.snapshot().projects.find((row) => row.id === f.projectId)?.permissions.fileAccess, false)
})

test('project worktree options reject permission drift during the Git read', async (context) => {
  const f = await fixture(context)
  const startNode = f.host.startNode.bind(f.host)
  let revoked = false
  f.host.startNode = async (program, options, signal, rpc, guard) => {
    if (!revoked && program.includes('"symbolic-ref"')) {
      revoked = true
      const permissions = f.resources.snapshot().projects.find((row) => row.id === f.projectId)!.permissions
      await f.resources.permissions({
        ...f.resources.scope,
        projectId: f.projectId,
        expectedRevision: f.resources.revision(),
        permissions: { ...permissions, fileAccess: false },
      })
    }
    return startNode(program, options, signal, rpc, guard)
  }
  const options = await f.worktrees.projectOptions!(f.projectId)
  assert.equal(revoked, true)
  assert.equal(options.status, 'failed')
  assert.match(options.reason, /授权|权限/)
})

test('worktree creation validates branch names and walks numeric collision suffixes', async (context) => {
  const f = await fixture(context)
  const task = await f.controller.create(f.projectId, { mode: 'fake', prompt: 'Branch names' })
  for (const name of ['-leading', 'nested/../branch', 'nested//branch', 'x'.repeat(201)]) {
    await assert.rejects(f.worktrees.prepare(task.taskId, { repository: f.repoDir, from: f.baseCommit, name }, new AbortController().signal), /分支名|相对 Git 分支名/)
  }
  await assert.rejects(f.worktrees.prepare(task.taskId, { repository: f.repoDir, from: f.baseCommit, name: 'invalid name' }, new AbortController().signal))
  assert.equal(f.resources.conversations.find(task.taskId)?.worktree, undefined)
  runGit(f.repoDir, ['branch', 'collision', f.baseCommit])
  runGit(f.repoDir, ['branch', 'collision-2', f.baseCommit])
  const plan = await f.worktrees.prepare(task.taskId, { repository: f.repoDir, from: f.baseCommit, name: 'collision' }, new AbortController().signal)
  const created = await plan.execute()
  assert.equal(created.branch, 'collision-3')
  assert.equal(basename(created.path), 'collision-3')

  runGit(f.repoDir, ['branch', 'full', f.baseCommit])
  for (let suffix = 2; suffix <= 9; suffix++) runGit(f.repoDir, ['branch', `full-${suffix}`, f.baseCommit])
  const fullTask = await f.controller.create(f.projectId, { mode: 'fake', prompt: 'Full collision suffix' })
  const fullPlan = await f.worktrees.prepare(fullTask.taskId, { repository: f.repoDir, from: f.baseCommit, name: 'full' }, new AbortController().signal)
  const fullCreated = await fullPlan.execute()
  assert.equal(fullCreated.branch, 'full-10')
  assert.equal(basename(fullCreated.path), 'full-10')
  runGit(f.repoDir, ['branch', 'exhaust', f.baseCommit])
  for (let suffix = 2; suffix <= 10; suffix++) runGit(f.repoDir, ['branch', `exhaust-${suffix}`, f.baseCommit])
  const exhaustedTask = await f.controller.create(f.projectId, { mode: 'fake', prompt: 'Exhausted collision suffix' })
  await assert.rejects(f.worktrees.prepare(exhaustedTask.taskId, { repository: f.repoDir, from: f.baseCommit, name: 'exhaust' }, new AbortController().signal), /Worktree 分支已存在/)

  const directoryOnly = join(f.repoDir, '.agents/worktrees/dir-only')
  await mkdir(directoryOnly)
  const directoryTask = await f.controller.create(f.projectId, { mode: 'fake', prompt: 'Directory only collision' })
  const directoryPlan = await f.worktrees.prepare(directoryTask.taskId, { repository: f.repoDir, from: f.baseCommit, name: 'dir-only' }, new AbortController().signal)
  const directoryCreated = await directoryPlan.execute()
  assert.equal(directoryCreated.branch, 'dir-only-2')
  assert.equal(basename(directoryCreated.path), 'dir-only-2')
})

test('pending-only worktree removal stays blocked without touching files', async (context) => {
  const f = await fixture(context)
  await f.setPhase('completed')
  const conversation = f.resources.conversations.find(f.taskId)!
  await f.resources.conversations.update(conversation.id, (saved) => {
    const next = { ...saved, pendingWorktree: { repository: f.repoDir, from: f.baseCommit } }
    delete next.worktree
    return next
  })
  const result = await f.worktrees.remove(f.taskId)
  assert.equal(result.removed, false)
  assert.match(result.reason ?? '', /尚未创建成功/)
  assert.equal(existsSync(f.binding.path), true)
  assert.equal(branchExists(f.repoDir, f.binding.branch), true)
  assert.equal((await f.worktrees.inspect(f.taskId)).status, 'unavailable')
})

test('force removal recovery restores only the committed branch tip and reports discarded local content', async (context) => {
  const f = await fixture(context)
  await f.setPhase('completed')
  await writeFile(join(f.binding.path, 'README.md'), 'changed\n')
  await writeFile(join(f.binding.path, 'commit.txt'), 'committed\n')
  runGit(f.binding.path, ['add', 'commit.txt'])
  runGit(f.binding.path, ['commit', '-qm', 'worktree commit'])
  const head = runGit(f.binding.path, ['rev-parse', 'HEAD'])
  await writeFile(join(f.binding.path, 'untracked.txt'), 'discard me\n')
  const originalUpdate = f.resources.conversations.update
  let failClear = true
  f.resources.conversations.update = async (id, apply, beforeCommit) => {
    if (failClear) {
      const current = f.resources.conversations.findById(id)
      if (current) {
        const next = apply(structuredClone(current))
        if (current.worktree && !next.worktree) {
          failClear = false
          throw new Error('simulated cleanup update failure')
        }
      }
    }
    return originalUpdate(id, apply, beforeCommit)
  }
  let result: { removed: boolean; reason?: string }
  try {
    result = await f.worktrees.remove(f.taskId, new AbortController().signal, { force: true })
  } finally {
    f.resources.conversations.update = originalUpdate
  }
  assert.equal(result.removed, false)
  assert.match(result.reason ?? '', /会话状态更新失败/)
  assert.match(result.reason ?? '', /现场已恢复/)
  assert.match(result.reason ?? '', /强制移除可能已丢弃未提交、未跟踪或被忽略文件/)
  assert.equal(branchExists(f.repoDir, f.binding.branch), true)
  assert.equal(runGit(f.repoDir, ['rev-parse', `refs/heads/${f.binding.branch}`]), head)
  assert.equal(existsSync(f.binding.path), true)
  assert.equal(await readFile(join(f.binding.path, 'commit.txt'), 'utf8'), 'committed\n')
  assert.equal(await readFile(join(f.binding.path, 'README.md'), 'utf8'), 'base\n')
  assert.equal(existsSync(join(f.binding.path, 'untracked.txt')), false)
  assert.deepEqual(f.resources.conversations.find(f.taskId)!.worktree, f.binding)
  assert.equal((await f.worktrees.inspect(f.taskId)).status, 'ready')
  assert.deepEqual(await f.worktrees.remove(f.taskId, new AbortController().signal, { force: true }), { removed: true })
})

test('force removal failure with the directory still present conservatively reports possibly lost local content', async (context) => {
  const target = { path: '' }
  let injected = false
  const f = await fixture(context, {
    onStart: (program) => {
      if (injected || !target.path || !program.includes('"worktree","remove","--force"')) return
      injected = true
      rmSync(join(target.path, 'untracked.txt'))
      throw new Error('simulated partial removal failure')
    },
  })
  target.path = f.binding.path
  await f.setPhase('completed')
  await writeFile(join(f.binding.path, 'untracked.txt'), 'discard me\n')
  await writeFile(join(f.binding.path, 'README.md'), 'changed\n')
  const result = await f.worktrees.remove(f.taskId, new AbortController().signal, { force: true })
  assert.equal(injected, true)
  assert.equal(result.removed, false)
  assert.match(result.reason ?? '', /目录移除失败/)
  assert.doesNotMatch(result.reason ?? '', /现场已恢复/)
  assert.match(result.reason ?? '', /仍保留|未恢复为已核验现场/)
  assert.match(result.reason ?? '', /强制移除可能已丢弃未提交、未跟踪或被忽略文件/)
  assert.equal(existsSync(join(f.binding.path, 'untracked.txt')), false)
  assert.equal(await readFile(join(f.binding.path, 'README.md'), 'utf8'), 'changed\n')
  assert.equal(existsSync(f.binding.path), true)
  assert.deepEqual(f.resources.conversations.find(f.taskId)!.worktree, f.binding)
})

test('partial removal failure with a tracked file deleted restores the clean checkout before reporting recovery', async (context) => {
  const target = { path: '' }
  let injected = false
  const f = await fixture(context, {
    onStart: (program) => {
      if (injected || !target.path || !program.includes('"worktree","remove"')) return
      injected = true
      rmSync(join(target.path, 'README.md'))
      throw new Error('simulated partial removal failure')
    },
  })
  target.path = f.binding.path
  await f.setPhase('completed')
  const result = await f.worktrees.remove(f.taskId)
  assert.equal(injected, true)
  assert.equal(result.removed, false)
  assert.match(result.reason ?? '', /目录移除失败/)
  assert.match(result.reason ?? '', /现场已恢复/)
  assert.equal(await readFile(join(f.binding.path, 'README.md'), 'utf8'), 'base\n')
  assert.equal((await f.worktrees.inspect(f.taskId)).status, 'ready')
  assert.deepEqual(f.resources.conversations.find(f.taskId)!.worktree, f.binding)
  assert.deepEqual(await f.worktrees.remove(f.taskId), { removed: true })
})

test('project file access revocation blocks worktree guards and direct removal until restored', async (context) => {
  const f = await fixture(context)
  await f.setPhase('completed')
  const setFileAccess = async (fileAccess: boolean): Promise<void> => {
    const permissions = f.resources.snapshot().projects.find((row) => row.id === f.projectId)!.permissions
    await f.resources.permissions({ ...f.resources.scope, projectId: f.projectId, expectedRevision: f.resources.revision(), permissions: { ...permissions, fileAccess } })
  }
  const ctx = createWorktreeContext(f.resources, f.host, 'git', f.taskId, f.repoDir, new AbortController().signal)
  await setFileAccess(false)
  assert.throws(() => ctx.guard(), /项目文件访问许可已撤销/)
  const blocked = await f.worktrees.remove(f.taskId)
  assert.equal(blocked.removed, false)
  assert.match(blocked.reason ?? '', /项目文件访问许可已撤销/)
  assert.deepEqual(f.resources.conversations.find(f.taskId)!.worktree, f.binding)
  assert.equal(existsSync(f.binding.path), true)
  assert.equal(branchExists(f.repoDir, f.binding.branch), true)
  await setFileAccess(true)
  assert.deepEqual(await f.worktrees.remove(f.taskId), { removed: true })
})

test('worktree removal IPC rejects revoked project file access before and during initial confirmation', async (context) => {
  const f = await fixture(context)
  await f.setPhase('completed')
  const electron = createFakeIpcMain()
  const fakeWindow = createFakeWindow()
  const module = await loadMainIpcBundle('capabilities/worktrees/worktree-ipc.ts', { ipcMain: electron.ipcMain })
  const registerWorktreeIpc = module.registerWorktreeIpc as (controller: unknown, window: unknown, url: string) => () => void
  const requests: TrustedConfirmationRequest[] = []
  let revokeOnConfirm = false
  const setFileAccess = async (fileAccess: boolean): Promise<void> => {
    const permissions = f.resources.snapshot().projects.find((row) => row.id === f.projectId)!.permissions
    await f.resources.permissions({ ...f.resources.scope, projectId: f.projectId, expectedRevision: f.resources.revision(), permissions: { ...permissions, fileAccess } })
  }
  const trusted = {
    confirm: async (request: TrustedConfirmationRequest): Promise<boolean> => {
      requests.push(request)
      if (revokeOnConfirm) {
        revokeOnConfirm = false
        await setFileAccess(false)
      }
      return true
    },
  }
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) }
  const disposeConfirmation = registerProfileConfirmation(controller, fakeWindow.window as never, 'file:///app/index.html', trusted)
  await Promise.resolve()
  const dispose = registerWorktreeIpc(controller, fakeWindow.window, 'file:///app/index.html')
  const handler = electron.handlers.get(worktreeMethods.sessionWorktree.channel)!
  const conversation = f.resources.conversations.find(f.taskId)!
  await f.resources.conversations.update(conversation.id, (current) => ({ ...current, turns: current.turns.map((turn) => ({ ...turn, status: 'completed' as const })) }))
  const input = { ...f.resources.scope, projectId: f.projectId, conversationId: conversation.id, action: 'remove' }
  try {
    await setFileAccess(false)
    await assert.rejects(handler(fakeWindow.event, input), /项目文件访问许可已撤销/)
    assert.equal(requests.length, 0)
    assert.equal(existsSync(f.binding.path), true)
    assert.equal(branchExists(f.repoDir, f.binding.branch), true)
    await setFileAccess(true)
    revokeOnConfirm = true
    await assert.rejects(handler(fakeWindow.event, input), /项目文件访问许可已撤销/)
    assert.equal(requests.length, 1)
    assert.deepEqual(f.resources.conversations.find(f.taskId)!.worktree, f.binding)
    assert.equal(existsSync(f.binding.path), true)
    assert.equal(branchExists(f.repoDir, f.binding.branch), true)
  } finally {
    dispose()
    await disposeConfirmation()
  }
})

test('worktree removal IPC rejects revoked project file access during force confirmation and before execution', async (context) => {
  const f = await fixture(context)
  await f.setPhase('completed')
  await writeFile(join(f.binding.path, 'untracked.txt'), 'keep me\n')
  const electron = createFakeIpcMain()
  const fakeWindow = createFakeWindow()
  const module = await loadMainIpcBundle('capabilities/worktrees/worktree-ipc.ts', { ipcMain: electron.ipcMain })
  const registerWorktreeIpc = module.registerWorktreeIpc as (controller: unknown, window: unknown, url: string) => () => void
  const setFileAccess = async (fileAccess: boolean): Promise<void> => {
    const permissions = f.resources.snapshot().projects.find((row) => row.id === f.projectId)!.permissions
    await f.resources.permissions({ ...f.resources.scope, projectId: f.projectId, expectedRevision: f.resources.revision(), permissions: { ...permissions, fileAccess } })
  }
  const requests: TrustedConfirmationRequest[] = []
  let revokeOnForceConfirm = true
  const trusted = {
    confirm: async (request: TrustedConfirmationRequest): Promise<boolean> => {
      requests.push(request)
      if (request.title === '强制移除 Worktree' && revokeOnForceConfirm) {
        revokeOnForceConfirm = false
        await setFileAccess(false)
      }
      return true
    },
  }
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) }
  const disposeConfirmation = registerProfileConfirmation(controller, fakeWindow.window as never, 'file:///app/index.html', trusted)
  await Promise.resolve()
  const dispose = registerWorktreeIpc(controller, fakeWindow.window, 'file:///app/index.html')
  const handler = electron.handlers.get(worktreeMethods.sessionWorktree.channel)!
  const conversation = f.resources.conversations.find(f.taskId)!
  await f.resources.conversations.update(conversation.id, (current) => ({ ...current, turns: current.turns.map((turn) => ({ ...turn, status: 'completed' as const })) }))
  const input = { ...f.resources.scope, projectId: f.projectId, conversationId: conversation.id, action: 'remove' }
  try {
    await assert.rejects(handler(fakeWindow.event, input), /项目文件访问许可已撤销/)
    assert.deepEqual(
      requests.map((request) => request.title),
      ['移除 Worktree', '强制移除 Worktree'],
    )
    assert.equal(existsSync(join(f.binding.path, 'untracked.txt')), true)
    assert.equal(branchExists(f.repoDir, f.binding.branch), true)
    assert.deepEqual(f.resources.conversations.find(f.taskId)!.worktree, f.binding)

    await setFileAccess(true)
    requests.length = 0
    const originalMaintain = f.resources.taskControl!.maintain.bind(f.resources.taskControl)
    let maintenanceCalls = 0
    f.resources.taskControl!.maintain = (taskId, action, purpose) => {
      maintenanceCalls += 1
      const call = maintenanceCalls
      return originalMaintain(
        taskId,
        (task, signal, admit) =>
          action(task, signal, async () => {
            await admit()
            if (call === 2) await setFileAccess(false)
          }),
        purpose,
      )
    }
    try {
      await assert.rejects(handler(fakeWindow.event, input), /项目文件访问许可已撤销/)
    } finally {
      f.resources.taskControl!.maintain = originalMaintain
    }
    assert.equal(requests.length, 2)
    assert.equal(existsSync(join(f.binding.path, 'untracked.txt')), true)
    assert.equal(existsSync(f.binding.path), true)
    assert.equal(branchExists(f.repoDir, f.binding.branch), true)
    assert.deepEqual(f.resources.conversations.find(f.taskId)!.worktree, f.binding)
  } finally {
    dispose()
    await disposeConfirmation()
  }
})

test('worktree removal refuses shared fork bindings for normal and forced removal while ignoring pending-only sessions', async (context) => {
  const f = await fixture(context)
  await f.setPhase('completed')
  const shared = f.resources.conversations.find((await f.controller.create(f.projectId, { mode: 'fake', prompt: 'Shared fork binding' })).taskId)!
  await f.resources.conversations.update(shared.id, (current) => ({ ...current, worktree: f.binding, cwd: f.binding.path }))
  const pending = f.resources.conversations.find((await f.controller.create(f.projectId, { mode: 'fake', prompt: 'Pending worktree' })).taskId)!
  await f.resources.conversations.update(pending.id, (current) => ({ ...current, pendingWorktree: { repository: f.repoDir, from: f.baseCommit } }))
  const ordinary = await f.worktrees.remove(f.taskId)
  assert.equal(ordinary.removed, false)
  assert.match(ordinary.reason ?? '', /其他会话|共享/)
  assert.equal(existsSync(f.binding.path), true)
  assert.equal(branchExists(f.repoDir, f.binding.branch), true)
  assert.deepEqual(f.resources.conversations.find(f.taskId)!.worktree, f.binding)

  await writeFile(join(f.binding.path, 'untracked.txt'), 'keep me\n')
  const forced = await f.worktrees.remove(f.taskId, new AbortController().signal, { force: true })
  assert.equal(forced.removed, false)
  assert.match(forced.reason ?? '', /其他会话|共享/)
  assert.equal(existsSync(join(f.binding.path, 'untracked.txt')), true)
  assert.equal(branchExists(f.repoDir, f.binding.branch), true)
  assert.deepEqual(f.resources.conversations.find(f.taskId)!.worktree, f.binding)

  await f.resources.conversations.update(shared.id, (current) => {
    const next = { ...current }
    delete next.worktree
    delete next.cwd
    return next
  })
  assert.deepEqual(await f.worktrees.remove(f.taskId, new AbortController().signal, { force: true }), { removed: true })
  assert.equal(existsSync(f.binding.path), false)
  assert.equal(branchExists(f.repoDir, f.binding.branch), false)
})

test('shared binding check tolerates unreadable sessions, ignores pending-only bindings and bounds conflict text', async (context) => {
  const f = await fixture(context)
  await f.setPhase('completed')
  const shared = f.resources.conversations.find((await f.controller.create(f.projectId, { mode: 'fake', prompt: 'Shared binding' })).taskId)!
  await f.resources.conversations.update(shared.id, (current) => ({ ...current, worktree: f.binding, cwd: f.binding.path }))
  const pending = f.resources.conversations.find((await f.controller.create(f.projectId, { mode: 'fake', prompt: 'Pending binding' })).taskId)!
  await f.resources.conversations.update(pending.id, (current) => ({ ...current, pendingWorktree: { repository: f.repoDir, from: f.baseCommit } }))
  const broken = f.resources.conversations.find((await f.controller.create(f.projectId, { mode: 'fake', prompt: 'Broken session' })).taskId)!
  const originalFind = f.resources.conversations.find
  const originalFindById = f.resources.conversations.findById
  f.resources.conversations.find = (id) => {
    if (id === broken.id) throw new Error('simulated corrupted conversation')
    return originalFind(id)
  }
  f.resources.conversations.findById = (id) => {
    if (id === broken.id) throw new Error('simulated corrupted conversation')
    return originalFindById(id)
  }
  try {
    const ordinary = await f.worktrees.remove(f.taskId)
    assert.equal(ordinary.removed, false)
    assert.match(ordinary.reason ?? '', /其他会话|共享/)
    assert.match(ordinary.reason ?? '', /共 1 个会话/)
    assert.equal(ordinary.reason?.includes(shared.id) ?? false, false, 'conflict messages must not list session ids')
    assert.equal(existsSync(f.binding.path), true)
    assert.equal(branchExists(f.repoDir, f.binding.branch), true)
    await f.resources.conversations.update(shared.id, (current) => {
      const next = { ...current }
      delete next.worktree
      delete next.cwd
      return next
    })
    assert.deepEqual(await f.worktrees.remove(f.taskId), { removed: true })
    assert.equal(existsSync(f.binding.path), false)
    assert.equal(branchExists(f.repoDir, f.binding.branch), false)
  } finally {
    f.resources.conversations.find = originalFind
    f.resources.conversations.findById = originalFindById
  }
})

test('removal rechecks shared bindings after long preflight Git reads before deleting anything', async (context) => {
  const f = await fixture(context)
  await f.setPhase('completed')
  const originalStartNode = f.host.startNode.bind(f.host)
  let forked = false
  f.host.startNode = async (program, options, signal, rpc, guard) => {
    if (!forked && program.includes('"status","--porcelain"')) {
      forked = true
      const other = f.resources.conversations.find((await f.controller.create(f.projectId, { mode: 'fake', prompt: 'Late fork' })).taskId)!
      await f.resources.conversations.update(other.id, (current) => ({ ...current, worktree: f.binding, cwd: f.binding.path }))
    }
    return originalStartNode(program, options, signal, rpc, guard)
  }
  const result = await f.worktrees.remove(f.taskId)
  assert.equal(forked, true)
  assert.equal(result.removed, false)
  assert.match(result.reason ?? '', /其他会话|共享/)
  assert.equal(existsSync(f.binding.path), true)
  assert.equal(branchExists(f.repoDir, f.binding.branch), true)
  assert.equal(f.resources.conversations.find(f.taskId)!.cwd, f.binding.path)
  assert.deepEqual(f.resources.conversations.find(f.taskId)!.worktree, f.binding)
})

test('concurrent worktree removals serialize and do not restore a worktree removed by the winner', async (context) => {
  const f = await fixture(context)
  await f.setPhase('completed')
  const startNode = f.host.startNode.bind(f.host)
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let markPaused!: () => void
  const paused = new Promise<void>((resolve) => {
    markPaused = resolve
  })
  let gated = false
  f.host.startNode = async (program, options, signal, rpc, guard) => {
    if (!gated && program.includes('"worktree","remove"')) {
      gated = true
      markPaused()
      await gate
    }
    return startNode(program, options, signal, rpc, guard)
  }
  const first = f.worktrees.remove(f.taskId)
  await paused
  const second = f.worktrees.remove(f.taskId)
  await new Promise((resolve) => setTimeout(resolve, 20))
  release()
  const [a, b] = await Promise.all([first, second])
  assert.equal(a.removed, true)
  assert.equal(b.removed, false)
  assert.match(b.reason ?? '', /没有 Worktree/)
  assert.equal(existsSync(f.binding.path), false)
  assert.equal(branchExists(f.repoDir, f.binding.branch), false)
  assert.equal(f.resources.conversations.find(f.taskId)!.worktree, undefined)
})

test('failure recovery skips restoring when the worktree binding was already cleared', { skip: process.platform === 'win32' }, async (context) => {
  const f = await fixture(context)
  await f.setPhase('completed')
  const realGit = spawnSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()
  assert.ok(realGit)
  const wrapper = join(f.directory, 'fail-branch-unbound-git')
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
  const conversationId = f.resources.conversations.find(f.taskId)!.id
  const originalStartNode = f.host.startNode.bind(f.host)
  let cleared = false
  f.host.startNode = async (program, options, signal, rpc, guard) => {
    const worker = await originalStartNode(program, options, signal, rpc, guard)
    if (!cleared && program.includes('"branch","-d"')) {
      cleared = true
      await f.resources.conversations.update(conversationId, (current) => {
        const next = { ...current, cwd: f.binding.originalDirectory }
        delete next.worktree
        delete next.pendingWorktree
        return next
      })
    }
    return worker
  }
  const result = await worktrees.remove(f.taskId)
  assert.equal(cleared, true)
  assert.equal(result.removed, false)
  assert.match(result.reason ?? '', /绑定已改变，未重建现场/)
  assert.equal(existsSync(f.binding.path), false)
  assert.equal(branchExists(f.repoDir, f.binding.branch), true)
  assert.equal(f.resources.conversations.find(f.taskId)!.worktree, undefined)
})

test('recovery cleans artifacts it created when the session binding disappears during async rebuild', async (context) => {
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
          throw new Error('simulated cleanup update failure')
        }
      }
    }
    return originalUpdate(id, apply, beforeCommit)
  }
  const originalStartNode = f.host.startNode.bind(f.host)
  let statusCalls = 0
  let cleared = false
  f.host.startNode = async (program, options, signal, rpc, guard) => {
    if (!cleared && program.includes('"status","--porcelain"')) {
      statusCalls += 1
      if (statusCalls === 2) {
        cleared = true
        await originalUpdate(f.resources.conversations.find(f.taskId)!.id, (current) => {
          const next = { ...current, cwd: f.binding.originalDirectory }
          delete next.worktree
          delete next.pendingWorktree
          return next
        })
      }
    }
    return originalStartNode(program, options, signal, rpc, guard)
  }
  const result = await f.worktrees.remove(f.taskId)
  f.resources.conversations.update = originalUpdate
  assert.equal(cleared, true)
  assert.equal(result.removed, false)
  assert.match(result.reason ?? '', /绑定已改变/)
  assert.match(result.reason ?? '', /未重建现场/)
  assert.doesNotMatch(result.reason ?? '', /现场已恢复/)
  assert.equal(existsSync(f.binding.path), false, 'newly created worktree directory must be cleaned')
  assert.equal(branchExists(f.repoDir, f.binding.branch), false, 'newly created branch must be cleaned')
  const conversation = f.resources.conversations.find(f.taskId)!
  assert.equal(conversation.worktree, undefined)
  assert.equal(conversation.cwd, f.binding.originalDirectory)
})

test('recovery keeps newly created artifacts when another conversation now shares them', async (context) => {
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
          throw new Error('simulated cleanup update failure')
        }
      }
    }
    return originalUpdate(id, apply, beforeCommit)
  }
  const shared = f.resources.conversations.find((await f.controller.create(f.projectId, { mode: 'fake', prompt: 'Concurrent shared binding' })).taskId)!
  const originalStartNode = f.host.startNode.bind(f.host)
  let statusCalls = 0
  let sharedDuringRebuild = false
  f.host.startNode = async (program, options, signal, rpc, guard) => {
    if (!sharedDuringRebuild && program.includes('"status","--porcelain"')) {
      statusCalls += 1
      if (statusCalls === 2) {
        sharedDuringRebuild = true
        await originalUpdate(f.resources.conversations.find(f.taskId)!.id, (current) => {
          const next = { ...current, cwd: f.binding.originalDirectory }
          delete next.worktree
          delete next.pendingWorktree
          return next
        })
        await originalUpdate(shared.id, (current) => ({ ...current, worktree: f.binding, cwd: f.binding.path }))
      }
    }
    return originalStartNode(program, options, signal, rpc, guard)
  }
  const result = await f.worktrees.remove(f.taskId)
  f.resources.conversations.update = originalUpdate
  assert.equal(sharedDuringRebuild, true)
  assert.equal(result.removed, false)
  assert.match(result.reason ?? '', /绑定已改变/)
  assert.match(result.reason ?? '', /其他会话使用/)
  assert.equal(existsSync(f.binding.path), true, 'shared worktree directory must be preserved')
  assert.equal(branchExists(f.repoDir, f.binding.branch), true, 'shared branch must be preserved')
  assert.equal(f.resources.conversations.find(f.taskId)!.worktree, undefined)
  assert.deepEqual(f.resources.conversations.find(shared.id)!.worktree, f.binding)
})

test('project worktree options surface real Git stderr failures', { skip: process.platform === 'win32' }, async (context) => {
  const f = await fixture(context)
  const brokenGit = join(f.directory, 'broken-project-git')
  await writeFile(brokenGit, '#!/bin/sh\necho "fatal: simulated git stderr failure" >&2\nexit 2\n')
  await chmod(brokenGit, 0o755)
  const worktrees = createWorktrees(f.resources, f.host, brokenGit)
  const options = await worktrees.projectOptions!(f.projectId)
  assert.equal(options.status, 'failed')
  assert.match(options.reason, /fatal: simulated git stderr failure/)
})

test('project worktree options treat non-repository rev-parse failures as failed instead of not-applicable', { skip: process.platform === 'win32' }, async (context) => {
  const f = await fixture(context)
  const ambiguousGit = join(f.directory, 'ambiguous-project-git')
  await writeFile(
    ambiguousGit,
    `#!/bin/sh
case "$*" in
  *rev-parse*--show-toplevel*) echo "fatal: detected dubious ownership in repository" >&2; exit 128;;
esac
exec git "$@"
`,
  )
  await chmod(ambiguousGit, 0o755)
  const worktrees = createWorktrees(f.resources, f.host, ambiguousGit)
  const options = await worktrees.projectOptions!(f.projectId)
  assert.equal(options.status, 'failed')
  assert.match(options.reason, /dubious ownership/)
  assert.equal(options.repository, null)
})

test('project worktree options paginate large branch lists under the process stdout cap', async (context) => {
  const f = await fixture(context)
  const branchNames: string[] = []
  const prefix = `feature/${'x'.repeat(120)}-`
  for (let index = 0; index < 499; index++) branchNames.push(`${prefix}${String(index).padStart(3, '0')}`)
  const created = spawnSync('git', ['update-ref', '--stdin'], {
    cwd: f.repoDir,
    encoding: 'utf8',
    input: `${branchNames.map((name) => `create refs/heads/${name} ${f.baseCommit}`).join('\n')}\n`,
  })
  assert.equal(created.status, 0, created.stderr)
  const options = await f.worktrees.projectOptions!(f.projectId)
  assert.equal(options.status, 'available', options.reason)
  for (const branch of branchNames) assert.ok(options.branches.includes(branch), `missing branch ${branch.slice(0, 32)}…`)
  assert.ok(options.branches.length >= branchNames.length)
  const ctx = createWorktreeContext(f.resources, f.host, 'git', f.taskId, f.repoDir, new AbortController().signal)
  const refs = await ctx.git(f.repoDir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'])
  assert.equal(refs.code, 0)
  assert.ok(Buffer.byteLength(refs.stdout) > 65536)
  for (const branch of branchNames) assert.ok(refs.stdout.includes(branch), `missing worktree context branch ${branch.slice(0, 32)}…`)
})

test('deferred worktree options release controller use and reject scope drift after the read', async (context) => {
  const f = await fixture(context)
  const electron = createFakeIpcMain()
  const fakeWindow = createFakeWindow()
  const module = await loadMainIpcBundle('capabilities/worktrees/worktree-ipc.ts', { ipcMain: electron.ipcMain })
  const registerWorktreeIpc = module.registerWorktreeIpc as (controller: unknown, window: unknown, url: string) => () => void
  let held = 0
  let used = 0
  const controller = {
    use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => {
      used += 1
      held += 1
      try {
        return await operation(f.resources)
      } finally {
        held -= 1
      }
    },
  }
  let resolveOptions!: (value: ProjectWorktreeOptions) => void
  let markStarted!: () => void
  const started = new Promise<void>((resolve) => {
    markStarted = resolve
  })
  f.resources.worktrees = {
    ...f.worktrees,
    projectOptions: () => {
      markStarted()
      return new Promise((resolve) => {
        resolveOptions = resolve
      })
    },
  }
  const dispose = registerWorktreeIpc(controller, fakeWindow.window, 'file:///app/index.html')
  const handler = electron.handlers.get(worktreeMethods.worktreeOptions.channel)!
  const generation = f.resources.scope.generation
  const pending = handler(fakeWindow.event, { ...f.resources.scope, projectId: f.projectId })
  try {
    await started
    assert.equal(held, 0, 'deferred Git work must not hold the Profile controller lock')
    assert.equal(used, 1)
    f.resources.scope.generation = 'next-generation'
    resolveOptions({ status: 'failed', reason: '项目文件夹授权已改变，请重新读取。', repository: null, currentBranch: null, branches: [], worktrees: [] })
    await assert.rejects(pending)
    assert.equal(used, 2, 'scope is revalidated after the deferred read settles')
  } finally {
    f.resources.scope.generation = generation
    dispose()
  }
})

test('deferred inspect and maintenance leave release controller use and reject scope drift after the work settles', async (context) => {
  const f = await fixture(context)
  await f.setPhase('completed')
  const conversation = f.resources.conversations.find(f.taskId)!
  await f.resources.conversations.update(conversation.id, (current) => ({ ...current, turns: current.turns.map((turn) => ({ ...turn, status: 'completed' as const })) }))
  const electron = createFakeIpcMain()
  const fakeWindow = createFakeWindow()
  const module = await loadMainIpcBundle('capabilities/worktrees/worktree-ipc.ts', { ipcMain: electron.ipcMain })
  const registerWorktreeIpc = module.registerWorktreeIpc as (controller: unknown, window: unknown, url: string) => () => void
  let held = 0
  let used = 0
  const controller = {
    use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => {
      used += 1
      held += 1
      try {
        return await operation(f.resources)
      } finally {
        held -= 1
      }
    },
  }
  let resolveInspect!: (value: WorktreeView) => void
  let markInspectStarted!: () => void
  const inspectStarted = new Promise<void>((resolve) => {
    markInspectStarted = resolve
  })
  let resolveLeave!: (value: WorktreeView) => void
  let markLeaveStarted!: () => void
  const leaveStarted = new Promise<void>((resolve) => {
    markLeaveStarted = resolve
  })
  const ready: WorktreeView = { cwd: f.binding.path, worktree: f.binding, status: 'ready', message: '' }
  f.resources.worktrees = {
    ...f.worktrees,
    inspect: () => {
      markInspectStarted()
      return new Promise((resolve) => {
        resolveInspect = resolve
      })
    },
    leave: () => {
      markLeaveStarted()
      return new Promise((resolve) => {
        resolveLeave = resolve
      })
    },
  }
  const dispose = registerWorktreeIpc(controller, fakeWindow.window, 'file:///app/index.html')
  const handler = electron.handlers.get(worktreeMethods.sessionWorktree.channel)!
  const generation = f.resources.scope.generation
  const base = { ...f.resources.scope, projectId: f.projectId, conversationId: conversation.id }
  try {
    const inspectPending = handler(fakeWindow.event, { ...base, action: 'inspect' })
    await inspectStarted
    assert.equal(held, 0, 'deferred inspect must not hold the Profile controller lock')
    assert.equal(used, 1)
    f.resources.scope.generation = 'next-generation'
    resolveInspect(ready)
    await assert.rejects(inspectPending)
    assert.equal(used, 2, 'scope is revalidated after the deferred inspect settles')

    f.resources.scope.generation = generation
    used = 0
    const leavePending = handler(fakeWindow.event, { ...base, action: 'leave' })
    await leaveStarted
    assert.equal(held, 0, 'deferred maintenance work must not hold the Profile controller lock')
    assert.equal(used, 1)
    f.resources.scope.generation = 'next-generation'
    resolveLeave({ ...ready, cwd: f.binding.originalDirectory })
    await assert.rejects(leavePending)
    assert.equal(used, 2, 'scope is revalidated after deferred maintenance settles')
  } finally {
    f.resources.scope.generation = generation
    dispose()
  }
})

test('worktree removal IPC rejects phase drift after maintenance admission', async (context) => {
  const f = await fixture(context)
  await f.setPhase('completed')
  const electron = createFakeIpcMain()
  const fakeWindow = createFakeWindow()
  const module = await loadMainIpcBundle('capabilities/worktrees/worktree-ipc.ts', { ipcMain: electron.ipcMain })
  const registerWorktreeIpc = module.registerWorktreeIpc as (controller: unknown, window: unknown, url: string) => () => void
  const trusted = { confirm: async (): Promise<boolean> => true }
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) }
  const disposeConfirmation = registerProfileConfirmation(controller, fakeWindow.window as never, 'file:///app/index.html', trusted)
  await Promise.resolve()
  const originalMaintain = f.resources.taskControl!.maintain.bind(f.resources.taskControl)
  f.resources.taskControl!.maintain = (taskId, action, purpose) =>
    originalMaintain(
      taskId,
      async (task, signal, admit) => {
        await f.resources.updateTask(taskId, (saved) => ({ ...saved, phase: 'cancelled' }))
        return action(task, signal, admit)
      },
      purpose,
    )
  const dispose = registerWorktreeIpc(controller, fakeWindow.window, 'file:///app/index.html')
  const handler = electron.handlers.get(worktreeMethods.sessionWorktree.channel)!
  const conversation = f.resources.conversations.find(f.taskId)!
  await f.resources.conversations.update(conversation.id, (current) => ({ ...current, turns: current.turns.map((turn) => ({ ...turn, status: 'completed' as const })) }))
  const input = { ...f.resources.scope, projectId: f.projectId, conversationId: conversation.id, action: 'remove' }
  try {
    await assert.rejects(handler(fakeWindow.event, input), /任务状态或 Worktree 绑定已改变/)
    assert.equal(existsSync(f.binding.path), true)
    assert.deepEqual(f.resources.conversations.find(f.taskId)!.worktree, f.binding)
    assert.equal(branchExists(f.repoDir, f.binding.branch), true)
  } finally {
    dispose()
    await disposeConfirmation()
  }
})

test('worktree removal IPC asks twice when forced and keeps files when either confirmation is cancelled', async (context) => {
  const f = await fixture(context)
  await f.setPhase('completed')
  await writeFile(join(f.binding.path, 'untracked.txt'), 'keep or discard\n')
  const electron = createFakeIpcMain()
  const fakeWindow = createFakeWindow()
  const module = await loadMainIpcBundle('capabilities/worktrees/worktree-ipc.ts', { ipcMain: electron.ipcMain })
  const registerWorktreeIpc = module.registerWorktreeIpc as (controller: unknown, window: unknown, url: string) => () => void
  const requests: TrustedConfirmationRequest[] = []
  let allowInitial = false
  let allowForce = false
  const trusted = {
    confirm: async (request: TrustedConfirmationRequest): Promise<boolean> => {
      requests.push(request)
      return request.title === '强制移除 Worktree' ? allowForce : allowInitial
    },
  }
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) }
  const disposeConfirmation = registerProfileConfirmation(controller, fakeWindow.window as never, 'file:///app/index.html', trusted)
  await Promise.resolve()
  const dispose = registerWorktreeIpc(controller, fakeWindow.window, 'file:///app/index.html')
  const handler = electron.handlers.get(worktreeMethods.sessionWorktree.channel)!
  const conversation = f.resources.conversations.find(f.taskId)!
  await f.resources.conversations.update(conversation.id, (current) => ({ ...current, turns: current.turns.map((turn) => ({ ...turn, status: 'completed' as const })) }))
  const before = structuredClone(f.resources.conversations.find(f.taskId)!)
  const input = { ...f.resources.scope, projectId: f.projectId, conversationId: conversation.id, action: 'remove' }
  try {
    const cancelled = (await handler(fakeWindow.event, input)) as { worktree: unknown; status: string }
    assert.ok(cancelled.worktree, 'cancelled initial confirmation returns the retained worktree view')
    assert.equal(cancelled.status, 'ready')
    assert.equal(requests.length, 1)
    assert.equal(requests[0]!.kind, 'worktree-removal')
    assert.equal(requests[0]!.title, '移除 Worktree')
    assert.equal(requests[0]!.message, `移除 Worktree 并删除分支「${f.binding.branch}」？`)
    assert.equal(requests[0]!.detail, [`工作区：${f.binding.path.split(/[\\/]/u).at(-1)}`, `分支：${f.binding.branch}`, '仅在工作区干净且分支已合并时移除；否则会保留现场。'].join('\n'))
    assert.equal(requests[0]!.confirmLabel, '移除 Worktree')
    assert.equal(requests[0]!.cancelLabel, '取消')
    assert.equal(existsSync(f.binding.path), true)
    assert.deepEqual(f.resources.conversations.find(f.taskId), before)

    allowInitial = true
    const forceRequestsBefore = requests.length
    const forceCancelled = (await handler(fakeWindow.event, input)) as { worktree: unknown; status: string }
    assert.ok(forceCancelled.worktree, 'cancelled force confirmation returns the retained worktree view')
    assert.equal(forceCancelled.status, 'ready')
    assert.deepEqual(
      requests.slice(forceRequestsBefore).map((request) => request.title),
      ['移除 Worktree', '强制移除 Worktree'],
    )
    const forceRequest = requests.at(-1)!
    assert.equal(forceRequest.kind, 'worktree-removal')
    assert.equal(forceRequest.message, `强制移除 Worktree 并删除分支「${f.binding.branch}」？`)
    assert.match(forceRequest.detail, /工作区：/)
    assert.match(forceRequest.detail, /分支：/)
    assert.match(forceRequest.detail, /原因：.*未提交/)
    assert.match(forceRequest.detail, /不可恢复/)
    assert.match(forceRequest.detail, /强制删除工作区与未合并分支/)
    assert.match(forceRequest.detail, /未提交文件会丢失/)
    assert.equal(forceRequest.confirmLabel, '强制移除')
    assert.equal(forceRequest.cancelLabel, '取消')
    assert.equal(existsSync(join(f.binding.path, 'untracked.txt')), true)
    assert.equal(branchExists(f.repoDir, f.binding.branch), true)
    assert.deepEqual(f.resources.conversations.find(f.taskId)!.worktree, f.binding)
    assert.equal(f.resources.conversations.find(f.taskId)!.cwd, f.binding.path)

    allowForce = true
    const removeRequestsBefore = requests.length
    const removed = (await handler(fakeWindow.event, input)) as { worktree: unknown; status: string }
    assert.equal(removed.worktree, null)
    assert.equal(removed.status, 'none')
    assert.deepEqual(
      requests.slice(removeRequestsBefore).map((request) => request.title),
      ['移除 Worktree', '强制移除 Worktree'],
    )
    assert.equal(existsSync(f.binding.path), false)
    assert.equal(branchExists(f.repoDir, f.binding.branch), false)
  } finally {
    dispose()
    await disposeConfirmation()
  }
})

test('worktree removal IPC fails closed without an attached native confirmation surface', async (context) => {
  const f = await fixture(context)
  await f.setPhase('completed')
  const electron = createFakeIpcMain()
  const fakeWindow = createFakeWindow()
  const module = await loadMainIpcBundle('capabilities/worktrees/worktree-ipc.ts', { ipcMain: electron.ipcMain })
  const registerWorktreeIpc = module.registerWorktreeIpc as (controller: unknown, window: unknown, url: string) => () => void
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) }
  const dispose = registerWorktreeIpc(controller, fakeWindow.window, 'file:///app/index.html')
  const handler = electron.handlers.get(worktreeMethods.sessionWorktree.channel)!
  const conversation = f.resources.conversations.find(f.taskId)!
  const input = { ...f.resources.scope, projectId: f.projectId, conversationId: conversation.id, action: 'remove' }
  try {
    await assert.rejects(handler(fakeWindow.event, input), /原生确认不可用/)
    assert.equal(f.resources.confirmation?.available(), false)
    assert.deepEqual(f.resources.conversations.find(f.taskId)!.worktree, f.binding)
    assert.equal(existsSync(f.binding.path), true)
    assert.equal(branchExists(f.repoDir, f.binding.branch), true)
    f.resources.confirmation = undefined
    await assert.rejects(handler(fakeWindow.event, input), /原生确认不可用/)
    assert.deepEqual(f.resources.conversations.find(f.taskId)!.worktree, f.binding)
    assert.equal(existsSync(f.binding.path), true)
  } finally {
    dispose()
  }
})

test('worktree removal IPC rejects stale scope, non-terminal phases and binding drift during either confirmation', async (context) => {
  const f = await fixture(context)
  await f.setPhase('completed')
  const electron = createFakeIpcMain()
  const fakeWindow = createFakeWindow()
  const module = await loadMainIpcBundle('capabilities/worktrees/worktree-ipc.ts', { ipcMain: electron.ipcMain })
  const registerWorktreeIpc = module.registerWorktreeIpc as (controller: unknown, window: unknown, url: string) => () => void
  const requests: TrustedConfirmationRequest[] = []
  let driftOnInitial = false
  let driftOnForce = false
  const trusted = {
    confirm: async (request: TrustedConfirmationRequest): Promise<boolean> => {
      requests.push(request)
      if ((driftOnInitial && request.title === '移除 Worktree') || (driftOnForce && request.title === '强制移除 Worktree')) {
        driftOnInitial = false
        driftOnForce = false
        await f.resources.updateTask(f.taskId, (saved) => ({ ...saved, phase: 'cancelled' }))
      }
      return true
    },
  }
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) }
  const disposeConfirmation = registerProfileConfirmation(controller, fakeWindow.window as never, 'file:///app/index.html', trusted)
  await Promise.resolve()
  const dispose = registerWorktreeIpc(controller, fakeWindow.window, 'file:///app/index.html')
  const handler = electron.handlers.get(worktreeMethods.sessionWorktree.channel)!
  const conversation = f.resources.conversations.find(f.taskId)!
  await f.resources.conversations.update(conversation.id, (current) => ({ ...current, turns: current.turns.map((turn) => ({ ...turn, status: 'completed' as const })) }))
  const input = { ...f.resources.scope, projectId: f.projectId, conversationId: conversation.id, action: 'remove' }
  try {
    await assert.rejects(handler(fakeWindow.event, { ...input, generation: 'stale-generation' }))
    await assert.rejects(handler(fakeWindow.event, { ...input, scopeId: 'stale-scope' }))
    await assert.rejects(handler(fakeWindow.event, { ...input, projectId: 'unknown-project' }))
    assert.equal(requests.length, 0)
    assert.equal(existsSync(f.binding.path), true)

    await f.setPhase('running')
    await assert.rejects(handler(fakeWindow.event, input), /任务尚未结束/)
    assert.equal(requests.length, 0)
    await f.setPhase('completed')

    driftOnInitial = true
    await assert.rejects(handler(fakeWindow.event, input), /任务状态或 Worktree 绑定已改变/)
    assert.equal(requests.length, 1)
    assert.deepEqual(f.resources.conversations.find(f.taskId)!.worktree, f.binding)
    assert.equal(f.resources.conversations.find(f.taskId)!.cwd, f.binding.path)
    assert.equal(existsSync(f.binding.path), true)
    assert.equal(branchExists(f.repoDir, f.binding.branch), true)

    await f.setPhase('completed')
    await writeFile(join(f.binding.path, 'untracked.txt'), 'drift during force\n')
    driftOnForce = true
    const beforeForce = requests.length
    await assert.rejects(handler(fakeWindow.event, input), /任务状态或 Worktree 绑定已改变/)
    assert.equal(requests.length, beforeForce + 2)
    assert.equal(existsSync(join(f.binding.path, 'untracked.txt')), true)
    assert.deepEqual(f.resources.conversations.find(f.taskId)!.worktree, f.binding)
    assert.equal(branchExists(f.repoDir, f.binding.branch), true)
  } finally {
    dispose()
    await disposeConfirmation()
  }
})

test('recovery preserves a concurrently created external worktree when restore add fails', async (context) => {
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
          throw new Error('simulated cleanup update failure')
        }
      }
    }
    return originalUpdate(id, apply, beforeCommit)
  }
  runGit(f.repoDir, ['branch', 'external-worktree', f.baseCommit])
  const conversation = f.resources.conversations.find(f.taskId)!
  const originalStartNode = f.host.startNode.bind(f.host)
  let injected = false
  f.host.startNode = async (program, options, signal, rpc, guard) => {
    if (!injected && program.includes('"worktree","add"')) {
      injected = true
      await originalUpdate(conversation.id, (current) => {
        const next = { ...current, cwd: f.binding.originalDirectory }
        delete next.worktree
        delete next.pendingWorktree
        return next
      })
      runGit(f.repoDir, ['worktree', 'add', f.binding.path, 'external-worktree'])
    }
    return originalStartNode(program, options, signal, rpc, guard)
  }
  let result: { removed: boolean; reason?: string }
  try {
    result = await f.worktrees.remove(f.taskId)
  } finally {
    f.resources.conversations.update = originalUpdate
    f.host.startNode = originalStartNode
  }
  assert.equal(injected, true)
  assert.equal(result.removed, false)
  assert.match(result.reason ?? '', /绑定已改变|未重建现场/)
  assert.equal(existsSync(join(f.binding.path, 'README.md')), true, 'external worktree content must be preserved')
  assert.equal(branchExists(f.repoDir, 'external-worktree'), true, 'external branch must be preserved')
  assert.equal(runGit(f.repoDir, ['worktree', 'list', '--porcelain']).includes(f.binding.path.replaceAll('\\', '/')), true)
})

test('recovery cleanup preserves a concurrently replaced worktree with changed identity', async (context) => {
  const f = await fixture(context)
  await f.setPhase('completed')
  const conversation = f.resources.conversations.find(f.taskId)!
  const originalUpdate = f.resources.conversations.update
  let failClear = true
  f.resources.conversations.update = async (id, apply, beforeCommit) => {
    if (failClear) {
      const current = f.resources.conversations.findById(id)
      if (current) {
        const next = apply(structuredClone(current))
        if (current.worktree && !next.worktree) {
          failClear = false
          throw new Error('simulated cleanup update failure')
        }
      }
    }
    return originalUpdate(id, apply, beforeCommit)
  }
  const originalStartNode = f.host.startNode.bind(f.host)
  let statusCalls = 0
  let replaced = false
  f.host.startNode = async (program, options, signal, rpc, guard) => {
    if (!replaced && program.includes('"status","--porcelain"')) {
      statusCalls += 1
      if (statusCalls === 2) {
        replaced = true
        await originalUpdate(conversation.id, (current) => {
          const next = { ...current, cwd: f.binding.originalDirectory }
          delete next.worktree
          delete next.pendingWorktree
          return next
        })
        runGit(f.repoDir, ['worktree', 'remove', '--force', '--', f.binding.path])
        runGit(f.repoDir, ['branch', 'external-replacement', f.baseCommit])
        runGit(f.repoDir, ['worktree', 'add', f.binding.path, 'external-replacement'])
        await writeFile(join(f.binding.path, 'external.txt'), 'external\n')
      }
    }
    return originalStartNode(program, options, signal, rpc, guard)
  }
  let result: { removed: boolean; reason?: string }
  try {
    result = await f.worktrees.remove(f.taskId)
  } finally {
    f.resources.conversations.update = originalUpdate
    f.host.startNode = originalStartNode
  }
  assert.equal(replaced, true)
  assert.equal(result.removed, false)
  assert.match(result.reason ?? '', /并发/)
  assert.match(result.reason ?? '', /保留|未清理/)
  assert.doesNotMatch(result.reason ?? '', /现场已恢复/)
  assert.equal(await readFile(join(f.binding.path, 'external.txt'), 'utf8'), 'external\n')
  assert.equal(branchExists(f.repoDir, 'external-replacement'), true)
  assert.equal(branchExists(f.repoDir, f.binding.branch), true)
  const current = f.resources.conversations.find(f.taskId)!
  assert.equal(current.worktree, undefined)
})

test('recovery cleanup rechecks shared bindings before force removing the worktree', async (context) => {
  const f = await fixture(context)
  await f.setPhase('completed')
  const conversation = f.resources.conversations.find(f.taskId)!
  const shared = f.resources.conversations.find((await f.controller.create(f.projectId, { mode: 'fake', prompt: 'Concurrent shared recovery' })).taskId)!
  const originalUpdate = f.resources.conversations.update
  let failClear = true
  f.resources.conversations.update = async (id, apply, beforeCommit) => {
    if (failClear) {
      const current = f.resources.conversations.findById(id)
      if (current) {
        const next = apply(structuredClone(current))
        if (current.worktree && !next.worktree) {
          failClear = false
          throw new Error('simulated cleanup update failure')
        }
      }
    }
    return originalUpdate(id, apply, beforeCommit)
  }
  const originalStartNode = f.host.startNode.bind(f.host)
  let statusCalls = 0
  let cleared = false
  let sharedDuringCleanup = false
  f.host.startNode = async (program, options, signal, rpc, guard) => {
    if (!cleared && program.includes('"status","--porcelain"')) {
      statusCalls += 1
      if (statusCalls === 2) {
        cleared = true
        await originalUpdate(conversation.id, (current) => {
          const next = { ...current, cwd: f.binding.originalDirectory }
          delete next.worktree
          delete next.pendingWorktree
          return next
        })
      }
    } else if (cleared && !sharedDuringCleanup && program.includes('"rev-parse","--verify","--quiet","refs/heads/')) {
      sharedDuringCleanup = true
      await originalUpdate(shared.id, (current) => ({ ...current, worktree: f.binding, cwd: f.binding.path }))
    }
    return originalStartNode(program, options, signal, rpc, guard)
  }
  let result: { removed: boolean; reason?: string }
  try {
    result = await f.worktrees.remove(f.taskId)
  } finally {
    f.resources.conversations.update = originalUpdate
    f.host.startNode = originalStartNode
  }
  assert.equal(sharedDuringCleanup, true)
  assert.equal(result.removed, false)
  assert.match(result.reason ?? '', /其他会话使用|共享/)
  assert.equal(existsSync(f.binding.path), true)
  assert.equal(branchExists(f.repoDir, f.binding.branch), true)
  assert.deepEqual(f.resources.conversations.find(shared.id)!.worktree, f.binding)
})

test('recovery cleanup rechecks shared bindings before deleting a recreated branch', async (context) => {
  const f = await fixture(context)
  await f.setPhase('completed')
  const conversation = f.resources.conversations.find(f.taskId)!
  const shared = f.resources.conversations.find((await f.controller.create(f.projectId, { mode: 'fake', prompt: 'Concurrent shared branch recovery' })).taskId)!
  const originalUpdate = f.resources.conversations.update
  let failClear = true
  f.resources.conversations.update = async (id, apply, beforeCommit) => {
    if (failClear) {
      const current = f.resources.conversations.findById(id)
      if (current) {
        const next = apply(structuredClone(current))
        if (current.worktree && !next.worktree) {
          failClear = false
          throw new Error('simulated cleanup update failure')
        }
      }
    }
    return originalUpdate(id, apply, beforeCommit)
  }
  const originalStartNode = f.host.startNode.bind(f.host)
  let statusCalls = 0
  let cleared = false
  let sharedBeforeBranchDelete = false
  f.host.startNode = async (program, options, signal, rpc, guard) => {
    if (!cleared && program.includes('"status","--porcelain"')) {
      statusCalls += 1
      if (statusCalls === 2) {
        cleared = true
        await originalUpdate(conversation.id, (current) => {
          const next = { ...current, cwd: f.binding.originalDirectory }
          delete next.worktree
          delete next.pendingWorktree
          return next
        })
      }
    } else if (cleared && !sharedBeforeBranchDelete && program.includes('"worktree","list","--porcelain","-z"')) {
      sharedBeforeBranchDelete = true
      await originalUpdate(shared.id, (current) => ({ ...current, worktree: f.binding, cwd: f.binding.path }))
    }
    return originalStartNode(program, options, signal, rpc, guard)
  }
  let result: { removed: boolean; reason?: string }
  try {
    result = await f.worktrees.remove(f.taskId)
  } finally {
    f.resources.conversations.update = originalUpdate
    f.host.startNode = originalStartNode
  }
  assert.equal(sharedBeforeBranchDelete, true)
  assert.equal(result.removed, false)
  assert.match(result.reason ?? '', /其他会话使用|共享/)
  assert.equal(existsSync(f.binding.path), false)
  assert.equal(branchExists(f.repoDir, f.binding.branch), true)
  assert.deepEqual(f.resources.conversations.find(shared.id)!.worktree, f.binding)
})

test('remove blocks historical task ids and active, waiting or pending-input conversation heads without deleting', async (context) => {
  const f = await fixture(context)
  await f.setPhase('completed')
  const secondTaskId = 'worktree-head-second'
  const assertUntouched = (): void => {
    assert.equal(existsSync(f.binding.path), true)
    assert.equal(branchExists(f.repoDir, f.binding.branch), true)
    assert.deepEqual(f.resources.conversations.find(f.taskId)!.worktree, f.binding)
  }
  await addConversationHead(f, { taskId: secondTaskId, phase: 'running', turnStatus: 'processing' })
  const historical = await f.worktrees.remove(f.taskId)
  assert.equal(historical.removed, false)
  assert.match(historical.reason ?? '', /不是会话最新任务/)
  const running = await f.worktrees.remove(secondTaskId)
  assert.equal(running.removed, false)
  assert.match(running.reason ?? '', /任务尚未结束/)
  assertUntouched()

  await f.resources.updateTask(secondTaskId, (saved) => ({ ...saved, phase: 'waiting' }))
  const waiting = await f.worktrees.remove(secondTaskId)
  assert.equal(waiting.removed, false)
  assert.match(waiting.reason ?? '', /任务尚未结束/)
  assertUntouched()

  await f.resources.updateTask(secondTaskId, (saved) => ({ ...saved, phase: 'completed' }))
  const processingTurn = await f.worktrees.remove(secondTaskId)
  assert.equal(processingTurn.removed, false)
  assert.match(processingTurn.reason ?? '', /待执行输入/)
  assertUntouched()

  const conversation = f.resources.conversations.find(f.taskId)!
  await f.resources.conversations.update(conversation.id, (saved) => ({
    ...saved,
    turns: saved.turns.map((turn) => (turn.taskId === secondTaskId ? { ...turn, status: 'completed' as const } : turn)),
  }))
  await appendWaitingTurn(f, secondTaskId)
  const pendingInput = await f.worktrees.remove(secondTaskId)
  assert.equal(pendingInput.removed, false)
  assert.match(pendingInput.reason ?? '', /待执行输入/)
  assertUntouched()

  const updated = f.resources.conversations.find(f.taskId)!
  await f.resources.conversations.update(updated.id, (saved) => ({
    ...saved,
    turns: saved.turns.filter((turn) => turn.id !== `turn-${secondTaskId}-waiting`),
  }))
  const historicalTerminal = await f.worktrees.remove(f.taskId)
  assert.equal(historicalTerminal.removed, false)
  assert.match(historicalTerminal.reason ?? '', /不是会话最新任务/)
  assert.deepEqual(await f.worktrees.remove(secondTaskId), { removed: true })
  assert.equal(existsSync(f.binding.path), false)
  assert.equal(branchExists(f.repoDir, f.binding.branch), false)
  const cleared = f.resources.conversations.find(f.taskId)!
  assert.equal(cleared.worktree, undefined)
  assert.equal(cleared.cwd, f.binding.originalDirectory)
})

test('same-conversation T1 and T2 removals serialize on conversation identity without rebuilding orphans', async (context) => {
  const f = await fixture(context)
  await f.setPhase('completed')
  const secondTaskId = 'worktree-concurrent-second'
  await addConversationHead(f, { taskId: secondTaskId, phase: 'completed', turnStatus: 'completed' })
  const startNode = f.host.startNode.bind(f.host)
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let markPaused!: () => void
  const paused = new Promise<void>((resolve) => {
    markPaused = resolve
  })
  let gated = false
  let worktreeRemovals = 0
  let branchDeletes = 0
  f.host.startNode = async (program, options, signal, rpc, guard) => {
    if (program.includes('"worktree","remove"')) worktreeRemovals += 1
    if (program.includes('"branch","-d"')) branchDeletes += 1
    if (!gated && program.includes('"worktree","remove"')) {
      gated = true
      markPaused()
      await gate
    }
    return startNode(program, options, signal, rpc, guard)
  }
  const first = f.worktrees.remove(secondTaskId)
  await paused
  let secondSettled = false
  const second = f.worktrees.remove(f.taskId).finally(() => {
    secondSettled = true
  })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(secondSettled, false, 'historical task removal must wait on the conversation lock')
  release()
  const [firstResult, secondResult] = await Promise.all([first, second])
  assert.equal(firstResult.removed, true)
  assert.equal(secondResult.removed, false)
  assert.match(secondResult.reason ?? '', /没有 Worktree/)
  assert.equal(worktreeRemovals, 1)
  assert.equal(branchDeletes, 1)
  assert.equal(existsSync(f.binding.path), false)
  assert.equal(branchExists(f.repoDir, f.binding.branch), false)
  assert.equal(f.resources.conversations.find(f.taskId)!.worktree, undefined)
})

test('aborting a queued removal rejects early without disturbing the holder or later waiters', async (context) => {
  const f = await fixture(context)
  await f.setPhase('completed')
  const startNode = f.host.startNode.bind(f.host)
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let markPaused!: () => void
  const paused = new Promise<void>((resolve) => {
    markPaused = resolve
  })
  let gated = false
  f.host.startNode = async (program, options, signal, rpc, guard) => {
    if (!gated && program.includes('"worktree","remove"')) {
      gated = true
      markPaused()
      await gate
    }
    return startNode(program, options, signal, rpc, guard)
  }
  const first = f.worktrees.remove(f.taskId)
  await paused
  const abort = new AbortController()
  const abortReason = new Error('queued removal aborted')
  const second = f.worktrees.remove(f.taskId, abort.signal)
  let firstSettled = false
  const trackedFirst = first.finally(() => {
    firstSettled = true
  })
  abort.abort(abortReason)
  await assert.rejects(second, (error: unknown) => error === abortReason)
  const third = f.worktrees.remove(f.taskId)
  assert.equal(firstSettled, false, 'aborting a waiter must not disturb the active holder')
  release()
  assert.deepEqual(await trackedFirst, { removed: true })
  const thirdResult = await third
  assert.equal(thirdResult.removed, false)
  assert.match(thirdResult.reason ?? '', /没有 Worktree/)
  assert.equal(existsSync(f.binding.path), false)
  assert.equal(branchExists(f.repoDir, f.binding.branch), false)
})

test('recovery cleanup stops before destructive Git when project file access is revoked', async (context) => {
  const f = await fixture(context)
  await runRecoveryCleanupRevocation(f, async () => {
    const permissions = f.resources.snapshot().projects.find((row) => row.id === f.projectId)!.permissions
    await f.resources.permissions({
      ...f.resources.scope,
      projectId: f.projectId,
      expectedRevision: f.resources.revision(),
      permissions: { ...permissions, fileAccess: false },
    })
  })
})

test('recovery cleanup stops before destructive Git when the project folder grant is revoked', async (context) => {
  const f = await fixture(context)
  await runRecoveryCleanupRevocation(f, async () => {
    const grant = f.resources
      .snapshot()
      .projects.find((row) => row.id === f.projectId)!
      .grants.find((row) => row.active)
    assert.ok(grant)
    await f.resources.revokeDirectory({
      ...f.resources.scope,
      projectId: f.projectId,
      grantId: grant.id,
      expectedRevision: f.resources.revision(),
    })
  })
})

test('worktree removal IPC blocks pending inputs and active newer heads before confirmation', async (context) => {
  const f = await fixture(context)
  await f.setPhase('completed')
  const electron = createFakeIpcMain()
  const fakeWindow = createFakeWindow()
  const module = await loadMainIpcBundle('capabilities/worktrees/worktree-ipc.ts', { ipcMain: electron.ipcMain })
  const registerWorktreeIpc = module.registerWorktreeIpc as (controller: unknown, window: unknown, url: string) => () => void
  const requests: TrustedConfirmationRequest[] = []
  const trusted = {
    confirm: async (request: TrustedConfirmationRequest): Promise<boolean> => {
      requests.push(request)
      return true
    },
  }
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) }
  const disposeConfirmation = registerProfileConfirmation(controller, fakeWindow.window as never, 'file:///app/index.html', trusted)
  await Promise.resolve()
  const dispose = registerWorktreeIpc(controller, fakeWindow.window, 'file:///app/index.html')
  const handler = electron.handlers.get(worktreeMethods.sessionWorktree.channel)!
  const conversation = f.resources.conversations.find(f.taskId)!
  const input = { ...f.resources.scope, projectId: f.projectId, conversationId: conversation.id, action: 'remove' }
  try {
    await appendWaitingTurn(f, f.taskId)
    await assert.rejects(handler(fakeWindow.event, input), /待执行输入/)
    assert.equal(requests.length, 0)
    assert.equal(existsSync(f.binding.path), true)

    const withWaiting = f.resources.conversations.find(f.taskId)!
    await f.resources.conversations.update(withWaiting.id, (saved) => ({
      ...saved,
      turns: saved.turns.filter((turn) => turn.id !== `turn-${f.taskId}-waiting`),
    }))
    const secondTaskId = 'ipc-second-head'
    await addConversationHead(f, { taskId: secondTaskId, phase: 'running', turnStatus: 'processing' })
    await assert.rejects(handler(fakeWindow.event, input), /任务尚未结束/)
    assert.equal(requests.length, 0)
    assert.equal(existsSync(f.binding.path), true)
    assert.equal(branchExists(f.repoDir, f.binding.branch), true)

    await f.resources.updateTask(secondTaskId, (saved) => ({ ...saved, phase: 'completed' }))
    const current = f.resources.conversations.find(f.taskId)!
    await f.resources.conversations.update(current.id, (saved) => ({
      ...saved,
      turns: saved.turns.map((turn) => (turn.taskId === secondTaskId ? { ...turn, status: 'completed' as const } : turn)),
    }))
    const removed = (await handler(fakeWindow.event, input)) as { worktree: unknown; status: string }
    assert.equal(requests.length, 1)
    assert.equal(removed.worktree, null)
    assert.equal(removed.status, 'none')
    assert.equal(existsSync(f.binding.path), false)
    assert.equal(branchExists(f.repoDir, f.binding.branch), false)
  } finally {
    dispose()
    await disposeConfirmation()
  }
})

test('worktreeBindings reads legacy metadata-free bindings and skips corrupted metadata records', async (context) => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-worktree-bindings-'))
  context.after(async (): Promise<void> => {
    await rm(directory, { recursive: true, force: true })
  })
  const sessionDir = join(directory, 'sessions-v2', 'project', 'legacy-session')
  await mkdir(sessionDir, { recursive: true })
  const binding = { path: '/repo/.agents/worktrees/legacy', repositoryRoot: '/repo', branch: 'legacy' }
  const state = (id: string, worktree: unknown) => ({
    revision: 1,
    id,
    projectId: 'project',
    rootTaskId: id,
    latestTaskId: id,
    firstTurnId: 'turn',
    ownerDeviceId: 'device',
    held: false,
    turns: [],
    receipts: [],
    worktree,
  })
  const header = { type: 'session', version: 2, id: 'legacy-session', projectId: 'project', createdAt: 1 }
  const events = [
    {
      type: 'session/commit',
      seq: 0,
      time: 1,
      key: 'conversation:legacy',
      revision: 1,
      operations: [{ type: 'record/created', data: state('legacy', binding) }],
      metadata: { id: 'legacy', projectId: 'project', rootTaskId: 'legacy', latestTaskId: 'legacy', taskIds: [], pending: false, lastFailed: false, revision: 1 },
    },
    {
      type: 'session/commit',
      seq: 1,
      time: 1,
      key: 'conversation:null-meta',
      revision: 1,
      operations: [{ type: 'record/created', data: state('null-meta', { ...binding, path: '/repo/.agents/worktrees/null', branch: 'null' }) }],
      metadata: null,
    },
    {
      type: 'session/commit',
      seq: 2,
      time: 1,
      key: 'conversation:string-meta',
      revision: 1,
      operations: [{ type: 'record/created', data: state('string-meta', { ...binding, path: '/repo/.agents/worktrees/string', branch: 'string' }) }],
      metadata: 'corrupt',
    },
    {
      type: 'session/commit',
      seq: 3,
      time: 1,
      key: 'conversation:number-meta',
      revision: 1,
      operations: [{ type: 'record/created', data: state('number-meta', { ...binding, path: '/repo/.agents/worktrees/number', branch: 'number' }) }],
      metadata: 7,
    },
    {
      type: 'session/commit',
      seq: 4,
      time: 1,
      key: 'conversation:array-meta',
      revision: 1,
      operations: [{ type: 'record/created', data: state('array-meta', { ...binding, path: '/repo/.agents/worktrees/array', branch: 'array' }) }],
      metadata: [],
    },
    {
      type: 'session/commit',
      seq: 5,
      time: 1,
      key: 'conversation:metadata-binding',
      revision: 1,
      operations: [{ type: 'record/created', data: state('metadata-binding', { ...binding, path: '/repo/.agents/worktrees/meta', branch: 'meta' }) }],
      metadata: {
        id: 'metadata-binding',
        projectId: 'project',
        rootTaskId: 'metadata-binding',
        latestTaskId: 'metadata-binding',
        taskIds: [],
        pending: false,
        lastFailed: false,
        revision: 1,
        worktree: { path: '/repo/.agents/worktrees/meta', repositoryRoot: '/repo', branch: 'meta' },
      },
    },
  ]
  await writeFile(join(sessionDir, 'session.v2.jsonl'), `${[header, ...events].map((row) => JSON.stringify(row)).join('\n')}\n`)
  const journal = openSessionJournal(directory, (): void => {}, { compression: 'none' })
  const store = await openConversationStore(journal, (): void => {})
  try {
    assert.deepEqual(store.worktreeBindings(), [
      { id: 'legacy', worktree: binding },
      { id: 'metadata-binding', worktree: { path: '/repo/.agents/worktrees/meta', repositoryRoot: '/repo', branch: 'meta' } },
    ])
    const identities = store.identities()
    const metadataIdentity = identities.find((row) => row.id === 'metadata-binding')
    assert.deepEqual(metadataIdentity, {
      id: 'metadata-binding',
      projectId: 'project',
      rootTaskId: 'metadata-binding',
      latestTaskId: 'metadata-binding',
      taskIds: [],
      pending: false,
      lastFailed: false,
      revision: 1,
    })
    assert.equal(
      identities.some((row) => 'worktree' in row),
      false,
    )
    for (const id of ['null-meta', 'string-meta', 'number-meta', 'array-meta'])
      assert.equal(
        identities.some((row) => row.id === id),
        false,
      )
  } finally {
    await store.close()
  }
})

test('worktree Git start abort keeps cancellation semantics and host failures stay classified', async (context) => {
  const f = await fixture(context)
  await f.setPhase('completed')
  const originalStartNode = f.host.startNode.bind(f.host)
  try {
    f.host.startNode = async () => {
      throw new Error('simulated host spawn failure')
    }
    const failedCtx = createWorktreeContext(f.resources, f.host, 'git', f.taskId, f.repoDir, new AbortController().signal)
    await assert.rejects(failedCtx.git(f.repoDir, ['status']), /Worktree 执行宿主不可用/)

    const controller = new AbortController()
    const reason = new Error('cancelled during runtime resolve')
    const abortedCtx = createWorktreeContext(f.resources, f.host, 'git', f.taskId, f.repoDir, controller.signal)
    f.host.startNode = async () => {
      controller.abort(reason)
      throw new DOMException('The operation was aborted', 'AbortError')
    }
    await assert.rejects(abortedCtx.git(f.repoDir, ['status']), (error: unknown) => error === reason)

    const removeController = new AbortController()
    const removeReason = new Error('cancelled before remove host start')
    f.host.startNode = async () => {
      removeController.abort(removeReason)
      throw new Error('aborted while resolving runtime')
    }
    await assert.rejects(f.worktrees.remove(f.taskId, removeController.signal), (error: unknown) => error === removeReason)
  } finally {
    f.host.startNode = originalStartNode
  }
})

test('worktreeProcessFailure classifies stderr, cancellation, policy and host failures', () => {
  const base = { stderr: '', error: null, cancellationReason: null, status: 'completed' as const }
  assert.equal(worktreeProcessFailure({ ...base, stderr: '  fatal: simulated failure\n' }), 'fatal: simulated failure')
  const longStderr = `${'x'.repeat(2000)}tail`
  assert.equal(worktreeProcessFailure({ ...base, stderr: longStderr }), longStderr.slice(-1500))
  assert.equal(worktreeProcessFailure({ ...base, status: 'cancelled', cancellationReason: 'user aborted' }), '操作已取消。')
  assert.equal(worktreeProcessFailure({ ...base, status: 'cancelled', cancellationReason: 'user aborted', stderr: 'fatal: real stderr' }), 'fatal: real stderr')
  assert.equal(worktreeProcessFailure({ ...base, status: 'policy-denied' }), 'Git 执行被许可策略拒绝。')
  assert.equal(worktreeProcessFailure({ ...base, status: 'failed', error: { code: 'SANDBOX_POLICY_DENIED', message: 'denied' } }), 'Git 执行被许可策略拒绝。')
  assert.equal(worktreeProcessFailure({ ...base, status: 'sandbox-unavailable' }), '执行宿主不可用。')
  assert.equal(worktreeProcessFailure({ ...base, status: 'runner-failed' }), '执行宿主不可用。')
  assert.equal(worktreeProcessFailure({ ...base, status: 'failed', error: { code: 'PROCESS_HOST_FAILED', message: 'host' } }), '执行宿主不可用。')
  assert.equal(worktreeProcessFailure({ ...base, status: 'failed' }), 'Git 执行失败。')
  assert.equal(worktreeProcessFailure({ ...base, status: 'completed', error: { code: 'PROCESS_EXIT_FAILED', message: 'exit' } }), 'Git 执行失败。')
  assert.equal(worktreeProcessFailure({ ...base, status: 'completed' }), '进程执行失败。')
})

test('remove rejects an unexpected worktree binding snapshot under the removal lock', async (context) => {
  const f = await fixture(context)
  await f.setPhase('completed')
  const stale = { ...f.binding, branch: `${f.binding.branch}-other` }
  const rejected = await f.worktrees.remove(f.taskId, new AbortController().signal, { expected: stale })
  assert.equal(rejected.removed, false)
  assert.match(rejected.reason ?? '', /绑定已改变/)
  assert.equal(existsSync(f.binding.path), true)
  assert.equal(branchExists(f.repoDir, f.binding.branch), true)
  assert.deepEqual(f.resources.conversations.find(f.taskId)!.worktree, f.binding)
  assert.deepEqual(await f.worktrees.remove(f.taskId, new AbortController().signal, { expected: f.binding }), { removed: true })
})

test('project worktree options reject a single overlong Git item with a controlled error', { skip: process.platform === 'win32' }, async (context) => {
  const f = await fixture(context)
  const realGit = spawnSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()
  assert.ok(realGit)
  const wrapper = join(f.directory, 'overlong-item-git')
  await writeFile(
    wrapper,
    `#!/bin/sh
case "$*" in
  *for-each-ref*) printf '%s\\n' "${'x'.repeat(200000)}"; exit 0;;
esac
exec '${realGit.replaceAll("'", "'\\''")}' "$@"
`,
  )
  await chmod(wrapper, 0o755)
  const worktrees = createWorktrees(f.resources, f.host, wrapper)
  const options = await worktrees.projectOptions!(f.projectId)
  assert.equal(options.status, 'failed')
  assert.equal(options.reason, 'Git 列表包含超过安全长度上限的条目，无法读取。')
  assert.deepEqual(options.branches, [])
})

test('project worktree options report truncated host Git output as failed', async (context) => {
  const f = await fixture(context)
  const originalStartNode = f.host.startNode.bind(f.host)
  f.host.startNode = async (program, options, signal, rpc, guard) => {
    const worker = await originalStartNode(program, options, signal, rpc, guard)
    if (!program.includes('"for-each-ref"')) return worker
    return {
      ...worker,
      result: worker.result.then((value) => ({ ...value, truncated: true })),
    }
  }
  try {
    const options = await f.worktrees.projectOptions!(f.projectId)
    assert.equal(options.status, 'failed')
    assert.match(options.reason, /探测失败.*输出超限/)
    assert.deepEqual(options.branches, [])
  } finally {
    f.host.startNode = originalStartNode
  }
})
