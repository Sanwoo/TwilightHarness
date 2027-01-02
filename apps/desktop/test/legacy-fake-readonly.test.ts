import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { jobMethods, type JobListRequest } from '@workspace/shared/capabilities'
import { type InboxSend } from '@workspace/shared/sessions'
import { type UserQuestionState } from '@workspace/shared/tasks'
import { createBuiltinPlugins } from '../src/app/plugin-runtime.ts'
import { openProfileResources, type ProfileResources } from '../src/app/profile-resources.ts'
import { cancelProfileApprovals } from '../src/app/profile-resources-storage.ts'
import { createTaskController, type TaskController } from '../src/execution/control/task-controller.ts'
import { initializeProfile, type LocalIdentity } from '../src/profile/directory.ts'
import { appendInbox, prepareInboxSend } from '../src/sessions/inbox-execution.ts'
import { createFakeIpcMain, createFakeWindow, loadMainIpcBundle } from './fixtures/authorization.ts'
import { createTestProject } from './fixtures/projects.ts'

const identity: LocalIdentity = { profileId: 'legacy-fake', deviceId: 'legacy-device' }
const crypto = {
  isAsyncEncryptionAvailable: async (): Promise<boolean> => false,
  encryptStringAsync: async (): Promise<never> => {
    throw new Error('Legacy fake tests do not encrypt credentials')
  },
  decryptStringAsync: async (): Promise<never> => {
    throw new Error('Legacy fake tests do not decrypt credentials')
  },
}

interface TaskProfile {
  resources: ProfileResources
  controller: TaskController
  storage: Awaited<ReturnType<typeof openProfileResources>>['storage']
}

const openProfile = async (directory: string, allowFakeModel: boolean, agentExecutor?: () => Promise<void>): Promise<TaskProfile> => {
  initializeProfile(directory, identity)
  const { resources, storage } = await openProfileResources(createBuiltinPlugins(), directory, identity, crypto, process.platform, (): void => {}, { allowFakeModel })
  const controller = createTaskController({
    resources,
    deviceId: identity.deviceId,
    verify: async (): Promise<void> => resources.assertScope(resources.scope),
    allowFakeModel,
    ...(agentExecutor ? { agentExecutor: (): Promise<void> => agentExecutor() } : {}),
  })
  resources.taskControl = controller
  return { resources, controller, storage }
}

