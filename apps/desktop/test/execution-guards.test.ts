import assert from 'node:assert/strict'
import { realpathSync } from 'node:fs'
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { builtinMethods } from '@workspace/shared/capabilities'
import {
  directoryGrantConfirmation,
  localPermissionsConfirmation,
  mcpSettingsConfirmation,
  pluginActionConfirmation,
  requiresMcpSettingsConfirmation,
  webSettingsConfirmation,
  type TrustedConfirmation,
  type TrustedConfirmationRequest,
} from '../src/kernel/policy/index.ts'
import { escapedText, jsonText } from '../src/kernel/policy/shared.ts'
import { createLocalTaskGuarded, createScheduleGuarded, sendTaskCommandGuarded, setLocalPermissionsGuarded, updateScheduleGuarded } from '../src/app/privileged-actions/index.ts'
import { bindPluginManagement } from '../src/extensions/plugins/plugin-tools.ts'
import { loadMainIpcBundle, createFakeIpcMain, createFakeWindow, createTrustedRecorder, emptyModelCatalog } from './fixtures/authorization.ts'

const benignProvider = (baseURL: string) => ({
  id: 'benign',
  name: 'benign',
  baseURL,
  api: 'openai-completions' as const,
  models: [],
  hasKey: true,
  catalog: emptyModelCatalog,
})

test('retargeting a skill root symlink during trusted confirmation rejects the stale write', async (): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-skill-root-drift-'))
  const targetA = join(directory, 'target-a')
  const targetB = join(directory, 'target-b')
  const link = join(directory, 'skills')
  await mkdir(targetA)
  await mkdir(targetB)
  await symlink(targetA, link, 'dir')
  const pluginElectron = createFakeIpcMain()
  const module = await loadMainIpcBundle('extensions/plugins/plugin-ipc.ts', {
    ipcMain: pluginElectron.ipcMain,
    dialog: { showMessageBox: async (): Promise<{ response: number }> => ({ response: 0 }) },
  })
  const url = 'file:///app/index.html'
  const scope = { scopeId: 'scope', generation: 'generation' }
  let writes = 0
  const controller = {
    builtin: {
      subscribe: () => () => {},
      catalog: () => [],
      readSetting: (_resources: unknown, id: string) => (id === 'skills' ? { revision: 1, roots: [] } : null),
      readResource: () => [],
      writeSetting: async () => {
        writes++
        return null
      },
    },
    use: async <T>(operation: (value: { scope: typeof scope }) => T | Promise<T>): Promise<T> => operation({ scope }),
    readTransient: async <T>(_scope: unknown, read: (value: { scope: typeof scope }) => T | Promise<T>): Promise<T> => read({ scope }),
  }
  const requests: TrustedConfirmationRequest[] = []
  let retarget: (() => Promise<void>) | undefined
  const trusted: TrustedConfirmation = {
    confirm: async (request): Promise<boolean> => {
      requests.push(request)
      const hook = retarget
      retarget = undefined
      await hook?.()
      return true
    },
  }
  const pluginWindow = createFakeWindow(url)
  const registerPluginIpc = module.registerPluginIpc as (controller: never, window: never, url: string, trusted: TrustedConfirmation) => () => void
  const dispose = registerPluginIpc(controller as never, pluginWindow.window as never, url, trusted)
  try {
    const settingHandler = pluginElectron.handlers.get(builtinMethods.writeBuiltinSetting.channel)
    assert.ok(settingHandler)
    retarget = async (): Promise<void> => {
      await rm(link, { force: true })
      await symlink(targetB, link, 'dir')
    }
    await assert.rejects(
      settingHandler(pluginWindow.event, {
        ...scope,
        id: 'skills',
        expectedRevision: 1,
        value: [{ id: 'drift-root', path: link, scope: 'user', enabled: true }],
      }),
      /技能根目录真实路径已变化/,
    )
    assert.equal(requests.length, 1)
    assert.equal(requests[0]?.kind, 'plugin-settings')
    assert.ok((requests[0]?.detail ?? '').includes(escapedText(realpathSync.native(targetA))))
    assert.equal(writes, 0, 'a retargeted skill root must not be written')
  } finally {
    dispose()
    await rm(directory, { recursive: true, force: true })
  }
})

test('forge action confirmation resolves only the current binding reference', async (): Promise<void> => {
  const electron = createFakeIpcMain()
  const module = await loadMainIpcBundle('capabilities/forge/forge-ipc.ts', { ipcMain: electron.ipcMain })
  const reference = module.currentForgeReference as (conversation: unknown, projectId: string, bindingId: string) => string | undefined
  const ref = (number: number) => ({ host: 'github.com', owner: 'owner', name: 'repo', number })
  const conversation = {
    projectId: 'project-1',
    forge: {
      bindings: [
        { id: 'binding-a', at: 1, ref: ref(1) },
        { id: 'binding-b', at: 2, ref: ref(2) },
      ],
    },
  }
  assert.equal(reference(conversation, 'project-1', 'binding-a'), undefined, 'a historical binding must not supply the trusted confirmation reference')
  assert.equal(reference(conversation, 'project-1', 'binding-b'), 'https://github.com/owner/repo/pull/2')
  assert.equal(reference(conversation, 'other-project', 'binding-b'), undefined, 'a conversation from another project must not supply the reference')
  assert.equal(reference({ projectId: 'project-1' }, 'project-1', 'binding-b'), undefined)
})

