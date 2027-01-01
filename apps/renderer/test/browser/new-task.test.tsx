import { act, type ReactElement } from 'react'
import { MemoryRouter } from 'react-router'
import { expect, test } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { chatDocument, type ChatAttachment, type ChatDocument, type ProjectWorktreeOptions, type SessionEntry } from '@workspace/shared/sessions'
import type { ModelSelection, SpeechStatus } from '@workspace/shared/capabilities'
import { defaultPreferences, type DesktopBridge, type LocalSnapshot } from '@workspace/shared/shell'
import { useLocalView } from '../../src/app/local-state.ts'
import { NewTask } from '../../src/workbench/conversation/new-task.tsx'
import { createNewTask } from '../../src/workbench/execution/task-submission-operations.ts'
import { acknowledgeStructuredDraft, currentStructuredDraft } from '../../src/workbench/conversation/editor/structured-drafts.ts'
import { hasPendingNativeSelection } from '../../src/workbench/conversation/editor/chat-attachment-state.ts'
import { useWorkbench } from '../../src/workbench/workbench-state.ts'
import { useWorkspaceShell } from '../../src/workbench/workspace-shell.ts'
import { mountBrowserTest, settleBrowserTest, workbenchSnapshot, localSnapshot } from './fixture.tsx'
import '../../src/styles/globals.css'

const local = localSnapshot({ scopeId: 'improvements', generation: 'one' })
const scope = { scopeId: local.scopeId, generation: local.generation, projectId: 'project', conversationId: 'session', taskId: 'task' }

const readyModelSnapshot = {
  ...local,
  models: {
    selection: { provider: 'local', model: 'm1' },
    providers: [
      {
        id: 'local',
        name: 'Local',
        baseURL: 'https://local.invalid/v1',
        api: 'openai-completions' as const,
        hasKey: true,
        models: [],
        catalog: {
          revision: 1,
          status: 'ready' as const,
          updatedAt: 1,
          error: null,
          models: [{ id: 'm1', name: 'M1', contextWindow: 4096, maxTokens: 256, input: ['text' as const], reasoning: false }],
        },
      },
    ],
  },
}

const speechStatus = async (): Promise<SpeechStatus> => ({
  revision: 1,
  config: { source: 'huggingface', offlineDirectory: '', language: 'auto' },
  phase: 'unprepared',
  worker: 'idle',
  directory: '',
  cacheDirectory: '',
  platform: 'darwin-arm64',
  stage: '',
  completedBytes: 0,
  totalBytes: 0,
  error: null,
  assets: [],
})

const NewTaskView = (): ReactElement => {
  const sessionId = useWorkspaceShell((state) => state.sessionId)!
  return (
    <MemoryRouter>
      <NewTask key={sessionId} sessionId={sessionId} scope={scope} projectId={scope.projectId} onCreated={() => {}} />
    </MemoryRouter>
  )
}

