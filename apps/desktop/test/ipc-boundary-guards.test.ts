import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rename, rm, symlink } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import type { IpcMainInvokeEvent } from 'electron'
import { builtinMethods, nativeMethods, pluginMethods } from '@workspace/shared/capabilities'
import { localMethods, type LocalScopeInput } from '@workspace/shared/shell'
import { operationApprovalMethods, type ApprovalPolicyFact } from '@workspace/shared/tasks'
import { type TrustedConfirmation, type TrustedConfirmationRequest } from '../src/kernel/policy/index.ts'
import { LocalOperationError } from '../src/storage/local-error.ts'
import { createLocalTaskGuarded, saveMcpSettingsGuarded } from '../src/app/privileged-actions/index.ts'
import { operationApprovals } from '../src/execution/approvals/operation-approvals.ts'
import { createFakeModel } from '../src/execution/models/pi-model.ts'
import { createPiBroker } from '../src/execution/agent/pi-broker.ts'
import { createPiRuntimeHost, releasePiAgent } from '../src/execution/runtime/pi-agent-runtime.ts'
import { createSession, forkSession } from '../src/sessions/session-manager.ts'
import { createForkTask } from '../src/sessions/session-fork.ts'
import { createPiFixture } from './fixtures/pi.ts'
import { createTestProject } from './fixtures/projects.ts'
import { openInboxProfile } from './fixtures/inbox.ts'
import { loadMainIpcBundle, createFakeIpcMain, createFakeWindow, createTrustedRecorder } from './fixtures/authorization.ts'

const pluginInspection = {
  source: 'file:/canonical/plugin',
  kind: 'local' as const,
  packageName: 'plugin-pkg',
  manifest: {
    manifestVersion: 2,
    id: 'plugin-id',
    name: 'plugin-pkg',
    version: '1.0.0',
    format: 'portable' as const,
    skills: [],
  },
  compatible: true,
  reason: null,
}

const approvalCancelled = (error: unknown): boolean => {
  assert.match(error instanceof Error ? error.message : String(error), /操作已取消/)
  return true
}

test('plugin ipc methods use distinct channels', (): void => {
  const channels = Object.values(pluginMethods).map((method) => method.channel)
  assert.equal(new Set(channels).size, channels.length, 'each plugin ipc method must own a unique channel')
})

