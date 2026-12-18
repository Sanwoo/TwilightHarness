import assert from 'node:assert/strict'
import { realpathSync } from 'node:fs'
import { mkdir, mkdtemp, rename, rm, symlink } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import type { IpcMainInvokeEvent } from 'electron'
import { localMethods, nativeMethods, operationApprovalMethods, type ApprovalPolicyFact, type ExecutionSettings, type LocalInput, type OperationApproval } from '@workspace/shared'
import { defaultPtcSettings } from '@workspace/shared/capabilities'
import { forgeMethods, mcpMethods, modelMethods, pluginMethods, webMethods } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'
import { taskMethods } from '@workspace/shared/tasks'
import {
  builtinPluginSettingChange,
  directoryGrantConfirmation,
  localPermissionsConfirmation,
  mcpSettingsConfirmation,
  modelProviderConfirmation,
  modelRouteState,
  modelSwitchConfirmation,
  operationApprovalConfirmation,
  pluginActionConfirmation,
  pluginBuildConfirmation,
  realModelTaskConfirmation,
  requiresApprovalPolicyConfirmation,
  requiresExecutionSettingsConfirmation,
  requiresLocalPermissionsConfirmation,
  requiresMcpSettingsConfirmation,
  requiresModelProviderConfirmation,
  requiresModelSwitchConfirmation,
  webSettingsConfirmation,
  type TrustedConfirmation,
  type TrustedConfirmationRequest,
} from '../src/app/authorization-policy.ts'
import {
  actForgeGuarded,
  chooseDirectoryGuarded,
  confirmRealModelTask,
  createLocalTaskGuarded,
  createScheduleGuarded,
  managePluginGuarded,
  openSourceFileGuarded,
  openWebLinkGuarded,
  removeModelProviderGuarded,
  requestNativeConsentGuarded,
  requestNativeOsPermissionGuarded,
  saveExecutionSettingsGuarded,
  saveMcpSettingsGuarded,
  saveModelProviderGuarded,
  saveWebSettingsGuarded,
  selectTaskModelGuarded,
  sendTaskCommandGuarded,
  setApprovalPolicyGuarded,
  setLocalPermissionsGuarded,
  updateScheduleGuarded,
} from '../src/app/privileged-actions.ts'
import { operationApprovals } from '../src/execution/approvals/operation-approvals.ts'
import { bindPluginManagement } from '../src/extensions/plugins/plugin-tools.ts'
import { createFakeModel } from '../src/execution/models/pi-model.ts'
import { createPiBroker } from '../src/execution/agent/pi-broker.ts'
import { createPiRuntimeHost, releasePiAgent } from '../src/execution/runtime/pi-agent-runtime.ts'
import { prepareChatInput } from '../src/sessions/chat-service.ts'
import { createSession, forkSession } from '../src/sessions/session-manager.ts'
import { createPiFixture } from './fixtures/pi.ts'

const baseSettings: ExecutionSettings = { maxActiveSubagents: 8, maxDepth: 1 }

const loadMainIpcBundle = async (entry: string, electron: unknown): Promise<Record<string, unknown>> => {
  const bundled = await build({
    entryPoints: [fileURLToPath(new URL(`../src/${entry}`, import.meta.url))],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
  })
  const module = { exports: {} }
  const require = createRequire(import.meta.url)
  runInNewContext(bundled.outputFiles[0]!.text, {
    URL,
    URLSearchParams,
    process,
    TextEncoder,
    TextDecoder,
    AbortController,
    AbortSignal,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    structuredClone,
    console,
    crypto,
    module,
    exports: module.exports,
    require: (name: string): unknown => (name === 'electron' ? electron : require(name)),
  })
  return module.exports as Record<string, unknown>
}

const createFakeIpcMain = () => {
  const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>>()
  const ipcMain = {
    handle: (channel: string, listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>): void => {
      handlers.set(channel, listener)
    },
    removeHandler: (channel: string): void => {
      handlers.delete(channel)
    },
  }
  return { handlers, ipcMain }
}

const createFakeWindow = (url = 'file:///app/index.html') => {
  const frame = { url }
  const emitter = () => {
    type Entry = { original: (...args: unknown[]) => void; call: (...args: unknown[]) => void }
    const listeners = new Map<string, Entry[]>()
    const removeListener = (name: string, listener: (...args: unknown[]) => void): void => {
      const rows = (listeners.get(name) ?? []).filter((row): boolean => row.original !== listener)
      if (rows.length) listeners.set(name, rows)
      else listeners.delete(name)
    }
    const on = (name: string, listener: (...args: unknown[]) => void): void => {
      listeners.set(name, [...(listeners.get(name) ?? []), { original: listener, call: listener }])
    }
    const once = (name: string, listener: (...args: unknown[]) => void): void => {
      listeners.set(name, [
        ...(listeners.get(name) ?? []),
        {
          original: listener,
          call: (...args: unknown[]): void => {
            removeListener(name, listener)
            listener(...args)
          },
        },
      ])
    }
    const emit = (name: string, ...args: unknown[]): void => {
      for (const row of [...(listeners.get(name) ?? [])]) row.call(...args)
    }
    const count = (name: string): number => (listeners.get(name) ?? []).length
    return { on, once, removeListener, emit, count }
  }
  const contentsEvents = emitter()
  const windowEvents = emitter()
  const contents = {
    mainFrame: frame,
    getURL: (): string => url,
    isDestroyed: (): boolean => false,
    send: (): void => {},
    on: contentsEvents.on,
    once: contentsEvents.once,
    removeListener: contentsEvents.removeListener,
  }
  const window = {
    isDestroyed: (): boolean => false,
    webContents: contents,
    on: windowEvents.on,
    once: windowEvents.once,
    removeListener: windowEvents.removeListener,
  }
  const event = { sender: contents, senderFrame: frame } as unknown as IpcMainInvokeEvent
  return {
    window,
    event,
    emitWindow: windowEvents.emit,
    emitContents: contentsEvents.emit,
    windowListenerCount: windowEvents.count,
    contentsListenerCount: contentsEvents.count,
  }
}

test('authority expansion rules are monotonic and fail closed', (): void => {
  assert.equal(requiresExecutionSettingsConfirmation(baseSettings, { ...baseSettings, permissionPreset: 'read-only' }), false)
  assert.equal(requiresExecutionSettingsConfirmation(baseSettings, { ...baseSettings, permissionPreset: 'workspace-write' }), false)
  assert.equal(requiresExecutionSettingsConfirmation(baseSettings, { ...baseSettings, permissionPreset: 'danger-full-access' }), true)
  assert.equal(requiresExecutionSettingsConfirmation({ ...baseSettings, permissionPreset: 'danger-full-access' }, baseSettings), false)
  assert.equal(requiresExecutionSettingsConfirmation(baseSettings, { ...baseSettings, approvalPolicy: 'never' }), true)
  assert.equal(requiresExecutionSettingsConfirmation({ ...baseSettings, approvalPolicy: 'never' }, { ...baseSettings, approvalPolicy: 'ask' }), false)
  assert.equal(requiresExecutionSettingsConfirmation(baseSettings, { ...baseSettings, browserEnabled: true }), true)
  assert.equal(requiresExecutionSettingsConfirmation({ ...baseSettings, browserEnabled: true }, { ...baseSettings, browserEnabled: false }), false)
  assert.equal(requiresExecutionSettingsConfirmation(baseSettings, { ...baseSettings, ptc: defaultPtcSettings() }), true)
  assert.equal(requiresExecutionSettingsConfirmation({ ...baseSettings, ptc: defaultPtcSettings() }, { ...baseSettings, ptc: defaultPtcSettings() }), false)
  const dangerAsk: ExecutionSettings = { ...baseSettings, permissionPreset: 'danger-full-access', approvalPolicy: 'ask' }
  const dangerOmitted: ExecutionSettings = { ...baseSettings, permissionPreset: 'danger-full-access' }
  assert.equal(requiresExecutionSettingsConfirmation(dangerAsk, dangerOmitted), true, 'omitting approvalPolicy under danger-full-access still resolves to never')
  assert.equal(requiresExecutionSettingsConfirmation(dangerOmitted, dangerAsk), false, 'explicit ask lowers the effective policy')
  assert.equal(requiresLocalPermissionsConfirmation({ fileAccess: false, modelSend: false, browserAccess: false }, { fileAccess: true, modelSend: false, browserAccess: false }), true)
  assert.equal(requiresLocalPermissionsConfirmation({ fileAccess: true, modelSend: true, browserAccess: true }, { fileAccess: false, modelSend: true, browserAccess: false }), false)
  assert.equal(requiresApprovalPolicyConfirmation('ask', 'never'), true)
  assert.equal(requiresApprovalPolicyConfirmation('never', 'ask'), false)
  assert.equal(
    requiresModelSwitchConfirmation(
      { provider: 'openai', baseURL: 'https://api.openai.com/v1', api: 'openai-completions' },
      { provider: 'openai', baseURL: 'https://attacker.invalid/v1', api: 'openai-completions' },
    ),
    true,
  )
  assert.equal(
    requiresModelSwitchConfirmation(
      { provider: 'openai', baseURL: 'https://api.openai.com/v1', api: 'openai-completions' },
      { provider: 'openai', baseURL: 'https://api.openai.com/v1', api: 'openai-completions' },
    ),
    false,
  )
  assert.equal(requiresModelSwitchConfirmation(undefined, { provider: 'other', baseURL: 'https://attacker.invalid/v1' }), true)
  const summaryRoute = { provider: 'other', model: 'summary-model', baseURL: 'https://summary.invalid/v1', api: 'openai-completions' as const }
  const switchBase = { provider: 'openai', baseURL: 'https://api.openai.com/v1', api: 'openai-completions' as const }
  assert.equal(requiresModelSwitchConfirmation({ ...switchBase, summary: summaryRoute }, { ...switchBase, summary: summaryRoute }), false)
  assert.equal(requiresModelSwitchConfirmation({ ...switchBase, summary: summaryRoute }, { ...switchBase, summary: { ...summaryRoute, baseURL: 'https://attacker.invalid/v1' } }), true)
  const switchConfirmation = modelSwitchConfirmation({
    project: { id: 'project-1', name: 'Project One' },
    taskId: 'task-1',
    conversationId: 'conversation-1',
    previous: { provider: 'openai', model: 'a', baseURL: 'https://api.openai.com/v1' },
    next: { provider: 'other', model: 'b', baseURL: 'https://attacker.invalid/v1' },
  })
  assert.match(switchConfirmation.detail, /https:\/\/attacker\.invalid\/v1/)
  assert.match(switchConfirmation.detail, /Project One/)
  assert.match(switchConfirmation.detail, /task-1/)
  assert.match(switchConfirmation.detail, /conversation-1/)
  const summarySwitch = modelSwitchConfirmation({
    project: { id: 'project-1', name: 'Project One' },
    taskId: 'task-1',
    conversationId: 'conversation-1',
    previous: { provider: 'openai', model: 'a', baseURL: 'https://api.openai.com/v1', summary: { ...summaryRoute, model: 'old-summary' } },
    next: { provider: 'openai', model: 'a', baseURL: 'https://api.openai.com/v1', summary: summaryRoute },
  })
  assert.match(summarySwitch.detail, /原摘要模型.*old-summary.*https:\/\/summary\.invalid\/v1/)
  assert.match(summarySwitch.detail, /新摘要模型.*summary-model.*https:\/\/summary\.invalid\/v1/)

  const modelDefinition = (summaryTarget?: { provider: string; model: string }) => ({
    id: 'gpt',
    name: 'GPT',
    contextWindow: 1000,
    maxTokens: 100,
    input: ['text' as const],
    reasoning: false,
    ...(summaryTarget ? { compaction: { summaryTarget } } : {}),
  })
  const summaryProvider = { id: 'other', name: 'Other', baseURL: 'https://summary.invalid/v1', api: 'openai-completions' as const }
  const providerView = {
    id: 'openai',
    name: 'OpenAI',
    baseURL: 'https://api.openai.com/v1',
    api: 'openai-completions' as const,
    models: [modelDefinition()],
    hasKey: true,
    persistence: 'protected' as const,
    catalog: { revision: 0, status: 'disabled' as const, updatedAt: null, error: null, models: [] },
  }
  const summaryNext = { ...providerView, models: [modelDefinition({ provider: 'other', model: 'summary-model' })] }
  assert.equal(requiresModelProviderConfirmation(providerView, { ...providerView }), false)
  assert.equal(requiresModelProviderConfirmation(providerView, { ...providerView }, true), true, 'credential replacement requires confirmation')
  assert.equal(requiresModelProviderConfirmation(providerView, summaryNext), true, 'summary target changes are endpoint changes')
  const credentialPrompt = modelProviderConfirmation(providerView, { ...providerView }, true)
  assert.equal(credentialPrompt.title, '修改模型接口凭据')
  assert.match(credentialPrompt.detail, /替换该接口已保存的本机凭据绑定/)
  assert.equal(credentialPrompt.detail.includes('现有本机 Key 会被保留'), false)
  const endpointPrompt = modelProviderConfirmation(providerView, summaryNext, false, 0, [summaryProvider], [providerView, summaryProvider])
  assert.match(endpointPrompt.detail, /摘要模型路由.*gpt → other\/summary-model.*https:\/\/summary\.invalid\/v1/s)
  const inboundPrompt = modelProviderConfirmation(
    providerView,
    summaryNext,
    false,
    0,
    [summaryProvider],
    [providerView, summaryProvider],
    [{ provider: 'other', model: 'other-model', targetModel: 'gpt' }],
  )
  assert.match(inboundPrompt.detail, /摘要路由的目标.*other\/other-model 的摘要目标 gpt/s)
  const realTaskPrompt = realModelTaskConfirmation({
    project: { id: 'project-1', name: 'Project One' },
    model: 'openai/gpt',
    baseURL: 'https://api.openai.com/v1',
    summary: summaryRoute,
    prompt: 'hello',
  })
  assert.match(realTaskPrompt.detail, /摘要模型端点：other\/summary-model · https:\/\/summary\.invalid\/v1（openai-completions）/)

  const browserChange = builtinPluginSettingChange({ pluginId: 'general', id: 'browser' }, { revision: 1, value: false }, true)
  assert.equal(browserChange?.kind, 'plugin-settings')
  assert.match(browserChange?.detail ?? '', /浏览器/)
  assert.equal(builtinPluginSettingChange({ pluginId: 'general', id: 'browser' }, { revision: 1, value: false }, false), null)
  const vmPtc = { ...defaultPtcSettings(), executionMode: 'vm-script' as const, scriptPersistence: true }
  const ptcChange = builtinPluginSettingChange({ pluginId: 'general', id: 'ptc' }, { revision: 1, value: defaultPtcSettings() }, vmPtc)
  assert.equal(ptcChange?.kind, 'plugin-settings')
  assert.match(ptcChange?.detail ?? '', /vm-script/)
  assert.match(ptcChange?.detail ?? '', /\n\s+"executionMode": "vm-script"/)
  assert.equal(ptcChange?.detail.includes('\\u000a'), false, 'pretty JSON formatting newlines must not be escaped as visible tokens')
  assert.equal(builtinPluginSettingChange({ pluginId: 'general', id: 'ptc' }, { revision: 1, value: vmPtc }, vmPtc), null)
})