test('worktree selection derives project checkout, picks a searched branch and stays isolated by session', async () => {
  const fixture = mountBrowserTest({
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
    loadChatDraft: async () => ({ revision: 1, document: chatDocument(), issues: [] }),
    saveChatDraft: async ({ document }) => ({ revision: 2, document, issues: [] }),
    getSpeechStatus: speechStatus,
    worktreeOptions: async () => ({
      available: true,
      reason: '',
      repository: '/workspace/repository',
      currentBranch: 'main',
      branches: ['main', 'feature/kept'],
      worktrees: ['/workspace/repository/.agents/worktrees/existing'],
    }),
  })
  const render = (): void => fixture.root.render(<NewTaskView />)
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: readyModelSnapshot })
      useWorkspaceShell.setState({ sessionId: scope.conversationId })
      render()
    })
    await expect.element(page.getByRole('button', { name: '会话工作区 原工作目录', exact: true })).toBeVisible()
    await act(async () => {
      await page.getByRole('button', { name: '会话工作区 原工作目录', exact: true }).click()
    })
    expect(document.body.querySelector('[aria-label="位置列表"] [role="option"][aria-current="true"]')?.textContent).toContain('原工作目录')
    expect(document.body.textContent).toContain('/workspace/repository · 当前分支 main')
    expect(document.body.textContent).toContain('已有 Worktree：1 个')
    expect(document.body.textContent).toContain('/workspace/repository/.agents/worktrees/existing')
    await act(async () => {
      await page.getByRole('option', { name: /新 Git worktree/ }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('#worktree-repository')).toBeNull()
    await expect.element(page.getByRole('button', { name: '会话工作区 新 Git worktree', exact: true })).toBeVisible()
    await expect.element(page.getByRole('button', { name: '起点分支 从 main', exact: true })).toBeVisible()
    await expect.poll(() => fixture.container.querySelector('[data-aria-hidden="true"]')).toBeNull()
    await expect.poll(() => getComputedStyle(document.body).pointerEvents).toBe('auto')
    await act(async () => {
      await page.getByRole('button', { name: /^会话工作区 / }).click()
    })
    await settleBrowserTest()
    expect(document.body.textContent).toContain('/workspace/repository · 当前分支 main')
    expect(document.body.textContent).toContain('已有 Worktree：1 个')
    expect(document.body.textContent).toContain('/workspace/repository/.agents/worktrees/existing')
    expect(document.body.querySelector('[aria-label="位置列表"] [role="option"][aria-current="true"]')?.textContent).toContain('新 Git worktree')
    await act(async () => {
      await page.getByRole('button', { name: /^会话工作区 / }).click()
    })
    await settleBrowserTest()
    await expect.poll(() => fixture.container.querySelector('[data-aria-hidden="true"]')).toBeNull()
    await expect.poll(() => getComputedStyle(document.body).pointerEvents).toBe('auto')
    await act(async () => {
      await page.getByRole('button', { name: /^起点分支 / }).click()
    })
    await settleBrowserTest()
    expect(document.body.querySelector('[aria-label="分支列表"] [role="option"][aria-current="true"]')?.textContent).toContain('main')
    await act(async () => {
      await page.getByPlaceholder('搜索分支…').fill('kept')
    })
    await act(async () => {
      await page.getByRole('option', { name: 'feature/kept' }).click()
    })
    await settleBrowserTest()
    await settleBrowserTest(() => fixture.root.render(null))
    await settleBrowserTest(render)
    await expect.element(page.getByRole('button', { name: '起点分支 从 feature/kept', exact: true })).toBeVisible()
    expect(fixture.container.textContent).toContain('从 feature/kept')
    await settleBrowserTest(() => useWorkspaceShell.setState({ sessionId: 'another' }))
    expect(fixture.container.textContent).not.toContain('从 feature/kept')
    await settleBrowserTest(() => useWorkspaceShell.setState({ sessionId: scope.conversationId }))
    expect(fixture.container.textContent).toContain('从 feature/kept')
    await act(async () => {
      await page.getByRole('button', { name: /^起点分支 / }).click()
    })
    await settleBrowserTest()
    expect(document.body.querySelector('[aria-label="分支列表"] [role="option"][aria-current="true"]')?.textContent).toContain('feature/kept')
    await act(async () => {
      await page.getByRole('option', { name: /使用主检出/ }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('#worktree-from-trigger')).toBeNull()
    expect(fixture.container.textContent).toContain('原工作目录')
    expect(fixture.container.textContent).not.toContain('从 feature/kept')
  } finally {
    await fixture.dispose()
  }
})

test('worktree session creation waits for available project options and submits repository and selected branch', async () => {
  const created: Parameters<DesktopBridge['createLocalTask']>[0][] = []
  let optionCalls = 0
  let markStarted!: () => void
  const started = new Promise<void>((resolve) => {
    markStarted = resolve
  })
  let rejectFirst!: (error: Error) => void
  const fixture = mountBrowserTest({
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
    worktreeOptions: async (): Promise<ProjectWorktreeOptions> => {
      optionCalls += 1
      if (optionCalls === 1) {
        markStarted()
        return new Promise<ProjectWorktreeOptions>((_resolve, reject) => {
          rejectFirst = reject
        })
      }
      return {
        available: true,
        reason: '',
        repository: '/workspace/repository',
        currentBranch: 'main',
        branches: ['main', 'feature/kept'],
        worktrees: [],
      }
    },
    loadChatDraft: async () => ({ revision: 1, document: chatDocument('准备创建工作树'), issues: [] }),
    saveChatDraft: async ({ document }) => ({ revision: 2, document, issues: [] }),
    prepareChatInput: async ({ id, document }) => ({ id, text: document.parts.map((part) => (part.kind === 'text' ? part.text : `@${part.label}`)).join('') }),
    createLocalTask: async (input) => {
      created.push(input)
      return { taskId: 'task-created', projectId: input.projectId }
    },
    getSpeechStatus: speechStatus,
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: readyModelSnapshot })
      useWorkspaceShell.setState({ sessionId: scope.conversationId })
      fixture.root.render(<NewTaskView />)
    })
    await act(async () => {
      await page.getByRole('button', { name: /^会话工作区 / }).click()
    })
    await act(async () => {
      await page.getByRole('option', { name: /新 Git worktree/ }).click()
    })
    await started
    await settleBrowserTest()
    await expect.poll(() => getComputedStyle(document.body).pointerEvents).toBe('auto')
    await expect.poll(() => fixture.container.querySelector('[data-aria-hidden="true"]')).toBeNull()
    expect(fixture.container.textContent).toContain('正在读取项目 Git 信息…')
    await expect.element(page.getByRole('button', { name: '创建本机任务', exact: true })).toBeDisabled()
    expect(Array.from(fixture.container.querySelectorAll('button')).find((button) => button.textContent?.trim() === '选择起点分支')?.disabled).toBe(true)
    expect(page.getByRole('textbox', { name: '任务要求', exact: true }).element().getAttribute('aria-disabled')).toBe('true')
    expect((page.getByRole('button', { name: '语音输入', exact: true }).element() as HTMLButtonElement).disabled).toBe(true)

    await settleBrowserTest(() => rejectFirst(new Error('Git 信息读取失败')))
    expect(fixture.container.querySelector('[role="alert"]')?.textContent).toBe('Git 信息读取失败')
    await expect.element(page.getByRole('button', { name: '创建本机任务', exact: true })).toBeDisabled()
    expect(page.getByRole('textbox', { name: '任务要求', exact: true }).element().getAttribute('aria-disabled')).toBe('true')
    expect((page.getByRole('button', { name: '语音输入', exact: true }).element() as HTMLButtonElement).disabled).toBe(true)
    await act(async () => {
      await page.getByRole('button', { name: '重试', exact: true }).click()
    })
    await settleBrowserTest()
    expect(optionCalls).toBe(2)
    expect(fixture.container.textContent).toContain('从 main')
    await expect.element(page.getByRole('button', { name: '创建本机任务', exact: true })).toBeEnabled()
    expect(page.getByRole('textbox', { name: '任务要求', exact: true }).element().getAttribute('aria-disabled')).toBe('false')
    expect((page.getByRole('button', { name: '语音输入', exact: true }).element() as HTMLButtonElement).disabled).toBe(false)
    await act(async () => {
      await page.getByRole('button', { name: /^起点分支 / }).click()
    })
    await settleBrowserTest()
    await act(async () => {
      await page.getByRole('option', { name: 'feature/kept' }).click()
    })
    await settleBrowserTest()
    await expect.poll(() => getComputedStyle(document.body).pointerEvents).toBe('auto')
    await expect.poll(() => fixture.container.querySelector('[data-aria-hidden="true"]')).toBeNull()
    expect(fixture.container.textContent).toContain('从 feature/kept')
    await act(async () => {
      await page.getByRole('button', { name: '创建本机任务', exact: true }).click()
    })
    await settleBrowserTest()
    expect(created).toHaveLength(1)
    expect(created[0]!.worktree).toEqual({ repository: '/workspace/repository', from: 'feature/kept' })
    expect(created[0]!.agent).toEqual({ prompt: '准备创建工作树', chatInputId: expect.any(String) as string })
  } finally {
    await fixture.dispose()
  }
})

