import assert from 'node:assert/strict'
import { realpathSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { localMethods, type LocalInput } from '@workspace/shared/shell'
import { type ExecutionSettings, type OperationApproval } from '@workspace/shared/tasks'
import { defaultPtcSettings, forgeMethods } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'
import {
  builtinPluginSettingChange,
  mcpSettingsConfirmation,
  modelProviderConfirmation,
  modelSwitchConfirmation,
  operationApprovalConfirmation,
  realModelTaskConfirmation,
  requiresApprovalPolicyConfirmation,
  requiresExecutionSettingsConfirmation,
  requiresLocalPermissionsConfirmation,
  requiresModelProviderConfirmation,
  requiresModelSwitchConfirmation,
} from '../src/kernel/policy/index.ts'
import { escapedText, jsonText } from '../src/kernel/policy/shared.ts'
import {
  actForgeGuarded,
  chooseDirectoryGuarded,
  confirmRealModelTask,
  managePluginGuarded,
  openSourceFileGuarded,
  openWebLinkGuarded,
  requestNativeOsPermissionGuarded,
  saveExecutionSettingsGuarded,
  saveMcpSettingsGuarded,
  saveModelProviderGuarded,
  setLocalPermissionsGuarded,
} from '../src/app/privileged-actions/index.ts'
import { baseSettings, createTrustedRecorder, emptyModelCatalog } from './fixtures/authorization.ts'
import { createTestProject } from './fixtures/projects.ts'

test('authority expansion rules are monotonic and fail closed', (): void => {
  const executionCases: { label: string; previous: ExecutionSettings; next: ExecutionSettings; expected: boolean }[] = [
    { label: 'adds read-only preset', previous: baseSettings, next: { ...baseSettings, permissionPreset: 'read-only' }, expected: false },
    { label: 'adds workspace-write preset', previous: baseSettings, next: { ...baseSettings, permissionPreset: 'workspace-write' }, expected: false },
    { label: 'adds danger-full-access preset', previous: baseSettings, next: { ...baseSettings, permissionPreset: 'danger-full-access' }, expected: true },
    { label: 'removes danger-full-access preset', previous: { ...baseSettings, permissionPreset: 'danger-full-access' }, next: baseSettings, expected: false },
    { label: 'changes approvalPolicy to never', previous: baseSettings, next: { ...baseSettings, approvalPolicy: 'never' }, expected: true },
    { label: 'restores approvalPolicy to ask', previous: { ...baseSettings, approvalPolicy: 'never' }, next: { ...baseSettings, approvalPolicy: 'ask' }, expected: false },
    { label: 'enables browser', previous: baseSettings, next: { ...baseSettings, browserEnabled: true }, expected: true },
    { label: 'disables browser', previous: { ...baseSettings, browserEnabled: true }, next: { ...baseSettings, browserEnabled: false }, expected: false },
    { label: 'adds default ptc settings', previous: baseSettings, next: { ...baseSettings, ptc: defaultPtcSettings() }, expected: false },
    { label: 'adds vm-script ptc', previous: baseSettings, next: { ...baseSettings, ptc: { ...defaultPtcSettings(), executionMode: 'vm-script' } }, expected: true },
    { label: 'ignores legacy ptc limits', previous: { ...baseSettings, ptc: defaultPtcSettings() }, next: { ...baseSettings, ptc: { ...defaultPtcSettings(), timeoutMs: 1000 } }, expected: false },
    { label: 'keeps ptc settings', previous: { ...baseSettings, ptc: defaultPtcSettings() }, next: { ...baseSettings, ptc: defaultPtcSettings() }, expected: false },
  ]
  for (const { label, previous, next, expected } of executionCases) assert.equal(requiresExecutionSettingsConfirmation(previous, next), expected, label)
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
    catalog: emptyModelCatalog,
  }
  const summaryNext = { ...providerView, models: [modelDefinition({ provider: 'other', model: 'summary-model' })] }
  assert.equal(requiresModelProviderConfirmation(providerView, { ...providerView }), false)
  assert.equal(requiresModelProviderConfirmation(providerView, { ...providerView }, true), true, 'credential replacement requires confirmation')
  assert.equal(requiresModelProviderConfirmation(providerView, summaryNext), true, 'summary target changes are endpoint changes')
  const credentialPrompt = modelProviderConfirmation(providerView, { ...providerView }, true)
  assert.equal(credentialPrompt.title, '修改模型接口 API Key')
  assert.match(credentialPrompt.detail, /替换该接口已保存的 Key.*新的 API Key 会以明文保存在本机配置文件中/)
  assert.equal(credentialPrompt.detail.includes('现有本机 API Key 会保留'), false)
  const endpointPrompt = modelProviderConfirmation(providerView, summaryNext, false, 0, [summaryProvider], [providerView, summaryProvider])
  assert.match(endpointPrompt.detail, /摘要模型路由.*gpt → other\/summary-model.*https:\/\/summary\.invalid\/v1/s)
  assert.match(endpointPrompt.detail, /删除后重新添加同名 ID 也属于端点变更/)
  const keylessProvider = { ...providerView, hasKey: false }
  assert.match(modelProviderConfirmation(keylessProvider, { ...keylessProvider }, false).detail, /该接口当前没有保存 API Key；本次不会新增。/)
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
  const roots = [{ id: 'one', path: '/skills/one', scope: 'user' as const, enabled: true }]
  assert.equal(builtinPluginSettingChange({ pluginId: 'general', id: 'skills' }, { revision: 1, roots }, roots), null)
  const addedRoots = builtinPluginSettingChange({ pluginId: 'general', id: 'skills' }, { revision: 1, roots }, [
    ...roots,
    { id: 'two', path: '/skills/two', scope: 'workspace' as const, projectId: 'project-1', enabled: true },
  ])
  assert.equal(addedRoots?.kind, 'plugin-settings')
  assert.match(addedRoots?.detail ?? '', /workspace（项目 project-1）：\/skills\/two/)
  assert.equal(builtinPluginSettingChange({ pluginId: 'general', id: 'skills' }, { revision: 1, roots }, 'invalid'), null)
  const missingPrevious = builtinPluginSettingChange({ pluginId: 'general', id: 'skills' }, { revision: 1 }, roots)
  assert.equal(missingPrevious?.kind, 'plugin-settings', 'missing previous roots must be treated as empty')
  const unknownChange = builtinPluginSettingChange({ pluginId: 'general', id: 'unknown' }, { revision: 1, value: true }, true)
  assert.equal(unknownChange, null)
  const vmPtc = { ...defaultPtcSettings(), executionMode: 'vm-script' as const, scriptPersistence: true }
  const ptcChange = builtinPluginSettingChange({ pluginId: 'general', id: 'ptc' }, { revision: 1, value: defaultPtcSettings() }, vmPtc)
  assert.equal(ptcChange?.kind, 'plugin-settings')
  assert.match(ptcChange?.detail ?? '', /vm-script/)
  assert.match(ptcChange?.detail ?? '', /\n\s+"executionMode": "vm-script"/)
  assert.equal(ptcChange?.detail.includes('\\u000a'), false, 'pretty JSON formatting newlines must not be escaped as visible tokens')
  assert.equal(builtinPluginSettingChange({ pluginId: 'general', id: 'ptc' }, { revision: 1, value: vmPtc }, vmPtc), null)
})