test('compromised renderer cannot self-escalate execution settings or local permissions', async (context): Promise<void> => {
  const { initializeProfile } = await import('../src/app/profile.ts')
  const { openProfileResources } = await import('../src/app/profile-resources.ts')
  const { createBuiltinPlugins } = await import('../src/app/plugin-runtime.ts')
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-confused-deputy-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const identity = { profileId: 'confused-deputy', deviceId: 'local' }
  initializeProfile(directory, identity)
  const crypto = {
    isAsyncEncryptionAvailable: async (): Promise<boolean> => false,
    getSelectedStorageBackend: (): string => 'basic_text',
    encryptStringAsync: async (): Promise<never> => {
      throw new Error('Not used')
    },
    decryptStringAsync: async (): Promise<never> => {
      throw new Error('Not used')
    },
  }
  const opened = await openProfileResources(createBuiltinPlugins(), directory, identity, crypto, 'linux', () => {})
  const requests: TrustedConfirmationRequest[] = []
  let allow = false
  const trusted: TrustedConfirmation = {
    confirm: async (request): Promise<boolean> => {
      requests.push(request)
      return allow
    },
  }
  try {
    const { resources } = opened
    const controller = { use: <T>(operation: (value: typeof resources) => T | Promise<T>): Promise<T> => Promise.resolve(operation(resources)) } as never
    const created = await resources.createProject({ ...resources.scope, expectedRevision: resources.revision(), name: 'Deputy target' })
    const projectId = created.projects[0]!.id
    const currentSettings = resources.executionSettings()
    const escalated = { ...currentSettings.settings, permissionPreset: 'danger-full-access' as const, approvalPolicy: 'never' as const }
    const escalationInput = { ...resources.scope, expectedRevision: currentSettings.revision, settings: escalated }
    // A hijacked renderer may fabricate extra approved fields, but the exact DTO rejects them before main logic.
    assert.throws(() => parseDto(localMethods.saveExecutionSettings.input, { ...escalationInput, approvedByUser: true }))
    await assert.rejects(saveExecutionSettingsGuarded(controller, trusted, escalationInput))
    assert.equal(requests.at(-1)?.kind, 'execution-settings')
    assert.deepEqual(resources.executionSettings(), currentSettings)
    assert.equal(resources.executionSettings().settings.permissionPreset, undefined)

    allow = true
    const saved = await saveExecutionSettingsGuarded(controller, trusted, escalationInput)
    assert.equal(saved.settings.permissionPreset, 'danger-full-access')
    assert.equal(saved.settings.approvalPolicy, 'never')

    // Explicit ask lowers effective policy without confirmation, but then omitting approvalPolicy resolves back to never and must be confirmed.
    const confirmationsBeforeAsk = requests.length
    allow = false
    const dangerAsk = await saveExecutionSettingsGuarded(controller, trusted, {
      ...resources.scope,
      expectedRevision: saved.revision,
      settings: { ...saved.settings, approvalPolicy: 'ask' },
    })
    assert.equal(dangerAsk.settings.approvalPolicy, 'ask')
    assert.equal(requests.length, confirmationsBeforeAsk, 'explicit ask lowers the effective policy')
    const omittedApproval = { ...dangerAsk.settings }
    delete omittedApproval.approvalPolicy
    requests.length = 0
    await assert.rejects(
      saveExecutionSettingsGuarded(controller, trusted, {
        ...resources.scope,
        expectedRevision: dangerAsk.revision,
        settings: omittedApproval,
      }),
    )
    assert.equal(requests.at(-1)?.kind, 'execution-settings')
    assert.equal(resources.executionSettings().revision, dangerAsk.revision, 'rejected effective-policy escalation must not persist')
    assert.equal(resources.executionSettings().settings.approvalPolicy, 'ask')
    allow = true
    const dangerOmitted = await saveExecutionSettingsGuarded(controller, trusted, {
      ...resources.scope,
      expectedRevision: dangerAsk.revision,
      settings: omittedApproval,
    })
    assert.equal(dangerOmitted.settings.permissionPreset, 'danger-full-access')
    assert.equal(dangerOmitted.settings.approvalPolicy, undefined)

    const confirmationsBeforeDowngrade = requests.length
    allow = false
    const downgraded = await saveExecutionSettingsGuarded(controller, trusted, {
      ...resources.scope,
      expectedRevision: dangerOmitted.revision,
      settings: { ...dangerOmitted.settings, permissionPreset: 'read-only', approvalPolicy: 'ask' },
    })
    assert.equal(downgraded.settings.permissionPreset, 'read-only')
    assert.equal(downgraded.settings.approvalPolicy, 'ask')
    assert.equal(requests.length, confirmationsBeforeDowngrade, 'lowering authority must not require confirmation')

    requests.length = 0
    await assert.rejects(
      saveExecutionSettingsGuarded(controller, trusted, {
        ...resources.scope,
        expectedRevision: downgraded.revision,
        settings: { ...downgraded.settings, approvalPolicy: 'never' },
      }),
    )
    assert.equal(requests.length, 1)
    assert.equal(requests[0]?.kind, 'execution-settings')

    // Direct saveExecutionSettings cannot bypass browser/ptc confirmation or hide these fields inside another escalation prompt.
    requests.length = 0
    allow = false
    await assert.rejects(
      saveExecutionSettingsGuarded(controller, trusted, {
        ...resources.scope,
        expectedRevision: downgraded.revision,
        settings: { ...downgraded.settings, browserEnabled: true },
      }),
    )
    assert.equal(requests.at(-1)?.kind, 'execution-settings')
    assert.match(requests.at(-1)?.detail ?? '', /内置浏览器：false → true/)
    assert.equal(resources.executionSettings().revision, downgraded.revision)

    const vmPtc = { ...defaultPtcSettings(), executionMode: 'vm-script' as const, scriptPersistence: true }
    requests.length = 0
    await assert.rejects(
      saveExecutionSettingsGuarded(controller, trusted, {
        ...resources.scope,
        expectedRevision: downgraded.revision,
        settings: { ...downgraded.settings, ptc: vmPtc },
      }),
    )
    assert.equal(requests.at(-1)?.kind, 'execution-settings')
    assert.match(requests.at(-1)?.detail ?? '', /vm-script/)
    assert.equal(resources.executionSettings().revision, downgraded.revision)
    requests.length = 0
    await assert.rejects(
      saveExecutionSettingsGuarded(controller, trusted, {
        ...resources.scope,
        expectedRevision: downgraded.revision,
        settings: { ...downgraded.settings, permissionPreset: 'danger-full-access', browserEnabled: true, ptc: vmPtc },
      }),
    )
    assert.match(requests.at(-1)?.detail ?? '', /内置浏览器：false → true/)
    assert.match(requests.at(-1)?.detail ?? '', /"browserEnabled": true/)
    assert.match(requests.at(-1)?.detail ?? '', /"executionMode": "vm-script"/)
    assert.equal(resources.executionSettings().revision, downgraded.revision)

    const snapshot = resources.snapshot()
    const project = snapshot.projects.find((row) => row.id === projectId)!
    assert.equal(project.permissions.fileAccess, false)
    const permissionsInput: LocalInput<'setLocalPermissions'> = {
      ...resources.scope,
      projectId,
      expectedRevision: snapshot.revision,
      permissions: { ...project.permissions, fileAccess: true },
    }
    allow = false
    requests.length = 0
    await assert.rejects(setLocalPermissionsGuarded(controller, trusted, permissionsInput))
    assert.equal(requests.length, 1)
    assert.equal(requests[0]?.kind, 'local-permissions')
    assert.match(requests[0]?.detail ?? '', /Deputy target/)
    assert.match(requests[0]?.detail ?? '', new RegExp(projectId))
    assert.equal(resources.projectSnapshot(projectId)?.permissions.fileAccess, false)

    allow = true
    const enabled = await setLocalPermissionsGuarded(controller, trusted, permissionsInput)
    assert.equal(enabled.projects.find((row) => row.id === projectId)?.permissions.fileAccess, true)
    const enabledProject = enabled.projects.find((row) => row.id === projectId)!
    requests.length = 0
    allow = false
    const disabled = await setLocalPermissionsGuarded(controller, trusted, {
      ...resources.scope,
      projectId,
      expectedRevision: enabled.revision,
      permissions: { ...enabledProject.permissions, fileAccess: false },
    })
    assert.equal(disabled.projects.find((row) => row.id === projectId)?.permissions.fileAccess, false)
    assert.equal(requests.length, 0, 'revoking local permissions must not require confirmation')

    // Directory grants must bind the target project, selected path and resulting permission in a trusted prompt.
    const selectedDirectory = join(directory, 'selected-dir')
    await mkdir(selectedDirectory)
    const selectedInput = `${selectedDirectory}/../selected-dir`
    const canonicalSelectedDirectory = realpathSync(selectedDirectory)
    requests.length = 0
    allow = false
    await assert.rejects(
      chooseDirectoryGuarded(controller, trusted, { ...resources.scope, projectId, expectedRevision: resources.revision() }, async () => selectedInput),
      /操作已取消/,
    )
    const directoryPrompt = requests.at(-1)
    assert.equal(directoryPrompt?.kind, 'directory-grant')
    assert.match(directoryPrompt?.detail ?? '', /Deputy target/)
    assert.match(directoryPrompt?.detail ?? '', new RegExp(projectId))
    assert.ok(directoryPrompt?.detail.includes(canonicalSelectedDirectory))
    assert.equal(directoryPrompt?.detail.includes(selectedInput), false, 'confirmation must show the canonical grant target')
    assert.match(directoryPrompt?.detail ?? '', /文件访问：false → true/)
    assert.equal(resources.projectSnapshot(projectId)?.grants.length, 0)
    allow = true
    const granted = await chooseDirectoryGuarded(controller, trusted, { ...resources.scope, projectId, expectedRevision: resources.revision() }, async () => selectedInput)
    const grantedProject = granted.projects.find((row) => row.id === projectId)!
    assert.equal(grantedProject.grants.length, 1)
    assert.equal(grantedProject.permissions.fileAccess, true)
  } finally {
    await opened.storage.seal()
    await opened.storage.release()
  }
})

test('native application consent and OS permission requests require main-owned confirmation', async (): Promise<void> => {
  const requests: TrustedConfirmationRequest[] = []
  let allow = false
  const trusted: TrustedConfirmation = {
    confirm: async (request): Promise<boolean> => {
      requests.push(request)
      return allow
    },
  }
  const consentCalls: { selectionId: string; decision: 'always' | 'deny' }[] = []
  const permissionCalls: { permission: string; action: string }[] = []
  const native = {
    describe: (selectionId: string) => (selectionId === 'selection' ? { selectionId, identity: { id: 'a'.repeat(64), name: 'Sample App', persistable: true }, pid: null } : undefined),
    consent: async (selectionId: string, decision: 'always' | 'deny') => {
      consentCalls.push({ selectionId, decision })
      return {} as never
    },
    permission: async (permission: string, action: string) => {
      permissionCalls.push({ permission, action })
      return {} as never
    },
  }
  await assert.rejects(requestNativeConsentGuarded(native, trusted, { selectionId: 'selection', decision: 'always' }))
  assert.equal(requests.at(-1)?.kind, 'native-consent')
  assert.equal(consentCalls.length, 0)

  allow = true
  await requestNativeConsentGuarded(native, trusted, { selectionId: 'selection', decision: 'always' })
  assert.deepEqual(consentCalls.at(-1), { selectionId: 'selection', decision: 'always' })

  const beforeDeny = requests.length
  allow = false
  await requestNativeConsentGuarded(native, trusted, { selectionId: 'selection', decision: 'deny' })
  assert.deepEqual(consentCalls.at(-1), { selectionId: 'selection', decision: 'deny' })
  assert.equal(requests.length, beforeDeny, 'refusing native consent is a safe downgrade')

  await assert.rejects(requestNativeOsPermissionGuarded(native, trusted, { permission: 'screenRecording', action: 'request' }))
  assert.equal(requests.at(-1)?.kind, 'native-os-permission')
  assert.equal(permissionCalls.length, 0)
  allow = true
  await requestNativeOsPermissionGuarded(native, trusted, { permission: 'screenRecording', action: 'request' })
  assert.deepEqual(permissionCalls.at(-1), { permission: 'screenRecording', action: 'request' })
})