test('original working directory sessions remain usable when project worktree options fail to load', async () => {
  const created: Parameters<DesktopBridge['createLocalTask']>[0][] = []
  const fixture = mountBrowserTest({
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
    worktreeOptions: async (): Promise<ProjectWorktreeOptions> => {
      throw new Error('Git 信息读取失败')
    },
    loadChatDraft: async () => ({ revision: 1, document: chatDocument('准备发送'), issues: [] }),
    saveChatDraft: async ({ document }) => ({ revision: 2, document, issues: [] }),
    prepareChatInput: async ({ id, document }) => ({ id, text: document.parts.map((part) => (part.kind === 'text' ? part.text : `@${part.label}`)).join('') }),
    createLocalTask: async (input) => {
      created.push(input)
      return { taskId: 'task-created', projectId: input.projectId }
    },
    getSpeechStatus: speechStatus,
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: readyModelSnapshot })
      useWorkspaceShell.setState({ sessionId: scope.conversationId })
      fixture.root.render(<NewTaskView />)
    })
    await expect.element(page.getByRole('button', { name: '会话工作区 原工作目录', exact: true })).toBeVisible()
    await expect.poll(() => fixture.container.querySelector('.worktree-location-alert')?.textContent).toBe('Git 信息读取失败')
    const create = page.getByRole('button', { name: '创建本机任务', exact: true })
    await expect.element(create).toBeEnabled()
    expect(page.getByRole('textbox', { name: '任务要求', exact: true }).element().getAttribute('aria-disabled')).toBe('false')
    expect((page.getByRole('button', { name: '语音输入', exact: true }).element() as HTMLButtonElement).disabled).toBe(false)
    await act(async () => {
      await create.click()
    })
    await settleBrowserTest()
    expect(created).toHaveLength(1)
    expect('worktree' in created[0]!).toBe(false)
  } finally {
    await fixture.dispose()
  }
})