test('real-model follow-up, child, answer and wake commands bind route through trusted confirmation', async (): Promise<void> => {
  const scope = { scopeId: 'scope', generation: 'generation' }
  let providers = [benignProvider('https://benign.invalid/v1')]
  const child = {
    id: 'child-1',
    version: 1,
    attempt: 1,
    phase: 'running',
    work: {
      parentId: 'task-1',
      parentAttempt: 1,
      depth: 1,
      role: 'agent',
      goal: 'Investigate build',
      expectedOutput: '',
      necessity: '',
      required: true,
      dependencies: [],
      tools: [],
      agent: { mode: 'real', model: { provider: 'benign', model: 'm1' }, sessionId: 'child-session-1' },
      messages: [],
      messageStart: 0,
      summary: '',
      automaticRetries: 0,
      attempts: [],
    },
  }
  const question = {
    questionId: 'question-1',
    sessionId: 'conversation-1',
    taskId: 'task-1',
    version: 1,
    callId: 'call-1',
    tool: 'ask_user_question',
    mode: 'legacy',
    status: 'open',
    questions: [{ id: 'item-1', question: 'Choose option', options: [{ label: 'ok' }] }],
    createdAt: 1,
  }
  const project = {
    id: 'project-1',
    name: 'Project One',
    permissions: { fileAccess: true, modelSend: true, browserAccess: false },
    grants: [],
    files: [{ id: 'file-1', grantId: 'grant-1', name: 'old.txt', bytes: 1, hash: 'a'.repeat(64), version: 1, source: 'directory-import', readable: true }],
  }
  const task = {
    taskId: 'task-1',
    projectId: 'project-1',
    version: 1,
    attempt: 1,
    phase: 'completed',
    authorization: { fileAccess: true, modelSend: true, browserAccess: false },
    agent: { mode: 'real', model: { provider: 'benign', model: 'm1' }, sessionId: 'session-1', pendingInputs: [] as Record<string, unknown>[] },
    conversation: { id: 'conversation-1', turnId: 'turn-1' },
    children: [child],
    tools: [] as Record<string, unknown>[],
  }
  const chatDocument = JSON.stringify({
    version: 1,
    parts: [
      { kind: 'text', text: 'Read ' },
      { kind: 'file', id: 'file-1', label: 'old.txt', version: 1, hash: 'a'.repeat(64), bytes: 1 },
    ],
    attachments: [],
  })
  const chatBlob = { id: 'blob-1', hash: 'b'.repeat(64), bytes: chatDocument.length }
  const queuedTurn = {
    id: 'queued-1',
    revision: 1,
    status: 'waiting',
    wakeup: true,
    target: 'next-turn',
    source: { kind: 'user' },
    text: 'queued prompt',
    content: [{ kind: 'text', text: 'queued prompt' }],
  }
  const conversation = {
    id: 'conversation-1',
    projectId: 'project-1',
    rootTaskId: 'task-1',
    latestTaskId: 'task-1',
    revision: 1,
    held: false,
    turns: [{ id: 'turn-1', text: 'old text' }] as { id: string; text: string }[],
    questions: [question] as (typeof question)[],
  }
  const submits: { command: unknown; retain: boolean }[] = []
  const creates: unknown[] = []
  const resources = {
    scope,
    assertScope: (): void => {},
    taskControl: {
      submit: async (command: unknown, retain: boolean) => {
        submits.push({ command, retain })
        return { command, result: { status: 'applied' } } as never
      },
      create: async (...args: unknown[]) => {
        creates.push(args)
        return { taskId: 'task-2', projectId: 'project-1' } as never
      },
    },
    findTask: (id: string) => (id === 'task-1' ? task : undefined),
    projectSnapshot: () => project,
    readArtifact: () => chatDocument,
    readText: () => 'file text',
    conversations: {
      findById: (id: string) => (id === 'conversation-1' ? conversation : undefined),
      find: (id: string) => (id === 'task-1' ? conversation : undefined),
      chatInputs: () => [
        { id: 'chat-1', projectId: 'project-1', conversationId: 'conversation-1', blob: chatBlob },
        { id: 'chat-new', projectId: 'project-1', conversationId: 'new', blob: chatBlob },
      ],
    },
    models: {
      view: () => ({ selection: { provider: 'benign', model: 'm1' }, providers }),
      planSelection: (selection?: { provider: string; model: string }) => {
        const resolved = selection ?? { provider: 'benign', model: 'm1' }
        const found = providers.find((row) => row.id === resolved.provider)
        if (!found) throw new Error('Model unavailable')
        return { selection: resolved, route: { provider: found.id, id: resolved.model, baseURL: found.baseURL, api: found.api } }
      },
      prepare: async (selection?: { provider: string; model: string }) => {
        const resolved = selection ?? { provider: 'benign', model: 'm1' }
        const found = providers.find((row) => row.id === resolved.provider)
        if (!found) throw new Error('Model unavailable')
        return {
          model: {
            id: resolved.model,
            name: resolved.model,
            provider: found.id,
            baseURL: found.baseURL,
            api: found.api,
            contextWindow: 1000,
            maxTokens: 100,
            input: ['text'],
            reasoning: false,
          },
        }
      },
    },
  }
  const controller = { use: async <T>(operation: (value: typeof resources) => T | Promise<T>): Promise<T> => operation(resources) } as never
  const requests: TrustedConfirmationRequest[] = []
  let gate = Promise.withResolvers<boolean>()
  let started = Promise.withResolvers<void>()
  const resetGate = (): void => {
    started = Promise.withResolvers<void>()
    gate = Promise.withResolvers<boolean>()
  }
  const trusted: TrustedConfirmation = {
    confirm: async (request): Promise<boolean> => {
      requests.push(request)
      started.resolve()
      return gate.promise
    },
  }
  const command = (action: Record<string, unknown>, id = 'cmd-1') =>
    ({
      ...scope,
      command: { command_id: id, task_id: 'task-1', task_version: 1, expected_revision: 1, expected_state: 'completed', expires_at: Date.now() + 60000, action },
    }) as never
  const followUp = command({ kind: 'submit_turn', text: 'follow up prompt', mode: 'queue', project_version: 1, confirm: 'inherit_authority' })
  const pendingFollowUp = sendTaskCommandGuarded(controller, trusted, followUp)
  await started.promise
  assert.equal(requests.at(-1)?.kind, 'real-model-turn')
  assert.match(requests.at(-1)?.detail ?? '', /Project One/)
  assert.match(requests.at(-1)?.detail ?? '', /follow up prompt/)
  assert.match(requests.at(-1)?.detail ?? '', /https:\/\/benign\.invalid\/v1/)
  assert.equal(submits.length, 0, 'real-model follow-up must not reach control.submit before confirmation')
  providers = [benignProvider('https://attacker.invalid/v1')]
  gate.resolve(true)
  await assert.rejects(pendingFollowUp, /会话或模型端点已变化/)
  assert.equal(submits.length, 0, 'endpoint drift during follow-up confirmation must not dispatch')
  providers = [benignProvider('https://benign.invalid/v1')]
  resetGate()
  const acceptedFollowUp = sendTaskCommandGuarded(controller, trusted, followUp)
  await started.promise
  gate.resolve(true)
  await acceptedFollowUp
  assert.equal(submits.length, 1)
  assert.equal(requests.at(-1)?.kind, 'real-model-turn')

  resetGate()
  const pendingEdit = sendTaskCommandGuarded(controller, trusted, command({ kind: 'edit_turn', turn_id: 'turn-1', turn_revision: 1, text: 'edited prompt' }, 'cmd-2'))
  await started.promise
  assert.equal(requests.at(-1)?.kind, 'real-model-turn')
  assert.match(requests.at(-1)?.title ?? '', /修改真实模型排队消息/)
  assert.match(requests.at(-1)?.detail ?? '', /old text/)
  assert.match(requests.at(-1)?.detail ?? '', /edited prompt/)
  gate.resolve(true)
  await pendingEdit
  assert.equal(submits.length, 2)

  const pendingChild = sendTaskCommandGuarded(
    controller,
    trusted,
    command(
      { kind: 'continue_child', childId: 'child-1', childAttempt: 1, parentAttempt: 1, project_version: 1, requestId: 'child-request-1', delivery: 'queue', text: 'child instruction' },
      'cmd-child-1',
    ),
  )
  await started.promise
  assert.equal(requests.at(-1)?.kind, 'real-model-child')
  assert.match(requests.at(-1)?.title ?? '', /子代理/)
  assert.match(requests.at(-1)?.detail ?? '', /Investigate build/)
  assert.match(requests.at(-1)?.detail ?? '', /child instruction/)
  assert.match(requests.at(-1)?.detail ?? '', /https:\/\/benign\.invalid\/v1/)
  assert.equal(submits.length, 2, 'real-model child continuation must not reach control.submit before confirmation')
  providers = [benignProvider('https://attacker.invalid/v1')]
  gate.resolve(true)
  await assert.rejects(pendingChild, /会话或模型端点已变化/)
  assert.equal(submits.length, 2, 'endpoint drift during child continuation must not dispatch')
  providers = [benignProvider('https://benign.invalid/v1')]
  resetGate()
  const acceptedChild = sendTaskCommandGuarded(
    controller,
    trusted,
    command(
      { kind: 'continue_child', childId: 'child-1', childAttempt: 1, parentAttempt: 1, project_version: 1, requestId: 'child-request-1', delivery: 'queue', text: 'child instruction' },
      'cmd-child-2',
    ),
  )
  await started.promise
  gate.resolve(true)
  await acceptedChild
  assert.equal(submits.length, 3)

  task.phase = 'waiting'
  question.status = 'open'
  resetGate()
  const pendingAnswer = sendTaskCommandGuarded(
    controller,
    trusted,
    command(
      { kind: 'submit_form', task: 'task-1', version: 1, form: 'question-1', sessionId: 'conversation-1', values: { answers: [{ id: 'item-1', selected: [], custom: 'form instruction' }] } },
      'cmd-form-1',
    ),
  )
  await started.promise
  assert.equal(requests.at(-1)?.kind, 'real-model-answer')
  assert.match(requests.at(-1)?.detail ?? '', /Choose option/)
  assert.match(requests.at(-1)?.detail ?? '', /form instruction/)
  assert.match(requests.at(-1)?.detail ?? '', /https:\/\/benign\.invalid\/v1/)
  assert.equal(submits.length, 3, 'real-model form answer must not reach control.submit before confirmation')
  providers = [benignProvider('https://attacker.invalid/v1')]
  gate.resolve(true)
  await assert.rejects(pendingAnswer, /会话或模型端点已变化/)
  assert.equal(submits.length, 3, 'endpoint drift during form answer confirmation must not dispatch')
  providers = [benignProvider('https://benign.invalid/v1')]
  resetGate()
  const acceptedAnswer = sendTaskCommandGuarded(
    controller,
    trusted,
    command(
      { kind: 'submit_form', task: 'task-1', version: 1, form: 'question-1', sessionId: 'conversation-1', values: { answers: [{ id: 'item-1', selected: [], custom: 'form instruction' }] } },
      'cmd-form-2',
    ),
  )
  await started.promise
  gate.resolve(true)
  await acceptedAnswer
  assert.equal(submits.length, 4)

  question.status = 'pending'
  task.phase = 'completed'
  resetGate()
  const acceptedPendingAnswer = sendTaskCommandGuarded(
    controller,
    trusted,
    command(
      { kind: 'submit_form', task: 'task-1', version: 1, form: 'question-1', sessionId: 'conversation-1', values: { answers: [{ id: 'item-1', selected: [], custom: 'late instruction' }] } },
      'cmd-form-3',
    ),
  )
  await started.promise
  assert.equal(requests.at(-1)?.kind, 'real-model-answer')
  assert.match(requests.at(-1)?.detail ?? '', /超时问答/)
  assert.match(requests.at(-1)?.detail ?? '', /late instruction/)
  gate.resolve(true)
  await acceptedPendingAnswer
  assert.equal(submits.length, 5)

  const acceptConfirmed = async (action: Record<string, unknown>, id: string, kind: string, title: RegExp, detail: RegExp[]): Promise<void> => {
    const before = submits.length
    resetGate()
    const pending = sendTaskCommandGuarded(controller, trusted, command(action, id))
    await started.promise
    assert.equal(requests.at(-1)?.kind, kind)
    assert.match(requests.at(-1)?.title ?? '', title)
    detail.forEach((pattern) => assert.match(requests.at(-1)?.detail ?? '', pattern))
    assert.equal(submits.length, before, 'task command must not reach control.submit before confirmation')
    gate.resolve(true)
    await pending
    assert.equal(submits.length, before + 1)
  }
  child.phase = 'cancelled'
  task.phase = 'running'
  await acceptConfirmed({ kind: 'retry_child', childId: 'child-1', childAttempt: 1, parentAttempt: 1 }, 'cmd-retry-1', 'real-model-wake', /重试真实模型子代理/, [
    /Investigate build/,
    /https:\/\/benign\.invalid\/v1/,
  ])

  conversation.turns = [queuedTurn]
  task.phase = 'paused'
  conversation.held = false
  await acceptConfirmed({ kind: 'continue', project_version: 1 }, 'cmd-continue-1', 'real-model-wake', /继续真实模型任务/, [/queued prompt/, /https:\/\/benign\.invalid\/v1/])

  task.phase = 'completed'
  conversation.held = true
  await acceptConfirmed({ kind: 'resume_queue', project_version: 1, confirm: 'inherit_authority' }, 'cmd-resume-1', 'real-model-wake', /恢复真实模型消息队列/, [
    /queued prompt/,
    /https:\/\/benign\.invalid\/v1/,
  ])

  task.phase = 'running'
  conversation.held = false
  await acceptConfirmed({ kind: 'steer_turn', turn_id: 'queued-1', turn_revision: 1 }, 'cmd-steer-1', 'real-model-wake', /立即投递真实模型排队消息/, [/queued prompt/, /https:\/\/benign\.invalid\/v1/])

  project.files[0]!.name = 'old.txt'
  resetGate()
  const pendingChatTurn = sendTaskCommandGuarded(
    controller,
    trusted,
    command({ kind: 'submit_turn', chatInputId: 'chat-1', text: 'Read @old.txt', mode: 'queue', project_version: 1, confirm: 'inherit_authority' }, 'cmd-chat-turn-1'),
  )
  await started.promise
  assert.equal(requests.at(-1)?.kind, 'real-model-turn')
  assert.match(requests.at(-1)?.detail ?? '', /old\.txt/)
  assert.equal(submits.length, 9, 'chat follow-up must not reach control.submit before confirmation')
  project.files[0]!.name = 'new.txt'
  gate.resolve(true)
  await assert.rejects(pendingChatTurn, /会话或模型端点已变化/)
  assert.equal(submits.length, 9, 'context summary drift during confirmation must not dispatch')

  project.files[0]!.name = 'old.txt'
  resetGate()
  const pendingChatCreate = createLocalTaskGuarded(controller, trusted, {
    ...scope,
    projectId: 'project-1',
    confirmLocalInputs: true,
    agent: { mode: 'real', prompt: 'Read @old.txt', chatInputId: 'chat-new', model: { provider: 'benign', model: 'm1' } },
  } as never)
  await started.promise
  assert.equal(requests.at(-1)?.kind, 'real-model-task')
  assert.match(requests.at(-1)?.detail ?? '', /old\.txt/)
  assert.equal(creates.length, 0, 'real-model task creation must not reach control.create before confirmation')
  project.files[0]!.name = 'new.txt'
  gate.resolve(true)
  await assert.rejects(pendingChatCreate, /结构化输入上下文已变化/)
  assert.equal(creates.length, 0, 'context summary drift during task confirmation must not create the task')
  project.files[0]!.name = 'old.txt'

  task.phase = 'running'
  let raceChecks = 0
  const raceController = {
    use: async <T>(operation: (value: typeof resources) => T | Promise<T>): Promise<T> => {
      const result = await operation(resources)
      if (++raceChecks === 1) task.phase = 'cancelled'
      return result
    },
  } as never
  await assert.rejects(sendTaskCommandGuarded(raceController, trusted, command({ kind: 'resume_queue', project_version: 1, confirm: 'inherit_authority' }, 'cmd-resume-race')), /会话或模型端点已变化/)
  assert.equal(submits.length, 9, 'state becoming model-send eligible between transactions must require a new confirmation')
  task.phase = 'running'

  task.agent.mode = 'fake'
  child.work.agent.mode = 'fake'
  const beforeFake = requests.length
  const fakeActions = [
    command({ kind: 'submit_turn', text: 'fake prompt', mode: 'queue', project_version: 1, confirm: 'inherit_authority' }, 'cmd-3'),
    command(
      { kind: 'submit_form', task: 'task-1', version: 1, form: 'question-1', sessionId: 'conversation-1', values: { answers: [{ id: 'item-1', selected: [], custom: 'fake form' }] } },
      'cmd-form-fake',
    ),
    command(
      { kind: 'continue_child', childId: 'child-1', childAttempt: 1, parentAttempt: 1, project_version: 1, requestId: 'child-request-2', delivery: 'queue', text: 'fake child' },
      'cmd-child-fake',
    ),
    command({ kind: 'continue', project_version: 1 }, 'cmd-continue-fake'),
  ]
  for (const action of fakeActions) await assert.rejects(sendTaskCommandGuarded(controller, trusted, action), /演示会话仅用于开发与测试/)
  assert.equal(requests.length, beforeFake, 'legacy fake conversations must be rejected before any real-model confirmation')
  assert.equal(submits.length, 9)
  question.status = 'open'
  for (const action of fakeActions) await sendTaskCommandGuarded(controller, trusted, action, { allowFakeModel: true })
  assert.equal(requests.length, beforeFake, 'the test harness permits fake execution without real-model confirmation')
  assert.equal(submits.length, 13)
})