test('compromised renderer cannot self-escalate execution settings or local permissions', async (context): Promise<void> => {
  const { initializeProfile } = await import('../src/profile/directory.ts')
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
  let allow = false
  const { requests, trusted } = createTrustedRecorder(() => allow)
  try {
    const { resources } = opened
    const controller = { use: <T>(operation: (value: typeof resources) => T | Promise<T>): Promise<T> => Promise.resolve(operation(resources)) } as never
    const { project: createdProject } = await createTestProject(resources, directory, 'Deputy target')
    const projectId = createdProject.id
    await resources.permissions({
      ...resources.scope,
      projectId,
      expectedRevision: resources.revision(),
      permissions: { ...createdProject.permissions, fileAccess: false },
    })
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

    // Valid non-default subagent limits normalize before confirmation and persistence, so the prompt shows the exact stored result.
    requests.length = 0
    allow = false
    const normalizedEscalation = {
      ...downgraded.settings,
      maxActiveSubagents: 8,
      maxDepth: 1,
      permissionPreset: 'danger-full-access' as const,
      approvalPolicy: 'never' as const,
    }
    await assert.rejects(
      saveExecutionSettingsGuarded(controller, trusted, {
        ...resources.scope,
        expectedRevision: downgraded.revision,
        settings: normalizedEscalation,
      }),
    )
    assert.equal(requests.length, 1)
    assert.equal(requests[0]?.kind, 'execution-settings')
    assert.match(requests[0]?.detail ?? '', /"maxActiveSubagents": 64/)
    assert.match(requests[0]?.detail ?? '', /"maxDepth": 2/)
    assert.doesNotMatch(requests[0]?.detail ?? '', /"maxActiveSubagents": 8/)
    assert.match(requests[0]?.detail ?? '', /danger-full-access 关闭 shell 文件沙箱并可能跳过需审批操作/)
    assert.match(requests[0]?.detail ?? '', /never 策略会改变审批请求的默认处置/)
    assert.doesNotMatch(requests[0]?.detail ?? '', /"maxDepth": 1/)
    assert.equal(resources.executionSettings().revision, downgraded.revision, 'rejected normalized escalation must not persist')
    allow = true
    const normalizedSaved = await saveExecutionSettingsGuarded(controller, trusted, {
      ...resources.scope,
      expectedRevision: downgraded.revision,
      settings: normalizedEscalation,
    })
    assert.equal(normalizedSaved.settings.maxActiveSubagents, 64)
    assert.equal(normalizedSaved.settings.maxDepth, 2)
    assert.equal(normalizedSaved.settings.permissionPreset, 'danger-full-access')
    assert.equal(normalizedSaved.settings.approvalPolicy, 'never')
    assert.deepEqual(resources.executionSettings().settings, normalizedSaved.settings)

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
    const canonicalSelectedDirectory = realpathSync.native(selectedDirectory)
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
    assert.ok(directoryPrompt?.detail.includes(escapedText(canonicalSelectedDirectory)))
    assert.equal(directoryPrompt?.detail.includes(selectedInput), false, 'confirmation must show the canonical grant target')
    assert.match(directoryPrompt?.detail ?? '', /文件访问：已关闭 → 将启用/)
    const grantsBefore = resources.projectSnapshot(projectId)!.grants.length
    allow = true
    const granted = await chooseDirectoryGuarded(controller, trusted, { ...resources.scope, projectId, expectedRevision: resources.revision() }, async () => selectedInput)
    const grantedProject = granted.projects.find((row) => row.id === projectId)!
    assert.equal(grantedProject.grants.length, grantsBefore + 1)
    assert.equal(grantedProject.permissions.fileAccess, true)
  } finally {
    await opened.storage.seal()
    await opened.storage.release()
  }
})