test('unavailable project options explain the reason and block worktree session creation', async () => {
  const created: Parameters<DesktopBridge['createLocalTask']>[0][] = []
  const fixture = mountBrowserTest({
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
    worktreeOptions: async () => ({
      available: false,
      reason: '项目文件访问未授权。',
      repository: null,
      currentBranch: null,
      branches: [],
      worktrees: [],
    }),
    loadChatDraft: async () => ({ revision: 1, document: chatDocument('准备创建工作树'), issues: [] }),
    saveChatDraft: async ({ document }) => ({ revision: 2, document, issues: [] }),
    prepareChatInput: async ({ id, document }) => ({ id, text: document.parts.map((part) => (part.kind === 'text' ? part.text : `@${part.label}`)).join('') }),
    createLocalTask: async (input) => {
      created.push(input)
      return { taskId: 'task-created', projectId: input.projectId }
    },
    getSpeechStatus: speechStatus,
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: readyModelSnapshot })
      useWorkspaceShell.setState({ sessionId: scope.conversationId })
      fixture.root.render(<NewTaskView />)
    })
    await act(async () => {
      await page.getByRole('button', { name: /^会话工作区 / }).click()
    })
    await act(async () => {
      await page.getByRole('option', { name: /新 Git worktree/ }).click()
    })
    await settleBrowserTest()
    await expect.poll(() => getComputedStyle(document.body).pointerEvents).toBe('auto')
    await expect.poll(() => fixture.container.querySelector('[data-aria-hidden="true"]')).toBeNull()
    expect(fixture.container.querySelector('[role="alert"]')?.textContent).toBe('项目文件访问未授权。')
    expect(Array.from(fixture.container.querySelectorAll('button')).find((button) => button.textContent?.trim() === '选择起点分支')?.disabled).toBe(true)
    await expect.element(page.getByRole('button', { name: '创建本机任务', exact: true })).toBeDisabled()
    expect(created).toHaveLength(0)
  } finally {
    await fixture.dispose()
  }
})

