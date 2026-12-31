import { act, type ReactElement } from 'react'
import { MemoryRouter } from 'react-router'
import { expect, test } from 'vitest'
import { page } from 'vitest/browser'
import { chatDocument, type ChatDocument, type SessionEntry } from '@workspace/shared/sessions'
import type { ModelSelection, SpeechStatus } from '@workspace/shared/capabilities'
import { defaultPreferences, type DesktopBridge, type LocalSnapshot } from '@workspace/shared/shell'
import { useLocalView } from '../../src/app/local-state.ts'
import { NewTask } from '../../src/workbench/conversation/new-task.tsx'
import { currentStructuredDraft } from '../../src/workbench/conversation/editor/structured-drafts.ts'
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

const fill = async (name: string, value: string): Promise<void> => {
  await act(async () => {
    await page.getByLabelText(name, { exact: true }).fill(value)
  })
}

test('worktree configuration survives leaving the new-task page and stays isolated by session', async () => {
  const fixture = mountBrowserTest({
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
    loadChatDraft: async () => ({ revision: 1, document: chatDocument(), issues: [] }),
    saveChatDraft: async ({ document }) => ({ revision: 2, document, issues: [] }),
    getSpeechStatus: speechStatus,
  })
  const render = (): void => fixture.root.render(<NewTaskView />)
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: readyModelSnapshot })
      useWorkspaceShell.setState({ sessionId: scope.conversationId })
      render()
    })
    await act(async () => {
      await page.getByRole('combobox', { name: '会话工作区' }).click()
    })
    await act(async () => {
      await page.getByRole('option', { name: '新 Git worktree' }).click()
    })
    await settleBrowserTest()
    await fill('已授权的 Git 仓库路径', '/workspace/repository')
    await fill('起点提交、分支或标签', 'feature/kept')
    await settleBrowserTest(() => fixture.root.render(null))
    await settleBrowserTest(render)
    expect(fixture.container.querySelector<HTMLInputElement>('#worktree-from')!.value).toBe('feature/kept')
    await settleBrowserTest(() => useWorkspaceShell.setState({ sessionId: 'another' }))
    expect(fixture.container.querySelector('#worktree-from')).toBeNull()
    await settleBrowserTest(() => useWorkspaceShell.setState({ sessionId: scope.conversationId }))
    expect(fixture.container.querySelector<HTMLInputElement>('#worktree-repository')!.value).toBe('/workspace/repository')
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
    expect(fixture.container.querySelector('[role="alert"]')?.textContent).toContain('尚未选择模型，请在输入框选择可用模型。')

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
