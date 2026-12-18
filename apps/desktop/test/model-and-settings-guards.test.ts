import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { type ExecutionSettings, type OperationApproval } from '@workspace/shared'
import { modelRouteState, type TrustedConfirmation, type TrustedConfirmationRequest } from '../src/app/authorization-policy.ts'
import {
  chooseDirectoryGuarded,
  createLocalTaskGuarded,
  removeModelProviderGuarded,
  saveExecutionSettingsGuarded,
  saveMcpSettingsGuarded,
  saveModelProviderGuarded,
  saveWebSettingsGuarded,
  selectTaskModelGuarded,
  setApprovalPolicyGuarded,
  setLocalPermissionsGuarded,
} from '../src/app/privileged-actions.ts'
import { operationApprovals } from '../src/execution/approvals/operation-approvals.ts'
import { prepareChatInput } from '../src/sessions/chat-service.ts'
import { createPiFixture } from './fixtures/pi.ts'
import { baseSettings } from './fixtures/authorization.ts'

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