test('missing usable model guides configuration and blocks creation while legacy draft modes are cleared', async () => {
  const created: Parameters<DesktopBridge['createLocalTask']>[0][] = []
  const saved: ChatDocument[] = []
  const fixture = mountBrowserTest({
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
    loadChatDraft: async () => ({ revision: 1, document: { ...chatDocument('保留的输入'), mode: 'fake' }, issues: [] }),
    saveChatDraft: async ({ document, expectedRevision }) => {
      saved.push(document)
      return { revision: expectedRevision + 1, document, issues: [] }
    },
    prepareChatInput: async ({ id, document }) => ({ id, text: document.parts.map((part) => (part.kind === 'text' ? part.text : `@${part.label}`)).join('') }),
    createLocalTask: async (input) => {
      created.push(input)
      return { taskId: 'task-created', projectId: input.projectId }
    },
    getSpeechStatus: speechStatus,
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      useWorkspaceShell.setState({ sessionId: scope.conversationId })
      fixture.root.render(<NewTaskView />)
    })
    await expect.element(page.getByRole('heading', { name: '配置模型后开始任务', exact: true })).toBeVisible()
    await expect.element(page.getByRole('link', { name: '配置模型', exact: true })).toBeVisible()
    expect(fixture.container.querySelector('[aria-label="任务要求"]')).toBeNull()
    expect(currentStructuredDraft({ ...scope, conversationId: scope.conversationId })?.mode).toBeUndefined()
    expect(created).toHaveLength(0)
    await settleBrowserTest(() => {
      useLocalView.setState({
        snapshot: { ...readyModelSnapshot, models: { selection: null, providers: readyModelSnapshot.models.providers.map((provider) => ({ ...provider, hasKey: false })) } },
      })
    })
    await expect.element(page.getByRole('heading', { name: '模型尚不可用', exact: true })).toBeVisible()
    expect(fixture.container.textContent).toContain('Local 缺少 API Key。')
    await expect.element(page.getByRole('link', { name: '检查模型配置', exact: true })).toBeVisible()
    await settleBrowserTest(() => {
      useLocalView.setState({
        snapshot: {
          ...readyModelSnapshot,
          models: {
            selection: null,
            providers: readyModelSnapshot.models.providers.map((provider) => ({
              ...provider,
              catalog: { ...provider.catalog, status: 'error' as const, error: '目录失败' },
            })),
          },
        },
      })
    })
    await expect.element(page.getByRole('heading', { name: '模型尚不可用', exact: true })).toBeVisible()
    expect(fixture.container.textContent).toContain('模型目录同步失败，请刷新后重试。')
    expect(fixture.container.querySelector('[aria-label="任务要求"]')).toBeNull()
    await settleBrowserTest(() => {
      useLocalView.setState({
        snapshot: {
          ...readyModelSnapshot,
          models: {
            selection: null,
            providers: readyModelSnapshot.models.providers.map((provider) => ({
              ...provider,
              catalog: { ...provider.catalog, status: 'loading' as const, error: null },
            })),
          },
        },
      })
    })
    await expect.element(page.getByRole('heading', { name: '模型尚不可用', exact: true })).toBeVisible()
    expect(fixture.container.textContent).toContain('模型目录尚未就绪，请刷新后重试。')
    expect(fixture.container.querySelector('[aria-label="任务要求"]')).toBeNull()
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: readyModelSnapshot })
    })
    await expect.element(page.getByRole('button', { name: '创建本机任务', exact: true })).toBeEnabled()
    await act(async () => {
      await page.getByRole('button', { name: '创建本机任务', exact: true }).click()
    })
    await settleBrowserTest()
    expect(created).toHaveLength(1)
    expect(created[0]!.agent).toEqual({ prompt: '保留的输入', chatInputId: expect.any(String) as string })
    expect('mode' in created[0]!.agent).toBe(false)
    expect(saved.every((document) => document.mode === undefined)).toBe(true)
  } finally {
    await fixture.dispose()
  }
})

test('configured provider without a default selection keeps the composer visible until a model is chosen', async () => {
  let current: LocalSnapshot = { ...readyModelSnapshot, models: { selection: null, providers: readyModelSnapshot.models.providers } }
  const selections: ModelSelection[] = []
  const created: Parameters<DesktopBridge['createLocalTask']>[0][] = []
  const fixture = mountBrowserTest({
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
    setDefaultModel: async ({ selection }) => {
      selections.push(selection)
      current = { ...current, sequence: current.sequence + 1, models: { ...current.models, selection } }
      return current.models
    },
    getLocalSnapshot: async () => current,
    checkLocalSequence: async () => ({ scopeId: current.scopeId, generation: current.generation, version: 1, sequence: current.sequence, resyncRequired: false }),
    loadUiPreferences: async () => ({ ...current, preferences: defaultPreferences() }),
    worktreeOptions: async () => ({ available: true, reason: '', repository: '/workspace/repository', currentBranch: 'main', branches: ['main'], worktrees: [] }),
    loadChatDraft: async () => ({ revision: 1, document: chatDocument('准备发送'), issues: [] }),
    saveChatDraft: async ({ document, expectedRevision }) => ({ revision: expectedRevision + 1, document, issues: [] }),
    prepareChatInput: async ({ id, document }) => ({ id, text: document.parts.map((part) => (part.kind === 'text' ? part.text : `@${part.label}`)).join('') }),
    createLocalTask: async (input) => {
      created.push(input)
      return { taskId: 'task-created', projectId: input.projectId }
    },
    getSpeechStatus: speechStatus,
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: current })
      useWorkspaceShell.setState({ sessionId: scope.conversationId })
      fixture.root.render(<NewTaskView />)
    })
    expect(fixture.container.querySelector('[aria-label="任务要求"]')).not.toBeNull()
    expect(fixture.container.textContent).not.toContain('配置模型后开始任务')
    await expect.element(page.getByRole('button', { name: '选择模型', exact: true })).toBeVisible()
    await act(async () => {
      await page.getByRole('button', { name: '创建本机任务', exact: true }).click()
    })
    await settleBrowserTest()
    expect(created).toHaveLength(0)
    expect([...fixture.container.querySelectorAll('[role="alert"]')].map((alert) => alert.textContent)).toContain('尚未选择模型，请在输入框选择可用模型。')

    await act(async () => {
      await page.getByRole('button', { name: '选择模型', exact: true }).click()
    })
    await act(async () => {
      await page.getByRole('option', { name: /M1/u }).click()
    })
    await settleBrowserTest()
    expect(selections).toEqual([{ provider: 'local', model: 'm1' }])
    await expect.element(page.getByRole('button', { name: '模型：Local M1', exact: true })).toBeVisible()
    await act(async () => {
      await page.getByRole('button', { name: '创建本机任务', exact: true }).click()
    })
    await settleBrowserTest()
    expect(created).toHaveLength(1)
    expect(created[0]!.agent).toEqual({ prompt: '准备发送', chatInputId: expect.any(String) as string })
    expect('worktree' in created[0]!).toBe(false)
  } finally {
    await fixture.dispose()
  }
})