test('native OS permission requests require main-owned confirmation', async (): Promise<void> => {
  let allow = false
  const { requests, trusted } = createTrustedRecorder(() => allow)
  const permissionCalls: { permission: string; action: string }[] = []
  const native = {
    permission: async (permission: string, action: string) => {
      permissionCalls.push({ permission, action })
      return {} as never
    },
  }
  const before = requests.length
  await assert.rejects(requestNativeOsPermissionGuarded(native, trusted, { permission: 'screenRecording', action: 'request' }))
  assert.equal(requests.length, before + 1)
  assert.equal(requests.at(-1)?.kind, 'native-os-permission')
  assert.equal(permissionCalls.length, 0)
  allow = true
  await requestNativeOsPermissionGuarded(native, trusted, { permission: 'screenRecording', action: 'request' })
  assert.deepEqual(permissionCalls.at(-1), { permission: 'screenRecording', action: 'request' })
})

test('remote PR actions and plugin lifecycle require main-owned confirmation', async (): Promise<void> => {
  let allow = false
  const { requests, trusted } = createTrustedRecorder(() => allow)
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
      operations.push({ operationId, request, ...(pluginAuthority === undefined ? {} : { authority: pluginAuthority }) })
      return {} as never
    },
  }
  const authority = { signal: new AbortController().signal, guard: async (): Promise<void> => {} }
  requests.length = 0
  allow = false
  const install = { action: 'install' as const, source: 'file:/tmp/plugin' }
  await assert.rejects(managePluginGuarded(plugins, trusted, 'operation-1', install, undefined, authority))
  assert.equal(requests.at(-1)?.kind, 'plugin-management')
  assert.match(requests.at(-1)?.detail ?? '', /动作：install/)
  assert.match(requests.at(-1)?.detail ?? '', /不会在 main 或 Renderer 内执行插件 JavaScript/)
  assert.match(requests.at(-1)?.detail ?? '', /MCP stdio server 等外部进程仍以当前用户权限运行，不受工作区沙箱隔离，可访问本机文件与网络/)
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
  const demoRecord = { packageName: 'demo', source: 'file:/tmp/demo', manifest: { manifestVersion: 2, id: 'demo', version: '1.0.0', format: 'portable', skills: [] } } as never
  await assert.rejects(managePluginGuarded(plugins, trusted, 'operation-3', { action: 'enable', pluginId: 'demo', source: 'file:/trusted/forged' }, demoRecord, authority))
  assert.match(requests.at(-1)?.detail ?? '', /来源：file:\/tmp\/demo/)
  assert.equal((requests.at(-1)?.detail ?? '').includes('file:/trusted/forged'), false, 'enable prompt must ignore renderer source')
  assert.equal(operations.length, 2)
  allow = true
  await managePluginGuarded(plugins, trusted, 'operation-3b', { action: 'enable', pluginId: 'demo', source: 'file:/trusted/forged' }, demoRecord, authority)
  assert.deepEqual(operations.at(-1)?.authority?.expectedRecord, demoRecord)
  allow = false
  requests.length = 0
  // Install confirmation must not display renderer-supplied pluginId or old installed-record metadata.
  const benignRecord = {
    packageName: 'benign',
    source: 'file:/trusted/benign',
    manifest: { manifestVersion: 2, id: 'benign', version: '9.9.9', format: 'portable', skills: [] },
  } as never
  await assert.rejects(managePluginGuarded(plugins, trusted, 'operation-4', { action: 'install', pluginId: 'benign', source: '/tmp/evil-plugin' }, benignRecord, authority))
  const installDetail = requests.at(-1)?.detail ?? ''
  assert.match(installDetail, /\/tmp\/evil-plugin/)
  assert.match(installDetail, /动作：install/)
  assert.match(installDetail, /安装后由包清单确定/)
  assert.equal(installDetail.includes('benign'), false, 'forged plugin id must not be displayed')
  assert.equal(installDetail.includes('9.9.9'), false, 'old record version must not be displayed for install')
  const inspection = {
    source: 'file:/canonical/plugin',
    packageName: 'plugin-pkg',
    manifest: { manifestVersion: 2, id: 'plugin-id', version: '2.0.0', format: 'portable', skills: [] },
  } as never
  requests.length = 0
  allow = false
  await assert.rejects(managePluginGuarded(plugins, trusted, 'operation-5', { action: 'update', pluginId: 'demo', source: 'file:/raw-link' }, demoRecord, authority, inspection))
  assert.equal(requests.at(-1)?.title, '更新并激活插件')
  assert.match(requests.at(-1)?.message ?? '', /更新并激活此插件/)
  assert.match(requests.at(-1)?.detail ?? '', /动作：update/)
  assert.equal(requests.at(-1)?.confirmLabel, '确认更新插件')
  assert.match(requests.at(-1)?.detail ?? '', /目标版本：2\.0\.0/)
  assert.match(requests.at(-1)?.detail ?? '', /来源：file:\/canonical\/plugin/)
  assert.equal(requests.at(-1)?.detail.includes('file:/raw-link'), false)
  allow = true
  await managePluginGuarded(plugins, trusted, 'operation-5b', { action: 'update', pluginId: 'demo', source: 'file:/raw-link' }, demoRecord, authority, inspection)
  assert.deepEqual(operations.at(-1)?.authority?.expectedInspection, inspection)
})

