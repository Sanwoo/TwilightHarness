import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { ProcessResult } from '@workspace/shared/capabilities'
import { createWorktrees, type Worktrees } from '../src/capabilities/worktrees/worktree-service.ts'
import type { TaskSessionPolicy } from '../src/execution/control/task-controller-create-options.ts'
import type { ConfirmedModelSelection } from '../src/execution/control/task-controller-types.ts'
import { modelRouteState } from '../src/kernel/policy/index.ts'
import type { ProcessHost } from '../src/platform/process/process-host.ts'
import { openInboxProfile, type InboxProfile } from './fixtures/inbox.ts'
import { createTestProject } from './fixtures/projects.ts'

const runGit = (cwd: string, args: string[]): string => {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' })
  assert.equal(result.status, 0, `git ${args.join(' ')} failed: ${result.stderr}`)
  return result.stdout.trim()
}

interface NodeCall {
  program: string
  cwd: string
  policyMode: string
}

interface TestNodeHost extends ProcessHost {
  calls: NodeCall[]
}

const createNodeHost = (): TestNodeHost => {
  const calls: NodeCall[] = []
  return {
    calls,
    start: async () => {
      throw new Error('ProcessHost.start is not used by worktree policy tests')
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
            id: 'worktree-policy-node',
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
        child.once('close', (code, exitSignal): void => finish(signal.aborted ? 'cancelled' : code === 0 ? 'completed' : 'failed', code, exitSignal))
        if (signal.aborted) abort()
        else signal.addEventListener('abort', abort, { once: true })
      })
      return {
        id: 'worktree-policy-node',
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

interface WorktreePolicyFixture extends InboxProfile {
  projectId: string
  repoDir: string
  baseCommit: string
  worktrees: Worktrees
  host: TestNodeHost
  model: { provider: string; model: string }
  prepared: () => ConfirmedModelSelection
  setProfilePolicy: (permissionPreset: 'read-only' | 'workspace-write', approvalPolicy: 'ask' | 'never') => Promise<void>
}

const fixture = async (context: TestContext): Promise<WorktreePolicyFixture> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-task-worktree-policy-'))
  const opened = await openInboxProfile(directory)
  context.after(async (): Promise<void> => {
    await opened.close()
    await rm(directory, { recursive: true, force: true })
  })
  const { resources } = opened
  const repoDir = join(directory, 'repo')
  await mkdir(repoDir)
  runGit(repoDir, ['init', '-q'])
  runGit(repoDir, ['config', 'user.email', 'test@example.invalid'])
  runGit(repoDir, ['config', 'user.name', 'Worktree Policy Test'])
  await writeFile(join(repoDir, '.gitignore'), 'ignored.txt\n')
  await writeFile(join(repoDir, 'README.md'), 'base\n')
  runGit(repoDir, ['add', '.gitignore', 'README.md'])
  runGit(repoDir, ['commit', '-qm', 'base'])
  const baseCommit = runGit(repoDir, ['rev-parse', 'HEAD'])
  const { project } = await createTestProject(resources, directory, 'Worktree Policy', { folder: repoDir })
  const current = resources.snapshot().projects.find((row) => row.id === project.id)!
  await resources.permissions({
    ...resources.scope,
    projectId: project.id,
    expectedRevision: resources.revision(),
    permissions: { ...current.permissions, fileAccess: true, modelSend: true, browserAccess: false },
  })
  const model = { provider: 'local', model: 'm1' }
  const provider = {
    id: 'local',
    name: 'Local',
    baseURL: 'https://local.invalid/v1',
    api: 'openai-completions' as const,
    models: [{ id: 'm1', name: 'M1', contextWindow: 100000, maxTokens: 1024, input: ['text' as const], reasoning: false }],
  }
  await resources.models.save({ ...resources.scope, provider, key: 'local-key' })
  await resources.models.select(model)
  resources.models.prepare = async (selection) => resources.models.resolve(selection)
  const host = createNodeHost()
  const worktrees = createWorktrees(resources, host)
  resources.worktrees = worktrees
  const route = () => modelRouteState(resources.models.view().providers, resources.models.planSelection(model).route)
  return {
    ...opened,
    projectId: project.id,
    repoDir,
    baseCommit,
    worktrees,
    host,
    model,
    prepared: () => ({ selection: model, route: resources.models.resolve(model).model, binding: route(), chatDocument: null }),
    setProfilePolicy: async (permissionPreset, approvalPolicy): Promise<void> => {
      await resources.saveExecutionSettings({
        ...resources.scope,
        expectedRevision: resources.executionSettings().revision,
        settings: { ...resources.executionSettings().settings, permissionPreset, approvalPolicy },
      })
    },
  }
}

const createWorktreeTask = (f: WorktreePolicyFixture, input: { taskId: string; prompt: string; sessionPolicy?: TaskSessionPolicy }): Promise<{ taskId: string; projectId: string }> =>
  f.controller.create(f.projectId, { mode: 'real', model: f.model, prompt: input.prompt }, undefined, { repository: f.repoDir, from: f.baseCommit }, undefined, f.prepared(), {
    taskId: input.taskId,
    source: { kind: 'schedule', id: 'schedule-worktree-1' },
    literalPrompt: true,
    ...(input.sessionPolicy ? { sessionPolicy: input.sessionPolicy } : {}),
  })

test('ordinary new-session worktree uses the profile default workspace-write policy and prepares successfully', async (context): Promise<void> => {
  const f = await fixture(context)
  const taskId = 'worktree-default-policy'
  const created = await createWorktreeTask(f, { taskId, prompt: 'Default worktree prompt' })
  assert.equal(created.taskId, taskId)
  const conversation = f.resources.conversations.find(taskId)!
  assert.ok(conversation.worktree, 'worktree binding must be created through the real worktree operations')
  assert.equal(conversation.pendingWorktree, undefined)
  assert.equal(conversation.cwd, conversation.worktree.path)
  const facts = conversation.approvalPolicies ?? []
  assert.equal(facts.length, 1, 'new-session worktree policy must be stored once under the conversation session id')
  const fact = facts[0]!
  assert.equal(fact.sessionId, conversation.id)
  assert.equal(fact.preset, 'workspace-write')
  assert.equal(fact.policy, 'ask')
  assert.equal(fact.source, 'profile')
  assert.equal(f.resources.workspace.processPolicy(f.projectId, taskId, conversation.id).policy.mode, 'workspace-write')
  assert.equal((await f.worktrees.inspect(taskId)).status, 'ready')
  assert.ok(f.host.calls.some((call) => call.program.includes('"worktree","add"') && call.policyMode === 'workspace-write'))
  assert.equal(f.resources.findTask(taskId)?.phase, 'running')
})

test('profile default read-only blocks new-session worktree creation and keeps pending sessions unable to run in the original directory', async (context): Promise<void> => {
  const f = await fixture(context)
  await f.setProfilePolicy('read-only', 'ask')
  const taskId = 'worktree-profile-read-only'
  await assert.rejects(createWorktreeTask(f, { taskId, prompt: 'Read-only profile worktree' }), /当前会话为只读，不能创建或恢复 Worktree/)
  const conversation = f.resources.conversations.find(taskId)!
  const fact = conversation.approvalPolicies?.findLast((row) => row.sessionId === conversation.id)
  assert.ok(fact)
  assert.equal(conversation.approvalPolicies?.length, 1)
  assert.equal(fact.sessionId, conversation.id)
  assert.equal(fact.preset, 'read-only')
  assert.equal(fact.policy, 'ask')
  assert.equal(fact.source, 'profile')
  assert.equal(conversation.worktree, undefined)
  assert.ok(conversation.pendingWorktree)
  assert.equal(f.resources.workspace.processPolicy(f.projectId, taskId, conversation.id, f.repoDir).policy.mode, 'read-only')
  assert.throws(() => f.resources.workspace.cwd(f.projectId, taskId, conversation.id), /Worktree 尚未创建成功/)
  assert.throws(() => f.resources.workspace.processPolicy(f.projectId, taskId, conversation.id), /Worktree 尚未创建成功/)
})

test('new-session sessionPolicy read-only and never blocks worktree creation even when the profile is workspace-write', async (context): Promise<void> => {
  const f = await fixture(context)
  await f.setProfilePolicy('workspace-write', 'ask')
  const taskId = 'worktree-session-read-only'
  await assert.rejects(
    createWorktreeTask(f, {
      taskId,
      prompt: 'Read-only override worktree',
      sessionPolicy: { permissionPreset: 'read-only', approvalPolicy: 'never' },
    }),
    /当前会话为只读，不能创建或恢复 Worktree/,
  )
  const conversation = f.resources.conversations.find(taskId)!
  const facts = conversation.approvalPolicies ?? []
  assert.equal(facts.length, 1)
  const fact = facts[0]!
  assert.equal(fact.sessionId, conversation.id)
  assert.equal(fact.preset, 'read-only')
  assert.equal(fact.policy, 'never')
  assert.equal(fact.source, 'profile')
  assert.equal(conversation.worktree, undefined)
  assert.ok(conversation.pendingWorktree)
  assert.equal(f.resources.workspace.processPolicy(f.projectId, taskId, conversation.id, f.repoDir).policy.mode, 'read-only')
  assert.throws(() => f.resources.workspace.processPolicy(f.projectId, taskId, conversation.id), /Worktree 尚未创建成功/)
})