test('configured provider with an idle catalog refreshes its models instead of staying unavailable', async (): Promise<void> => {
  const baseProvider = readyModelSnapshot.models.providers[0]!
  const idleProvider = {
    ...baseProvider,
    catalog: { revision: 1, status: 'idle' as const, updatedAt: null, error: null, models: [] },
  }
  const readyProvider = {
    ...baseProvider,
    catalog: { ...baseProvider.catalog, revision: 2 },
  }
  const snapshot: LocalSnapshot = {
    ...readyModelSnapshot,
    models: { selection: null, providers: [idleProvider] },
  }
  const reads: Parameters<DesktopBridge['getModelCatalog']>[0][] = []
  const fixture = mountBrowserTest({
    getModelCatalog: async (input) => {
      reads.push(input)
      return { scopeId: input.scopeId, generation: input.generation, providerId: input.providerId, revision: 2, provider: readyProvider }
    },
    worktreeOptions: async () => ({ available: true, reason: '', repository: '/workspace/repository', currentBranch: 'main', branches: ['main'], worktrees: [] }),
    loadChatDraft: async () => ({ revision: 1, document: chatDocument(), issues: [] }),
    saveChatDraft: async ({ document }) => ({ revision: 2, document, issues: [] }),
    getSpeechStatus: speechStatus,
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot })
      useWorkspaceShell.setState({ sessionId: scope.conversationId })
      fixture.root.render(<NewTaskView />)
    })
    await expect.element(page.getByRole('button', { name: '选择模型', exact: true })).toBeVisible()
    expect(reads.length).toBeGreaterThan(0)
    expect(reads[0]).toMatchObject({ providerId: 'local' })
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 100))
    })
    expect(reads.map((input) => input.providerId)).toEqual(['local'])
    expect(fixture.container.textContent).not.toContain('模型尚不可用')
  } finally {
    await fixture.dispose()
  }
})

test('native attachment selection blocks new task creation until the selected files resolve', async () => {
  const selected = Promise.withResolvers<ChatAttachment[]>()
  let calls = 0
  const created: Parameters<DesktopBridge['createLocalTask']>[0][] = []
  const fixture = mountBrowserTest({
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
    worktreeOptions: async () => ({ available: true, reason: '', repository: '/workspace/repository', currentBranch: 'main', branches: ['main'], worktrees: [] }),
    loadChatDraft: async () => ({ revision: 1, document: chatDocument('准备发送'), issues: [] }),
    saveChatDraft: async ({ document, expectedRevision }) => ({ revision: expectedRevision + 1, document, issues: [] }),
    prepareChatInput: async ({ id, document }) => ({ id, text: document.parts.map((part) => (part.kind === 'text' ? part.text : `@${part.label}`)).join('') }),
    createLocalTask: async (input) => {
      created.push(input)
      return { taskId: 'task-created', projectId: input.projectId }
    },
    chooseChatFiles: () => {
      calls++
      return selected.promise
    },
    getSpeechStatus: speechStatus,
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: readyModelSnapshot })
      useWorkspaceShell.setState({ sessionId: scope.conversationId })
      fixture.root.render(<NewTaskView />)
    })
    const create = page.getByRole('button', { name: '创建本机任务', exact: true })
    const editor = page.getByRole('textbox', { name: '任务要求', exact: true }).element()
    await expect.element(create).toBeEnabled()
    await act(async () => {
      await page.getByRole('button', { name: '添加附件', exact: true }).click()
    })
    await expect.element(create).toBeDisabled()
    expect(editor.getAttribute('aria-disabled')).toBe('true')
    expect((page.getByRole('button', { name: '语音输入', exact: true }).element() as HTMLButtonElement).disabled).toBe(true)
    await act(async () => {
      editor.focus()
      await userEvent.keyboard('{Enter}')
    })
    await settleBrowserTest()
    expect(created).toHaveLength(0)
    expect(editor.textContent).toContain('准备发送')
    await act(async () => {
      selected.resolve([
        {
          id: 'attachment-0',
          name: 'selected.txt',
          state: 'ready',
          file: { kind: 'file', id: 'file-0', label: 'selected.txt', version: 1, hash: 'a'.repeat(64) },
        },
      ])
    })
    await expect.element(create).toBeEnabled()
    expect(editor.getAttribute('aria-disabled')).toBe('false')
    expect((page.getByRole('button', { name: '语音输入', exact: true }).element() as HTMLButtonElement).disabled).toBe(false)
    expect(fixture.container.querySelector('.chat-attachment')?.textContent).toContain('selected.txt')
    await act(async () => {
      await create.click()
    })
    await settleBrowserTest()
    expect(calls).toBe(1)
    expect(created).toHaveLength(1)
    expect(created[0]!.agent).toEqual({ prompt: '准备发送', chatInputId: expect.any(String) as string })
  } finally {
    selected.resolve([])
    await fixture.dispose()
  }
})

