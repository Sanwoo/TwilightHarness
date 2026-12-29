import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { TaskSessionPolicy } from '../src/execution/control/task-controller-create-options.ts'
import type { ConfirmedModelSelection } from '../src/execution/control/task-controller-types.ts'
import { operationApprovals } from '../src/execution/approvals/operation-approvals.ts'
import { modelRouteState } from '../src/kernel/policy/index.ts'
import { openInboxProfile, type InboxProfile } from './fixtures/inbox.ts'
import { createTestProject } from './fixtures/projects.ts'

interface PolicyFixture extends InboxProfile {
  projectId: string
  projectName: string
  model: { provider: string; model: string }
  prepared: () => ConfirmedModelSelection
  setProfilePolicy: (permissionPreset: 'read-only' | 'workspace-write' | 'danger-full-access', approvalPolicy: 'ask' | 'never') => Promise<void>
}

const fixture = async (context: TestContext): Promise<PolicyFixture> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-task-policy-'))
  const opened = await openInboxProfile(directory)
  context.after(async () => {
    await opened.close()
    await rm(directory, { recursive: true, force: true })
  })
  const { resources } = opened
  const { project } = await createTestProject(resources, directory, 'Policy')
  await resources.permissions({
    ...resources.scope,
    projectId: project.id,
    expectedRevision: resources.revision(),
    permissions: { fileAccess: true, modelSend: true, browserAccess: false },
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
  const route = () => modelRouteState(resources.models.view().providers, resources.models.planSelection(model).route)
  return {
    ...opened,
    projectId: project.id,
    projectName: project.name,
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

const createTask = (
  f: PolicyFixture,
  input: { prompt: string; taskId?: string; sessionPolicy?: TaskSessionPolicy; sessionId?: string; forkId?: string; chatInputId?: string },
): Promise<{ taskId: string; projectId: string }> =>
  f.controller.create(
    f.projectId,
    { mode: 'real', model: f.model, prompt: input.prompt, ...(input.chatInputId ? { chatInputId: input.chatInputId } : {}) },
    input.forkId,
    undefined,
    input.sessionId,
    f.prepared(),
    {
      ...(input.taskId ? { taskId: input.taskId } : {}),
      source: { kind: 'schedule', id: 'schedule-1' },
      literalPrompt: true,
      ...(input.sessionPolicy ? { sessionPolicy: input.sessionPolicy } : {}),
    },
  )

test('create without sessionPolicy keeps profile default approval policies and delegated behavior unchanged', async (context): Promise<void> => {
  const f = await fixture(context)
  await f.setProfilePolicy('read-only', 'ask')
  const { taskId } = await createTask(f, { prompt: 'Default policy prompt' })
  const task = f.resources.findTask(taskId)!
  const conversation = f.resources.conversations.find(taskId)!
  assert.equal(conversation.approvalPolicies, undefined, 'ordinary creation does not write an early policy fact')
  const approvals = operationApprovals(f.resources)
  await approvals.initialize(task, conversation.id, false)
  const policy = approvals.policy(taskId, conversation.id)
  assert.ok(policy)
  assert.equal(policy.preset, 'read-only')
  assert.equal(policy.policy, 'ask')
  assert.equal(policy.source, 'profile')

  await approvals.initialize(task, 'delegated-session', true)
  const delegated = approvals.policy(taskId, 'delegated-session')
  assert.ok(delegated)
  assert.equal(delegated.preset, 'read-only')
  assert.equal(delegated.policy, 'never')
  assert.equal(delegated.source, 'delegation')
})

test('new-session sessionPolicy applies workspace-write and never before the first turn and is idempotent on retry', async (context): Promise<void> => {
  const f = await fixture(context)
  await f.setProfilePolicy('danger-full-access', 'ask')
  const taskId = 'scheduled-policy-workspace'
  const sessionPolicy: TaskSessionPolicy = { permissionPreset: 'workspace-write', approvalPolicy: 'never' }
  const created = await createTask(f, { prompt: 'Scheduled workspace policy', taskId, sessionPolicy })
  assert.equal(created.taskId, taskId)
  const conversation = f.resources.conversations.find(taskId)!
  const facts = conversation.approvalPolicies ?? []
  assert.equal(facts.length, 1)
  const fact = facts[0]!
  assert.equal(fact.sessionId, conversation.id)
  assert.equal(fact.preset, 'workspace-write')
  assert.equal(fact.policy, 'never')
  assert.equal(fact.source, 'profile')

  const approvals = operationApprovals(f.resources)
  assert.equal(approvals.policy(taskId, conversation.id)?.preset, 'workspace-write')
  assert.equal(approvals.policy(taskId, conversation.id)?.policy, 'never')
  assert.equal(f.resources.workspace.processPolicy(f.projectId, taskId, conversation.id).policy.mode, 'workspace-write')

  const running = await f.resources.updateTask(taskId, (saved) => ({
    ...saved,
    agent: { ...saved.agent!, execution: { sessionId: conversation.id, turnId: 'turn-1', status: 'running', stepCount: 0 } },
  }))
  let confirmations = 0
  const release = approvals.attach({
    available: () => true,
    confirm: async (): Promise<'allowed-once'> => {
      confirmations++
      return 'allowed-once'
    },
  })
  try {
    const outcome = await approvals.request({
      task: running,
      sessionId: conversation.id,
      actorId: running.taskId,
      attempt: running.attempt,
      turnId: 'turn-1',
      stepId: 'step-1',
      callId: 'call-never-1',
      toolId: 'tool-1',
      toolName: 'shell',
      args: { command: 'rm -rf ./build' },
      request: { operation: '终端命令', target: f.projectName, scope: '在项目目录运行受保护命令', permissions: ['process:execute'], reason: '验证 never 拒绝受保护操作' },
      signal: new AbortController().signal,
    })
    assert.equal(outcome, 'rejected', 'never must reject protected operations instead of treating them as approved')
    assert.equal(confirmations, 0, 'never must settle without waiting for a confirmation dialog')
    const history = f.resources.conversations.find(taskId)?.operationApprovals ?? []
    assert.equal(history.find((row) => row.callId === 'call-never-1')?.decision?.outcome, 'rejected')
  } finally {
    await release()
  }

  const replay = await createTask(f, { prompt: 'Scheduled workspace policy', taskId, sessionPolicy })
  assert.equal(replay.taskId, taskId)
  const retried = f.resources.conversations.find(taskId)!
  assert.equal(retried.approvalPolicies?.length, 1)
  assert.equal(retried.approvalPolicies?.[0]?.id, fact.id)
  await approvals.initialize(f.resources.findTask(taskId)!, conversation.id, false, { permissionPreset: 'read-only', approvalPolicy: 'never' })
  assert.equal(f.resources.conversations.find(taskId)?.approvalPolicies?.length, 1, 'existing policy facts are never overwritten or duplicated')
  assert.equal(approvals.policy(taskId, conversation.id)?.preset, 'workspace-write')
})

test('new-session read-only and never override applies the read-only preset', async (context): Promise<void> => {
  const f = await fixture(context)
  await f.setProfilePolicy('workspace-write', 'ask')
  const taskId = 'scheduled-policy-read-only'
  await createTask(f, {
    prompt: 'Scheduled read-only policy',
    taskId,
    sessionPolicy: { permissionPreset: 'read-only', approvalPolicy: 'never' },
  })
  const conversation = f.resources.conversations.find(taskId)!
  const facts = conversation.approvalPolicies ?? []
  assert.equal(facts.length, 1)
  assert.equal(facts[0]?.sessionId, conversation.id)
  assert.equal(facts[0]?.preset, 'read-only')
  assert.equal(facts[0]?.policy, 'never')
  assert.equal(facts[0]?.source, 'profile')
  const approvals = operationApprovals(f.resources)
  assert.equal(approvals.policy(taskId, conversation.id)?.preset, 'read-only')
  assert.equal(approvals.policy(taskId, conversation.id)?.policy, 'never')
  assert.equal(f.resources.workspace.processPolicy(f.projectId, taskId, conversation.id).policy.mode, 'read-only')
})

test('sessionPolicy is rejected for existing session, fork and chat submission paths without changing existing approvals', async (context): Promise<void> => {
  const f = await fixture(context)
  await f.setProfilePolicy('read-only', 'ask')
  const { taskId: existingTaskId } = await createTask(f, { prompt: 'Existing session prompt' })
  const existingTask = f.resources.findTask(existingTaskId)!
  const existingConversation = f.resources.conversations.find(existingTaskId)!
  const approvals = operationApprovals(f.resources)
  await approvals.initialize(existingTask, existingConversation.id, false)
  const before = structuredClone(f.resources.conversations.findById(existingConversation.id)?.approvalPolicies)
  assert.ok(before?.length)
  const beforeTasks = f.resources.listTasks().length
  const override: TaskSessionPolicy = { permissionPreset: 'workspace-write', approvalPolicy: 'never' }
  await assert.rejects(createTask(f, { prompt: 'Existing session prompt', sessionId: existingConversation.id, sessionPolicy: override }), /会话策略覆盖仅适用于/)
  await assert.rejects(createTask(f, { prompt: 'Fork prompt', forkId: 'fork-session', sessionPolicy: override }), /会话策略覆盖仅适用于/)
  await assert.rejects(createTask(f, { prompt: 'Chat prompt', chatInputId: 'chat-input-1', sessionPolicy: override }), /会话策略覆盖仅适用于/)
  assert.deepEqual(f.resources.conversations.find(existingTaskId)?.approvalPolicies, before, 'existing session approval policies must remain untouched')
  assert.equal(f.resources.listTasks().length, beforeTasks, 'rejected policy overrides must not create tasks')
})