test('product startup and reconnect leave legacy fake tasks, turns and conversation state untouched', async (): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-legacy-fake-'))
  try {
    const setup = await openProfile(directory, true)
    const { project } = await createTestProject(setup.resources, directory, 'Legacy fake')
    const { taskId } = await setup.controller.create(project.id, { mode: 'fake', prompt: 'Legacy queued turn' })
    await new Promise<void>((resolve) => setTimeout(resolve, 20))
    const completed = await setup.resources.updateTask(taskId, (saved) => ({
      ...saved,
      phase: 'completed',
      agent: { ...saved.agent!, execution: { sessionId: saved.agent!.sessionId, turnId: 'legacy-turn', status: 'running', stepCount: 0 } },
    }))
    const conversation = setup.resources.conversations.find(taskId)!
    const queued: InboxSend = {
      id: randomUUID(),
      requestId: randomUUID(),
      source: { kind: 'user' },
      content: [{ kind: 'text', text: 'Queued after upgrade' }],
      target: 'next-turn',
      wakeup: true,
    }
    const input = prepareInboxSend(setup.resources, completed, queued)
    const question: UserQuestionState = {
      questionId: randomUUID(),
      sessionId: conversation.id,
      taskId,
      version: completed.version,
      callId: 'legacy-question',
      tool: 'ask_user_question',
      mode: 'legacy',
      status: 'open',
      questions: [{ id: 'question', question: 'Legacy question?' }],
      createdAt: 1,
    }
    const approval = {
      kind: 'operation-approval' as const,
      id: randomUUID(),
      projectId: completed.projectId,
      conversationId: conversation.id,
      sessionId: conversation.id,
      taskId,
      taskVersion: completed.version,
      actorId: taskId,
      attempt: completed.attempt,
      turnId: 'legacy-turn',
      stepId: 'legacy-step',
      callId: 'legacy-approval',
      toolId: 'legacy-tool',
      toolName: 'bash',
      arguments: { command: 'echo legacy' },
      request: { operation: 'run bash', target: 'echo legacy', scope: 'project', permissions: ['process'], reason: 'legacy fixture' },
      bindingHash: 'a'.repeat(64),
      askedAt: 1,
    }
    await setup.resources.conversations.update(conversation.id, (state) => {
      const completedTurns = {
        ...state,
        turns: state.turns.map((turn) => ({ ...turn, status: 'completed' as const })),
        questions: [question],
        operationApprovals: [approval],
      }
      appendInbox(completedTurns, completed, input, setup.resources.revision())
      return completedTurns
    })
    await setup.storage.seal()
    await setup.storage.release()

    let executions = 0
    const reopened = await openProfile(directory, false, async (): Promise<void> => {
      executions++
    })
    try {
      const beforeTask = reopened.resources.readTask(taskId)
      const beforeConversation = reopened.resources.conversations.find(taskId)!
      assert.equal(beforeTask.phase, 'completed')
      assert.equal(beforeConversation.turns.find((turn) => turn.id === queued.id)?.status, 'waiting')

      reopened.controller.wake()
      await new Promise<void>((resolve) => setTimeout(resolve, 30))
      assert.equal(reopened.resources.listTasks().length, 1, 'a queued legacy fake turn must not allocate a new fake task')
      assert.equal(reopened.resources.readTask(taskId).phase, 'completed')
      assert.equal(reopened.resources.conversations.find(taskId)!.turns.find((turn) => turn.id === queued.id)?.status, 'waiting')
      assert.equal(executions, 0)

      const running = await reopened.resources.updateTask(taskId, (saved) => ({ ...saved, phase: 'running' }))
      await reopened.controller.reconnect()
      assert.equal(reopened.resources.readTask(taskId).phase, running.phase, 'reconnect must not pause a running legacy fake task')
      assert.equal(reopened.resources.conversations.find(taskId)!.held, false, 'reconnect must not hold a legacy fake conversation')
      assert.equal(reopened.resources.conversations.find(taskId)!.questions?.[0]?.status, 'open', 'repair must not settle a legacy fake question')
      assert.equal(reopened.resources.conversations.find(taskId)!.operationApprovals?.[0]?.decision, undefined, 'repair must not settle a legacy fake approval')
      reopened.controller.wake()
      await new Promise<void>((resolve) => setTimeout(resolve, 30))
      assert.equal(reopened.resources.readTask(taskId).phase, 'running', 'wake must not step or interrupt a running legacy fake task')
      assert.equal(executions, 0, 'product composition must never invoke the executor for a legacy fake task')
      assert.equal(reopened.resources.listTasks().length, 1)
      await reopened.controller.close()
      assert.equal(reopened.resources.conversations.find(taskId)!.questions?.[0]?.status, 'open', 'close must not cancel a legacy fake question')
      assert.equal(reopened.resources.conversations.find(taskId)!.operationApprovals?.[0]?.decision, undefined, 'close must not settle a legacy fake approval')
    } finally {
      await reopened.storage.seal()
      await reopened.storage.release()
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('mixed legacy fake and active conversations cancel real approvals by conversation identity without touching fake history', async (): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-legacy-fake-approvals-'))
  try {
    const setup = await openProfile(directory, true)
    try {
      const { project } = await createTestProject(setup.resources, directory, 'Mixed approvals')
      const { taskId } = await setup.controller.create(project.id, { mode: 'fake', prompt: 'Legacy fake source' })
      const fakeConversation = setup.resources.conversations.find(taskId)!
      const approval = (conversationId: string, sessionId: string) => ({
        kind: 'operation-approval' as const,
        id: randomUUID(),
        projectId: project.id,
        conversationId,
        sessionId,
        taskId,
        taskVersion: 1,
        actorId: taskId,
        attempt: 1,
        turnId: 'turn-1',
        stepId: 'step-1',
        callId: `call-${sessionId}`,
        toolId: `tool-${sessionId}`,
        toolName: 'bash',
        arguments: { command: 'echo approval' },
        request: { operation: 'run bash', target: 'echo approval', scope: 'project', permissions: ['process'], reason: 'mixed fixture' },
        bindingHash: 'b'.repeat(64),
        askedAt: 1,
      })
      const fakeApproval = approval(fakeConversation.id, 'fake-agent-session')
      await setup.resources.conversations.update(fakeConversation.id, (state) => ({ ...state, operationApprovals: [fakeApproval] }))
      const realConversation = await setup.resources.conversations.create(
        {
          id: randomUUID(),
          projectId: project.id,
          rootTaskId: randomUUID(),
          title: 'Active conversation',
          titleSource: 'default',
          pinned: false,
          archived: false,
          order: 1,
          updatedAt: 1,
          observed: '',
          seen: '',
        },
        identity.deviceId,
        undefined,
        {},
      )
      const realApproval = approval(realConversation.id, 'real-agent-session')
      await setup.resources.conversations.update(realConversation.id, (state) => ({ ...state, operationApprovals: [realApproval] }))
      await cancelProfileApprovals(setup.resources, false, 'unavailable')
      assert.equal(setup.resources.conversations.findById(realConversation.id)!.operationApprovals?.[0]?.decision?.outcome, 'unavailable')
      assert.equal(setup.resources.conversations.findById(fakeConversation.id)!.operationApprovals?.[0]?.decision, undefined, 'legacy fake approvals stay untouched')
    } finally {
      await setup.storage.seal()
      await setup.storage.release()
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('job cancellation rejects legacy fake sessions in product composition and remains available in the test harness', async (): Promise<void> => {
  const { handlers, ipcMain } = createFakeIpcMain()
  const module = await loadMainIpcBundle('automation/jobs/job-ipc.ts', { ipcMain })
  const registerJobIpc = module.registerJobIpc as (controller: unknown, window: unknown, url: string, options?: { allowFakeModel?: boolean }) => () => void
  const { window, event } = createFakeWindow()
  const url = 'file:///app/index.html'
  const scope = { scopeId: 'scope', generation: 'generation' }
  const request: JobListRequest = { ...scope, projectId: 'project', conversationId: 'conversation' }
  const job = {
    id: 'job-1',
    owner: 'owner',
    kind: 'bash',
    label: 'Legacy fake job',
    source: { projectId: 'project', conversationId: 'conversation', taskId: 'task', taskVersion: 1, toolId: 'tool-1' },
    status: 'running' as const,
    delivery: 'quiet' as const,
    startedAt: 1,
    output: { earliest: 0, total: 0 },
  }
  let cancelled = 0
  const cancelReasons: string[] = []
  const resources = {
    assertScope: (): void => {},
    projectSnapshot: () => ({ id: 'project' }),
    conversations: { identities: () => [{ id: 'conversation', projectId: 'project' }] },
    jobs: {
      list: () => [job],
      cancel: async (_id: string, _owner: string, reason: string): Promise<'requested'> => {
        cancelled++
        cancelReasons.push(reason)
        return 'requested'
      },
      get: () => job,
    },
    findTask: (): { taskId: string; children: []; agent: { mode: 'fake' } } | undefined => ({ taskId: 'task', children: [], agent: { mode: 'fake' } }),
    readTaskVersion: (): never => {
      throw new Error('Historical task version unavailable')
    },
  }
  const controller = { use: async <T>(operation: (value: typeof resources) => T | Promise<T>): Promise<T> => operation(resources) }
  const disposeProduct = registerJobIpc(controller, window, url, { allowFakeModel: false })
  const handler = handlers.get(jobMethods.cancelJob.channel)!
  try {
    await assert.rejects(handler(event, { ...request, jobId: job.id }), /演示会话仅用于开发与测试/)
    assert.equal(cancelled, 0)
  } finally {
    disposeProduct()
  }
  const disposeHarness = registerJobIpc(controller, window, url, { allowFakeModel: true })
  try {
    const harnessHandler = handlers.get(jobMethods.cancelJob.channel)!
    const result = await harnessHandler(event, { ...request, jobId: job.id })
    assert.equal(cancelled, 1)
    assert.equal((result as { outcome: string }).outcome, 'requested')
  } finally {
    disposeHarness()
  }
  const disposeOrphan = registerJobIpc({ use: async <T>(operation: (value: typeof resources) => T | Promise<T>): Promise<T> => operation({ ...resources, findTask: () => undefined }) }, window, url, {
    allowFakeModel: false,
  })
  try {
    const orphanHandler = handlers.get(jobMethods.cancelJob.channel)!
    const result = await orphanHandler(event, { ...request, jobId: job.id })
    assert.equal(cancelled, 2)
    assert.equal((result as { outcome: string }).outcome, 'requested')
  } finally {
    disposeOrphan()
  }
  assert.deepEqual(cancelReasons, ['用户请求取消', '用户请求取消'])
})