test('new task discards a late native attachment after the draft is cleared', async () => {
  const selected = Promise.withResolvers<ChatAttachment[]>()
  let calls = 0
  const fixture = mountBrowserTest({
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
    worktreeOptions: async () => ({ available: false, reason: '', repository: null, currentBranch: null, branches: [], worktrees: [] }),
    loadChatDraft: async () => ({ revision: 1, document: chatDocument('准备发送'), issues: [] }),
    saveChatDraft: async ({ document, expectedRevision }) => ({ revision: expectedRevision + 1, document, issues: [] }),
    chooseChatFiles: () => {
      calls++
      return selected.promise
    },
    getSpeechStatus: speechStatus,
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: readyModelSnapshot })
      useWorkspaceShell.setState({ sessionId: scope.conversationId })
      fixture.root.render(<NewTaskView />)
    })
    await expect.element(page.getByRole('textbox', { name: '任务要求', exact: true })).toBeVisible()
    await act(async () => {
      await page.getByRole('button', { name: '添加附件', exact: true }).click()
    })
    const chatScope = { scopeId: local.scopeId, generation: local.generation, projectId: scope.projectId, conversationId: scope.conversationId }
    const pendingDocument = currentStructuredDraft(chatScope)!
    await act(async () => {
      await acknowledgeStructuredDraft(chatScope, pendingDocument)
    })
    await settleBrowserTest()
    expect(page.getByRole('textbox', { name: '任务要求', exact: true }).element().textContent?.trim() ?? '').toBe('')
    expect(hasPendingNativeSelection(chatScope)).toBe(false)
    await act(async () => {
      selected.resolve([
        {
          id: 'attachment-late',
          name: 'late.txt',
          state: 'ready',
          file: { kind: 'file', id: 'file-late', label: 'late.txt', version: 1, hash: 'a'.repeat(64) },
        },
      ])
    })
    await settleBrowserTest()
    expect(calls).toBe(1)
    expect(fixture.container.querySelector('.chat-attachment')).toBeNull()
    expect(currentStructuredDraft(chatScope)?.attachments).toEqual([])
  } finally {
    selected.resolve([])
    await fixture.dispose()
  }
})

test('createNewTask rejects pending native selection before preparing or creating a task', async () => {
  const selected = Promise.withResolvers<ChatAttachment[]>()
  let calls = 0
  let created = 0
  let prepared = 0
  const fixture = mountBrowserTest({
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
    worktreeOptions: async () => ({ available: false, reason: '', repository: null, currentBranch: null, branches: [], worktrees: [] }),
    loadChatDraft: async () => ({ revision: 1, document: chatDocument('准备发送'), issues: [] }),
    saveChatDraft: async ({ document, expectedRevision }) => ({ revision: expectedRevision + 1, document, issues: [] }),
    createLocalTask: async (input) => {
      created++
      return { taskId: 'task-created', projectId: input.projectId }
    },
    chooseChatFiles: () => {
      calls++
      return selected.promise
    },
    getSpeechStatus: speechStatus,
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: readyModelSnapshot })
      useWorkspaceShell.setState({ sessionId: scope.conversationId })
      fixture.root.render(<NewTaskView />)
    })
    await expect.element(page.getByRole('textbox', { name: '任务要求', exact: true })).toBeVisible()
    await act(async () => {
      await page.getByRole('button', { name: '添加附件', exact: true }).click()
    })
    const messages: string[] = []
    let createdEvents = 0
    await createNewTask({
      scope: { scopeId: local.scopeId, generation: local.generation },
      projectId: scope.projectId,
      sessionId: scope.conversationId,
      draft: {
        prepare: async () => {
          prepared++
          return { id: 'prepared-id', text: '准备发送', document: chatDocument('准备发送') }
        },
        acknowledge: async (): Promise<void> => {},
      },
      harnessTask: false,
      worktree: undefined,
      worktreeReady: false,
      workspace: {
        value: { worktree: undefined },
        edited: false,
        change: (): void => {},
        reset: (): void => {},
      },
      setPanel: (update): void => {
        messages.push(update.message)
      },
      onCreated: (): void => {
        createdEvents++
      },
    })
    expect(calls).toBe(1)
    expect(prepared).toBe(0)
    expect(created).toBe(0)
    expect(createdEvents).toBe(0)
    expect(messages).toEqual(['附件选择尚未完成，请等待选择结果后再创建任务。'])
  } finally {
    selected.resolve([])
    await fixture.dispose()
  }
})