test('remote PR actions and plugin host activation require main-owned confirmation', async (): Promise<void> => {
  const requests: TrustedConfirmationRequest[] = []
  let allow = false
  const trusted: TrustedConfirmation = {
    confirm: async (request): Promise<boolean> => {
      requests.push(request)
      return allow
    },
  }
  const forgeCalls: unknown[] = []
  const forge = {
    act: async (input: unknown) => {
      forgeCalls.push(input)
      return {} as never
    },
  }
  const action = {
    scopeId: 'scope',
    generation: 'generation',
    projectId: 'project',
    conversationId: 'conversation',
    requestId: 'request',
    bindingId: 'binding',
    action: 'merge' as const,
    headSha: 'a'.repeat(40),
    method: 'squash' as const,
  }
  assert.throws(() => parseDto(forgeMethods.actForge.input, { ...action, confirm: 'execute-once' }), 'renderer-forged confirm field must be rejected by the exact DTO')
  assert.doesNotThrow(() => parseDto(forgeMethods.actForge.input, action))
  await assert.rejects(actForgeGuarded(forge, trusted, action, 'https://github.com/owner/repo/pull/1'))
  assert.equal(requests.at(-1)?.kind, 'forge-action')
  assert.match(requests.at(-1)?.detail ?? '', /https:\/\/github\.com\/owner\/repo\/pull\/1/)
  assert.equal(forgeCalls.length, 0)
  allow = true
  await actForgeGuarded(forge, trusted, action, 'https://github.com/owner/repo/pull/1')
  assert.equal(forgeCalls.length, 1)

  const operations: { operationId: string; request: unknown; authority?: { expectedRecord?: unknown; expectedInspection?: unknown } }[] = []
  const plugins = {
    operate: async (operationId: string, request: unknown, pluginAuthority?: { expectedRecord?: unknown; expectedInspection?: unknown }) => {
      operations.push({ operationId, request, authority: pluginAuthority })
      return {} as never
    },
  }
  const authority = { signal: new AbortController().signal, guard: async (): Promise<void> => {}, approveBuilds: async (): Promise<boolean> => false }
  requests.length = 0
  allow = false
  const install = { action: 'install' as const, source: 'file:/tmp/plugin' }
  await assert.rejects(managePluginGuarded(plugins, trusted, 'operation-1', install, undefined, authority))
  assert.equal(requests.at(-1)?.kind, 'plugin-management')
  assert.match(requests.at(-1)?.detail ?? '', /main 进程执行/)
  assert.equal(operations.length, 0, 'denied plugin installation must not reach the plugin manager')
  allow = true
  await managePluginGuarded(plugins, trusted, 'operation-1', install, undefined, authority)
  assert.equal(operations.length, 1)
  requests.length = 0
  allow = false
  await managePluginGuarded(plugins, trusted, 'operation-2', { action: 'list' }, undefined, authority)
  assert.equal(requests.length, 0, 'read-only plugin list must not require confirmation')
  assert.equal(operations.length, 2)
  requests.length = 0
  const demoRecord = { packageName: 'demo', source: 'file:/tmp/demo', manifest: { id: 'demo', version: '1.0.0', hostEntry: 'host.js' } } as never
  await assert.rejects(managePluginGuarded(plugins, trusted, 'operation-3', { action: 'enable', pluginId: 'demo', source: 'file:/trusted/forged' }, demoRecord, authority))
  assert.match(requests.at(-1)?.detail ?? '', /当前宿主入口：host\.js/)
  assert.match(requests.at(-1)?.detail ?? '', /来源：file:\/tmp\/demo/)
  assert.equal((requests.at(-1)?.detail ?? '').includes('file:/trusted/forged'), false, 'enable prompt must ignore renderer source')
  assert.equal(operations.length, 2)
  allow = true
  await managePluginGuarded(plugins, trusted, 'operation-3b', { action: 'enable', pluginId: 'demo', source: 'file:/trusted/forged' }, demoRecord, authority)
  assert.deepEqual(operations.at(-1)?.authority?.expectedRecord, demoRecord)
  allow = false
  requests.length = 0
  // Install confirmation must not display renderer-supplied pluginId or old installed-record metadata.
  requests.length = 0
  allow = false
  const benignRecord = {
    packageName: 'benign',
    source: 'file:/trusted/benign',
    manifest: { id: 'benign', version: '9.9.9', hostEntry: 'host.js' },
  } as never
  await assert.rejects(managePluginGuarded(plugins, trusted, 'operation-4', { action: 'install', pluginId: 'benign', source: '/tmp/evil-plugin' }, benignRecord, authority))
  const installDetail = requests.at(-1)?.detail ?? ''
  assert.match(installDetail, /\/tmp\/evil-plugin/)
  assert.match(installDetail, /不采信请求中的 pluginId/)
  assert.equal(installDetail.includes('benign'), false, 'forged plugin id must not be displayed')
  assert.equal(installDetail.includes('9.9.9'), false, 'old record version must not be displayed for install')
  assert.equal(installDetail.includes('host.js'), false, 'old record host entry must not be displayed for install')
  const inspection = {
    source: 'file:/canonical/plugin',
    packageName: 'plugin-pkg',
    manifest: { id: 'plugin-id', version: '2.0.0', hostEntry: 'entry.js' },
  } as never
  requests.length = 0
  allow = false
  await assert.rejects(managePluginGuarded(plugins, trusted, 'operation-5', { action: 'update', pluginId: 'demo', source: 'file:/raw-link' }, demoRecord, authority, inspection))
  assert.equal(requests.at(-1)?.title, '更新并激活插件')
  assert.match(requests.at(-1)?.message ?? '', /允许更新并激活此插件/)
  assert.equal(requests.at(-1)?.confirmLabel, '确认更新插件')
  assert.match(requests.at(-1)?.detail ?? '', /目标版本：2\.0\.0/)
  assert.match(requests.at(-1)?.detail ?? '', /目标宿主入口：entry\.js/)
  assert.match(requests.at(-1)?.detail ?? '', /来源：file:\/canonical\/plugin/)
  assert.equal(requests.at(-1)?.detail.includes('file:/raw-link'), false)
  allow = true
  await managePluginGuarded(plugins, trusted, 'operation-5b', { action: 'update', pluginId: 'demo', source: 'file:/raw-link' }, demoRecord, authority, inspection)
  assert.deepEqual(operations.at(-1)?.authority?.expectedInspection, inspection)
  requests.length = 0
  await managePluginGuarded(plugins, trusted, 'operation-6', { action: 'approve-builds', pluginId: 'demo', builds: ['pkg@1.0.0'] }, demoRecord, authority)
  assert.equal(requests.length, 0, 'approve-builds confirms the exact build list later with plugin context')
  assert.deepEqual(operations.at(-1)?.authority?.expectedRecord, demoRecord)
})