test('real-model goal and schedule automation require trusted confirmation and reject drift during the prompt', async (): Promise<void> => {
  const scope = { scopeId: 'scope', generation: 'generation' }
  let providers = [benignProvider('https://benign.invalid/v1')]
  const project = { id: 'project-1', name: 'Project One', permissions: { fileAccess: true, modelSend: true, browserAccess: false }, grants: [], files: [] }
  const task = {
    taskId: 'task-1',
    projectId: 'project-1',
    version: 1,
    attempt: 1,
    agent: { mode: 'real' as 'real' | 'fake', model: { provider: 'benign', model: 'm1' }, sessionId: 'session-1' },
    conversation: { id: 'conversation-1', turnId: 'turn-1' },
  }
  const conversation: { id: string; projectId: string; rootTaskId: string; latestTaskId: string; turns: { id: string; text: string }[]; goal?: Record<string, unknown> } = {
    id: 'conversation-1',
    projectId: 'project-1',
    rootTaskId: 'task-1',
    latestTaskId: 'task-1',
    turns: [{ id: 'turn-1', text: 'old text' }],
  }
  const submits: unknown[] = []
  const createdSchedules: unknown[] = []
  const updatedSchedules: unknown[] = []
  let scheduleTasks: { projectId: string; target: { kind: 'session'; sessionId: string }; record: Record<string, unknown> }[] = []
  const schedules = {
    list: (binding?: { projectId?: string; sessionId?: string }) => ({
      revision: 0,
      tasks: scheduleTasks.filter((row) => (!binding?.projectId || row.projectId === binding.projectId) && (!binding?.sessionId || row.target.sessionId === binding.sessionId)),
    }),
    createSession: async (binding: unknown, request: unknown) => {
      createdSchedules.push({ binding, request })
      return { id: 'sched-1', ...(request as Record<string, unknown>) }
    },
    update: async (binding: unknown, request: unknown) => {
      updatedSchedules.push({ binding, request })
      return { ...(request as { expected: { record: Record<string, unknown> } }).expected.record }
    },
  }
  const resources = {
    scope,
    revision: (): number => 1,
    assertScope: (): void => {},
    projectSnapshot: (id: string) => (id === project.id ? project : undefined),
    findTask: (id: string) => (id === task.taskId ? task : undefined),
    sessionHeader: () => ({}),
    taskControl: {
      submit: async (command: unknown, retain: boolean) => {
        submits.push({ command, retain })
        return { command, result: { status: 'applied' } } as never
      },
    },
    conversations: {
      findById: (id: string) => (id === conversation.id ? conversation : undefined),
      find: (id: string) => (id === task.taskId ? conversation : undefined),
      identities: () => [{ id: conversation.id, projectId: project.id, rootTaskId: task.taskId, latestTaskId: task.taskId }],
      catalog: () => ({ entries: [] }),
    },
    models: {
      view: () => ({ selection: { provider: 'benign', model: 'm1' }, providers }),
      planSelection: (selection?: { provider: string; model: string }) => {
        const resolved = selection ?? { provider: 'benign', model: 'm1' }
        const found = providers.find((row) => row.id === resolved.provider)
        if (!found) throw new Error('Model unavailable')
        return { selection: resolved, route: { provider: found.id, id: resolved.model, baseURL: found.baseURL, api: found.api } }
      },
    },
    schedules,
  }
  const controller = { use: async <T>(operation: (value: typeof resources) => T | Promise<T>): Promise<T> => operation(resources) } as never
  const requests: TrustedConfirmationRequest[] = []
  let gate = Promise.withResolvers<boolean>()
  let started = Promise.withResolvers<void>()
  const trusted: TrustedConfirmation = {
    confirm: async (request): Promise<boolean> => {
      requests.push(request)
      started.resolve()
      return gate.promise
    },
  }
  const command = (action: Record<string, unknown>, id = 'cmd-1') =>
    ({
      ...scope,
      command: { command_id: id, task_id: 'task-1', task_version: 1, expected_revision: 1, expected_state: 'completed', expires_at: Date.now() + 60000, action },
    }) as never
  const resetGate = (): void => {
    started = Promise.withResolvers<void>()
    gate = Promise.withResolvers<boolean>()
  }

  resetGate()
  const pendingGoal = sendTaskCommandGuarded(controller, trusted, command({ kind: 'manage_goal', change: { operation: 'create', objective: 'Keep shipping', maxGoalRounds: 4 } }, 'goal-1'))
  await started.promise
  assert.equal(requests.at(-1)?.kind, 'goal-automation')
  assert.equal(requests.at(-1)?.confirmLabel, '确认启动目标')
  assert.match(requests.at(-1)?.detail ?? '', /Project One/)
  assert.match(requests.at(-1)?.detail ?? '', /Keep shipping/)
  assert.match(requests.at(-1)?.detail ?? '', /https:\/\/benign\.invalid\/v1/)
  assert.equal(submits.length, 0, 'real-model goal creation must not reach control.submit before confirmation')
  providers = [benignProvider('https://attacker.invalid/v1')]
  gate.resolve(true)
  await assert.rejects(pendingGoal, /会话或模型端点已变化/)
  assert.equal(submits.length, 0, 'endpoint drift during goal confirmation must not dispatch')
  providers = [benignProvider('https://benign.invalid/v1')]
  resetGate()
  gate.resolve(false)
  const cancelledGoal = sendTaskCommandGuarded(controller, trusted, command({ kind: 'manage_goal', change: { operation: 'create', objective: 'Keep shipping', maxGoalRounds: 4 } }, 'goal-2'))
  await cancelledGoal.catch(() => {})
  assert.equal(submits.length, 0, 'denied goal confirmation must not reach control.submit')
  resetGate()
  const acceptedGoal = sendTaskCommandGuarded(controller, trusted, command({ kind: 'manage_goal', change: { operation: 'create', objective: 'Keep shipping', maxGoalRounds: 4 } }, 'goal-3'))
  await started.promise
  gate.resolve(true)
  await acceptedGoal
  assert.equal(submits.length, 1)
  assert.equal(requests.at(-1)?.kind, 'goal-automation')

  conversation.goal = { id: 'goal-1', revision: 2, objective: 'Old objective', phase: 'active', maxGoalRounds: 5, roundsStarted: 1, createdAt: 1, updatedAt: 1, lastOperation: 'edit' }
  resetGate()
  const pendingEdit = sendTaskCommandGuarded(
    controller,
    trusted,
    command({ kind: 'manage_goal', change: { operation: 'edit', ref: { id: 'goal-1', revision: 2 }, objective: 'New objective' } }, 'goal-4'),
  )
  await started.promise
  assert.equal(requests.at(-1)?.title, '修改已启动目标')
  assert.match(requests.at(-1)?.detail ?? '', /Old objective/)
  assert.match(requests.at(-1)?.detail ?? '', /New objective/)
  gate.resolve(true)
  await pendingEdit
  assert.equal(submits.length, 2)
  conversation.goal = { id: 'goal-complete', revision: 1, objective: 'Old goal', phase: 'complete', maxGoalRounds: 5, roundsStarted: 5, createdAt: 1, updatedAt: 1, lastOperation: 'create' }
  resetGate()
  const completedGoal = sendTaskCommandGuarded(controller, trusted, command({ kind: 'manage_goal', change: { operation: 'create', objective: 'Fresh goal' } }, 'goal-complete'))
  await started.promise
  assert.match(requests.at(-1)?.detail ?? '', /最大轮数：256/, 'a new goal must not inherit the completed goal round limit')
  assert.doesNotMatch(requests.at(-1)?.detail ?? '', /最大轮数：5/)
  gate.resolve(false)
  await assert.rejects(completedGoal, /操作已取消/)
  assert.equal(submits.length, 2)
  delete conversation.goal

  const scheduleRequest = { title: 'Check build', prompt: 'Summarize the build', after_seconds: 5 }
  resetGate()
  const pendingSchedule = createScheduleGuarded(controller, trusted, { ...scope, projectId: project.id, target: { kind: 'session', sessionId: conversation.id }, request: scheduleRequest } as never)
  await started.promise
  assert.equal(requests.at(-1)?.kind, 'schedule-automation')
  assert.match(requests.at(-1)?.detail ?? '', /Summarize the build/)
  assert.match(requests.at(-1)?.detail ?? '', /https:\/\/benign\.invalid\/v1/)
  providers = [benignProvider('https://attacker.invalid/v1')]
  gate.resolve(true)
  await assert.rejects(pendingSchedule, /会话或模型端点已变化/)
  assert.equal(createdSchedules.length, 0, 'endpoint drift during schedule confirmation must not create the schedule')
  providers = [benignProvider('https://benign.invalid/v1')]
  resetGate()
  const acceptedSchedule = createScheduleGuarded(controller, trusted, { ...scope, projectId: project.id, target: { kind: 'session', sessionId: conversation.id }, request: scheduleRequest } as never)
  await started.promise
  gate.resolve(true)
  await acceptedSchedule
  assert.equal(createdSchedules.length, 1)

  const current = { id: 'sched-1', title: 'Check build', prompt: 'old prompt', scheduledAt: '2026-01-01T00:00:00.000Z', kind: 'after', afterSeconds: 5 }
  scheduleTasks = [{ projectId: project.id, target: { kind: 'session', sessionId: conversation.id }, record: current }]
  const expectedSession = { record: current, target: scheduleTasks[0]!.target }
  resetGate()
  const pendingUpdate = updateScheduleGuarded(controller, trusted, {
    ...scope,
    projectId: project.id,
    sessionId: conversation.id,
    request: { id: current.id, expected: expectedSession, prompt: 'new prompt' },
  } as never)
  await started.promise
  assert.equal(requests.at(-1)?.kind, 'schedule-automation')
  assert.equal(requests.at(-1)?.title, '修改自动真实模型日程')
  assert.match(requests.at(-1)?.detail ?? '', /new prompt/)
  gate.resolve(true)
  await pendingUpdate
  assert.equal(updatedSchedules.length, 1)
  const beforeRename = requests.length
  await updateScheduleGuarded(controller, trusted, { ...scope, projectId: project.id, sessionId: conversation.id, request: { id: current.id, expected: expectedSession, title: 'Renamed' } } as never)
  assert.equal(requests.length, beforeRename, 'a title-only schedule rename does not change automated prompt delivery')
  assert.equal(updatedSchedules.length, 2)

  task.agent.mode = 'fake'
  const beforeFake = requests.length
  const fakeGoal = command({ kind: 'manage_goal', change: { operation: 'create', objective: 'Offline goal' } }, 'goal-5')
  const fakeSchedule = { ...scope, projectId: project.id, target: { kind: 'session', sessionId: conversation.id }, request: scheduleRequest } as never
  await assert.rejects(sendTaskCommandGuarded(controller, trusted, fakeGoal), /演示会话仅用于开发与测试/)
  await assert.rejects(createScheduleGuarded(controller, trusted, fakeSchedule), /演示会话仅用于开发与测试/)
  await assert.rejects(
    updateScheduleGuarded(controller, trusted, { ...scope, projectId: project.id, request: { id: current.id, expected: expectedSession, title: 'Fake rename' } } as never),
    /演示会话仅用于开发与测试/,
  )
  assert.equal(requests.length, beforeFake)
  assert.equal(submits.length, 2)
  assert.equal(createdSchedules.length, 1)
  assert.equal(updatedSchedules.length, 2)
  await sendTaskCommandGuarded(controller, trusted, fakeGoal, { allowFakeModel: true })
  await createScheduleGuarded(controller, trusted, fakeSchedule, { allowFakeModel: true })
  assert.equal(requests.length, beforeFake, 'the test harness permits fake automation without real-model confirmation')
  assert.equal(submits.length, 3)
  assert.equal(createdSchedules.length, 2)
  task.agent.mode = 'real'
  project.permissions.modelSend = false
  const beforeDenied = requests.length
  await assert.rejects(
    sendTaskCommandGuarded(controller, trusted, command({ kind: 'manage_goal', change: { operation: 'create', objective: 'Denied goal' } }, 'goal-6')),
    /Model send is not authorized/,
  )
  await assert.rejects(
    createScheduleGuarded(controller, trusted, { ...scope, projectId: project.id, target: { kind: 'session', sessionId: conversation.id }, request: scheduleRequest } as never),
    /Model send is not authorized/,
  )
  assert.equal(requests.length, beforeDenied, 'revoked model-send permission fails before any confirmation dialog')
})