test('harness sessions, including legacy fake branches, create tasks through the narrow test harness channel with no model configured', async () => {
  const harnessCreated: { projectId: string; sessionId?: string; confirmLocalInputs: true; agent: { prompt: string; chatInputId?: string; mode?: string } }[] = []
  let productCreates = 0
  const fixture = mountBrowserTest({
    testHarness: {
      marker: 'twilight-desktop-test-harness',
      createFakeTask: async (input) => {
        harnessCreated.push(input)
        return { taskId: 'harness-fork-task', projectId: input.projectId }
      },
    },
    worktreeOptions: async () => ({ available: true, reason: '', repository: '/workspace/repository', currentBranch: 'main', branches: ['main'], worktrees: [] }),
    loadChatDraft: async () => ({ revision: 1, document: chatDocument('分支输入'), issues: [] }),
    saveChatDraft: async ({ document, expectedRevision }) => ({ revision: expectedRevision + 1, document, issues: [] }),
    prepareChatInput: async ({ id, document }) => ({ id, text: document.parts.map((part) => (part.kind === 'text' ? part.text : `@${part.label}`)).join('') }),
    createLocalTask: async (input) => {
      productCreates++
      return { taskId: 'product-task', projectId: input.projectId }
    },
    getSpeechStatus: speechStatus,
  })
  const branch: SessionEntry = {
    id: scope.conversationId,
    projectId: scope.projectId,
    rootTaskId: 'source-task',
    taskId: 'source-task',
    taskVersion: 1,
    title: '旧演示分支',
    titleSource: 'default',
    pinned: false,
    archived: false,
    order: 0,
    updatedAt: 1,
    observed: '',
    seen: '',
    local: true,
    draft: false,
    blank: false,
    status: '已完成',
    completion: 'task:1:1',
    unread: false,
    needsAttention: false,
    source: { requestId: 'fork-request', conversationId: 'source-conversation', taskId: 'source-task', version: 1, attempt: 1, mode: 'fake' },
  }
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      useWorkbench.setState({ snapshot: { ...workbenchSnapshot(scope, 1), sessions: { revision: 1, sort: 'recent', entries: [branch] } } })
      useWorkspaceShell.setState({ sessionId: scope.conversationId })
      fixture.root.render(<NewTaskView />)
    })
    expect(fixture.container.textContent).not.toContain('配置模型后开始任务')
    await act(async () => {
      await page.getByRole('button', { name: '创建本机任务', exact: true }).click()
    })
    await settleBrowserTest()
    expect(harnessCreated).toHaveLength(1)
    expect(productCreates).toBe(0)
    expect(harnessCreated[0]).toMatchObject({
      projectId: scope.projectId,
      sessionId: scope.conversationId,
      confirmLocalInputs: true,
      agent: { prompt: '分支输入', chatInputId: expect.any(String) as string },
    })
    expect('mode' in harnessCreated[0]!.agent).toBe(false)
    await settleBrowserTest(() => {
      useWorkspaceShell.setState({ sessionId: 'blank-session' })
      fixture.root.render(<NewTaskView />)
    })
    await act(async () => {
      await page.getByRole('button', { name: '创建本机任务', exact: true }).click()
    })
    await settleBrowserTest()
    expect(harnessCreated).toHaveLength(2)
    expect(harnessCreated[1]).toMatchObject({ sessionId: 'blank-session', agent: { prompt: '分支输入' } })
    expect(productCreates).toBe(0)
  } finally {
    await fixture.dispose()
  }
})
