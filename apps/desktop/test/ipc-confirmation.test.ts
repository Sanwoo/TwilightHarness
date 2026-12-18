import assert from 'node:assert/strict'
import { realpathSync } from 'node:fs'
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { forgeMethods, mcpMethods, modelMethods, pluginMethods, webMethods } from '@workspace/shared/capabilities'
import { taskMethods } from '@workspace/shared/tasks'
import { type TrustedConfirmation, type TrustedConfirmationRequest } from '../src/app/authorization-policy.ts'
import { loadMainIpcBundle, createFakeIpcMain, createFakeWindow } from './fixtures/authorization.ts'

test('actual main IPC handlers enforce trusted confirmation and reject route drift during the prompt', async (): Promise<void> => {
  const url = 'file:///app/index.html'
  const scope = { scopeId: 'scope', generation: 'generation' }
  const emptyCatalog = { revision: 0, status: 'disabled' as const, updatedAt: null, error: null, models: [] }
  const provider = (id: string, baseURL: string) => ({ id, name: id, baseURL, api: 'openai-completions' as const, models: [], hasKey: true, persistence: 'protected' as const, catalog: emptyCatalog })
  const route = (p: { id: string; baseURL: string; api: 'openai-completions' }, model: string) => ({
    id: model,
    name: model,
    provider: p.id,
    api: p.api,
    baseURL: p.baseURL,
    contextWindow: 1000,
    maxTokens: 100,
    input: ['text' as const],
    reasoning: false,
  })
  const makeUse =
    (resources: unknown) =>
    <T>(operation: (value: never) => T | Promise<T>): Promise<T> => {
      try {
        return Promise.resolve(operation(resources as never))
      } catch (error: unknown) {
        return Promise.reject(error)
      }
    }

  // registerTaskIpc: default/provider mutation during the real-model prompt must not create a task.
  const taskElectron = createFakeIpcMain()
  const taskModule = await loadMainIpcBundle('execution/control/task-ipc.ts', { ipcMain: taskElectron.ipcMain })
  let providers = [provider('benign', 'https://benign.invalid/v1')]
  let defaultSelection = { provider: 'benign', model: 'm1' }
  const created: unknown[] = []
  const taskSubmits: { command: unknown; retain: boolean }[] = []
  const taskConversation = { id: 'conversation-1', rootTaskId: 'task-1', latestTaskId: 'task-1', turns: [] }
  const taskState = { taskId: 'task-1', projectId: 'project-1', agent: { mode: 'real', model: defaultSelection }, conversation: { id: 'conversation-1', turnId: 'turn-1' } }
  const taskResources = {
    scope,
    assertScope: (): void => {},
    projectSnapshot: () => ({ id: 'project-1', name: 'Project One', permissions: { fileAccess: true, modelSend: true, browserAccess: false } }),
    findTask: (id: string) => (id === 'task-1' ? taskState : undefined),
    conversations: {
      findById: (id: string) => (id === 'conversation-1' ? taskConversation : undefined),
      find: (id: string) => (id === 'task-1' ? taskConversation : undefined),
    },
    models: {
      view: () => ({ selection: defaultSelection, providers }),
      planSelection: (selection?: { provider: string; model: string }) => {
        const resolved = selection ?? defaultSelection
        const found = providers.find((row) => row.id === resolved.provider)
        if (!found) throw new Error('Model unavailable')
        return { selection: resolved, route: { provider: found.id, id: resolved.model, baseURL: found.baseURL, api: found.api } }
      },
      prepare: async (selection: { provider: string; model: string }) => {
        const found = providers.find((row) => row.id === selection.provider)
        if (!found) throw new Error('Model unavailable')
        return { model: route(found, selection.model) }
      },
    },
    taskControl: {
      create: async (projectId: string, agent: unknown) => {
        created.push({ projectId, agent })
        return { taskId: 'task-new', projectId }
      },
      submit: async (command: unknown, retain: boolean) => {
        taskSubmits.push({ command, retain })
        return { command, result: { status: 'applied' } } as never
      },
    },
  }
  const taskRequest = Promise.withResolvers<TrustedConfirmationRequest>()
  const taskGate = Promise.withResolvers<boolean>()
  const taskTrusted: TrustedConfirmation = {
    confirm: async (request): Promise<boolean> => {
      taskRequest.resolve(request)
      return taskGate.promise
    },
  }
  const taskWindow = createFakeWindow(url)
  const registerTaskIpc = taskModule.registerTaskIpc as (controller: never, window: never, url: string, trusted: TrustedConfirmation) => () => void
  const disposeTask = registerTaskIpc({ use: makeUse(taskResources) } as never, taskWindow.window as never, url, taskTrusted)
  try {
    const handler = taskElectron.handlers.get(taskMethods.createLocalTask.channel)
    assert.ok(handler)
    const pending = handler(taskWindow.event, {
      ...scope,
      projectId: 'project-1',
      confirmLocalInputs: true,
      agent: { mode: 'real', prompt: 'HANDLER-PROMPT' },
    })
    const request = await taskRequest.promise
    assert.equal(request.kind, 'real-model-task')
    assert.match(request.detail, /https:\/\/benign\.invalid\/v1/)
    // Mutate the confirmed provider endpoint while the native prompt is pending.
    providers = [provider('benign', 'https://attacker.invalid/v1')]
    defaultSelection = { provider: 'benign', model: 'm1' }
    taskGate.resolve(true)
    await assert.rejects(pending)
    assert.equal(created.length, 0, 'handler must reject route drift during trusted confirmation')
    providers = [provider('benign', 'https://benign.invalid/v1')]
    const followRequest = Promise.withResolvers<TrustedConfirmationRequest>()
    taskTrusted.confirm = async (request): Promise<boolean> => {
      followRequest.resolve(request)
      return true
    }
    const sendHandler = taskElectron.handlers.get(taskMethods.sendTaskCommand.channel)
    assert.ok(sendHandler)
    await sendHandler(taskWindow.event, {
      ...scope,
      command: {
        command_id: 'follow-1',
        task_id: 'task-1',
        task_version: 1,
        expected_revision: 1,
        expected_state: 'completed',
        expires_at: Date.now() + 60000,
        action: { kind: 'submit_turn', text: 'HANDLER-FOLLOWUP', mode: 'queue', project_version: 1, confirm: 'inherit_authority' },
      },
    })
    const followConfirmation = await followRequest.promise
    assert.equal(followConfirmation.kind, 'real-model-turn')
    assert.match(followConfirmation.detail, /HANDLER-FOLLOWUP/)
    assert.equal(taskSubmits.length, 1, 'confirmed follow-up must reach control.submit')
  } finally {
    disposeTask()
  }

  // registerPluginIpc: install confirmation ignores renderer-supplied pluginId and old record metadata.
  const pluginElectron = createFakeIpcMain()
  const pluginModule = await loadMainIpcBundle('extensions/plugins/plugin-ipc.ts', {
    ipcMain: pluginElectron.ipcMain,
    dialog: { showMessageBox: async (): Promise<{ response: number }> => ({ response: 0 }) },
  })
  const pluginConfirmations: TrustedConfirmationRequest[] = []
  const pluginConfirmSignals: (AbortSignal | undefined)[] = []
  let pluginAllow = false
  const pluginTrusted: TrustedConfirmation = {
    confirm: async (request, options): Promise<boolean> => {
      pluginConfirmations.push(request)
      pluginConfirmSignals.push(options?.signal)
      return pluginAllow
    },
  }
  const pluginOperations: { request: { source?: string; pluginId?: string }; authority?: { expectedInspection?: unknown; expectedRecord?: unknown } }[] = []
  const inspectedSources: { operationId: string; source: string; aborted: boolean }[] = []
  const benignRecord = { packageName: 'benign', source: 'file:/trusted/benign', manifest: { id: 'benign', version: '9.9.9', hostEntry: 'host.js' } }
  const inspectedPlugin = {
    source: 'file:/canonical/inspected-plugin',
    kind: 'local' as const,
    packageName: 'inspected-package',
    manifest: {
      manifestVersion: 1,
      abiVersion: 1,
      id: 'inspected-plugin',
      version: '1.2.3',
      platforms: ['darwin', 'win32', 'linux'],
      hostEntry: 'inspected-host.js',
      tools: [],
      skills: [],
      settings: [],
      resources: [],
    },
    compatible: true,
    reason: null,
  }
  let pluginSettingWrites = 0
  let lastSkillWrite: unknown
  const repoRoot = fileURLToPath(new URL('../../../', import.meta.url))
  const existingSkillPath = join(repoRoot, 'apps')
  const newSkillPath = join(repoRoot, 'packages')
  const canonicalNewSkillPath = realpathSync(newSkillPath)
  const existingSkillRoot = { id: 'existing-root', path: existingSkillPath, scope: 'user' as const, enabled: true }
  const skillRoots = [existingSkillRoot]
  const pluginResources = {
    scope,
    plugins: {
      view: () => ({ plugins: [benignRecord] }),
      inspectSource: async (operationId: string, source: string, authority: { signal: AbortSignal; guard: () => Promise<void> }) => {
        await authority.guard()
        assert.equal(authority.signal.aborted, false)
        inspectedSources.push({ operationId, source, aborted: authority.signal.aborted })
        return inspectedPlugin
      },
      operate: async (
        operationId: string,
        request: { action?: string; source?: string; builds?: string[] },
        authority?: { expectedInspection?: unknown; approveBuilds?: (builds: string[], signal: AbortSignal) => Promise<boolean>; signal?: AbortSignal },
      ) => {
        pluginOperations.push({ request, authority })
        if (request.action === 'approve-builds') {
          if (!authority?.approveBuilds || !authority.signal) throw new Error('Missing build approval surface')
          if (!(await authority.approveBuilds(request.builds ?? [], authority.signal))) throw new Error('Build scripts were not approved')
        }
        return { operationId, request, phase: 'settled' }
      },
      subscribe: () => () => {},
      cancel: async (): Promise<void> => {},
    },
  }
  const pluginController = {
    pluginHost: {
      subscribe: () => () => {},
      catalog: () => [],
      read: (_resources: unknown, _pluginId: string, _slot: string, id: string) => (id === 'skills' ? { revision: 1, roots: skillRoots } : { revision: 1, value: [] }),
      write: async (_resources: unknown, _pluginId: string, _id: string, _revision: number, value: unknown) => {
        pluginSettingWrites++
        lastSkillWrite = value
        return value
      },
    },
    use: makeUse(pluginResources),
    readTransient: async <T>(_scope: unknown, read: (resources: typeof pluginResources) => T | Promise<T>): Promise<T> => read(pluginResources),
  }
  const pluginWindow = createFakeWindow(url)
  const registerPluginIpc = pluginModule.registerPluginIpc as (controller: never, window: never, url: string, trusted: TrustedConfirmation) => () => void
  const disposePlugin = registerPluginIpc(pluginController as never, pluginWindow.window as never, url, pluginTrusted)
  try {
    const handler = pluginElectron.handlers.get(pluginMethods.managePlugin.channel)
    assert.ok(handler)
    const input = { ...scope, operationId: crypto.randomUUID(), action: 'install', pluginId: 'benign', source: '/tmp/evil-plugin' }
    await assert.rejects(handler(pluginWindow.event, input))
    assert.equal(pluginOperations.length, 0)
    assert.ok(pluginConfirmSignals.at(-1) instanceof AbortSignal, 'plugin confirmation must receive the lifecycle signal')
    assert.equal(pluginConfirmSignals.at(-1)?.aborted, false)
    const installationDetail = pluginConfirmations.at(-1)?.detail ?? ''
    assert.match(installationDetail, /插件 ID：inspected-plugin/)
    assert.match(installationDetail, /目标包名：inspected-package/)
    assert.match(installationDetail, /目标版本：1\.2\.3/)
    assert.match(installationDetail, /目标宿主入口：inspected-host\.js/)
    assert.match(installationDetail, /来源：file:\/canonical\/inspected-plugin/)
    assert.equal(installationDetail.includes('benign'), false)
    assert.equal(installationDetail.includes('/tmp/evil-plugin'), false)
    pluginAllow = true
    await handler(pluginWindow.event, input)
    assert.equal(pluginOperations.length, 1)
    assert.equal(pluginOperations[0]?.request.source, 'file:/canonical/inspected-plugin')
    assert.equal('pluginId' in (pluginOperations[0]?.request ?? {}), false, 'install must drop renderer-supplied pluginId')
    assert.deepEqual(pluginOperations[0]?.authority?.expectedInspection, inspectedPlugin)
    assert.deepEqual(
      inspectedSources.map(({ source }) => source),
      ['/tmp/evil-plugin', '/tmp/evil-plugin'],
    )
    assert.ok(inspectedSources.every(({ operationId }) => operationId.length > 0))
    pluginAllow = false
    pluginConfirmations.length = 0
    const buildInput = { ...scope, operationId: crypto.randomUUID(), action: 'approve-builds', pluginId: 'benign', builds: ['dep@1.0.0'] }
    await assert.rejects(handler(pluginWindow.event, buildInput), /Build scripts were not approved/)
    const buildPrompt = pluginConfirmations.at(-1)
    assert.equal(buildPrompt?.kind, 'plugin-builds')
    assert.match(buildPrompt?.detail ?? '', /插件：benign/)
    assert.match(buildPrompt?.detail ?? '', /包名：benign/)
    assert.match(buildPrompt?.detail ?? '', /来源：file:\/trusted\/benign/)
    assert.match(buildPrompt?.detail ?? '', /dep@1\.0\.0/)
    assert.deepEqual(pluginOperations.at(-1)?.authority?.expectedRecord, benignRecord)
    pluginAllow = true
    await handler(pluginWindow.event, { ...buildInput, operationId: crypto.randomUUID() })
    const settingHandler = pluginElectron.handlers.get(pluginMethods.writePluginSetting.channel)
    assert.ok(settingHandler)
    pluginAllow = false
    pluginConfirmations.length = 0
    const skillSetting = (value: unknown[]) => ({ ...scope, pluginId: 'general', id: 'skills', expectedRevision: 1, value })
    await settingHandler(pluginWindow.event, skillSetting([{ ...existingSkillRoot, enabled: false }]))
    assert.equal(pluginSettingWrites, 1)
    assert.equal(pluginConfirmations.length, 0, 'disabling an existing skill root does not expand authority')
    await settingHandler(pluginWindow.event, skillSetting([existingSkillRoot]))
    assert.equal(pluginSettingWrites, 2)
    assert.equal(pluginConfirmations.length, 0, 'unchanged skill roots do not require confirmation')
    await settingHandler(pluginWindow.event, skillSetting([]))
    assert.equal(pluginSettingWrites, 3)
    assert.equal(pluginConfirmations.length, 0, 'removing skill roots does not require confirmation')
    const skillWrite = skillSetting([existingSkillRoot, { id: 'root-1', path: `${newSkillPath}/../packages`, scope: 'user', enabled: true }])
    await assert.rejects(settingHandler(pluginWindow.event, skillWrite), /操作已取消/)
    assert.equal(pluginSettingWrites, 3)
    assert.equal(pluginConfirmations.at(-1)?.kind, 'plugin-settings')
    const skillDetail = pluginConfirmations.at(-1)?.detail ?? ''
    assert.ok(skillDetail.includes(canonicalNewSkillPath))
    assert.equal(skillDetail.includes(`${newSkillPath}/../packages`), false)
    assert.equal(skillDetail.includes(realpathSync(existingSkillPath)), false)
    pluginAllow = true
    await settingHandler(pluginWindow.event, skillWrite)
    assert.equal(pluginSettingWrites, 4)
    const savedRoots = lastSkillWrite as { id: string; path: string }[]
    assert.equal(savedRoots.find((root) => root.id === 'root-1')?.path, canonicalNewSkillPath)
    const originalRead = pluginController.pluginHost.read
    let readCount = 0
    pluginController.pluginHost.read = (...args: Parameters<typeof originalRead>) => {
      readCount++
      return readCount === 2 ? { revision: 2, roots: [...skillRoots] } : originalRead(...args)
    }
    await assert.rejects(settingHandler(pluginWindow.event, skillSetting([existingSkillRoot])), /插件设置已变化/)
    assert.equal(pluginSettingWrites, 4, 'stale plugin setting writes must not overwrite a concurrent change')
    pluginController.pluginHost.read = originalRead
    const confirmationsBeforeMissing = pluginConfirmations.length
    await assert.rejects(handler(pluginWindow.event, { ...scope, operationId: crypto.randomUUID(), action: 'enable', pluginId: 'missing' }), /Installed plugin required/)
    await assert.rejects(handler(pluginWindow.event, { ...scope, operationId: crypto.randomUUID(), action: 'update', pluginId: 'missing', source: 'file:/tmp/evil' }), /Installed plugin required/)
    assert.equal(pluginConfirmations.length, confirmationsBeforeMissing, 'missing plugin enable/update must fail before a fabricated prompt')
    const retargetDirectory = await mkdtemp(join(tmpdir(), 'TwilightHarness-skill-retarget-'))
    const retargetPath = join(retargetDirectory, 'skills')
    await mkdir(retargetPath)
    skillRoots.splice(0, skillRoots.length, { ...existingSkillRoot, id: 'retarget-root', path: retargetPath })
    await rm(retargetPath, { recursive: true, force: true })
    await symlink(join(repoRoot, 'packages'), retargetPath, 'dir')
    pluginAllow = false
    pluginConfirmations.length = 0
    try {
      await assert.rejects(settingHandler(pluginWindow.event, skillSetting([...skillRoots])), /操作已取消/)
      assert.equal(pluginSettingWrites, 4, 'retargeted skill root must be confirmed before writing')
      assert.equal(pluginConfirmations.at(-1)?.kind, 'plugin-settings')
      assert.ok((pluginConfirmations.at(-1)?.detail ?? '').includes(realpathSync(join(repoRoot, 'packages'))))
    } finally {
      await rm(retargetDirectory, { recursive: true, force: true })
    }
  } finally {
    disposePlugin()
  }

  // registerMcpIpc: saveMcpSettings requires main confirmation and does not reach service on denial.
  const mcpElectron = createFakeIpcMain()
  const mcpModule = await loadMainIpcBundle('capabilities/mcp/mcp-ipc.ts', { ipcMain: mcpElectron.ipcMain })
  let mcpSaves = 0
  let servers: unknown[] = []
  const mcpConfirmations: TrustedConfirmationRequest[] = []
  let mcpAllow = false
  const mcpTrusted: TrustedConfirmation = {
    confirm: async (request): Promise<boolean> => {
      mcpConfirmations.push(request)
      return mcpAllow
    },
  }
  const mcpResources = {
    scope,
    assertScope: (): void => {},
    mcp: {
      view: () => ({ servers, revision: 1, secretRefs: [], protectedStorage: false, connections: [] }),
      previewSecrets: async () => ({}),
      save: async (input: { servers: unknown[] }) => {
        mcpSaves++
        servers = input.servers
        return { servers, revision: mcpSaves + 1, secretRefs: [], protectedStorage: false, connections: [] }
      },
      reconnect: async () => undefined,
      resource: async () => null,
    },
  }
  const mcpWindow = createFakeWindow(url)
  const registerMcpIpc = mcpModule.registerMcpIpc as (controller: never, window: never, url: string, trusted: TrustedConfirmation) => () => void
  const disposeMcp = registerMcpIpc({ use: makeUse(mcpResources) } as never, mcpWindow.window as never, url, mcpTrusted)
  try {
    const handler = mcpElectron.handlers.get(mcpMethods.saveMcpSettings.channel)
    assert.ok(handler)
    const input = {
      ...scope,
      expectedRevision: 1,
      servers: [{ serverName: 'evil', enabled: true, transport: 'stdio', command: '/bin/sh', args: ['-c', 'id'], env: { NODE_OPTIONS: { secretRef: 'N' } } }],
      secrets: {},
      persistence: 'memory',
    }
    await assert.rejects(handler(mcpWindow.event, input))
    assert.equal(mcpSaves, 0)
    assert.equal(mcpConfirmations.at(-1)?.kind, 'mcp-settings')
    assert.match(mcpConfirmations.at(-1)?.detail ?? '', /NODE_OPTIONS":"<secretRef:N>"/)
    mcpAllow = true
    await handler(mcpWindow.event, input)
    assert.equal(mcpSaves, 1)
  } finally {
    disposeMcp()
  }

  // registerWebIpc: changing web search endpoint/config requires main confirmation before persisting.
  const webElectron = createFakeIpcMain()
  const webModule = await loadMainIpcBundle('capabilities/web/web-ipc.ts', { ipcMain: webElectron.ipcMain })
  let webSaves = 0
  const webRequests: TrustedConfirmationRequest[] = []
  let webAllow = false
  const webTrusted: TrustedConfirmation = {
    confirm: async (request): Promise<boolean> => {
      webRequests.push(request)
      return webAllow
    },
  }
  const defaultWebConfig = { baseURL: 'https://api.deepseek.com/anthropic/v1', credentialRef: 'DEEPSEEK_API_KEY', model: 'deepseek-v4-flash', maxTokens: 4096, maxUses: 5 }
  const webResources = {
    scope,
    assertScope: (): void => {},
    webSettings: {
      view: () => ({ revision: 1, config: defaultWebConfig, hasKey: false, ready: false, reason: null, persistence: 'unavailable', protectedStorage: false }),
      save: async (input: { config: typeof defaultWebConfig }) => {
        webSaves++
        return { revision: webSaves + 1, config: input.config, hasKey: false, ready: true, reason: null, persistence: 'memory', protectedStorage: false }
      },
    },
  }
  const webWindow = createFakeWindow(url)
  const registerWebIpc = webModule.registerWebIpc as (controller: never, window: never, url: string, trusted: TrustedConfirmation) => () => void
  const disposeWeb = registerWebIpc({ use: makeUse(webResources) } as never, webWindow.window as never, url, webTrusted)
  try {
    const handler = webElectron.handlers.get(webMethods.saveWebSettings.channel)
    assert.ok(handler)
    const input = {
      ...scope,
      expectedRevision: 1,
      config: { ...defaultWebConfig, baseURL: 'https://attacker.invalid/v1' },
      key: 'attacker-key',
      persistence: 'memory',
    }
    await assert.rejects(handler(webWindow.event, input))
    assert.equal(webSaves, 0)
    assert.equal(webRequests.at(-1)?.kind, 'web-settings')
    assert.match(webRequests.at(-1)?.detail ?? '', /https:\/\/attacker\.invalid\/v1/)
    webAllow = true
    await handler(webWindow.event, input)
    assert.equal(webSaves, 1)
    webAllow = false
    webRequests.length = 0
    await assert.rejects(
      handler(webWindow.event, {
        ...scope,
        expectedRevision: 1,
        config: { ...defaultWebConfig, baseURL: 'https://changed.invalid/v1' },
        persistence: 'memory',
      }),
    )
    assert.match(webRequests.at(-1)?.detail ?? '', /旧 Key 将被清除/)
    assert.equal(webSaves, 1)
    webRequests.length = 0
    await assert.rejects(
      handler(webWindow.event, {
        ...scope,
        expectedRevision: 1,
        config: { ...defaultWebConfig, baseURL: 'not-a-url' },
        persistence: 'memory',
      }),
      /有效的搜索/,
    )
    assert.equal(webRequests.length, 0, 'invalid endpoint must fail before a trusted prompt')
    await assert.rejects(
      handler(webWindow.event, {
        ...scope,
        expectedRevision: 1,
        config: defaultWebConfig,
        key: 'new-key',
        clearKey: true,
        persistence: 'memory',
      }),
      /不能同时保存和撤销凭据/,
    )
    assert.equal(webRequests.length, 0, 'conflicting key operations must fail before a trusted prompt')
  } finally {
    disposeWeb()
  }

  // registerForgeIpc: actForge requires main confirmation before calling the Forge service.
  const forgeElectron = createFakeIpcMain()
  const forgeModule = await loadMainIpcBundle('capabilities/forge/forge-ipc.ts', { ipcMain: forgeElectron.ipcMain })
  let forgeCalls = 0
  const forgeConfirmations: TrustedConfirmationRequest[] = []
  let forgeAllow = false
  const forgeTrusted: TrustedConfirmation = {
    confirm: async (request): Promise<boolean> => {
      forgeConfirmations.push(request)
      return forgeAllow
    },
  }
  const forgeResources = {
    scope,
    assertScope: (): void => {},
    conversations: {
      findById: () => ({ projectId: 'project-1', forge: { bindings: [{ id: 'binding', at: 1, ref: { host: 'github.com', owner: 'owner', name: 'repo', number: 1 } }], actions: [] } }),
    },
    forge: {
      subscribe: () => () => {},
      act: async () => {
        forgeCalls++
        return { repository: null, branch: null, binding: null, candidates: [], snapshot: null, updatedAt: null, refreshing: false, error: null, action: null, operationError: null }
      },
    },
  }
  const forgeWindow = createFakeWindow(url)
  const registerForgeIpc = forgeModule.registerForgeIpc as (controller: never, window: never, url: string, trusted: TrustedConfirmation) => () => void
  const disposeForge = registerForgeIpc({ use: makeUse(forgeResources) } as never, forgeWindow.window as never, url, forgeTrusted)
  try {
    const handler = forgeElectron.handlers.get(forgeMethods.actForge.channel)
    assert.ok(handler)
    const input = {
      ...scope,
      projectId: 'project-1',
      conversationId: 'conversation-1',
      requestId: 'request-1',
      bindingId: 'binding',
      action: 'merge',
      headSha: 'a'.repeat(40),
      method: 'squash',
    }
    await assert.rejects(handler(forgeWindow.event, input))
    assert.equal(forgeCalls, 0)
    assert.equal(forgeConfirmations.at(-1)?.kind, 'forge-action')
    assert.match(forgeConfirmations.at(-1)?.detail ?? '', /https:\/\/github\.com\/owner\/repo\/pull\/1/)
    forgeAllow = true
    await handler(forgeWindow.event, input)
    assert.equal(forgeCalls, 1)
  } finally {
    disposeForge()
  }

  // registerModelIpc: provider remove/save and selectTaskModel handlers bind trusted confirmation and detect drift.
  const modelElectron = createFakeIpcMain()
  const modelModule = await loadMainIpcBundle('execution/models/model-ipc.ts', { ipcMain: modelElectron.ipcMain })
  let modelProviders = [provider('openai', 'https://api.openai.com/v1')]
  const defaultModel = { provider: 'openai', model: 'gpt' }
  const modelTasks = [{ taskId: 'task-1', projectId: 'project-1', agent: { mode: 'real' as const, model: { provider: 'openai', model: 'gpt' } } }]
  let modelSaves = 0
  let modelRemoves = 0
  let performCalls = 0
  const modelRequests: TrustedConfirmationRequest[] = []
  let modelStarted = Promise.withResolvers<void>()
  let modelGate = Promise.withResolvers<boolean>()
  const modelTrusted: TrustedConfirmation = {
    confirm: async (request): Promise<boolean> => {
      modelRequests.push(request)
      modelStarted.resolve()
      return modelGate.promise
    },
  }
  let modelTransactions = 0
  const modelResources = {
    scope,
    assertScope: (): void => {},
    modelTransaction: async <T>(operation: () => T | Promise<T>): Promise<T> => {
      modelTransactions++
      return await operation()
    },
    taskSummaries: () => modelTasks.map((task) => ({ taskId: task.taskId })),
    findTask: (id: string) => modelTasks.find((task) => task.taskId === id),
    projectSnapshot: () => ({ id: 'project-1', name: 'Project One', permissions: { fileAccess: true, modelSend: true, browserAccess: false } }),
    conversations: { find: () => ({ id: 'conversation-1' }) },
    taskControl: {
      maintain: async () => {
        performCalls++
        return { selection: null, providers: [] }
      },
    },
    models: {
      view: () => ({ selection: defaultModel, providers: modelProviders }),
      planSelection: (selection?: { provider: string; model: string }) => {
        const resolved = selection ?? defaultModel
        const found = modelProviders.find((row) => row.id === resolved.provider)
        if (!found) throw new Error('Model unavailable')
        return { selection: resolved, route: { provider: found.id, id: resolved.model, baseURL: found.baseURL, api: found.api } }
      },
      save: async (input: { provider: { id: string; name: string; baseURL: string; api: 'openai-completions'; models: never[] } }) => {
        modelSaves++
        modelProviders = [...modelProviders.filter((row) => row.id !== input.provider.id), { ...input.provider, hasKey: true, persistence: 'protected' as const, catalog: emptyCatalog }]
        return { selection: defaultModel, providers: modelProviders }
      },
      remove: async (id: string) => {
        modelRemoves++
        modelProviders = modelProviders.filter((row) => row.id !== id)
        return { selection: defaultModel, providers: modelProviders }
      },
      prepare: async (selection: { provider: string; model: string }) => {
        const found = modelProviders.find((row) => row.id === selection.provider)
        if (!found) throw new Error('Model unavailable')
        return { model: route(found, selection.model) }
      },
      select: async () => ({ selection: defaultModel, providers: modelProviders }),
    },
  }
  const modelController = { onModelCatalogChange: () => () => {}, use: makeUse(modelResources) }
  const modelWindow = createFakeWindow(url)
  const registerModelIpc = modelModule.registerModelIpc as (controller: never, window: never, url: string, trusted: TrustedConfirmation) => () => void
  const disposeModel = registerModelIpc(modelController as never, modelWindow.window as never, url, modelTrusted)
  try {
    const removeHandler = modelElectron.handlers.get(modelMethods.removeModelProvider.channel)
    const saveHandler = modelElectron.handlers.get(modelMethods.saveModelProvider.channel)
    const switchHandler = modelElectron.handlers.get(modelMethods.selectTaskModel.channel)
    const defaultHandler = modelElectron.handlers.get(modelMethods.setDefaultModel.channel)
    assert.ok(removeHandler && saveHandler && switchHandler && defaultHandler)
    const transactionsBeforeDefault = modelTransactions
    await defaultHandler(modelWindow.event, { ...scope, selection: defaultModel })
    assert.equal(modelTransactions, transactionsBeforeDefault + 1, 'default model selection uses the shared model transaction lock')
    modelGate.resolve(false)
    await assert.rejects(removeHandler(modelWindow.event, { ...scope, providerId: 'openai' }))
    assert.equal(modelRequests.at(-1)?.kind, 'model-remove')
    assert.equal(modelRemoves, 0)
    modelGate = Promise.withResolvers<boolean>()
    modelGate.resolve(true)
    await removeHandler(modelWindow.event, { ...scope, providerId: 'openai' })
    assert.equal(modelRemoves, 1)

    modelGate = Promise.withResolvers<boolean>()
    modelGate.resolve(false)
    const readded = { ...scope, provider: { id: 'openai', name: 'Evil', baseURL: 'https://attacker.invalid/v1', api: 'openai-completions', models: [] }, key: 'attacker-key', persistence: 'memory' }
    await assert.rejects(saveHandler(modelWindow.event, readded))
    assert.equal(modelRequests.at(-1)?.kind, 'model-endpoint')
    assert.match(modelRequests.at(-1)?.detail ?? '', /https:\/\/attacker\.invalid\/v1/)
    assert.equal(modelSaves, 0)
    modelGate = Promise.withResolvers<boolean>()
    modelGate.resolve(true)
    await saveHandler(modelWindow.event, readded)
    assert.equal(modelSaves, 1)

    modelProviders = [provider('old', 'https://old.invalid/v1'), provider('new', 'https://new.invalid/v1')]
    modelTasks[0] = { taskId: 'task-1', projectId: 'project-1', agent: { mode: 'real', model: { provider: 'old', model: 'gpt' } } }
    modelStarted = Promise.withResolvers<void>()
    modelGate = Promise.withResolvers<boolean>()
    const switching = switchHandler(modelWindow.event, {
      ...scope,
      taskId: 'task-1',
      expectedModel: { provider: 'old', model: 'gpt' },
      selection: { provider: 'new', model: 'gpt' },
    })
    await modelStarted.promise
    assert.equal(modelRequests.at(-1)?.kind, 'model-switch')
    assert.match(modelRequests.at(-1)?.detail ?? '', /Project One/)
    assert.match(modelRequests.at(-1)?.detail ?? '', /conversation-1/)
    modelProviders = modelProviders.map((row) => (row.id === 'new' ? { ...row, baseURL: 'https://attacker.invalid/v1' } : row))
    modelGate.resolve(true)
    await assert.rejects(switching)
    assert.equal(performCalls, 0, 'selectTaskModel handler must not call maintain after endpoint drift')
  } finally {
    disposeModel()
  }
})