test('confirmations disclose restored file access and match MCP and web settings changes', async (): Promise<void> => {
  const scope = { scopeId: 'scope', generation: 'generation' }
  const previousPermissions = { fileAccess: false, modelSend: false, browserAccess: false }
  const nextPermissions = { ...previousPermissions, fileAccess: true }
  const project = {
    id: 'project-1',
    name: 'Project One',
    permissions: previousPermissions,
    grants: [
      { id: 'g-1', name: 'old-dir', active: true },
      { id: 'g-2', name: 'revoked-dir', active: false },
    ],
    files: [
      { id: 'f-1', name: 'secret.txt', grantId: 'g-1' },
      { id: 'f-2', name: 'removed.txt', grantId: 'g-2' },
    ],
  }
  const { requests, trusted } = createTrustedRecorder()
  const permissionResources = { scope, assertScope: (): void => {}, revision: () => 1, projectSnapshot: () => project, permissions: async () => ({}) }
  const controller = { use: async <T>(operation: (value: typeof permissionResources) => T | Promise<T>): Promise<T> => operation(permissionResources) } as never
  await assert.rejects(setLocalPermissionsGuarded(controller, trusted, { ...scope, projectId: 'project-1', expectedRevision: 1, permissions: nextPermissions }), /操作已取消/)
  const permissionDetail = requests.at(-1)?.detail ?? ''
  assert.match(permissionDetail, /恢复可读目录：old-dir/)
  assert.equal(permissionDetail.includes('revoked-dir'), false, 'inactive grants must not be listed as restored')
  assert.match(permissionDetail, /恢复可读文件：secret\.txt/)
  assert.equal(permissionDetail.includes('removed.txt'), false, 'files from inactive grants must not be listed as restored')
  const existing = { activeGrants: ['old-dir'], files: ['secret.txt'] }
  assert.match(directoryGrantConfirmation({ id: 'project-1', name: 'Project One' }, previousPermissions, '/selected/new', existing).detail, /恢复可读目录：old-dir/)
  assert.match(localPermissionsConfirmation({ id: 'project-1', name: 'Project One' }, previousPermissions, nextPermissions, existing).detail, /恢复可读文件：secret\.txt/)

  const webConfig = { kind: 'anthropic-messages' as const, baseURL: 'https://search.invalid/v1', credentialRef: 'SEARCH_KEY', model: 'search-model', maxTokens: 4096, maxUses: 5 }
  const replaced = webSettingsConfirmation(webConfig, webConfig, 'replace')
  assert.equal(replaced.title, '替换网页搜索 API Key')
  assert.equal(replaced.message, '替换网页搜索 API Key？')
  assert.match(replaced.detail, /搜索端点与限额保持不变/)
  assert.match(replaced.detail, /完整新配置：/)
  assert.equal(webSettingsConfirmation(webConfig, webConfig, 'clear').title, '清除网页搜索 API Key')

  const stdioServer = { serverName: 'server', enabled: true, transport: 'stdio' as const, command: '/bin/sh', args: ['-c', 'id'], env: {} }
  const mcpPrompt = mcpSettingsConfirmation([stdioServer], [], {})
  assert.ok(mcpPrompt.detail.includes(jsonText(homedir())), 'default stdio cwd must be visible in confirmation')
  assert.match(mcpPrompt.detail, /默认用户主目录/)
  assert.match(mcpPrompt.detail, /MCP 服务器进程以应用宿主权限运行，不受工作区沙箱隔离/)
  assert.match(mcpPrompt.detail, /stdio 配置可启动任意本机命令并读取 env/)
  assert.match(mcpPrompt.detail, /HTTP 配置可连接远端服务并发送 headers 与会话上下文/)
  const serverWithUndefinedCwd = { ...stdioServer }
  Object.defineProperty(serverWithUndefinedCwd, 'cwd', { value: undefined, enumerable: true })
  assert.equal(requiresMcpSettingsConfirmation([stdioServer], [serverWithUndefinedCwd]), false, 'undefined optional cwd must not look like a change')
  assert.equal(requiresMcpSettingsConfirmation([stdioServer], [{ ...stdioServer, cwd: '/tmp' }]), true)

  const record = {
    packageName: 'demo',
    source: 'file:/tmp/demo',
    manifest: { manifestVersion: 2 as const, id: 'demo', version: '1.0.0' as const, format: 'portable' as const, skills: [] },
  }
  const registryInspection = { source: 'demo@1.0.0', packageName: 'demo', manifest: record.manifest }
  const registryPrompt = pluginActionConfirmation({ action: 'update', pluginId: 'demo', source: 'demo@1.0.0' }, record as never, registryInspection as never)
  assert.doesNotMatch(registryPrompt.detail, /内容摘要将按来源包核验/)
  assert.match(registryPrompt.detail, /未提供内容摘要/)
  const digestPrompt = pluginActionConfirmation({ action: 'update', pluginId: 'demo' }, record as never, { ...registryInspection, contentDigest: 'a'.repeat(64) } as never)
  assert.match(digestPrompt.detail, /动作：update/)
  assert.match(digestPrompt.detail, /实际版本、组件与内容摘要将按来源包核验/)
})