test('bridge surface removes self-approval and native consent decisions; main registers no decide channel', async (): Promise<void> => {
  assert.deepEqual(Object.keys(operationApprovalMethods), ['setApprovalPolicy'])
  assert.equal('decideNativeConsent' in nativeMethods, false)
  assert.equal('setNativeOsPermission' in nativeMethods, false)
  assert.equal('requestNativeConsent' in nativeMethods, false)
  assert.equal('revokeNativeConsent' in nativeMethods, false)
  assert.equal('discoverNativeApps' in nativeMethods, false)
  assert.equal('inspectNativeApp' in nativeMethods, false)
  assert.equal('requestNativeOsPermission' in nativeMethods, true)

  const bundled = await build({
    stdin: {
      contents: `export { operationApprovalBridge } from './app/ipc/declarative-preload.ts'
      export { nativeBridge } from './capabilities/native/native-preload.ts'`,
      resolveDir: fileURLToPath(new URL('../src', import.meta.url)),
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    // Worker-only import.meta.url paths are unreachable in this CJS test bundle; avoid noisy esbuild warnings.
    logOverride: { 'empty-import-meta': 'silent' },
  })
  const module = { exports: {} }
  const require = createRequire(import.meta.url)
  runInNewContext(bundled.outputFiles[0]!.text, {
    TextEncoder,
    TextDecoder,
    module,
    exports: module.exports,
    require: (name: string): unknown =>
      name === 'electron'
        ? {
            ipcRenderer: {
              invoke: async (): Promise<never> => {
                throw new Error('Hijacked renderer must not reach a removed bridge method')
              },
              on: (): void => {},
              removeListener: (): void => {},
            },
          }
        : require(name),
  })
  const bridges = module.exports as { operationApprovalBridge: Record<string, unknown>; nativeBridge: Record<string, unknown> }
  assert.equal(typeof bridges.operationApprovalBridge.setApprovalPolicy, 'function')
  assert.equal(bridges.operationApprovalBridge.decideOperationApproval, undefined)
  assert.equal(bridges.nativeBridge.decideNativeConsent, undefined)
  assert.equal(bridges.nativeBridge.setNativeOsPermission, undefined)
  assert.equal(bridges.nativeBridge.requestNativeConsent, undefined)
  assert.equal(bridges.nativeBridge.revokeNativeConsent, undefined)
  assert.equal(bridges.nativeBridge.discoverNativeApps, undefined)
  assert.equal(bridges.nativeBridge.inspectNativeApp, undefined)
  assert.equal(typeof bridges.nativeBridge.requestNativeOsPermission, 'function')

  const fixture = await createPiFixture()
  const task = fixture.current()
  const conversationId = task.agent!.sessionId
  await operationApprovals(fixture.resources).initialize(task, conversationId, false)
  const policy: ApprovalPolicyFact | undefined = operationApprovals(fixture.resources).policy(task.taskId, conversationId)
  assert.ok(policy)
  const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>>()
  const ipcModule = await build({
    entryPoints: [fileURLToPath(new URL('../src/execution/approvals/operation-approval-ipc.ts', import.meta.url))],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    // Worker-only import.meta.url paths are unreachable in this CJS test bundle; avoid noisy esbuild warnings.
    logOverride: { 'empty-import-meta': 'silent' },
  })
  const ipcMapped = { exports: {} }
  runInNewContext(ipcModule.outputFiles[0]!.text, {
    URL,
    TextEncoder,
    TextDecoder,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    module: ipcMapped,
    exports: ipcMapped.exports,
    require: (name: string): unknown =>
      name === 'electron'
        ? {
            ipcMain: {
              handle: (channel: string, listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>): void => {
                handlers.set(channel, listener)
              },
              removeHandler: (channel: string): void => {
                handlers.delete(channel)
              },
            },
          }
        : require(name),
  })
  const url = 'file:///app/index.html'
  const frame = { url }
  const contents = {
    mainFrame: frame,
    getURL: (): string => url,
    isDestroyed: (): boolean => false,
    on: (): void => {},
    removeListener: (): void => {},
  }
  const window = { isDestroyed: (): boolean => false, webContents: contents }
  const event = { sender: contents, senderFrame: frame } as unknown as IpcMainInvokeEvent
  let allow = false
  const { requests: confirmationRequests, trusted } = createTrustedRecorder(() => allow)
  const scopedResources = {
    ...fixture.resources,
    assertScope: (candidate: { scopeId: string; generation: string }): void => {
      if (candidate.scopeId !== fixture.resources.scope.scopeId || candidate.generation !== fixture.resources.scope.generation) throw new Error('Stale approval scope')
    },
  }
  const controller = { use: <T>(operation: (value: typeof scopedResources) => T | Promise<T>): Promise<T> => Promise.resolve(operation(scopedResources)) } as never
  const { registerOperationApprovalIpc } = ipcMapped.exports as {
    registerOperationApprovalIpc: (controller: never, window: never, url: string, trusted: TrustedConfirmation, options?: { allowFakeModel: boolean }) => () => Promise<void>
  }
  const dispose = registerOperationApprovalIpc(controller, window as never, url, trusted, { allowFakeModel: true })
  try {
    assert.equal(handlers.has('operation-approval:decide'), false, 'obsolete self-approval channel must not be registered')
    const policyHandler = handlers.get(operationApprovalMethods.setApprovalPolicy.channel)
    assert.ok(policyHandler)
    const input = {
      ...fixture.resources.scope,
      projectId: task.projectId,
      conversationId,
      sessionId: conversationId,
      expectedPolicyId: policy.id,
      policy: 'never' as const,
    }
    await assert.rejects(policyHandler(event, input), approvalCancelled)
    assert.equal(confirmationRequests.at(-1)?.kind, 'approval-policy')
    assert.equal(operationApprovals(fixture.resources).policy(task.taskId, conversationId)?.policy, 'ask')
    allow = true
    const applied = (await policyHandler(event, input)) as ApprovalPolicyFact
    assert.equal(applied.policy, 'never')
    assert.equal(operationApprovals(fixture.resources).policy(task.taskId, conversationId)?.policy, 'never')
  } finally {
    await dispose()
  }
  assert.equal(handlers.size, 0)
})

test('cancelling a plugin operation aborts its pending trusted confirmation before operate', async (): Promise<void> => {
  const pluginElectron = createFakeIpcMain()
  const module = await loadMainIpcBundle('extensions/plugins/plugin-ipc.ts', {
    ipcMain: pluginElectron.ipcMain,
    dialog: { showMessageBox: async (): Promise<{ response: number }> => ({ response: 0 }) },
  })
  const url = 'file:///app/index.html'
  const scope = { scopeId: 'scope', generation: 'generation' }
  const inspection = pluginInspection
  let inspectCalls = 0
  let operateCalls = 0
  let cancelCalls = 0
  let useUnavailable = false
  let started = Promise.withResolvers<void>()
  let confirmSignal: AbortSignal | undefined
  const trusted: TrustedConfirmation = {
    confirm: (_request, options) => {
      confirmSignal = options?.signal
      started.resolve()
      return new Promise<boolean>((resolve) => {
        if (options?.signal?.aborted) {
          resolve(false)
          return
        }
        options?.signal?.addEventListener('abort', () => resolve(false), { once: true })
      })
    },
  }
  const plugins = {
    view: () => ({ plugins: [] }),
    inspectSource: async () => {
      inspectCalls++
      return inspection
    },
    operate: async () => {
      operateCalls++
      return { operationId: 'unused', phase: 'settled' }
    },
    subscribe: () => () => {},
    cancel: async () => {
      cancelCalls++
    },
  }
  const resources = { scope, plugins }
  const controller = {
    builtin: {
      subscribe: () => () => {},
      catalog: () => [],
      readSetting: () => null,
      readResource: () => [],
      writeSetting: async () => null,
    },
    use: async <T>(operation: (value: typeof resources) => T | Promise<T>): Promise<T> => {
      if (useUnavailable) throw new LocalOperationError('Profile lifecycle requires recovery or shutdown retry')
      return operation(resources)
    },
    readTransient: async <T>(_scope: unknown, read: (value: typeof resources) => T | Promise<T>): Promise<T> => read(resources),
  }
  const pluginWindow = createFakeWindow(url)
  const registerPluginIpc = module.registerPluginIpc as (controller: never, window: never, url: string, trusted: TrustedConfirmation) => () => void
  const dispose = registerPluginIpc(controller as never, pluginWindow.window as never, url, trusted)
  try {
    const manageHandler = pluginElectron.handlers.get(pluginMethods.managePlugin.channel)
    const cancelHandler = pluginElectron.handlers.get(pluginMethods.cancelPluginOperation.channel)
    assert.ok(manageHandler && cancelHandler)
    const operationId = crypto.randomUUID()
    const pending = manageHandler(pluginWindow.event, { ...scope, operationId, action: 'install', source: '/tmp/plugin' })
    await started.promise
    assert.equal(confirmSignal?.aborted, false)
    await cancelHandler(pluginWindow.event, { ...scope, operationId })
    await assert.rejects(pending, approvalCancelled)
    assert.equal(confirmSignal?.aborted, true)
    assert.equal(inspectCalls, 1)
    assert.equal(cancelCalls, 1)
    assert.equal(operateCalls, 0, 'cancel must prevent the confirmed plugin operation from running')
    started = Promise.withResolvers<void>()
    const secondOperationId = crypto.randomUUID()
    const secondPending = manageHandler(pluginWindow.event, { ...scope, operationId: secondOperationId, action: 'install', source: '/tmp/plugin-2' })
    await started.promise
    useUnavailable = true
    await assert.rejects(cancelHandler(pluginWindow.event, { ...scope, operationId: secondOperationId }), /Profile lifecycle/)
    await assert.rejects(secondPending, approvalCancelled)
    assert.equal(confirmSignal?.aborted, true)
    assert.equal(cancelCalls, 1, 'profile failure must not skip the pending prompt abort')
    assert.equal(operateCalls, 0)
  } finally {
    dispose()
  }
})

test('trusted confirmation serializes dialogs, uses cancel as default and resolves aborted requests early', async (): Promise<void> => {
  const dialogs: { message?: string; buttons?: string[]; defaultId?: number; cancelId?: number }[] = []
  const gates = [Promise.withResolvers<{ response: number }>(), Promise.withResolvers<{ response: number }>()]
  let index = 0
  const module = await loadMainIpcBundle('app/trusted-confirmation.ts', {
    dialog: {
      showMessageBox: async (...args: unknown[]) => {
        dialogs.push(args.at(-1) as { message?: string; buttons?: string[]; defaultId?: number; cancelId?: number })
        return gates[index++]!.promise
      },
    },
  })
  const createTrustedConfirmation = module.createTrustedConfirmation as (getWindow: () => unknown) => TrustedConfirmation
  let destroyed = false
  const listeners = new Set<() => void>()
  const parent = {
    isDestroyed: (): boolean => destroyed,
    webContents: { isDestroyed: (): boolean => destroyed },
    isMinimized: (): boolean => false,
    isVisible: (): boolean => true,
    show: (): void => {},
    restore: (): void => {},
    focus: (): void => {},
    once: (event: string, listener: () => void): void => {
      if (event === 'closed') listeners.add(listener)
    },
    removeListener: (event: string, listener: () => void): void => {
      if (event === 'closed') listeners.delete(listener)
    },
  }
  const confirmation = createTrustedConfirmation(() => parent)
  const request = { kind: 'external-link' as const, title: '确认', detail: 'detail', confirmLabel: '允许', cancelLabel: '拒绝' }
  const first = confirmation.confirm({ ...request, message: 'first-message' })
  const queuedAbort = new AbortController()
  const queued = confirmation.confirm({ ...request, message: 'aborted-queued' }, { signal: queuedAbort.signal })
  const second = confirmation.confirm({ ...request, message: 'second-message' })
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(dialogs.length, 1, 'only one native dialog is active at a time')
  assert.equal(dialogs[0]?.message, 'first-message')
  assert.equal(dialogs[0]?.buttons?.join('|'), '允许|拒绝')
  assert.equal(dialogs[0]?.defaultId, 1, 'destructive/cancel button is the default')
  assert.equal(dialogs[0]?.cancelId, 1)
  queuedAbort.abort()
  assert.equal(await queued, false, 'aborting a queued prompt resolves immediately')
  gates[0]!.resolve({ response: 1 })
  assert.equal(await first, false)
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(dialogs.length, 2, 'aborted queued prompt never opens a dialog')
  assert.equal(dialogs[1]?.message, 'second-message')
  gates[1]!.resolve({ response: 0 })
  assert.equal(await second, true)
  assert.equal(await confirmation.confirm({ ...request, message: 'already-aborted' }, { signal: AbortSignal.abort() }), false)
  assert.equal(await createTrustedConfirmation(() => undefined).confirm({ ...request, message: 'parentless' }), false)
  destroyed = true
  assert.equal(await confirmation.confirm({ ...request, message: 'destroyed-parent' }), false)
})

test('trusted confirmation aborts an active dialog when its signal aborts and fails closed on dialog errors', async (): Promise<void> => {
  let mode: 'abort' | 'throw' = 'abort'
  const dialogStarted = Promise.withResolvers<void>()
  const module = await loadMainIpcBundle('app/trusted-confirmation.ts', {
    dialog: {
      showMessageBox: async (_parent: unknown, box: { signal?: AbortSignal }) => {
        dialogStarted.resolve()
        if (mode === 'throw') throw new Error('dialog failed')
        return new Promise<{ response: number }>((_resolve, reject) => {
          box.signal?.addEventListener('abort', () => reject(new Error('dialog aborted')), { once: true })
        })
      },
    },
  })
  const createTrustedConfirmation = module.createTrustedConfirmation as (getWindow: () => unknown) => TrustedConfirmation
  const parent = {
    isDestroyed: (): boolean => false,
    webContents: { isDestroyed: (): boolean => false },
    isMinimized: (): boolean => false,
    isVisible: (): boolean => true,
    show: (): void => {},
    restore: (): void => {},
    focus: (): void => {},
    once: (): void => {},
    removeListener: (): void => {},
  }
  const confirmation = createTrustedConfirmation(() => parent)
  const request = { kind: 'external-link' as const, title: '确认', message: 'm', detail: 'detail', confirmLabel: '允许', cancelLabel: '拒绝' }
  const abort = new AbortController()
  const pending = confirmation.confirm(request, { signal: abort.signal })
  await dialogStarted.promise
  abort.abort()
  assert.equal(await pending, false)
  mode = 'throw'
  assert.equal(await confirmation.confirm(request), false)
})

test('real fork tasks confirm source identity and inherited history and enforce model-send authorization', async (): Promise<void> => {
  const { openInboxProfile } = await import('./fixtures/inbox.ts')
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-fork-confirmation-'))
  const opened = await openInboxProfile(directory)
  let sourceSessionId: string | undefined
  try {
    const { project } = await createTestProject(opened.resources, directory, 'Fork')
    const sourceSession = await createSession(opened.resources, { ...opened.resources.scope, projectId: project.id })
    const { taskId } = await opened.controller.create(project.id, { mode: 'fake', prompt: 'Initial input' }, undefined, undefined, sourceSession.id)
    const task = opened.resources.readTask(taskId)
    const abort = new AbortController()
    const broker = createPiBroker({ resources: opened.resources, task, admit: async (): Promise<void> => {}, signal: abort.signal })
    await createPiRuntimeHost({
      mode: 'fake',
      signal: abort.signal,
      request: broker.handle,
      stream: createFakeModel([{ text: 'Completed fork source' }]),
      partial: (): void => {},
    }).run()
    await broker.close()
    const done = opened.resources.readTask(taskId)
    assert.equal(done.phase, 'completed')
    sourceSessionId = done.agent?.sessionId
    const forkBase = {
      ...opened.resources.scope,
      projectId: project.id,
      conversationId: done.conversation!.id,
      taskId,
      taskVersion: done.version,
      attempt: done.attempt,
    }
    const fakeForkRequest = { ...forkBase, requestId: crypto.randomUUID() }
    await assert.rejects(forkSession(opened.resources, fakeForkRequest), /演示会话仅用于开发与测试，不能作为分支来源/)
    const fakeFork = await forkSession(opened.resources, fakeForkRequest, { allowFakeModel: true })
    await assert.rejects(forkSession(opened.resources, fakeForkRequest), /演示会话仅用于开发与测试，不能作为分支来源/)
    await assert.rejects(
      createForkTask(opened.resources, project.id, fakeFork.id, { mode: 'real', prompt: 'Direct fake fork', model: { provider: 'local', model: 'm' } }, opened.resources.revision(), undefined),
      /演示会话仅用于开发与测试，不能作为分支来源/,
    )
    const snapshot = opened.resources.snapshot()
    await opened.resources.permissions({
      ...opened.resources.scope,
      projectId: project.id,
      expectedRevision: snapshot.revision,
      permissions: { ...snapshot.projects.find((row): boolean => row.id === project.id)!.permissions, modelSend: true },
    })
    const provider = {
      id: 'local',
      name: 'Local',
      baseURL: 'https://local.invalid/v1',
      api: 'openai-completions' as const,
      models: [{ id: 'm', name: 'Model M', contextWindow: 4096, maxTokens: 256, input: ['text' as const], reasoning: false }],
    }
    await opened.resources.models.save({ ...opened.resources.scope, provider, key: 'local-key' })
    const requests: TrustedConfirmationRequest[] = []
    let allow = false
    const trusted: TrustedConfirmation = {
      confirm: async (request): Promise<boolean> => {
        requests.push(request)
        return allow
      },
    }
    const controller = { use: async <T>(operation: (value: typeof opened.resources) => T | Promise<T>): Promise<T> => operation(opened.resources) }
    await assert.rejects(
      createLocalTaskGuarded(controller as never, trusted, {
        ...opened.resources.scope,
        projectId: project.id,
        confirmLocalInputs: true,
        forkId: fakeFork.id,
        agent: { prompt: 'Fake fork' },
      }),
      /演示会话不能作为正式任务的分支来源/,
    )
    assert.equal(requests.length, 0, 'legacy test-harness forks must not reach a real-model confirmation')
    // Rebind the completed source to a real model before exercising formal fork confirmation.
    await opened.resources.updateTask(taskId, (saved) => ({ ...saved, agent: { ...saved.agent!, mode: 'real', model: { provider: 'local', model: 'm' } } }))
    const realDone = opened.resources.readTask(taskId)
    const realBase = { ...forkBase, taskVersion: realDone.version, attempt: realDone.attempt }
    const realFork = await forkSession(opened.resources, { ...realBase, requestId: crypto.randomUUID() })
    const deniedFork = await forkSession(opened.resources, { ...realBase, requestId: crypto.randomUUID() })
    const beforeReal = opened.resources.listTasks().length
    const realInput = {
      ...opened.resources.scope,
      projectId: project.id,
      confirmLocalInputs: true as const,
      forkId: realFork.id,
      agent: { prompt: 'Real fork prompt', model: { provider: 'local', model: 'm' } },
    }
    await assert.rejects(createLocalTaskGuarded(controller as never, trusted, realInput), /操作已取消/)
    assert.equal(opened.resources.listTasks().length, beforeReal)
    assert.equal(requests.length, 1)
    assert.equal(requests.at(-1)?.kind, 'real-model-task')
    assert.match(requests.at(-1)?.detail ?? '', new RegExp(`分支来源会话：Initial input（${done.conversation!.id}）`))
    assert.match(requests.at(-1)?.detail ?? '', new RegExp(`分支来源轮次：${taskId} · 版本 1 · 尝试 1 · 截点 \\d+\\n`))
    assert.match(requests.at(-1)?.detail ?? '', /继承分支历史上下文：\d+ 条消息，\d+ 字节/)
    allow = true
    const realCreated = await createLocalTaskGuarded(controller as never, trusted, realInput)
    assert.equal(requests.length, 2)
    const realTask = opened.resources.findTask(realCreated.taskId)
    assert.equal(realTask?.agent?.mode, 'real')
    assert.equal(realTask?.authorization?.modelSend, true)
    assert.deepEqual(realTask?.agent?.model, { provider: 'local', model: 'm' })
    const current = opened.resources.snapshot()
    await opened.resources.permissions({
      ...opened.resources.scope,
      projectId: project.id,
      expectedRevision: current.revision,
      permissions: { ...current.projects.find((row): boolean => row.id === project.id)!.permissions, modelSend: false },
    })
    const count = opened.resources.listTasks().length
    await assert.rejects(createLocalTaskGuarded(controller as never, trusted, { ...realInput, forkId: deniedFork.id }), /Model send is not authorized/)
    assert.equal(requests.length, 2, 'revoked model send must fail before any confirmation prompt')
    assert.equal(opened.resources.listTasks().length, count)
    const imageContext = opened.resources.writeArtifact(
      { ...opened.resources.scope, projectId: project.id },
      Buffer.from(JSON.stringify([{ role: 'user', content: [{ type: 'image', data: 'image-bytes', mimeType: 'image/png' }], timestamp: 1 }])),
    )
    await opened.resources.updateTask(taskId, (saved) => ({
      ...saved,
      messages: [],
      agent: { ...saved.agent!, context: [imageContext], checkpointMessages: 0 },
    }))
    const imageDone = opened.resources.readTask(taskId)
    const imageFork = await forkSession(opened.resources, { ...forkBase, taskVersion: imageDone.version, attempt: imageDone.attempt, requestId: crypto.randomUUID() })
    const imageSnapshot = opened.resources.snapshot()
    await opened.resources.permissions({
      ...opened.resources.scope,
      projectId: project.id,
      expectedRevision: imageSnapshot.revision,
      permissions: { ...imageSnapshot.projects.find((row): boolean => row.id === project.id)!.permissions, modelSend: true },
    })
    const beforeImage = opened.resources.listTasks().length
    await assert.rejects(
      createLocalTaskGuarded(controller as never, { confirm: async (): Promise<boolean> => true }, { ...realInput, forkId: imageFork.id, agent: { ...realInput.agent, prompt: 'Image fork prompt' } }),
      /MODEL_IMAGE_UNSUPPORTED/,
    )
    assert.equal(opened.resources.listTasks().length, beforeImage, 'image-bearing forks must fail before task creation')
  } finally {
    if (sourceSessionId) releasePiAgent(sourceSessionId)
    await opened.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('local recovery IPC stays registered, validates scope and delegates to controller.recover', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-local-recover-ipc-'))
  const opened = await openInboxProfile(directory)
  context.after(async (): Promise<void> => {
    await opened.close()
    await rm(directory, { recursive: true, force: true })
  })
  const electron = createFakeIpcMain()
  const module = await loadMainIpcBundle('app/ipc/local-ipc.ts', {
    ipcMain: electron.ipcMain,
    dialog: { showOpenDialog: async (): Promise<{ canceled: boolean; filePaths: string[] }> => ({ canceled: true, filePaths: [] }) },
  })
  const window = createFakeWindow('file:///app/index.html')
  const calls: LocalScopeInput[] = []
  const controller = {
    builtin: opened.resources.builtin,
    onModelCatalogChange: (): (() => void) => () => {},
    use: async <T>(operation: (value: typeof opened.resources) => T | Promise<T>): Promise<T> => operation(opened.resources),
    recover: async (input: LocalScopeInput) => {
      calls.push(input)
      return opened.resources.snapshot()
    },
    activeScheduleCount: (): number => 0,
    resume: async (): Promise<void> => {},
    disconnect: async (): Promise<void> => {},
    verify: async (): Promise<void> => {},
    maintain: async (): Promise<void> => {},
    serial: async <T>(operation: () => Promise<T>): Promise<T> => operation(),
    shutdown: async (): Promise<void> => {},
  }
  const registerLocalIpc = module.registerLocalIpc as (
    controller: never,
    window: never,
    url: string,
    readStream: () => unknown,
    watchStream: () => () => void,
    trusted: TrustedConfirmation,
    options: { allowFakeModel?: boolean },
  ) => () => Promise<void>
  const { trusted } = createTrustedRecorder(() => false)
  const dispose = registerLocalIpc(
    controller as never,
    window.window as never,
    'file:///app/index.html',
    () => null,
    () => () => {},
    trusted,
    { allowFakeModel: true },
  )
  try {
    const handler = electron.handlers.get(localMethods.recoverLocalStorage.channel)
    assert.ok(handler, 'local:recover is registered')
    const scope = { ...opened.resources.scope }
    await assert.rejects(handler(window.event, { ...scope, extra: true }))
    await assert.rejects(handler(window.event, { ...scope, generation: '' }))
    assert.equal(calls.length, 0, 'invalid scope payloads never reach controller.recover')
    const snapshot = (await handler(window.event, scope)) as { scopeId: string; generation: string }
    assert.deepEqual(calls, [scope])
    assert.equal(snapshot.scopeId, scope.scopeId)
    assert.equal(snapshot.generation, scope.generation)
  } finally {
    await dispose()
  }
})

test('native IPC handlers enforce trusted OS permission confirmation, sanitize local errors and dispose', async (): Promise<void> => {
  const status = {
    phase: 'ready' as const,
    platform: 'darwin',
    helper: '',
    signing: 'development-adhoc' as const,
    message: 'Ready',
    os: { accessibility: false, screenRecording: false },
  }
  const { handlers, ipcMain } = createFakeIpcMain()
  const module = await loadMainIpcBundle('capabilities/native/native-ipc.ts', { ipcMain })
  const registerNativeIpc = module.registerNativeIpc as (native: unknown, controller: unknown, window: unknown, url: string, trusted: TrustedConfirmation) => () => Promise<void>
  const { window, event } = createFakeWindow()
  let allow = false
  const { requests, trusted } = createTrustedRecorder(() => allow)
  const permissionCalls: Array<['accessibility' | 'screenRecording', 'request' | 'settings']> = []
  let suspended = 0
  const native = {
    status: async () => status,
    permission: async (permission: 'accessibility' | 'screenRecording', action: 'request' | 'settings') => {
      permissionCalls.push([permission, action])
      return status
    },
    suspend: async (): Promise<void> => {
      suspended++
    },
  }
  const controller = { use: async (operation: (value: unknown) => unknown) => operation({}) }
  const dispose = registerNativeIpc(native, controller, window, 'file:///app/index.html', trusted)
  const permissionHandler = handlers.get(nativeMethods.requestNativeOsPermission.channel)!
  const expectMessage =
    (message: string) =>
    (error: unknown): boolean =>
      typeof error === 'object' && error !== null && 'message' in error && error.message === message
  try {
    assert.equal(handlers.has(nativeMethods.getNativeStatus.channel), true)
    assert.equal(handlers.has('native:consent'), false)
    assert.equal(handlers.has('native:revoke'), false)
    assert.equal(handlers.has('native:inspect'), false)
    assert.equal(handlers.has('native:discover'), false)
    await assert.rejects(permissionHandler(event, { permission: 'accessibility', action: 'request' }), expectMessage('操作已取消。'))
    assert.equal(requests.length, 1)
    assert.equal(requests.at(-1)?.kind, 'native-os-permission')
    assert.equal(permissionCalls.length, 0)
    allow = true
    await permissionHandler(event, { permission: 'screenRecording', action: 'settings' })
    assert.equal(requests.length, 2)
    assert.deepEqual(permissionCalls, [['screenRecording', 'settings']])
  } finally {
    await dispose()
  }
  assert.equal(suspended, 1)
  assert.equal(handlers.has(nativeMethods.requestNativeOsPermission.channel), false)
})

test('MCP settings reject a stdio cwd realpath change while trusted confirmation is open', async (): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-mcp-cwd-drift-'))
  try {
    const work = join(directory, 'work')
    const other = join(directory, 'other')
    const moved = join(directory, 'moved')
    await mkdir(work)
    await mkdir(other)
    const servers: unknown[] = []
    const scope = { scopeId: 'scope', generation: 'generation' }
    let saves = 0
    const resources = {
      scope,
      assertScope: (): void => {},
      mcp: {
        view: () => ({ servers, revision: 1, secretRefs: [], protectedStorage: false, connections: [] }),
        previewSecrets: async () => ({}),
        save: async (input: { servers: unknown[] }) => {
          saves++
          servers.splice(0, servers.length, ...input.servers)
          return { servers, revision: 2, secretRefs: [], protectedStorage: false, connections: [] }
        },
      },
    }
    const controller = { use: async <T>(operation: (value: typeof resources) => T | Promise<T>): Promise<T> => operation(resources) }
    const requests: TrustedConfirmationRequest[] = []
    let swap: (() => Promise<void>) | undefined
    const trusted: TrustedConfirmation = {
      confirm: async (request): Promise<boolean> => {
        requests.push(request)
        const hook = swap
        swap = undefined
        await hook?.()
        return true
      },
    }
    swap = async (): Promise<void> => {
      await rename(work, moved)
      await symlink(other, work, 'dir')
    }
    const input = {
      ...scope,
      expectedRevision: 1,
      servers: [{ serverName: 'cwd-drift', enabled: true, transport: 'stdio' as const, command: '/bin/sh', args: ['-c', 'pwd'], cwd: work, env: {} }],
      secrets: {},
      persistence: 'memory' as const,
    }
    await assert.rejects(saveMcpSettingsGuarded(controller as never, trusted, input), /MCP 工作目录真实路径已变化/)
    assert.equal(requests.length, 1)
    assert.equal(requests[0]?.kind, 'mcp-settings')
    assert.equal(saves, 0, 'a retargeted cwd must not be persisted')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('closing the management window aborts a pending plugin confirmation and cleans up listeners', async (): Promise<void> => {
  const pluginElectron = createFakeIpcMain()
  const module = await loadMainIpcBundle('extensions/plugins/plugin-ipc.ts', {
    ipcMain: pluginElectron.ipcMain,
    dialog: { showMessageBox: async (): Promise<{ response: number }> => ({ response: 0 }) },
  })
  const url = 'file:///app/index.html'
  const scope = { scopeId: 'scope', generation: 'generation' }
  const inspection = pluginInspection
  let allow = false
  let started = Promise.withResolvers<void>()
  let confirmSignal: AbortSignal | undefined
  const trusted: TrustedConfirmation = {
    confirm: (_request, options) => {
      confirmSignal = options?.signal
      started.resolve()
      if (allow) return Promise.resolve(true)
      return new Promise<boolean>((resolve) => {
        if (options?.signal?.aborted) {
          resolve(false)
          return
        }
        options?.signal?.addEventListener('abort', () => resolve(false), { once: true })
      })
    },
  }
  let operateCalls = 0
  let writeCalls = 0
  const plugins = {
    view: () => ({ plugins: [] }),
    inspectSource: async () => inspection,
    operate: async (operationId: string, request: unknown) => {
      operateCalls++
      return { operationId, request, phase: 'settled' }
    },
    subscribe: () => () => {},
    cancel: async (): Promise<void> => {},
  }
  const resources = { scope, plugins }
  const controller = {
    builtin: {
      subscribe: () => () => {},
      catalog: () => [],
      readSetting: () => null,
      readResource: () => [],
      writeSetting: async () => {
        writeCalls++
        return null
      },
    },
    use: async <T>(operation: (value: typeof resources) => T | Promise<T>): Promise<T> => operation(resources),
    readTransient: async <T>(_scope: unknown, read: (value: typeof resources) => T | Promise<T>): Promise<T> => read(resources),
  }
  const pluginWindow = createFakeWindow(url)
  const registerPluginIpc = module.registerPluginIpc as (controller: never, window: never, url: string, trusted: TrustedConfirmation) => () => void
  const dispose = registerPluginIpc(controller as never, pluginWindow.window as never, url, trusted)
  try {
    const manageHandler = pluginElectron.handlers.get(pluginMethods.managePlugin.channel)
    assert.ok(manageHandler)
    const pendingClosed = manageHandler(pluginWindow.event, { ...scope, operationId: crypto.randomUUID(), action: 'install', source: '/tmp/plugin-closed' })
    await started.promise
    assert.equal(pluginWindow.windowListenerCount('closed'), 1)
    assert.equal(pluginWindow.contentsListenerCount('destroyed'), 1)
    pluginWindow.emitWindow('closed')
    await assert.rejects(pendingClosed, /操作已取消/)
    assert.equal(confirmSignal?.aborted, true, 'window close must abort the pending confirmation')
    assert.equal(operateCalls, 0)
    assert.equal(pluginWindow.windowListenerCount('closed'), 0)
    assert.equal(pluginWindow.contentsListenerCount('destroyed'), 0)
    started = Promise.withResolvers<void>()
    const pendingDestroyed = manageHandler(pluginWindow.event, { ...scope, operationId: crypto.randomUUID(), action: 'install', source: '/tmp/plugin-destroyed' })
    await started.promise
    pluginWindow.emitContents('destroyed')
    await assert.rejects(pendingDestroyed, /操作已取消/)
    assert.equal(confirmSignal?.aborted, true, 'webContents destruction must abort the pending confirmation')
    assert.equal(operateCalls, 0)
    assert.equal(pluginWindow.windowListenerCount('closed'), 0)
    assert.equal(pluginWindow.contentsListenerCount('destroyed'), 0)
    started = Promise.withResolvers<void>()
    const pendingCrashed = manageHandler(pluginWindow.event, { ...scope, operationId: crypto.randomUUID(), action: 'install', source: '/tmp/plugin-crashed' })
    await started.promise
    pluginWindow.emitContents('render-process-gone', {}, 1, 'crashed')
    await assert.rejects(pendingCrashed, /操作已取消/)
    assert.equal(confirmSignal?.aborted, true, 'renderer crash must abort the pending confirmation')
    assert.equal(operateCalls, 0)
    assert.equal(pluginWindow.windowListenerCount('closed'), 0)
    assert.equal(pluginWindow.contentsListenerCount('destroyed'), 0)
    assert.equal(pluginWindow.contentsListenerCount('render-process-gone'), 0)
    started = Promise.withResolvers<void>()
    const pendingNavigation = manageHandler(pluginWindow.event, { ...scope, operationId: crypto.randomUUID(), action: 'install', source: '/tmp/plugin-navigation' })
    await started.promise
    pluginWindow.emitContents('did-start-navigation', {}, url, false, true)
    await assert.rejects(pendingNavigation, /操作已取消/)
    assert.equal(confirmSignal?.aborted, true, 'navigation to another document must abort the pending confirmation')
    assert.equal(operateCalls, 0)
    assert.equal(pluginWindow.contentsListenerCount('did-start-navigation'), 0)
    const settingHandler = pluginElectron.handlers.get(builtinMethods.writeBuiltinSetting.channel)
    assert.ok(settingHandler)
    started = Promise.withResolvers<void>()
    const pendingSetting = settingHandler(pluginWindow.event, { ...scope, id: 'browser', expectedRevision: 1, value: true })
    await started.promise
    pluginWindow.emitContents('render-process-gone', {}, 1, 'crashed')
    await assert.rejects(pendingSetting, /操作已取消/)
    assert.equal(confirmSignal?.aborted, true, 'renderer crash must abort a pending setting confirmation')
    assert.equal(writeCalls, 0, 'a crashed renderer must not complete the setting write')
    assert.equal(pluginWindow.contentsListenerCount('render-process-gone'), 0)
    allow = true
    const completed = (await manageHandler(pluginWindow.event, { ...scope, operationId: crypto.randomUUID(), action: 'install', source: '/tmp/plugin-ok' })) as { phase?: string }
    assert.equal(operateCalls, 1)
    assert.equal(completed.phase, 'settled')
    assert.equal(confirmSignal?.aborted, false)
    assert.equal(pluginWindow.windowListenerCount('closed'), 0)
    assert.equal(pluginWindow.contentsListenerCount('destroyed'), 0)
  } finally {
    dispose()
  }
})