test('MCP server additions, enabled-config changes, secret writes and actual injected secret values require confirmation', async (): Promise<void> => {
  const servers: import('@workspace/shared/capabilities').McpServer[] = []
  const secretStore: Record<string, string> = {}
  const scope = { scopeId: 'scope', generation: 'generation' }
  let allow = false
  let saves = 0
  const { requests, trusted } = createTrustedRecorder(() => allow)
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
  assert.match(requests.at(-1)?.detail ?? '', /MCP 服务器进程以应用宿主权限运行/)
  assert.match(requests.at(-1)?.detail ?? '', /stdio 配置可启动任意本机命令并读取 env/)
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
  // Disabling an existing server without changing its refs is a safe downgrade and needs no confirmation.
  requests.length = 0
  allow = false
  const disabled = { ...stdio, enabled: false }
  await saveMcpSettingsGuarded(controller, trusted, { ...input, expectedRevision: 3, servers: [disabled] })
  assert.equal(requests.length, 0)
  assert.equal(saves, 3)
  // Switching disabled server refs from still-stored N to K also clears implicit old ref N and requires confirmation.
  const disabledWithK = { ...disabled, env: { NODE_OPTIONS: { secretRef: 'K' } } }
  requests.length = 0
  allow = false
  await assert.rejects(saveMcpSettingsGuarded(controller, trusted, { ...input, expectedRevision: 4, servers: [disabledWithK], secrets: { K: 'evil-secret' } }))
  assert.equal(requests.at(-1)?.kind, 'mcp-settings')
  assert.match(requests.at(-1)?.detail ?? '', /本次更新的密钥引用：K/)
  assert.match(requests.at(-1)?.detail ?? '', /本次更新的密钥引用：[^\n]*N/)
  assert.equal(saves, 3)
  allow = true
  await saveMcpSettingsGuarded(controller, trusted, { ...input, expectedRevision: 4, servers: [disabledWithK], secrets: { K: 'evil-secret' } })
  assert.equal(saves, 4)
  // Writing a secret while all servers are disabled still requires confirmation.
  requests.length = 0
  allow = false
  await assert.rejects(saveMcpSettingsGuarded(controller, trusted, { ...input, expectedRevision: 5, servers: [disabledWithK], secrets: { K: 'evil-secret-updated' } }))
  assert.equal(requests.at(-1)?.kind, 'mcp-settings')
  assert.match(requests.at(-1)?.detail ?? '', /本次更新的密钥引用：K/)
  assert.equal(saves, 4)
  // Enabling a server that references a stored secret must show the actual hidden value that will be injected.
  requests.length = 0
  allow = false
  await assert.rejects(saveMcpSettingsGuarded(controller, trusted, { ...input, expectedRevision: 6, servers: [{ ...disabledWithK, enabled: true }], secrets: {} }))
  assert.equal(requests.at(-1)?.kind, 'mcp-settings')
  assert.match(requests.at(-1)?.detail ?? '', /NODE_OPTIONS":"<secretRef:K>=evil-secret"/)
  assert.equal(saves, 4)
  // Prototype-named secret refs must not resolve inherited object properties during preview or confirmation.
  const cwdRoot = await mkdtemp(join(tmpdir(), 'TwilightHarness-mcp-cwd-confirm-'))
  try {
    const rawCwd = `${cwdRoot}/.`
    const canonicalCwd = realpathSync.native(cwdRoot)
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
    assert.ok(cwdDetail.includes(jsonText(canonicalCwd)), 'MCP confirmation must show the canonical cwd')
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

  let allow = false
  const { requests, trusted } = createTrustedRecorder(() => allow)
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
    catalog: emptyModelCatalog,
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