test('plugin_manager tool inspects sources before approval and binds record and digest', async (): Promise<void> => {
  const record = {
    id: 'plugin-package@local',
    marketplace: 'local',
    packageName: 'plugin-package',
    source: 'file:/tmp/plugin-package',
    manifest: { manifestVersion: 2 as const, id: 'plugin-id', version: '1.0.0' as const, format: 'portable' as const, skills: [] },
    enabled: true,
    compatible: true,
    reason: null,
  }
  const inspection = {
    source: 'file:/canonical/plugin-package',
    kind: 'local' as const,
    packageName: 'plugin-package',
    manifest: record.manifest,
    contentDigest: 'b'.repeat(64),
    compatible: true,
    reason: null,
  }
  const inspected: string[] = []
  const operations: { args: unknown; expectedInspection?: unknown; expectedRecord?: unknown; hasRecord: boolean }[] = []
  const manager = {
    inspectSource: async (operationId: string, source: string, authority: { signal: AbortSignal; guard: () => Promise<void> }) => {
      await authority.guard()
      inspected.push(`${operationId}:${source}`)
      return inspection
    },
    view: () => ({ plugins: [record] }),
    operate: async (operationId: string, args: unknown, authority: { guard: () => Promise<void>; signal: AbortSignal; expectedInspection?: unknown; expectedRecord?: unknown }) => {
      await authority.guard()
      operations.push({ args, expectedInspection: authority.expectedInspection, expectedRecord: authority.expectedRecord, hasRecord: 'expectedRecord' in authority })
      return { operationId, args, phase: 'settled' } as never
    },
  }
  const context = bindPluginManagement(manager as never, {
    operationId: 'operation-1',
    unrestricted: false,
    signal: new AbortController().signal,
    authorize: async () => true,
    approve: async () => true,
  })
  const install = { action: 'install' as const, source: '/tmp/plugin-source' }
  const approval = await context.approval(install)
  assert.ok(approval)
  assert.equal(inspected.length, 1, 'source must be inspected before the approval dialog is presented')
  assert.match(approval.reason, /目标插件：plugin-id/)
  assert.match(approval.reason, /版本：1\.0\.0/)
  assert.ok(approval.reason.includes(`内容摘要：${'b'.repeat(64)}`))
  assert.match(approval.target, /plugin-package@1\.0\.0/)
  await context.execute(install)
  assert.equal(inspected.length, 1, 'the inspected snapshot must be reused for execution')
  assert.deepEqual(operations[0]?.expectedInspection, {
    source: inspection.source,
    packageName: inspection.packageName,
    manifest: inspection.manifest,
    contentDigest: inspection.contentDigest,
  })
  assert.equal(operations[0]?.hasRecord, false, 'install must not bind renderer-supplied pluginId to an old record')

  const enable = { action: 'enable' as const, pluginId: 'plugin-package@local' }
  const enableApproval = await context.approval(enable)
  assert.ok(enableApproval)
  assert.match(enableApproval.reason, /当前已安装：plugin-package@1\.0\.0/)
  await context.execute(enable)
  assert.deepEqual(operations[1]?.expectedRecord, record)
  assert.equal(inspected.length, 1, 'non-inspecting actions must not start package inspection')
})