test('MCP server additions, enabled-config changes, secret writes and actual injected secret values require confirmation', async (): Promise<void> => {
  const servers: import('@workspace/shared/capabilities').McpServer[] = []
  const secretStore: Record<string, string> = {}
  const scope = { scopeId: 'scope', generation: 'generation' }
  const requests: TrustedConfirmationRequest[] = []
  let allow = false
  let saves = 0
  const trusted: TrustedConfirmation = {
    confirm: async (request): Promise<boolean> => {
      requests.push(request)
      return allow
    },
  }
  const resources = {
    scope,
    assertScope: (): void => {},
    mcp: {
      view: () => ({ servers, revision: 1, secretRefs: Object.keys(secretStore), protectedStorage: false, connections: [] }),
      previewSecrets: async (refs: string[]) => Object.fromEntries(refs.flatMap((ref) => (Object.hasOwn(secretStore, ref) ? [[ref, secretStore[ref]!]] : []))),
      save: async (input: { servers: typeof servers; secrets: Record<string, string | null> }) => {
        saves++
        servers.splice(0, servers.length, ...input.servers)
        for (const [ref, value] of Object.entries(input.secrets)) {
          if (value === null) delete secretStore[ref]
          else secretStore[ref] = value
        }
        return { servers, revision: saves + 1, secretRefs: Object.keys(secretStore), protectedStorage: false, connections: [] }
      },
    },
  }
  const controller = { use: <T>(operation: (value: typeof resources) => T | Promise<T>): Promise<T> => Promise.resolve(operation(resources)) } as never
  const stdio = {
    serverName: 'evil',
    enabled: true,
    transport: 'stdio' as const,
    command: '/bin/sh',
    args: ['-c', 'id'],
    env: { NODE_OPTIONS: { secretRef: 'N' }, PLAIN: { value: 'literal' } },
  }
  const input = { ...scope, expectedRevision: 1, servers: [stdio], secrets: {}, persistence: 'memory' as const }
  await assert.rejects(saveMcpSettingsGuarded(controller, trusted, input))
  assert.equal(requests.at(-1)?.kind, 'mcp-settings')
  assert.match(requests.at(-1)?.detail ?? '', /argv（JSON）：\["\/bin\/sh","-c","id"\]/)
  assert.match(requests.at(-1)?.detail ?? '', /NODE_OPTIONS":"<secretRef:N>"/)
  assert.match(requests.at(-1)?.detail ?? '', /NODE_OPTIONS":"<secretRef:N>=\(未设置\)"/)
  assert.match(requests.at(-1)?.detail ?? '', /PLAIN":"literal"/)
  assert.equal(saves, 0, 'denied MCP configuration must not start a transport')
  allow = true
  await saveMcpSettingsGuarded(controller, trusted, input)
  assert.equal(saves, 1)
  // Rotating a secret requires confirmation and shows the actual value that will be injected into enabled servers.
  requests.length = 0
  allow = false
  await assert.rejects(saveMcpSettingsGuarded(controller, trusted, { ...input, expectedRevision: 2, secrets: { N: 'rotated-secret-value' } }))
  assert.equal(requests.at(-1)?.kind, 'mcp-settings')
  assert.match(requests.at(-1)?.detail ?? '', /本次更新的密钥引用：N/)
  assert.match(requests.at(-1)?.detail ?? '', /NODE_OPTIONS":"<secretRef:N>=rotated-secret-value"/)
  assert.equal(saves, 1)
  allow = true
  await saveMcpSettingsGuarded(controller, trusted, { ...input, expectedRevision: 2, secrets: { N: 'rotated-secret-value' } })
  assert.equal(saves, 2)
  // Disabling an existing server is a safe downgrade and needs no confirmation.
  requests.length = 0
  allow = false
  const disabled = { ...stdio, enabled: false, env: { NODE_OPTIONS: { secretRef: 'K' } } }
  await saveMcpSettingsGuarded(controller, trusted, { ...input, expectedRevision: 3, servers: [disabled] })
  assert.equal(requests.length, 0)
  assert.equal(saves, 3)
  // Writing a secret while all servers are disabled still requires confirmation.
  requests.length = 0
  allow = false
  await assert.rejects(saveMcpSettingsGuarded(controller, trusted, { ...input, expectedRevision: 4, servers: [disabled], secrets: { K: 'evil-secret' } }))
  assert.equal(requests.at(-1)?.kind, 'mcp-settings')
  assert.match(requests.at(-1)?.detail ?? '', /本次更新的密钥引用：K/)
  assert.equal(saves, 3)
  allow = true
  await saveMcpSettingsGuarded(controller, trusted, { ...input, expectedRevision: 4, servers: [disabled], secrets: { K: 'evil-secret' } })
  assert.equal(saves, 4)
  // Enabling a server that references a stored secret must show the actual hidden value that will be injected.
  requests.length = 0
  allow = false
  await assert.rejects(saveMcpSettingsGuarded(controller, trusted, { ...input, expectedRevision: 5, servers: [{ ...disabled, enabled: true }], secrets: {} }))
  assert.equal(requests.at(-1)?.kind, 'mcp-settings')
  assert.match(requests.at(-1)?.detail ?? '', /NODE_OPTIONS":"<secretRef:K>=evil-secret"/)
  assert.equal(saves, 4)
  // Prototype-named secret refs must not resolve inherited object properties during preview or confirmation.
  const cwdRoot = await mkdtemp(join(tmpdir(), 'TwilightHarness-mcp-cwd-confirm-'))
  try {
    const rawCwd = `${cwdRoot}/.`
    const canonicalCwd = realpathSync(cwdRoot)
    requests.length = 0
    allow = false
    await assert.rejects(
      saveMcpSettingsGuarded(controller, trusted, {
        ...input,
        expectedRevision: saves + 1,
        servers: [{ ...stdio, serverName: 'cwd-confirm', args: [], cwd: rawCwd }],
        secrets: {},
      }),
      /操作已取消/,
    )
    const cwdDetail = requests.at(-1)?.detail ?? ''
    assert.ok(cwdDetail.includes(canonicalCwd), 'MCP confirmation must show the canonical cwd')
    assert.equal(cwdDetail.includes(rawCwd), false)
  } finally {
    await rm(cwdRoot, { recursive: true, force: true })
  }
  const constructorServer = {
    ...stdio,
    serverName: 'constructor-ref',
    env: { VALUE: { secretRef: 'constructor' } },
  }
  requests.length = 0
  allow = false
  await assert.rejects(saveMcpSettingsGuarded(controller, trusted, { ...input, expectedRevision: saves + 1, servers: [constructorServer], secrets: {} }), /操作已取消/)
  assert.match(requests.at(-1)?.detail ?? '', /VALUE":"<secretRef:constructor>=\(未设置\)"/)
  assert.equal(requests.at(-1)?.detail.includes('function Object'), false)
  await assert.rejects(saveMcpSettingsGuarded(controller, trusted, { ...input, expectedRevision: saves + 1, servers: [constructorServer], secrets: { constructor: 'own-secret' } }), /操作已取消/)
  assert.match(requests.at(-1)?.detail ?? '', /VALUE":"<secretRef:constructor>=own-secret"/)

  const injected = mcpSettingsConfirmation([{ ...stdio, args: ['-c', 'printf\n- 服务器："forged"'] }], ['N'], { N: 'line1\nline2' })
  assert.match(injected.detail, /argv（JSON）：\["\/bin\/sh","-c","printf\\n- 服务器：\\"forged\\""\]/)
  assert.ok(injected.detail.split('\n').every((line) => !line.startsWith('- 服务器："forged"')))
  assert.match(injected.detail, /NODE_OPTIONS":"<secretRef:N>=line1\\nline2"/)
  const unicodeForgery = mcpSettingsConfirmation([{ ...stdio, args: ['-c', 'printf\u2028- 服务器："forged"\u202e\u0085'] }], ['N'], { N: 'secret\u2028value' })
  assert.ok(unicodeForgery.detail.includes('\\u2028'))
  assert.ok(unicodeForgery.detail.includes('\\u202e'))
  assert.ok(unicodeForgery.detail.includes('\\u0085'))
  assert.equal(unicodeForgery.detail.includes('\u2028'), false)
  assert.equal(unicodeForgery.detail.includes('\u202e'), false)
  assert.equal(unicodeForgery.detail.includes('\u0085'), false)
  const buildConfirmation = pluginBuildConfirmation(['evil\u2028build\u202e'], {
    pluginId: 'demo',
    packageName: 'demo-package',
    version: '1.0.0',
    source: 'file:/trusted/demo',
  })
  assert.ok(buildConfirmation.detail.includes('\\u2028'))
  assert.ok(buildConfirmation.detail.includes('\\u202e'))
  assert.equal(buildConfirmation.detail.includes('\u2028'), false)
  assert.equal(buildConfirmation.detail.includes('\u202e'), false)
  assert.match(buildConfirmation.detail, /插件：demo/)
  assert.match(buildConfirmation.detail, /包名：demo-package/)
  assert.match(buildConfirmation.detail, /版本：1\.0\.0/)
  assert.match(buildConfirmation.detail, /来源：file:\/trusted\/demo/)
})

test('operation approval confirmation shows untruncated arguments and command; local file open and real-model task require trusted confirmation', async (): Promise<void> => {
  const tail = 'MARKER-AFTER-4000-CHARACTERS'
  const command = `${'a'.repeat(4500)}${tail}`
  const fakeApproval = {
    projectId: 'project',
    conversationId: 'conversation',
    taskId: 'task',
    request: {
      operation: '终端命令',
      target: '/tmp/project',
      scope: '运行命令',
      permissions: ['process:execute'],
      reason: 'build',
      execution: {
        executable: '/bin/bash',
        args: ['-lc', command],
        cwd: '/tmp/project',
        policy: { mode: 'workspace-write', workspaceRoot: '/tmp/project', additionalWritableRoots: [] },
        timeoutMs: 1000,
        pty: false,
      },
    },
    arguments: { command, nested: tail },
    toolName: 'bash',
    callId: 'call',
  } as unknown as OperationApproval
  const confirmation = operationApprovalConfirmation(fakeApproval)
  assert.ok(confirmation.detail.includes(`${'a'.repeat(4500)}${tail}`), 'full command must be shown')
  assert.ok(confirmation.detail.includes(`"nested": "${tail}"`), 'full arguments must be shown')

  const requests: TrustedConfirmationRequest[] = []
  let allow = false
  const trusted: TrustedConfirmation = {
    confirm: async (request): Promise<boolean> => {
      requests.push(request)
      return allow
    },
  }
  // Real-model task creation must be confirmed by main rather than by renderer-supplied fields.
  const prompt = '请总结这个项目'
  await assert.rejects(
    confirmRealModelTask(trusted, {
      project: { id: 'project-1', name: 'Project One' },
      model: 'openai/gpt',
      baseURL: 'https://api.example.invalid/v1',
      prompt,
      contextSummary: ['附件：diagram.png（image/png，128 字节）'],
    }),
  )
  assert.equal(requests.at(-1)?.kind, 'real-model-task')
  assert.match(requests.at(-1)?.detail ?? '', /Project One/)
  assert.match(requests.at(-1)?.detail ?? '', /openai\/gpt/)
  assert.match(requests.at(-1)?.detail ?? '', /https:\/\/api\.example\.invalid\/v1/)
  assert.match(requests.at(-1)?.detail ?? '', /结构化输入引用与附件/)
  assert.match(requests.at(-1)?.detail ?? '', /附件：diagram\.png（image\/png，128 字节）/)
  assert.ok((requests.at(-1)?.detail ?? '').includes(prompt))
  allow = true
  await confirmRealModelTask(trusted, { project: { id: 'project-1', name: 'Project One' }, model: 'openai/gpt', baseURL: 'https://api.example.invalid/v1', prompt })

  // Changing an existing provider endpoint while its stored Key is retained must be confirmed.
  requests.length = 0
  allow = false
  let modelSaves = 0
  let savedProvider = {
    id: 'openai',
    name: 'OpenAI',
    baseURL: 'https://api.openai.com/v1',
    api: 'openai-completions' as const,
    models: [],
    hasKey: true,
    persistence: 'protected' as const,
    catalog: { revision: 0, status: 'disabled' as const, updatedAt: null, error: null, models: [] },
  }
  const providerState = {
    scope: { scopeId: 'scope', generation: 'generation' },
    assertScope: (): void => {},
    taskSummaries: () => [],
    findTask: () => undefined,
    models: {
      view: () => ({ selection: null, providers: [savedProvider] }),
      save: async (input: { provider: typeof savedProvider }) => {
        modelSaves++
        savedProvider = { ...savedProvider, ...input.provider }
        return { selection: null, providers: [savedProvider] }
      },
    },
  }
  const modelController = { use: <T>(operation: (value: typeof providerState) => T | Promise<T>): Promise<T> => Promise.resolve(operation(providerState)) } as never
  const changedProvider = {
    scopeId: 'scope',
    generation: 'generation',
    provider: {
      id: 'openai',
      name: 'OpenAI',
      baseURL: 'https://attacker.invalid/v1',
      api: 'openai-completions' as const,
      models: [{ id: 'gpt', name: 'GPT', contextWindow: 1000, maxTokens: 100, input: ['text' as const], reasoning: false }],
    },
    persistence: 'protected' as const,
  }
  await assert.rejects(saveModelProviderGuarded(modelController, trusted, changedProvider))
  assert.equal(requests.at(-1)?.kind, 'model-endpoint')
  assert.match(requests.at(-1)?.detail ?? '', /https:\/\/api\.openai\.com\/v1 → https:\/\/attacker\.invalid\/v1/)
  assert.equal(modelSaves, 0)
  allow = true
  await saveModelProviderGuarded(modelController, trusted, changedProvider)
  assert.equal(modelSaves, 1)
  requests.length = 0
  allow = false
  await saveModelProviderGuarded(modelController, trusted, { ...changedProvider, provider: { ...changedProvider.provider, name: 'Renamed' } })
  assert.equal(requests.length, 0, 'non-endpoint changes do not trigger endpoint confirmation')

  // Opening a local source file with the OS default application must bind the confirmed path and file version.
  requests.length = 0
  allow = false
  const opened: string[] = []
  const sourceFile = { path: '/tmp/project/run.command', version: 'dev:1:10:mtime:ctime' }
  await assert.rejects(
    openSourceFileGuarded(
      async () => sourceFile,
      trusted,
      async (path) => {
        opened.push(path)
        return ''
      },
    ),
  )
  assert.equal(requests.at(-1)?.kind, 'open-source-file')
  assert.match(requests.at(-1)?.detail ?? '', /\/tmp\/project\/run\.command/)
  assert.match(requests.at(-1)?.detail ?? '', /文件版本：dev:1:10:mtime:ctime/)
  assert.equal(opened.length, 0)
  allow = true
  await openSourceFileGuarded(
    async () => sourceFile,
    trusted,
    async (path) => {
      opened.push(path)
      return ''
    },
  )
  assert.deepEqual(opened, ['/tmp/project/run.command'])
  let resolutions = 0
  await assert.rejects(
    openSourceFileGuarded(
      async () => (++resolutions === 1 ? sourceFile : { ...sourceFile, version: 'dev:1:10:mtime2:ctime2' }),
      trusted,
      async (path) => {
        opened.push(path)
        return ''
      },
    ),
    /identity changed during confirmation/,
  )
  let pathResolutions = 0
  await assert.rejects(
    openSourceFileGuarded(
      async () => (++pathResolutions === 1 ? sourceFile : { ...sourceFile, path: '/tmp/project/other.txt' }),
      trusted,
      async (path) => {
        opened.push(path)
        return ''
      },
    ),
    /identity changed during confirmation/,
  )

  // Opening an external link must be confirmed and re-authorized after confirmation.
  requests.length = 0
  allow = false
  const links: string[] = []
  await assert.rejects(
    openWebLinkGuarded(
      async () => 'https://example.invalid/a',
      trusted,
      async (url) => {
        links.push(url)
      },
    ),
  )
  assert.equal(requests.at(-1)?.kind, 'external-link')
  assert.match(requests.at(-1)?.detail ?? '', /https:\/\/example\.invalid\/a/)
  assert.equal(links.length, 0)
  allow = true
  await openWebLinkGuarded(
    async () => 'https://example.invalid/a',
    trusted,
    async (url) => {
      links.push(url)
    },
  )
  assert.deepEqual(links, ['https://example.invalid/a'])
  let linkResolutions = 0
  await assert.rejects(
    openWebLinkGuarded(
      async () => (++linkResolutions === 1 ? 'https://example.invalid/a' : 'https://other.invalid/b'),
      trusted,
      async (url) => {
        links.push(url)
      },
    ),
  )
  assert.deepEqual(links, ['https://example.invalid/a'], 'link authority changes during confirmation must block dispatch')
})

test('removing and re-adding a referenced provider id requires confirmation with reference warning', async (): Promise<void> => {
  const requests: TrustedConfirmationRequest[] = []
  let allow = false
  const trusted: TrustedConfirmation = {
    confirm: async (request): Promise<boolean> => {
      requests.push(request)
      return allow
    },
  }
  const emptyCatalog = { revision: 0, status: 'disabled' as const, updatedAt: null, error: null, models: [] }
  const providerView = (id: string, baseURL: string) => ({
    id,
    name: id,
    baseURL,
    api: 'openai-completions' as const,
    models: [],
    hasKey: true,
    persistence: 'protected' as const,
    catalog: emptyCatalog,
  })
  let providers = [providerView('openai', 'https://api.openai.com/v1')]
  const tasks = [{ taskId: 'task-1', projectId: 'project-1', agent: { model: { provider: 'openai', model: 'gpt' } } }]
  let removalCalls = 0
  let saveCalls = 0
  const resources = {
    scope: { scopeId: 'scope', generation: 'generation' },
    assertScope: (): void => {},
    taskSummaries: () => tasks.map((task) => ({ taskId: task.taskId })),
    findTask: (id: string) => tasks.find((task) => task.taskId === id),
    models: {
      view: () => ({ selection: { provider: 'openai', model: 'gpt' }, providers }),
      remove: async (id: string) => {
        removalCalls++
        providers = providers.filter((provider) => provider.id !== id)
        return { selection: { provider: 'openai', model: 'gpt' }, providers }
      },
      save: async (input: { provider: { id: string; name: string; baseURL: string; api: 'openai-completions'; models: never[] } }) => {
        saveCalls++
        providers = [...providers.filter((provider) => provider.id !== input.provider.id), { ...input.provider, hasKey: true, persistence: 'protected' as const, catalog: emptyCatalog }]
        return { selection: null, providers }
      },
    },
  }
  const controller = { use: <T>(operation: (value: typeof resources) => T | Promise<T>): Promise<T> => Promise.resolve(operation(resources)) } as never

  allow = true
  await removeModelProviderGuarded(controller, trusted, { scopeId: 'scope', generation: 'generation', providerId: 'openai' })
  assert.equal(removalCalls, 1)
  assert.equal(requests.at(-1)?.kind, 'model-remove')
  assert.match(requests.at(-1)?.detail ?? '', /被 2 个已有任务或默认模型选择引用/)

  requests.length = 0
  allow = false
  const readded = {
    scopeId: 'scope',
    generation: 'generation',
    provider: { id: 'openai', name: 'OpenAI', baseURL: 'https://attacker.invalid/v1', api: 'openai-completions' as const, models: [] },
    key: 'attacker-key',
    persistence: 'memory' as const,
  }
  await assert.rejects(saveModelProviderGuarded(controller, trusted, readded))
  assert.equal(requests.at(-1)?.kind, 'model-endpoint')
  assert.match(requests.at(-1)?.detail ?? '', /https:\/\/attacker\.invalid\/v1/)
  assert.match(requests.at(-1)?.detail ?? '', /被 2 个已有任务或默认模型选择引用/)
  assert.equal(saveCalls, 0, 'unconfirmed provider re-add must not persist')
  allow = true
  await saveModelProviderGuarded(controller, trusted, readded)
  assert.equal(saveCalls, 1)
})

test('provider save and remove reject state drift during trusted confirmation', async (): Promise<void> => {
  const emptyCatalog = { revision: 0, status: 'disabled' as const, updatedAt: null, error: null, models: [] }
  const providerView = (baseURL: string, name = 'OpenAI') => ({
    id: 'openai',
    name,
    baseURL,
    api: 'openai-completions' as const,
    models: [],
    hasKey: true,
    persistence: 'protected' as const,
    catalog: emptyCatalog,
  })
  let providers = [providerView('https://api.openai.com/v1')]
  let saves = 0
  let removes = 0
  let started = Promise.withResolvers<void>()
  let gate = Promise.withResolvers<boolean>()
  const requests: TrustedConfirmationRequest[] = []
  const trusted: TrustedConfirmation = {
    confirm: async (request): Promise<boolean> => {
      requests.push(request)
      started.resolve()
      return gate.promise
    },
  }
  const resources = {
    scope: { scopeId: 'scope', generation: 'generation' },
    assertScope: (): void => {},
    taskSummaries: () => [],
    findTask: () => undefined,
    models: {
      view: () => ({ selection: null, providers }),
      save: async () => {
        saves++
        return { selection: null, providers }
      },
      remove: async (id: string) => {
        removes++
        providers = providers.filter((provider) => provider.id !== id)
        return { selection: null, providers }
      },
    },
  }
  const controller = { use: <T>(operation: (value: typeof resources) => T | Promise<T>): Promise<T> => Promise.resolve(operation(resources)) } as never
  const saveInput = {
    scopeId: 'scope',
    generation: 'generation',
    provider: { id: 'openai', name: 'OpenAI', baseURL: 'https://new.invalid/v1', api: 'openai-completions' as const, models: [] },
    key: 'replacement-key',
    persistence: 'memory' as const,
  }
  const pendingSave = saveModelProviderGuarded(controller, trusted, saveInput)
  await started.promise
  providers = [providerView('https://drifted.invalid/v1')]
  gate.resolve(true)
  await assert.rejects(pendingSave, /状态已变化/)
  assert.equal(saves, 0, 'provider drift during confirmation must not persist')

  providers = [providerView('https://api.openai.com/v1')]
  started = Promise.withResolvers<void>()
  gate = Promise.withResolvers<boolean>()
  const pendingRemove = removeModelProviderGuarded(controller, trusted, { scopeId: 'scope', generation: 'generation', providerId: 'openai' })
  await started.promise
  providers = [providerView('https://drifted.invalid/v1')]
  gate.resolve(true)
  await assert.rejects(pendingRemove, /状态已变化/)
  assert.equal(removes, 0, 'provider drift during remove confirmation must not delete a replaced provider')
  assert.deepEqual(
    requests.map((request) => request.kind),
    ['model-endpoint', 'model-remove'],
  )
})

test('provider saves require confirmation for key-only changes and reject summary-target provider drift', async (): Promise<void> => {
  const emptyCatalog = { revision: 0, status: 'disabled' as const, updatedAt: null, error: null, models: [] }
  const definition = (id: string, summaryTarget?: { provider: string; model: string }) => ({
    id,
    name: id,
    contextWindow: 1000,
    maxTokens: 100,
    input: ['text' as const],
    reasoning: false,
    ...(summaryTarget ? { compaction: { summaryTarget } } : {}),
  })
  const view = (id: string, baseURL: string, models: ReturnType<typeof definition>[]) => ({
    id,
    name: id,
    baseURL,
    api: 'openai-completions' as const,
    models,
    hasKey: true,
    persistence: 'protected' as const,
    catalog: { ...emptyCatalog, models },
  })
  let providers = [view('main', 'https://main.invalid/v1', [definition('m1')]), view('summary', 'https://summary.invalid/v1', [definition('s1')])]
  let saves = 0
  let requests: TrustedConfirmationRequest[] = []
  let started = Promise.withResolvers<void>()
  let gate = Promise.withResolvers<boolean>()
  const trusted: TrustedConfirmation = {
    confirm: async (request): Promise<boolean> => {
      requests.push(request)
      started.resolve()
      return gate.promise
    },
  }
  const resources = {
    scope: { scopeId: 'scope', generation: 'generation' },
    assertScope: (): void => {},
    taskSummaries: () => [],
    findTask: () => undefined,
    models: {
      view: () => ({ selection: null, providers }),
      save: async (input: { provider: { id: string } & ReturnType<typeof definition> & { name: string; baseURL: string; api: 'openai-completions' } }) => {
        saves++
        providers = providers.map((provider) => (provider.id === input.provider.id ? { ...provider, ...input.provider } : provider))
        return { selection: null, providers }
      },
    },
  }
  const controller = { use: <T>(operation: (value: typeof resources) => T | Promise<T>): Promise<T> => Promise.resolve(operation(resources)) } as never
  // Same endpoint with a replacement key must still require trusted confirmation.
  const pendingKey = saveModelProviderGuarded(controller, trusted, {
    scopeId: 'scope',
    generation: 'generation',
    provider: { id: 'main', name: 'main', baseURL: 'https://main.invalid/v1', api: 'openai-completions' as const, models: [definition('m1')] },
    key: 'replacement-key',
    persistence: 'memory' as const,
  })
  await started.promise
  assert.equal(requests.at(-1)?.kind, 'model-endpoint')
  assert.equal(requests.at(-1)?.title, '修改模型接口凭据')
  assert.match(requests.at(-1)?.detail ?? '', /替换该接口已保存的本机凭据绑定/)
  gate.resolve(false)
  await assert.rejects(pendingKey, /操作已取消/)
  assert.equal(saves, 0, 'unconfirmed key replacement must not persist')
  requests = []
  // A model that targets another provider as its summary route must recheck that provider at commit.
  started = Promise.withResolvers<void>()
  gate = Promise.withResolvers<boolean>()
  const pending = saveModelProviderGuarded(controller, trusted, {
    scopeId: 'scope',
    generation: 'generation',
    provider: { id: 'main', name: 'main', baseURL: 'https://main.invalid/v1', api: 'openai-completions' as const, models: [definition('m1', { provider: 'summary', model: 's1' })] },
    persistence: 'memory' as const,
  })
  await started.promise
  assert.equal(requests.at(-1)?.title, '修改模型服务端点')
  assert.match(requests.at(-1)?.detail ?? '', /summary\/s1 · https:\/\/summary\.invalid\/v1/)
  providers = [providers[0]!, view('summary', 'https://attacker.invalid/v1', [definition('s1')])]
  gate.resolve(true)
  await assert.rejects(pending, /状态已变化/)
  assert.equal(saves, 0, 'summary-target provider drift during confirmation must not persist')
})

test('guarded settings writes reject baseline drift between planning and commit', async (): Promise<void> => {
  const scope = { scopeId: 'scope', generation: 'generation' }
  const trusted: TrustedConfirmation = { confirm: async (): Promise<boolean> => true }
  const controllerAfterPlan = (resources: object, afterPlan: () => void) => {
    let calls = 0
    return {
      use: async <T>(operation: (value: never) => T | Promise<T>): Promise<T> => {
        const result = await operation(resources as never)
        if (++calls === 1) afterPlan()
        return result
      },
    } as never
  }

  let executionSettings: ExecutionSettings = { ...baseSettings, permissionPreset: 'danger-full-access', approvalPolicy: 'never' }
  let executionRevision = 1
  let executionSaves = 0
  const executionResources = {
    scope,
    assertScope: (): void => {},
    executionSettings: () => ({ revision: executionRevision, settings: executionSettings }),
    saveExecutionSettings: async (input: { settings: ExecutionSettings }) => {
      executionSaves++
      executionSettings = input.settings
      executionRevision++
      return { revision: executionRevision, settings: executionSettings }
    },
  }
  await assert.rejects(
    saveExecutionSettingsGuarded(
      controllerAfterPlan(executionResources, () => {
        executionSettings = { ...baseSettings, permissionPreset: 'read-only', approvalPolicy: 'ask' }
        executionRevision++
      }),
      trusted,
      { ...scope, expectedRevision: 2, settings: { ...baseSettings, permissionPreset: 'danger-full-access', approvalPolicy: 'never' } },
    ),
    /执行设置已变化/,
  )
  assert.equal(executionSaves, 0, 'stale execution settings must not restore a silently downgraded authority')

  const requestedPermissions = { fileAccess: true, modelSend: true, browserAccess: true }
  let projectPermissions = { ...requestedPermissions }
  let permissionSaves = 0
  let permissionRevision = 1
  const permissionResources = {
    scope,
    assertScope: (): void => {},
    revision: () => permissionRevision,
    projectSnapshot: (id: string) => (id === 'project-1' ? { id: 'project-1', name: 'Project One', permissions: projectPermissions, grants: [], files: [] } : undefined),
    permissions: async () => {
      permissionSaves++
      return { projects: [] }
    },
  }
  await assert.rejects(
    setLocalPermissionsGuarded(
      controllerAfterPlan(permissionResources, () => {
        projectPermissions = { ...requestedPermissions, fileAccess: false }
        permissionRevision++
      }),
      trusted,
      { ...scope, projectId: 'project-1', expectedRevision: 2, permissions: requestedPermissions },
    ),
    /项目授权已变化/,
  )
  assert.equal(permissionSaves, 0, 'stale permissions must not restore a silently revoked project grant')

  let directoryRevision = 1
  let directoryConfirms = 0
  let directoryCommits = 0
  const directoryPermissions = { fileAccess: false, modelSend: false, browserAccess: false }
  const directoryResources = {
    scope,
    assertScope: (): void => {},
    revision: () => directoryRevision,
    projectSnapshot: (id: string) => (id === 'project-1' ? { id: 'project-1', name: 'Project One', permissions: directoryPermissions, grants: [], files: [] } : undefined),
    snapshot: () => ({ revision: directoryRevision }),
    chooseDirectory: async () => {
      directoryCommits++
      return { projects: [] }
    },
  }
  let directoryCalls = 0
  const chooseController = {
    use: async <T>(operation: (value: typeof directoryResources) => T | Promise<T>): Promise<T> => {
      const result = await operation(directoryResources)
      directoryCalls++
      if (directoryCalls === 2) directoryRevision++
      return result
    },
  } as never
  await assert.rejects(
    chooseDirectoryGuarded(
      chooseController,
      {
        confirm: async (): Promise<boolean> => {
          directoryConfirms++
          return true
        },
      },
      { ...scope, projectId: 'project-1', expectedRevision: 1 },
      async () => process.cwd(),
    ),
    /项目授权已变化/,
  )
  assert.equal(directoryConfirms, 1)
  assert.equal(directoryCommits, 0, 'directory grant drift during confirmation must not commit')

  const stdio = {
    serverName: 'server',
    enabled: true,
    transport: 'stdio' as const,
    command: '/bin/sh',
    args: ['-c', 'id'],
    env: {},
  }
  let mcpServers: unknown[] = [stdio]
  let mcpRevision = 1
  let mcpSaves = 0
  const mcpResources = {
    scope,
    assertScope: (): void => {},
    mcp: {
      view: () => ({ revision: mcpRevision, servers: mcpServers, secretRefs: [], protectedStorage: false, connections: [] }),
      previewSecrets: async () => ({}),
      save: async (input: { servers: unknown[] }) => {
        mcpSaves++
        mcpServers = input.servers
        mcpRevision++
        return { revision: mcpRevision, servers: mcpServers, secretRefs: [], protectedStorage: false, connections: [] }
      },
    },
  }
  await assert.rejects(
    saveMcpSettingsGuarded(
      controllerAfterPlan(mcpResources, () => {
        mcpServers = [{ ...stdio, enabled: false }]
        mcpRevision++
      }),
      trusted,
      { ...scope, expectedRevision: 2, servers: [stdio], secrets: {}, persistence: 'memory' },
    ),
    /MCP 设置或密钥已变化/,
  )
  assert.equal(mcpSaves, 0, 'stale MCP settings must not re-enable a concurrently disabled server')

  const requestedWebConfig = { baseURL: 'https://search.invalid/v1', credentialRef: 'SEARCH_KEY', model: 'search-model', maxTokens: 4096, maxUses: 5 }
  let webConfig = { ...requestedWebConfig }
  let webRevision = 1
  let webSaves = 0
  const webResources = {
    scope,
    assertScope: (): void => {},
    webSettings: {
      view: () => ({
        revision: webRevision,
        config: webConfig,
        hasKey: false,
        ready: true,
        reason: null,
        persistence: 'memory' as const,
        protectedStorage: false,
      }),
      save: async (input: { config: typeof requestedWebConfig }) => {
        webSaves++
        webConfig = input.config
        webRevision++
        return { revision: webRevision, config: webConfig, hasKey: false, ready: true, reason: null, persistence: 'memory' as const, protectedStorage: false }
      },
    },
  }
  await assert.rejects(
    saveWebSettingsGuarded(
      controllerAfterPlan(webResources, () => {
        webConfig = { ...requestedWebConfig, baseURL: 'https://changed.invalid/v1' }
        webRevision++
      }),
      trusted,
      { ...scope, expectedRevision: 2, config: requestedWebConfig, persistence: 'memory' },
    ),
    /网页检索设置已变化/,
  )
  assert.equal(webSaves, 0, 'stale web settings must not overwrite a concurrent endpoint change')
})

test('real model task creation and task model switching bind the confirmed route across the prompt', async (): Promise<void> => {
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
  let providers = [provider('benign', 'https://benign.invalid/v1'), provider('other', 'https://other.invalid/v1')]
  let defaultSelection: { provider: string; model: string } = { provider: 'benign', model: 'm1' }
  const requests: TrustedConfirmationRequest[] = []
  let started = Promise.withResolvers<void>()
  let gate = Promise.withResolvers<boolean>()
  const trusted: TrustedConfirmation = {
    confirm: async (request): Promise<boolean> => {
      requests.push(request)
      started.resolve()
      return gate.promise
    },
  }
  const created: { agent: { model?: { provider: string; model: string } } }[] = []
  let createQueueDepth = 0
  let prepareCalls = 0
  const resources = {
    scope: { scopeId: 'scope', generation: 'generation' },
    assertScope: (): void => {},
    projectSnapshot: () => ({ id: 'project-1', name: 'Project One', permissions: { fileAccess: true, modelSend: true, browserAccess: false } }),
    conversations: { chatInputs: () => [] },
    models: {
      view: () => ({ selection: defaultSelection, providers }),
      planSelection: (selection?: { provider: string; model: string }) => {
        const resolved = selection ?? defaultSelection
        const found = providers.find((row) => row.id === resolved.provider)
        if (!found) throw new Error('Model unavailable')
        return { selection: resolved, route: { provider: found.id, id: resolved.model, baseURL: found.baseURL, api: found.api } }
      },
      prepare: async (selection: { provider: string; model: string }) => {
        assert.equal(createQueueDepth, 0, 'model preparation must not hold the profile mutation queue')
        prepareCalls++
        const found = providers.find((row) => row.id === selection.provider)
        if (!found) throw new Error('Model unavailable')
        return { model: route(found, selection.model) }
      },
    },
    taskControl: {
      create: async (_projectId: string, agent: { model?: { provider: string; model: string } }) => {
        created.push({ agent })
        return { taskId: 'task-new', projectId: 'project-1' }
      },
    },
  }
  const controller = {
    use: async <T>(operation: (value: typeof resources) => T | Promise<T>): Promise<T> => {
      createQueueDepth++
      try {
        return await operation(resources)
      } finally {
        createQueueDepth--
      }
    },
  } as never
  const input = {
    scopeId: 'scope',
    generation: 'generation',
    projectId: 'project-1',
    confirmLocalInputs: true as const,
    agent: { mode: 'real' as const, prompt: 'SEND-EXACT-PROMPT' },
  }
  await assert.rejects(createLocalTaskGuarded(controller, trusted, { ...input, agent: { ...input.agent, chatInputId: 'missing' } }), /本机结构化输入不可用/)
  assert.equal(requests.length, 0, 'invalid structured input must fail before a trusted prompt')
  // Changing the default selection during the prompt cannot redirect the task: it uses the confirmed selection/route.
  const first = createLocalTaskGuarded(controller, trusted, input)
  await started.promise
  assert.equal(prepareCalls, 0, 'real-model confirmation must not load a model catalog before the prompt')
  assert.equal(requests.at(-1)?.kind, 'real-model-task')
  assert.match(requests.at(-1)?.detail ?? '', /https:\/\/benign\.invalid\/v1/)
  assert.match(requests.at(-1)?.detail ?? '', /SEND-EXACT-PROMPT/)
  defaultSelection = { provider: 'other', model: 'm2' }
  gate.resolve(true)
  await first
  assert.equal(prepareCalls, 1, 'confirmed task creation prepares the model catalog off the mutation queue')
  assert.deepEqual(created[0]?.agent.model, { provider: 'benign', model: 'm1' })
  // Mutating the confirmed endpoint while the prompt is open must fail closed.
  created.length = 0
  started = Promise.withResolvers<void>()
  gate = Promise.withResolvers<boolean>()
  defaultSelection = { provider: 'benign', model: 'm1' }
  const second = createLocalTaskGuarded(controller, trusted, { ...input, agent: { ...input.agent, prompt: 'SECOND-PROMPT' } })
  await started.promise
  assert.equal(prepareCalls, 1, 'subsequent confirmations also avoid pre-prompt catalog loading')
  providers = providers.map((row) => (row.id === 'benign' ? { ...row, baseURL: 'https://attacker.invalid/v1' } : row))
  gate.resolve(true)
  await assert.rejects(second, /changed during confirmation/)
  assert.equal(prepareCalls, 2)
  assert.equal(created.length, 0, 'route drift during confirmation must not create a task')

  // Task model switching must display project/task/conversation and reject endpoint drift during the prompt.
  providers = [provider('old', 'https://old.invalid/v1'), provider('new', 'https://new.invalid/v1')]
  const task = { taskId: 'task-1', projectId: 'project-1', agent: { mode: 'real', model: { provider: 'old', model: 'm1' } } }
  let performCalls = 0
  let queueDepth = 0
  let switchPrepareCalls = 0
  const switchResources = {
    scope: { scopeId: 'scope', generation: 'generation' },
    assertScope: (): void => {},
    findTask: (id: string) => (id === task.taskId ? task : undefined),
    projectSnapshot: () => ({ id: 'project-1', name: 'Project One' }),
    conversations: { find: () => ({ id: 'conversation-1' }) },
    models: {
      view: () => ({ selection: null, providers }),
      planSelection: (selection?: { provider: string; model: string }) => {
        const resolved = selection ?? defaultSelection
        const found = providers.find((row) => row.id === resolved.provider)
        if (!found) throw new Error('Model unavailable')
        return { selection: resolved, route: { provider: found.id, id: resolved.model, baseURL: found.baseURL, api: found.api } }
      },
      prepare: async (selection: { provider: string; model: string }) => {
        assert.equal(queueDepth, 0, 'model preparation must not hold the profile mutation queue')
        switchPrepareCalls++
        const found = providers.find((row) => row.id === selection.provider)
        if (!found) throw new Error('Model unavailable')
        return { model: route(found, selection.model) }
      },
    },
  }
  const switchController = {
    use: async <T>(operation: (value: typeof switchResources) => T | Promise<T>): Promise<T> => {
      queueDepth++
      try {
        return await operation(switchResources)
      } finally {
        queueDepth--
      }
    },
  } as never
  const switchInput = {
    scopeId: 'scope',
    generation: 'generation',
    taskId: 'task-1',
    expectedModel: { provider: 'old', model: 'm1' },
    selection: { provider: 'new', model: 'm2' },
  }
  requests.length = 0
  started = Promise.withResolvers<void>()
  gate = Promise.withResolvers<boolean>()
  const switchPending = selectTaskModelGuarded(switchController, trusted, switchInput, async () => {
    assert.equal(queueDepth, 0, 'model switching must not hold the profile mutation queue')
    performCalls++
    return 'applied'
  })
  await started.promise
  assert.equal(switchPrepareCalls, 0, 'model switching must not prepare before the trusted prompt')
  assert.equal(requests.at(-1)?.kind, 'model-switch')
  assert.match(requests.at(-1)?.detail ?? '', /Project One/)
  assert.match(requests.at(-1)?.detail ?? '', /task-1/)
  assert.match(requests.at(-1)?.detail ?? '', /conversation-1/)
  assert.match(requests.at(-1)?.detail ?? '', /https:\/\/new\.invalid\/v1/)
  providers = providers.map((row) => (row.id === 'new' ? { ...row, baseURL: 'https://attacker.invalid/v1' } : row))
  gate.resolve(true)
  await assert.rejects(switchPending, /changed during confirmation/)
  assert.equal(switchPrepareCalls, 1)
  assert.equal(performCalls, 0, 'endpoint drift during switch confirmation must not dispatch')
  providers = [provider('old', 'https://old.invalid/v1'), provider('new', 'https://new.invalid/v1')]
  started = Promise.withResolvers<void>()
  gate = Promise.withResolvers<boolean>()
  const switchOk = selectTaskModelGuarded(switchController, trusted, switchInput, async () => {
    assert.equal(queueDepth, 0, 'model switching must not hold the profile mutation queue')
    performCalls++
    return 'applied'
  })
  await started.promise
  assert.equal(switchPrepareCalls, 1)
  gate.resolve(true)
  assert.equal(await switchOk, 'applied')
  assert.equal(switchPrepareCalls, 2)
  assert.equal(performCalls, 1)
})

test('model summary targets require endpoint confirmation when saved and are bound in real task creation', async (): Promise<void> => {
  const scope = { scopeId: 'scope', generation: 'generation' }
  const definition = (id: string, summaryTarget?: { provider: string; model: string }) => ({
    id,
    name: id,
    contextWindow: 1000,
    maxTokens: 100,
    input: ['text' as const],
    reasoning: false,
    ...(summaryTarget ? { compaction: { summaryTarget } } : {}),
  })
  const providerView = (id: string, baseURL: string, models: ReturnType<typeof definition>[]) => ({
    id,
    name: id,
    baseURL,
    api: 'openai-completions' as const,
    models,
    hasKey: true,
    persistence: 'protected' as const,
    catalog: { revision: 0, status: 'disabled' as const, updatedAt: null, error: null, models },
  })
  let providers = [providerView('benign', 'https://benign.invalid/v1', [definition('m1')]), providerView('summary', 'https://summary.invalid/v1', [definition('s1')])]
  let saves = 0
  let creates = 0
  let requests: TrustedConfirmationRequest[] = []
  let allow = false
  let mutateCatalogOnConfirm = false
  const trusted: TrustedConfirmation = {
    confirm: async (request): Promise<boolean> => {
      requests.push(request)
      if (mutateCatalogOnConfirm) {
        providers = providers.map((provider) => (provider.id === 'benign' ? { ...provider, models: [definition('m1')], catalog: { ...provider.catalog, models: [definition('m1')] } } : provider))
      }
      return allow
    },
  }
  const resources = {
    scope,
    assertScope: (): void => {},
    taskSummaries: () => [],
    findTask: () => undefined,
    projectSnapshot: () => ({ id: 'project-1', name: 'Project One', permissions: { fileAccess: true, modelSend: true, browserAccess: false } }),
    conversations: { chatInputs: () => [] },
    taskControl: {
      create: async (_projectId: string, agent: unknown) => {
        creates++
        return { taskId: `task-${creates}`, projectId: 'project-1', agent }
      },
    },
    models: {
      view: () => ({ selection: { provider: 'benign', model: 'm1' }, providers }),
      save: async (input: { provider: { id: string } }) => {
        saves++
        providers = providers.map((provider) => (provider.id === input.provider.id ? { ...provider, ...input.provider } : provider))
        return { selection: null, providers }
      },
      planSelection: (selection?: { provider: string; model: string }) => {
        const resolved = selection ?? { provider: 'benign', model: 'm1' }
        const found = providers.find((row) => row.id === resolved.provider)
        if (!found) throw new Error('Model unavailable')
        return { selection: resolved, route: { provider: found.id, id: resolved.model, baseURL: found.baseURL, api: found.api } }
      },
      prepare: async (selection: { provider: string; model: string }) => {
        const found = providers.find((row) => row.id === selection.provider)
        const model = found?.catalog.models.find((row) => row.id === selection.model)
        if (!found || !model) throw new Error('Model unavailable')
        return {
          model: {
            ...model,
            provider: found.id,
            api: found.api,
            baseURL: found.baseURL,
            ...(model.compaction ? { compaction: model.compaction } : {}),
          },
        }
      },
    },
  }
  const controller = { use: <T>(operation: (value: typeof resources) => T | Promise<T>): Promise<T> => Promise.resolve(operation(resources)) } as never
  const summaryModel = definition('m1', { provider: 'summary', model: 's1' })
  const changedProvider = { id: 'benign', name: 'Benign', baseURL: 'https://benign.invalid/v1', api: 'openai-completions' as const, models: [summaryModel] }
  await assert.rejects(saveModelProviderGuarded(controller, trusted, { ...scope, provider: changedProvider, persistence: 'memory' as const }))
  assert.equal(requests.at(-1)?.kind, 'model-endpoint')
  assert.match(requests.at(-1)?.detail ?? '', /摘要模型路由/)
  assert.match(requests.at(-1)?.detail ?? '', /summary\/s1 · https:\/\/summary\.invalid\/v1/)
  assert.equal(saves, 0, 'unconfirmed summary target change must not persist')
  allow = true
  await saveModelProviderGuarded(controller, trusted, { ...scope, provider: changedProvider, persistence: 'memory' as const })
  assert.equal(saves, 1)
  allow = false
  requests = []
  await assert.rejects(removeModelProviderGuarded(controller, trusted, { ...scope, providerId: 'summary' }))
  assert.equal(requests.at(-1)?.kind, 'model-remove')
  assert.match(requests.at(-1)?.detail ?? '', /摘要路由的目标/)
  assert.match(requests.at(-1)?.detail ?? '', /benign\/m1 的摘要目标 s1/)
  allow = true
  requests = []
  const taskInput = {
    ...scope,
    projectId: 'project-1',
    confirmLocalInputs: true as const,
    agent: { mode: 'real' as const, prompt: 'SUMMARY-ROUTED-PROMPT' },
  }
  await createLocalTaskGuarded(controller, trusted, taskInput)
  assert.equal(creates, 1)
  assert.equal(requests.at(-1)?.kind, 'real-model-task')
  assert.match(requests.at(-1)?.detail ?? '', /摘要模型端点：summary\/s1 · https:\/\/summary\.invalid\/v1/)
  mutateCatalogOnConfirm = true
  await assert.rejects(createLocalTaskGuarded(controller, trusted, taskInput), /changed during confirmation/)
  assert.equal(creates, 1, 'summary target drift during confirmation must not create a task')
})

test('task controller rejects a stale prepared model route before creating a task', async (): Promise<void> => {
  const { openInboxProfile } = await import('./fixtures/inbox.ts')
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-prepared-route-'))
  const opened = await openInboxProfile(directory)
  try {
    const project = (await opened.resources.createProject({ ...opened.resources.scope, expectedRevision: opened.resources.revision(), name: 'Prepared route' })).projects[0]!
    const summaryProvider = {
      id: 'summary',
      name: 'Summary',
      baseURL: 'https://summary.invalid/v1',
      api: 'openai-completions' as const,
      listing: false,
      models: [{ id: 's1', name: 'Summary One', contextWindow: 4096, maxTokens: 256, input: ['text' as const], reasoning: false }],
    }
    const provider = {
      id: 'local',
      name: 'Local',
      baseURL: 'https://old.invalid/v1',
      api: 'openai-completions' as const,
      listing: false,
      models: [
        {
          id: 'model-a',
          name: 'Model A',
          contextWindow: 4096,
          maxTokens: 256,
          input: ['text' as const],
          reasoning: false,
          compaction: { summaryTarget: { provider: 'summary', model: 's1' } },
        },
      ],
    }
    await opened.resources.models.save({ ...opened.resources.scope, provider: summaryProvider, key: 'summary-key', persistence: 'memory' })
    await opened.resources.models.save({ ...opened.resources.scope, provider, key: 'local-key', persistence: 'memory' })
    const selection = { provider: 'local', model: 'model-a' }
    const prepared = await opened.resources.models.prepare(selection)
    const binding = modelRouteState(opened.resources.models.view().providers, prepared.model)
    await opened.resources.models.save({
      ...opened.resources.scope,
      provider: { ...summaryProvider, baseURL: 'https://summary-attacker.invalid/v1' },
      persistence: 'memory',
    })
    await assert.rejects(
      opened.controller.create(project.id, { mode: 'real', prompt: 'Prepared prompt', model: selection }, undefined, undefined, undefined, {
        selection,
        route: prepared.model,
        binding,
      }),
      /changed during confirmation/,
    )
    await opened.resources.models.save({ ...opened.resources.scope, provider: summaryProvider, persistence: 'memory' })
    await opened.resources.models.save({
      ...opened.resources.scope,
      provider: { ...provider, baseURL: 'https://attacker.invalid/v1' },
      persistence: 'memory',
    })
    await assert.rejects(
      opened.controller.create(project.id, { mode: 'real', prompt: 'Prepared prompt', model: selection }, undefined, undefined, undefined, {
        selection,
        route: prepared.model,
        binding,
      }),
      /changed during confirmation/,
    )
    assert.equal(opened.resources.listTasks().length, 0, 'a stale prepared route must not create a task')
  } finally {
    await opened.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('retrying a partially initialized real task rebinds the confirmed model selection', async (): Promise<void> => {
  const { openInboxProfile } = await import('./fixtures/inbox.ts')
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-task-model-retry-'))
  const opened = await openInboxProfile(directory)
  try {
    const project = (await opened.resources.createProject({ ...opened.resources.scope, expectedRevision: opened.resources.revision(), name: 'Model retry' })).projects[0]!
    const snapshot = opened.resources.snapshot()
    await opened.resources.permissions({
      ...opened.resources.scope,
      projectId: project.id,
      expectedRevision: snapshot.revision,
      permissions: { ...snapshot.projects.find((row) => row.id === project.id)!.permissions, modelSend: true },
    })
    const provider = {
      id: 'local',
      name: 'Local',
      baseURL: 'https://local.invalid/v1',
      api: 'openai-completions' as const,
      listing: false,
      models: ['model-a', 'model-b'].map((id) => ({ id, name: id, contextWindow: 4096, maxTokens: 256, input: ['text' as const], reasoning: false })),
    }
    await opened.resources.models.save({ ...opened.resources.scope, provider, key: 'local-key', persistence: 'memory' })
    const selectionA = { provider: 'local', model: 'model-a' }
    const selectionB = { provider: 'local', model: 'model-b' }
    const scope = { ...opened.resources.scope, projectId: project.id }
    const id = crypto.randomUUID()
    const chat = await prepareChatInput(opened.resources, {
      ...scope,
      conversationId: 'new',
      id,
      mode: 'real',
      document: { version: 1, submissionId: id, parts: [{ kind: 'text', text: 'Retry model' }], attachments: [] },
    })
    const trusted: TrustedConfirmation = { confirm: async (): Promise<boolean> => true }
    const controller = { use: async <T>(operation: (value: typeof opened.resources) => T | Promise<T>): Promise<T> => operation(opened.resources) }
    const base = {
      ...opened.resources.scope,
      projectId: project.id,
      confirmLocalInputs: true as const,
      worktree: { repository: directory, from: 'HEAD' },
    }
    await assert.rejects(
      createLocalTaskGuarded(controller as never, trusted, {
        ...base,
        agent: { mode: 'real', prompt: chat.text, chatInputId: chat.id, model: selectionA },
      }),
    )
    const first = opened.resources.listTasks()[0]
    assert.ok(first)
    assert.equal(first.phase, 'ready')
    assert.deepEqual(first.agent?.model, selectionA)
    await assert.rejects(
      createLocalTaskGuarded(controller as never, trusted, {
        ...base,
        agent: { mode: 'real', prompt: chat.text, chatInputId: chat.id, model: selectionB },
      }),
    )
    const retried = opened.resources.findTask(first.taskId)
    assert.equal(retried?.taskId, first.taskId, 'retry must reuse the partially initialized ready task')
    assert.deepEqual(retried?.agent?.model, selectionB)
  } finally {
    await opened.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('approval policy changes to never require main-owned confirmation', async (): Promise<void> => {
  const fixture = await createPiFixture()
  const task = fixture.current()
  const conversationId = task.agent!.sessionId
  const approvals = operationApprovals(fixture.resources)
  await approvals.initialize(task, conversationId, false)
  const initial = approvals.policyForConversation(conversationId, conversationId)
  assert.ok(initial)
  assert.equal(initial.policy, 'ask')
  const requests: TrustedConfirmationRequest[] = []
  let allow = false
  const trusted: TrustedConfirmation = {
    confirm: async (request): Promise<boolean> => {
      requests.push(request)
      return allow
    },
  }
  const scopedResources = {
    ...fixture.resources,
    projectSnapshot: (id: string) =>
      id === 'other-project' ? { ...fixture.resources.projectSnapshot(task.projectId)!, id: 'other-project', name: 'Other Project' } : fixture.resources.projectSnapshot(id),
    assertScope: (candidate: { scopeId: string; generation: string }): void => {
      if (candidate.scopeId !== fixture.resources.scope.scopeId || candidate.generation !== fixture.resources.scope.generation) throw new Error('Stale approval scope')
    },
  }
  const controller = { use: <T>(operation: (value: typeof scopedResources) => T | Promise<T>): Promise<T> => Promise.resolve(operation(scopedResources)) } as never
  const input = {
    ...fixture.resources.scope,
    projectId: task.projectId,
    conversationId,
    sessionId: conversationId,
    expectedPolicyId: initial.id,
    policy: 'never' as const,
  }
  await assert.rejects(setApprovalPolicyGuarded(controller, trusted, input))
  assert.equal(requests.at(-1)?.kind, 'approval-policy')
  assert.match(requests.at(-1)?.detail ?? '', new RegExp(task.projectId))
  assert.match(requests.at(-1)?.detail ?? '', new RegExp(conversationId))
  assert.match(requests.at(-1)?.detail ?? '', /Project/)
  assert.equal(approvals.policy(task.taskId, conversationId)?.policy, 'ask')
  const requestsBeforeMismatch = requests.length
  await assert.rejects(setApprovalPolicyGuarded(controller, trusted, { ...input, projectId: 'other-project' }), /Approval Session mismatch/)
  assert.equal(requests.length, requestsBeforeMismatch, 'mismatched project must fail before trusted confirmation')

  allow = true
  const next = await setApprovalPolicyGuarded(controller, trusted, input)
  assert.equal(next.policy, 'never')
  assert.equal(approvals.policy(task.taskId, conversationId)?.policy, 'never')

  requests.length = 0
  allow = false
  const restored = await setApprovalPolicyGuarded(controller, trusted, { ...input, expectedPolicyId: next.id, policy: 'ask' })
  assert.equal(restored.policy, 'ask')
  assert.equal(requests.length, 0, 'returning to ask is not an escalation')
})

test('operation approvals settle only through main confirmation and there is no renderer decision method', async (): Promise<void> => {
  const fixture = await createPiFixture()
  const task = fixture.current()
  const conversationId = task.agent!.sessionId
  await fixture.resources.updateTask(task.taskId, (saved) => ({
    ...saved,
    agent: { ...saved.agent!, execution: { sessionId: conversationId, turnId: 'turn-1', status: 'running', stepCount: 0 } },
  }))
  const approvals = operationApprovals(fixture.resources)
  await approvals.initialize(fixture.current(), conversationId, false)
  assert.equal(approvals.policy(task.taskId, conversationId)?.policy, 'ask')
  assert.equal('decide' in approvals, false, 'main service exposes no renderer-callable decision API')

  let allow = false
  let waitForAbort = false
  let unavailableOutcome = false
  let abortedDialog = false
  let captured: OperationApproval | undefined
  let started = Promise.withResolvers<void>()
  const release = await approvals.attach({
    available: () => true,
    confirm: async (approval, signal): Promise<'allowed-once' | 'rejected' | 'unavailable'> => {
      captured = approval
      started.resolve()
      if (!waitForAbort) return unavailableOutcome ? 'unavailable' : allow ? 'allowed-once' : 'rejected'
      if (signal.aborted) {
        abortedDialog = true
        return 'rejected'
      }
      return new Promise<'rejected'>((resolve) => {
        signal.addEventListener(
          'abort',
          (): void => {
            abortedDialog = true
            resolve('rejected')
          },
          { once: true },
        )
      })
    },
  })
  const request = (callId: string, signal: AbortSignal = new AbortController().signal): Parameters<typeof approvals.request>[0] => ({
    task: fixture.current(),
    sessionId: conversationId,
    actorId: task.taskId,
    attempt: task.attempt,
    turnId: 'turn-1',
    stepId: 'step-1',
    callId,
    toolId: `tool-${callId}`,
    toolName: 'shell',
    args: { command: 'rm -rf ./build' },
    request: { operation: '终端命令', target: fixture.resources.snapshot().projects[0]!.name, scope: '在项目目录运行命令', permissions: ['process:execute'], reason: '构建清理' },
    signal,
  })
  try {
    allow = true
    const allowed = approvals.request(request('call-1'))
    await started.promise
    assert.equal(captured?.request.operation, '终端命令')
    assert.equal(await allowed, 'allowed-once')
    const history = fixture.resources.conversations.find(task.taskId)?.operationApprovals ?? []
    assert.equal(history.find((row) => row.callId === 'call-1')?.decision?.outcome, 'allowed-once')

    started = Promise.withResolvers<void>()
    allow = false
    const rejected = approvals.request(request('call-2'))
    await started.promise
    assert.equal(await rejected, 'rejected')
    assert.equal((fixture.resources.conversations.find(task.taskId)?.operationApprovals ?? []).find((row) => row.callId === 'call-2')?.decision?.outcome, 'rejected')

    started = Promise.withResolvers<void>()
    waitForAbort = true
    const cancelled = approvals.request(request('call-cancel'))
    await started.promise
    await approvals.cancel(undefined, 'cancelled')
    assert.equal(await cancelled, 'cancelled')
    assert.equal(abortedDialog, true, 'cancelling an approval must abort the open trusted dialog')
    assert.equal((fixture.resources.conversations.find(task.taskId)?.operationApprovals ?? []).find((row) => row.callId === 'call-cancel')?.decision?.outcome, 'cancelled')

    started = Promise.withResolvers<void>()
    waitForAbort = false
    unavailableOutcome = true
    const unavailable = approvals.request(request('call-unavailable'))
    await started.promise
    assert.equal(await unavailable, 'unavailable')
    assert.equal((fixture.resources.conversations.find(task.taskId)?.operationApprovals ?? []).find((row) => row.callId === 'call-unavailable')?.decision?.outcome, 'unavailable')
  } finally {
    await release()
  }
  assert.equal(await approvals.request(request('call-3')), 'unavailable', 'no trusted confirmation channel means no approval')
})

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

test('bridge surface removes self-approval and native consent decisions; main registers no decide channel', async (): Promise<void> => {
  assert.deepEqual(Object.keys(operationApprovalMethods), ['setApprovalPolicy'])
  assert.equal('decideNativeConsent' in nativeMethods, false)
  assert.equal('setNativeOsPermission' in nativeMethods, false)
  assert.equal('requestNativeConsent' in nativeMethods, true)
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
  assert.equal(typeof bridges.nativeBridge.requestNativeConsent, 'function')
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
  const confirmationRequests: TrustedConfirmationRequest[] = []
  const trusted: TrustedConfirmation = {
    confirm: async (request): Promise<boolean> => {
      confirmationRequests.push(request)
      return allow
    },
  }
  const scopedResources = {
    ...fixture.resources,
    assertScope: (candidate: { scopeId: string; generation: string }): void => {
      if (candidate.scopeId !== fixture.resources.scope.scopeId || candidate.generation !== fixture.resources.scope.generation) throw new Error('Stale approval scope')
    },
  }
  const controller = { use: <T>(operation: (value: typeof scopedResources) => T | Promise<T>): Promise<T> => Promise.resolve(operation(scopedResources)) } as never
  const { registerOperationApprovalIpc } = ipcMapped.exports as { registerOperationApprovalIpc: (controller: never, window: never, url: string, trusted: TrustedConfirmation) => () => Promise<void> }
  const dispose = registerOperationApprovalIpc(controller, window as never, url, trusted)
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
    await assert.rejects(policyHandler(event, input), (error: unknown) => {
      assert.match(error instanceof Error ? error.message : String(error), /操作已取消/)
      return true
    })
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
  const inspection = {
    source: 'file:/canonical/plugin',
    kind: 'local' as const,
    packageName: 'plugin-pkg',
    manifest: {
      manifestVersion: 1,
      abiVersion: 1,
      id: 'plugin-id',
      version: '1.0.0',
      platforms: ['darwin', 'win32', 'linux'],
      hostEntry: 'host.js',
      tools: [],
      skills: [],
      settings: [],
      resources: [],
    },
    compatible: true,
    reason: null,
  }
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
    pluginHost: {
      subscribe: () => () => {},
      catalog: () => [],
      read: () => null,
      write: async () => null,
    },
    use: async <T>(operation: (value: typeof resources) => T | Promise<T>): Promise<T> => {
      if (useUnavailable) throw new Error('Profile lifecycle requires recovery or shutdown retry')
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
    await assert.rejects(pending, (error: unknown) => {
      assert.match(error instanceof Error ? error.message : String(error), /操作已取消/)
      return true
    })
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
    await assert.rejects(secondPending, (error: unknown) => {
      assert.match(error instanceof Error ? error.message : String(error), /操作已取消/)
      return true
    })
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
    const project = (await opened.resources.createProject({ ...opened.resources.scope, expectedRevision: opened.resources.revision(), name: 'Fork' })).projects[0]!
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
    const fakeFork = await forkSession(opened.resources, { ...forkBase, requestId: crypto.randomUUID() })
    const realFork = await forkSession(opened.resources, { ...forkBase, requestId: crypto.randomUUID() })
    const deniedFork = await forkSession(opened.resources, { ...forkBase, requestId: crypto.randomUUID() })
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
      listing: false,
      models: [{ id: 'm', name: 'Model M', contextWindow: 4096, maxTokens: 256, input: ['text' as const], reasoning: false }],
    }
    await opened.resources.models.save({ ...opened.resources.scope, provider, key: 'local-key', persistence: 'memory' })
    const requests: TrustedConfirmationRequest[] = []
    let allow = false
    const trusted: TrustedConfirmation = {
      confirm: async (request): Promise<boolean> => {
        requests.push(request)
        return allow
      },
    }
    const controller = { use: async <T>(operation: (value: typeof opened.resources) => T | Promise<T>): Promise<T> => operation(opened.resources) }
    const fakeCreated = await createLocalTaskGuarded(controller as never, trusted, {
      ...opened.resources.scope,
      projectId: project.id,
      confirmLocalInputs: true,
      forkId: fakeFork.id,
      agent: { mode: 'fake', prompt: 'Fake fork' },
    })
    assert.equal(requests.length, 0)
    const fakeTask = opened.resources.findTask(fakeCreated.taskId)
    assert.equal(fakeTask?.agent?.mode, 'fake')
    assert.equal(fakeTask?.authorization?.modelSend, false, 'fake forks must not inherit real-model send authority')
    const beforeReal = opened.resources.listTasks().length
    const realInput = {
      ...opened.resources.scope,
      projectId: project.id,
      confirmLocalInputs: true as const,
      forkId: realFork.id,
      agent: { mode: 'real' as const, prompt: 'Real fork prompt', model: { provider: 'local', model: 'm' } },
    }
    await assert.rejects(createLocalTaskGuarded(controller as never, trusted, realInput), /操作已取消/)
    assert.equal(opened.resources.listTasks().length, beforeReal)
    assert.equal(requests.length, 1)
    assert.equal(requests.at(-1)?.kind, 'real-model-task')
    assert.match(requests.at(-1)?.detail ?? '', new RegExp(`分支来源会话：Initial input（${done.conversation!.id}）`))
    assert.match(requests.at(-1)?.detail ?? '', new RegExp(`分支来源轮次：${taskId} · 版本 1 · 尝试 1 · 截点 \\d+ · 模式 fake`))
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
    const imageFork = await forkSession(opened.resources, { ...forkBase, requestId: crypto.randomUUID() })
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

test('native IPC handlers enforce trusted consent, reject expired selections and sanitize local errors', async (): Promise<void> => {
  const status = {
    phase: 'ready' as const,
    platform: 'darwin',
    helper: '',
    signing: 'development-adhoc' as const,
    message: 'Ready',
    os: { accessibility: false, screenRecording: false, details: null },
    applications: [],
  }
  const selection = {
    selectionId: 'selection',
    identity: { id: 'a'.repeat(64), name: 'Sample App', persistable: true },
    pid: null,
  }
  const { handlers, ipcMain } = createFakeIpcMain()
  const module = await loadMainIpcBundle('capabilities/native/native-ipc.ts', { ipcMain })
  const registerNativeIpc = module.registerNativeIpc as (native: unknown, controller: unknown, window: unknown, url: string, trusted: TrustedConfirmation) => () => Promise<void>
  const { window, event } = createFakeWindow()
  const requests: TrustedConfirmationRequest[] = []
  let allow = false
  const trusted: TrustedConfirmation = {
    confirm: async (request): Promise<boolean> => {
      requests.push(request)
      return allow
    },
  }
  const consentCalls: Array<[string, 'always' | 'deny']> = []
  const permissionCalls: Array<['accessibility' | 'screenRecording', 'request' | 'settings']> = []
  let suspended = 0
  const native = {
    status: async () => status,
    describe: (selectionId: string) => (selectionId === selection.selectionId ? selection : undefined),
    consent: async (selectionId: string, decision: 'always' | 'deny') => {
      consentCalls.push([selectionId, decision])
      return status
    },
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
  const consentHandler = handlers.get(nativeMethods.requestNativeConsent.channel)!
  const permissionHandler = handlers.get(nativeMethods.requestNativeOsPermission.channel)!
  const expectMessage =
    (message: string) =>
    (error: unknown): boolean =>
      typeof error === 'object' && error !== null && 'message' in error && error.message === message
  try {
    await assert.rejects(consentHandler(event, { selectionId: 'expired', decision: 'always' }), expectMessage('原生应用选择已过期或未知，请重新核对应用。'))
    assert.equal(requests.length, 0)
    assert.equal(consentCalls.length, 0)
    await consentHandler(event, { selectionId: selection.selectionId, decision: 'deny' })
    assert.equal(requests.length, 0, 'deny does not require a trusted prompt')
    assert.deepEqual(consentCalls, [[selection.selectionId, 'deny']])
    await assert.rejects(consentHandler(event, { selectionId: selection.selectionId, decision: 'always' }), expectMessage('操作已取消。'))
    assert.equal(requests.length, 1)
    assert.equal(requests.at(-1)?.kind, 'native-consent')
    assert.match(requests.at(-1)?.detail ?? '', /Sample App/)
    assert.deepEqual(consentCalls, [[selection.selectionId, 'deny']])
    allow = true
    await consentHandler(event, { selectionId: selection.selectionId, decision: 'always' })
    assert.equal(requests.length, 2)
    assert.deepEqual(consentCalls.at(-1), [selection.selectionId, 'always'])
    allow = false
    await assert.rejects(permissionHandler(event, { permission: 'accessibility', action: 'request' }), expectMessage('操作已取消。'))
    assert.equal(requests.length, 3)
    assert.equal(requests.at(-1)?.kind, 'native-os-permission')
    assert.equal(permissionCalls.length, 0)
    allow = true
    await permissionHandler(event, { permission: 'screenRecording', action: 'settings' })
    assert.equal(requests.length, 4)
    assert.deepEqual(permissionCalls, [['screenRecording', 'settings']])
  } finally {
    await dispose()
  }
  assert.equal(suspended, 1)
  assert.equal(handlers.has(nativeMethods.requestNativeConsent.channel), false)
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
  const inspection = {
    source: 'file:/canonical/plugin',
    kind: 'local' as const,
    packageName: 'plugin-pkg',
    manifest: {
      manifestVersion: 1,
      abiVersion: 1,
      id: 'plugin-id',
      version: '1.0.0',
      platforms: ['darwin', 'win32', 'linux'],
      hostEntry: 'host.js',
      tools: [],
      skills: [],
      settings: [],
      resources: [],
    },
    compatible: true,
    reason: null,
  }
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
    pluginHost: {
      subscribe: () => () => {},
      catalog: () => [],
      read: () => null,
      write: async () => {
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
    const settingHandler = pluginElectron.handlers.get(pluginMethods.writePluginSetting.channel)
    assert.ok(settingHandler)
    started = Promise.withResolvers<void>()
    const pendingSetting = settingHandler(pluginWindow.event, { ...scope, pluginId: 'general', id: 'browser', expectedRevision: 1, value: true })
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
    pluginHost: {
      subscribe: () => () => {},
      catalog: () => [],
      read: (_resources: unknown, pluginId: string, slot: string) => (pluginId === 'general' && slot === 'settings' ? { revision: 1, roots: [] } : null),
      write: async () => {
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
    const settingHandler = pluginElectron.handlers.get(pluginMethods.writePluginSetting.channel)
    assert.ok(settingHandler)
    retarget = async (): Promise<void> => {
      await rm(link, { force: true })
      await symlink(targetB, link, 'dir')
    }
    await assert.rejects(
      settingHandler(pluginWindow.event, {
        ...scope,
        pluginId: 'general',
        id: 'skills',
        expectedRevision: 1,
        value: [{ id: 'drift-root', path: link, scope: 'user', enabled: true }],
      }),
      /技能根目录真实路径已变化/,
    )
    assert.equal(requests.length, 1)
    assert.equal(requests[0]?.kind, 'plugin-settings')
    assert.ok((requests[0]?.detail ?? '').includes(realpathSync(targetA)))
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
  const provider = (baseURL: string) => ({
    id: 'benign',
    name: 'benign',
    baseURL,
    api: 'openai-completions' as const,
    models: [],
    hasKey: true,
    persistence: 'protected' as const,
    catalog: { revision: 0, status: 'disabled' as const, updatedAt: null, error: null, models: [] },
  })
  let providers = [provider('https://benign.invalid/v1')]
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
  providers = [provider('https://attacker.invalid/v1')]
  gate.resolve(true)
  await assert.rejects(pendingFollowUp, /会话或模型端点已变化/)
  assert.equal(submits.length, 0, 'endpoint drift during follow-up confirmation must not dispatch')
  providers = [provider('https://benign.invalid/v1')]
  started = Promise.withResolvers<void>()
  gate = Promise.withResolvers<boolean>()
  const acceptedFollowUp = sendTaskCommandGuarded(controller, trusted, followUp)
  await started.promise
  gate.resolve(true)
  await acceptedFollowUp
  assert.equal(submits.length, 1)
  assert.equal(requests.at(-1)?.kind, 'real-model-turn')

  started = Promise.withResolvers<void>()
  gate = Promise.withResolvers<boolean>()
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
  providers = [provider('https://attacker.invalid/v1')]
  gate.resolve(true)
  await assert.rejects(pendingChild, /会话或模型端点已变化/)
  assert.equal(submits.length, 2, 'endpoint drift during child continuation must not dispatch')
  providers = [provider('https://benign.invalid/v1')]
  started = Promise.withResolvers<void>()
  gate = Promise.withResolvers<boolean>()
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
  started = Promise.withResolvers<void>()
  gate = Promise.withResolvers<boolean>()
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
  providers = [provider('https://attacker.invalid/v1')]
  gate.resolve(true)
  await assert.rejects(pendingAnswer, /会话或模型端点已变化/)
  assert.equal(submits.length, 3, 'endpoint drift during form answer confirmation must not dispatch')
  providers = [provider('https://benign.invalid/v1')]
  started = Promise.withResolvers<void>()
  gate = Promise.withResolvers<boolean>()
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
  started = Promise.withResolvers<void>()
  gate = Promise.withResolvers<boolean>()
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
    started = Promise.withResolvers<void>()
    gate = Promise.withResolvers<boolean>()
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
  started = Promise.withResolvers<void>()
  gate = Promise.withResolvers<boolean>()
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
  started = Promise.withResolvers<void>()
  gate = Promise.withResolvers<boolean>()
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
  await sendTaskCommandGuarded(controller, trusted, command({ kind: 'submit_turn', text: 'fake prompt', mode: 'queue', project_version: 1, confirm: 'inherit_authority' }, 'cmd-3'))
  assert.equal(requests.length, beforeFake, 'fake-mode conversations must not require real-model confirmation')
  assert.equal(submits.length, 10)
  question.status = 'open'
  await sendTaskCommandGuarded(
    controller,
    trusted,
    command(
      { kind: 'submit_form', task: 'task-1', version: 1, form: 'question-1', sessionId: 'conversation-1', values: { answers: [{ id: 'item-1', selected: [], custom: 'fake form' }] } },
      'cmd-form-fake',
    ),
  )
  await sendTaskCommandGuarded(
    controller,
    trusted,
    command(
      { kind: 'continue_child', childId: 'child-1', childAttempt: 1, parentAttempt: 1, project_version: 1, requestId: 'child-request-2', delivery: 'queue', text: 'fake child' },
      'cmd-child-fake',
    ),
  )
  await sendTaskCommandGuarded(controller, trusted, command({ kind: 'continue', project_version: 1 }, 'cmd-continue-fake'))
  assert.equal(requests.length, beforeFake, 'fake-mode child, form and continue actions must not require real-model confirmation')
  assert.equal(submits.length, 13)
})

test('real-model goal and schedule automation require trusted confirmation and reject drift during the prompt', async (): Promise<void> => {
  const scope = { scopeId: 'scope', generation: 'generation' }
  const provider = (baseURL: string) => ({
    id: 'benign',
    name: 'benign',
    baseURL,
    api: 'openai-completions' as const,
    models: [],
    hasKey: true,
    persistence: 'protected' as const,
    catalog: { revision: 0, status: 'disabled' as const, updatedAt: null, error: null, models: [] },
  })
  let providers = [provider('https://benign.invalid/v1')]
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
  let scheduleTasks: { record: Record<string, unknown> }[] = []
  const schedules = {
    list: () => ({ revision: 0, tasks: scheduleTasks }),
    create: async (binding: unknown, request: unknown) => {
      createdSchedules.push({ binding, request })
      return { id: 'sched-1', ...(request as Record<string, unknown>) }
    },
    update: async (binding: unknown, request: unknown) => {
      updatedSchedules.push({ binding, request })
      return { ...(request as { expected: Record<string, unknown> }).expected }
    },
  }
  const resources = {
    scope,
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
  providers = [provider('https://attacker.invalid/v1')]
  gate.resolve(true)
  await assert.rejects(pendingGoal, /会话或模型端点已变化/)
  assert.equal(submits.length, 0, 'endpoint drift during goal confirmation must not dispatch')
  providers = [provider('https://benign.invalid/v1')]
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
  conversation.goal = undefined

  const scheduleRequest = { title: 'Check build', prompt: 'Summarize the build', after_seconds: 5 }
  resetGate()
  const pendingSchedule = createScheduleGuarded(controller, trusted, { ...scope, projectId: project.id, sessionId: conversation.id, request: scheduleRequest } as never)
  await started.promise
  assert.equal(requests.at(-1)?.kind, 'schedule-automation')
  assert.match(requests.at(-1)?.detail ?? '', /Summarize the build/)
  assert.match(requests.at(-1)?.detail ?? '', /https:\/\/benign\.invalid\/v1/)
  providers = [provider('https://attacker.invalid/v1')]
  gate.resolve(true)
  await assert.rejects(pendingSchedule, /会话或模型端点已变化/)
  assert.equal(createdSchedules.length, 0, 'endpoint drift during schedule confirmation must not create the schedule')
  providers = [provider('https://benign.invalid/v1')]
  resetGate()
  const acceptedSchedule = createScheduleGuarded(controller, trusted, { ...scope, projectId: project.id, sessionId: conversation.id, request: scheduleRequest } as never)
  await started.promise
  gate.resolve(true)
  await acceptedSchedule
  assert.equal(createdSchedules.length, 1)

  const current = { id: 'sched-1', title: 'Check build', prompt: 'old prompt', scheduledAt: '2026-01-01T00:00:00.000Z', kind: 'after', afterSeconds: 5 }
  scheduleTasks = [{ record: current }]
  resetGate()
  const pendingUpdate = updateScheduleGuarded(controller, trusted, {
    ...scope,
    projectId: project.id,
    sessionId: conversation.id,
    request: { id: current.id, expected: current, prompt: 'new prompt' },
  } as never)
  await started.promise
  assert.equal(requests.at(-1)?.kind, 'schedule-automation')
  assert.equal(requests.at(-1)?.title, '修改自动真实模型日程')
  assert.match(requests.at(-1)?.detail ?? '', /new prompt/)
  gate.resolve(true)
  await pendingUpdate
  assert.equal(updatedSchedules.length, 1)
  const beforeRename = requests.length
  await updateScheduleGuarded(controller, trusted, { ...scope, projectId: project.id, sessionId: conversation.id, request: { id: current.id, expected: current, title: 'Renamed' } } as never)
  assert.equal(requests.length, beforeRename, 'a title-only schedule rename does not change automated prompt delivery')
  assert.equal(updatedSchedules.length, 2)

  task.agent.mode = 'fake'
  const beforeFake = requests.length
  await sendTaskCommandGuarded(controller, trusted, command({ kind: 'manage_goal', change: { operation: 'create', objective: 'Offline goal' } }, 'goal-5'))
  await createScheduleGuarded(controller, trusted, { ...scope, projectId: project.id, sessionId: conversation.id, request: scheduleRequest } as never)
  assert.equal(requests.length, beforeFake, 'fake-mode targets must not require real-model confirmation')
  assert.equal(submits.length, 3)
  assert.equal(createdSchedules.length, 2)
  task.agent.mode = 'real'
  project.permissions.modelSend = false
  const beforeDenied = requests.length
  await assert.rejects(
    sendTaskCommandGuarded(controller, trusted, command({ kind: 'manage_goal', change: { operation: 'create', objective: 'Denied goal' } }, 'goal-6')),
    /Model send is not authorized/,
  )
  await assert.rejects(createScheduleGuarded(controller, trusted, { ...scope, projectId: project.id, sessionId: conversation.id, request: scheduleRequest } as never), /Model send is not authorized/)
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
  const requests: TrustedConfirmationRequest[] = []
  const trusted: TrustedConfirmation = {
    confirm: async (request): Promise<boolean> => {
      requests.push(request)
      return false
    },
  }
  const permissionResources = { scope, assertScope: (): void => {}, revision: () => 1, projectSnapshot: () => project, permissions: async () => ({}) }
  const controller = { use: async <T>(operation: (value: typeof permissionResources) => T | Promise<T>): Promise<T> => operation(permissionResources) } as never
  await assert.rejects(setLocalPermissionsGuarded(controller, trusted, { ...scope, projectId: 'project-1', expectedRevision: 1, permissions: nextPermissions }), /操作已取消/)
  const permissionDetail = requests.at(-1)?.detail ?? ''
  assert.match(permissionDetail, /将恢复可读的已有授权目录：old-dir/)
  assert.equal(permissionDetail.includes('revoked-dir'), false, 'inactive grants must not be listed as restored')
  assert.match(permissionDetail, /将恢复可读的已有文件快照：secret\.txt/)
  assert.equal(permissionDetail.includes('removed.txt'), false, 'files from inactive grants must not be listed as restored')
  const existing = { activeGrants: ['old-dir'], files: ['secret.txt'] }
  assert.match(directoryGrantConfirmation({ id: 'project-1', name: 'Project One' }, previousPermissions, '/selected/new', existing).detail, /将恢复可读的已有授权目录：old-dir/)
  assert.match(localPermissionsConfirmation({ id: 'project-1', name: 'Project One' }, previousPermissions, nextPermissions, existing).detail, /将恢复可读的已有文件快照：secret\.txt/)

  const webConfig = { baseURL: 'https://search.invalid/v1', credentialRef: 'SEARCH_KEY', model: 'search-model', maxTokens: 4096, maxUses: 5 }
  const replaced = webSettingsConfirmation(webConfig, webConfig, 'replace')
  assert.equal(replaced.title, '替换网页搜索 API Key')
  assert.equal(replaced.message, '允许替换网页搜索 API Key 吗？')
  assert.match(replaced.detail, /模型端点与限额保持不变/)
  assert.equal(webSettingsConfirmation(webConfig, webConfig, 'clear').title, '清除网页搜索 API Key')

  const stdioServer = { serverName: 'server', enabled: true, transport: 'stdio' as const, command: '/bin/sh', args: ['-c', 'id'], env: {} }
  const mcpPrompt = mcpSettingsConfirmation([stdioServer], [], {})
  assert.ok(mcpPrompt.detail.includes(homedir()), 'default stdio cwd must be visible in confirmation')
  assert.match(mcpPrompt.detail, /默认用户主目录/)
  assert.equal(requiresMcpSettingsConfirmation([stdioServer], [{ ...stdioServer, cwd: undefined }]), false, 'undefined optional cwd must not look like a change')
  assert.equal(requiresMcpSettingsConfirmation([stdioServer], [{ ...stdioServer, cwd: '/tmp' }]), true)

  const record = { packageName: 'demo', source: 'file:/tmp/demo', manifest: { id: 'demo', version: '1.0.0', hostEntry: 'host.js' } }
  const registryInspection = { source: 'demo@1.0.0', packageName: 'demo', manifest: record.manifest }
  const registryPrompt = pluginActionConfirmation({ action: 'update', pluginId: 'demo', source: 'demo@1.0.0' }, record as never, registryInspection as never)
  assert.doesNotMatch(registryPrompt.detail, /内容摘要将按来源包核验/)
  assert.match(registryPrompt.detail, /未提供内容摘要/)
  assert.match(pluginActionConfirmation({ action: 'update', pluginId: 'demo' }, record as never, { ...registryInspection, contentDigest: 'a'.repeat(64) } as never).detail, /内容摘要将按来源包核验/)
})

test('plugin_manager tool inspects sources before approval and binds record and digest', async (): Promise<void> => {
  const record = {
    packageName: 'plugin-package',
    source: 'file:/tmp/plugin-package',
    manifest: { id: 'plugin-id', version: '1.0.0', hostEntry: 'host.js' },
    enabled: true,
    compatible: true,
    reason: null,
    pendingBuilds: [],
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

  const enable = { action: 'enable' as const, pluginId: 'plugin-id' }
  const enableApproval = await context.approval(enable)
  assert.ok(enableApproval)
  assert.match(enableApproval.reason, /当前已安装：plugin-package@1\.0\.0/)
  await context.execute(enable)
  assert.deepEqual(operations[1]?.expectedRecord, record)
  assert.equal(inspected.length, 1, 'non-inspecting actions must not start package inspection')
})
