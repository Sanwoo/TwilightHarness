import { act, type ReactElement } from 'react'
import { MemoryRouter } from 'react-router'
import { expect, test } from 'vitest'
import { toast } from 'sonner'
import { page, userEvent } from 'vitest/browser'
import { defaultPreferences, type DesktopBridge, type LocalSnapshot } from '@workspace/shared/shell'
import { defaultPtcUserSettings, type SpeechStatus } from '@workspace/shared/capabilities'
import type { TaskCommand, TaskViewRow, UserQuestionState } from '@workspace/shared/tasks'
import { chatDocument, type ChatDocument } from '@workspace/shared/sessions'
import { clickButton, mountBrowserTest, settleBrowserTest, workbenchSnapshot, localSnapshot } from './fixture.tsx'
import { TaskConversation } from '../../src/workbench/conversation/task-conversation.tsx'
import { useWorkbench } from '../../src/workbench/workbench-state.ts'
import { createSessionDraft, clearSessionDrafts } from '../../src/app/session-draft.ts'
import { useLocalView } from '../../src/app/local-state.ts'
import { ModelSettings } from '../../src/settings/model-settings.tsx'
import { SkillSettingsPanel } from '../../src/settings/skill-settings.tsx'
import { AppToaster } from '../../src/app/app-toaster.tsx'
import type { BuiltinPluginBridge, BuiltinSettingResults } from '../../src/plugins/builtin-plugin-types.ts'
import { ParameterAnswer } from '../../src/workbench/execution/task-forms.tsx'
import '../../src/styles/globals.css'

const local = localSnapshot({ scopeId: 'draft-test', generation: 'one' })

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

const conversationBridge = (document: ChatDocument = chatDocument()): Partial<DesktopBridge> => ({
  getReadingAnchor: async () => null,
  saveReadingAnchor: async () => {},
  getConversationHistory: async () => ({ messages: [], truncated: false, unavailable: false }),
  getActivitySummary: async () => ({ jobs: { count: 0, active: 0 }, workflows: { count: 0, active: 0 } }),
  getTaskStream: async () => null,
  onTaskStream: () => () => {},
  listPresentedTurns: async () => [],
  loadChatDraft: async () => ({ revision: 1, document, issues: [] }),
  saveChatDraft: async ({ expectedRevision, document }) => ({ revision: expectedRevision + 1, document, issues: [] }),
  getSpeechStatus: speechStatus,
})

test('drafts follow pristine reads, retain edits across unmounts and reject old scope callbacks', async () => {
  const drafts = createSessionDraft<{ text: string }>()
  let staleChange = (): void => {}
  let finishSave = (): void => {}
  const Editor = ({ initial }: { initial: string }): ReactElement => {
    const draft = drafts.useDraft(local, 'entity', { text: initial })
    staleChange = () => draft.change({ text: 'late' })
    finishSave = () => draft.reset(draft.value)
    return <input aria-label="draft" value={draft.value.text} onChange={(event) => draft.change({ text: event.target.value })} />
  }
  const fixture = mountBrowserTest()
  try {
    await settleBrowserTest(() => fixture.root.render(<Editor initial="first" />))
    await settleBrowserTest(() => fixture.root.render(<Editor initial="refreshed" />))
    expect(fixture.container.querySelector('input')!.value).toBe('refreshed')
    await act(async () => {
      await page.getByRole('textbox', { name: 'draft', exact: true }).fill('编辑中')
    })
    const oldSave = finishSave
    await act(async () => {
      await page.getByRole('textbox', { name: 'draft', exact: true }).fill('更新的编辑')
    })
    await settleBrowserTest(oldSave)
    expect(fixture.container.querySelector('input')!.value).toBe('更新的编辑')
    await settleBrowserTest(() => fixture.root.render(null))
    await settleBrowserTest(() => fixture.root.render(<Editor initial="server changed" />))
    expect(fixture.container.querySelector('input')!.value).toBe('更新的编辑')
    const obsolete = staleChange
    await settleBrowserTest(() => {
      clearSessionDrafts()
      obsolete()
    })
    expect(fixture.container.querySelector('input')!.value).toBe('server changed')
  } finally {
    await fixture.dispose()
  }
})

test('recovering a failed submission lets the user keep or replace the current draft', async () => {
  const scope = { scopeId: local.scopeId, generation: local.generation, projectId: 'project', conversationId: 'task', taskId: 'task' }
  const row: TaskViewRow = {
    task: { task_id: scope.taskId, project_id: scope.projectId, task_version: 1, revision: 1, attempt: 1, phase: 'completed', owner_device_id: 'owner', question_id: null, project_version: 1 },
    current_project_version: 1,
  }
  const fixture = mountBrowserTest(conversationBridge(chatDocument('当前草稿')))
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({
        snapshot: { ...workbenchSnapshot(scope, 1), control: { tasks: [row], commands: [] } },
        details: {
          ...scope,
          pi: [],
          failedSubmissions: [
            {
              command_id: 'failed',
              expected_state: 'completed',
              expected_revision: 1,
              expires_at: 100,
              task_id: scope.taskId,
              task_version: 1,
              action: { kind: 'edit_turn', text: '待恢复文本', turn_id: 'previous', turn_revision: 1 },
            },
          ],
        },
      })
      fixture.root.render(
        <MemoryRouter>
          <TaskConversation scope={scope} row={row} visible detailsOpen={false} onDetailsOpenChange={() => {}} />
        </MemoryRouter>,
      )
    })
    const editor = page.getByRole('textbox', { name: '后续要求', exact: true })
    await expect.element(editor).toHaveTextContent('当前草稿')
    await clickButton('恢复失败草稿')
    await expect.element(page.getByRole('button', { name: '保留当前草稿', exact: true })).toHaveFocus()
    await clickButton('保留当前草稿')
    await expect.element(editor).toHaveTextContent('当前草稿')
    await clickButton('恢复失败草稿')
    await clickButton('替换当前草稿')
    await expect.element(editor).toHaveTextContent('待恢复文本')
  } finally {
    await fixture.dispose()
  }
})

test('follow-up submission failure uses a toast instead of an inline error under the composer', async () => {
  const scope = { scopeId: local.scopeId, generation: local.generation, projectId: 'project', conversationId: 'task', taskId: 'task' }
  const row: TaskViewRow = {
    task: { task_id: scope.taskId, project_id: scope.projectId, task_version: 1, revision: 1, attempt: 1, phase: 'completed', owner_device_id: 'owner', question_id: null, project_version: 1 },
    current_project_version: 1,
  }
  let sends = 0
  const modelLocal: LocalSnapshot = {
    ...local,
    models: {
      selection: { provider: 'local', model: 'm1' },
      providers: [
        {
          id: 'local',
          name: 'Local',
          baseURL: 'https://local.invalid/v1',
          api: 'openai-completions',
          hasKey: true,
          models: [],
          catalog: {
            revision: 1,
            status: 'ready',
            updatedAt: 1,
            error: null,
            models: [{ id: 'm1', name: 'M1', contextWindow: 4096, maxTokens: 256, input: ['text'], reasoning: true }],
          },
        },
      ],
    },
  }
  const fixture = mountBrowserTest({
    ...conversationBridge(chatDocument('会失败的输入')),
    getLocalSnapshot: async () => modelLocal,
    prepareChatInput: async ({ id, document }) => ({ id, text: document.parts.map((part) => (part.kind === 'text' ? part.text : `@${part.label}`)).join('') }),
    sendTaskCommand: async () => {
      sends++
      throw new Error('任务控制未确认，请刷新状态并检查本机许可或磁盘。')
    },
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: modelLocal })
      useWorkbench.setState({ snapshot: { ...workbenchSnapshot(scope, 1), control: { tasks: [row], commands: [] } } })
      fixture.root.render(
        <>
          <MemoryRouter>
            <TaskConversation scope={scope} row={row} visible detailsOpen={false} onDetailsOpenChange={() => {}} />
          </MemoryRouter>
          <AppToaster />
        </>,
      )
    })
    await expect.element(page.getByRole('textbox', { name: '后续要求', exact: true })).toHaveTextContent('会失败的输入')
    await act(async () => {
      await page.getByRole('button', { name: '发送后续要求', exact: true }).click()
    })
    await expect.poll(() => sends).toBe(1)
    await expect.poll(() => document.querySelector('[data-sonner-toast][data-type="error"]')?.textContent ?? '').toContain('任务控制未确认，请刷新状态并检查本机许可或磁盘。输入已保留。')
    expect(fixture.container.querySelector('.command-feedback[role="alert"]')).toBeNull()
    expect(fixture.container.querySelector('.command-feedback')?.textContent ?? '').not.toContain('任务控制未确认')
  } finally {
    toast.dismiss()
    await fixture.dispose()
  }
})

test('legacy fake tasks stay read-only in product entry and remain usable under the test harness marker', async () => {
  const scope = { scopeId: local.scopeId, generation: local.generation, projectId: 'project', conversationId: 'task', taskId: 'task' }
  const row: TaskViewRow = {
    task: {
      task_id: scope.taskId,
      project_id: scope.projectId,
      task_version: 1,
      revision: 1,
      attempt: 1,
      phase: 'completed',
      mode: 'fake',
      owner_device_id: 'owner',
      question_id: null,
      project_version: 1,
    },
    current_project_version: 1,
  }
  const modelLocal: LocalSnapshot = {
    ...local,
    models: {
      selection: { provider: 'local', model: 'm1' },
      providers: [
        {
          id: 'local',
          name: 'Local',
          baseURL: 'https://local.invalid/v1',
          api: 'openai-completions',
          hasKey: true,
          models: [],
          catalog: {
            revision: 1,
            status: 'ready',
            updatedAt: 1,
            error: null,
            models: [{ id: 'm1', name: 'M1', contextWindow: 4096, maxTokens: 256, input: ['text'], reasoning: true }],
          },
        },
      ],
    },
  }
  const modelSelections: Parameters<DesktopBridge['selectTaskModel']>[0][] = []
  const defaultSelections: unknown[] = []
  const bridge: Partial<DesktopBridge> = {
    ...conversationBridge(),
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
    selectTaskModel: async (input) => {
      modelSelections.push(input)
      return modelLocal.models!
    },
    setDefaultModel: async (input) => {
      defaultSelections.push(input)
      return modelLocal.models!
    },
  }
  const render = async (testHarness: boolean): Promise<Awaited<ReturnType<typeof mountBrowserTest>>> => {
    const fixture = mountBrowserTest(
      testHarness
        ? {
            ...bridge,
            testHarness: { marker: 'twilight-desktop-test-harness', createFakeTask: async () => ({ taskId: 'harness-task', projectId: scope.projectId }) },
          }
        : bridge,
    )
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: modelLocal })
      useWorkbench.setState({ snapshot: { ...workbenchSnapshot(scope, 1), control: { tasks: [row], commands: [] } } })
      fixture.root.render(
        <MemoryRouter>
          <TaskConversation scope={scope} row={row} visible detailsOpen={false} onDetailsOpenChange={() => {}} />
        </MemoryRouter>,
      )
    })
    return fixture
  }
  const product = await render(false)
  try {
    await expect.element(page.getByText('此会话仅保留历史记录，不能继续执行、重试或创建分支。', { exact: true })).toBeVisible()
    expect([...product.container.querySelectorAll('button')].some((button) => button.textContent?.includes('会话日程'))).toBe(false)
    await expect.element(page.getByRole('button', { name: '发送后续要求', exact: true })).toBeDisabled()
    expect(product.container.querySelector('[contenteditable="true"]')).toBeNull()
    const composer = product.container.querySelector('[role="textbox"][aria-label="后续要求"]')
    expect(composer?.getAttribute('aria-disabled')).toBe('true')
  } finally {
    await product.dispose()
  }
  const harness = await render(true)
  try {
    expect(harness.container.textContent).not.toContain('此会话仅保留历史记录，不能继续执行、重试或创建分支。')
    expect(harness.container.querySelector('[contenteditable="true"]')).not.toBeNull()
    expect(harness.container.querySelector('[role="textbox"][aria-label="后续要求"]')?.getAttribute('aria-disabled')).toBe('false')
    expect(harness.container.querySelector('.model-picker')).toBeNull()
    expect([...harness.container.querySelectorAll('button')].some((button) => /^(?:模型：|选择模型)/u.test(button.getAttribute('aria-label') ?? button.textContent ?? ''))).toBe(false)
    expect(modelSelections).toHaveLength(0)
    expect(defaultSelections).toHaveLength(0)
  } finally {
    await harness.dispose()
  }
})

test('question drafts survive session switches, support radio keys and clear only on acceptance', async () => {
  const question: UserQuestionState = {
    questionId: 'question',
    sessionId: 'session',
    taskId: 'task',
    version: 1,
    callId: 'call',
    tool: 'ask_user_question',
    mode: 'legacy',
    status: 'open',
    createdAt: 1,
    questions: [{ id: 'choice', question: '选择方案', options: [{ label: '方案甲' }, { label: '方案乙' }] }],
  }
  let accepted = false
  const sent: TaskCommand['action'][] = []
  const send = async (action: TaskCommand['action']): Promise<boolean> => {
    sent.push(action)
    return accepted
  }
  const fixture = mountBrowserTest()
  const render = (sessionId: string): void => fixture.root.render(<ParameterAnswer key={sessionId} question={{ ...question, sessionId }} disabled={false} send={send} />)
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      render('session')
    })
    await act(async () => {
      await page.getByRole('radio', { name: '方案甲' }).click()
    })
    await act(async () => {
      await userEvent.keyboard('{ArrowDown>}')
    })
    await settleBrowserTest()
    await act(async () => {
      await userEvent.keyboard('{/ArrowDown}')
    })
    expect(document.querySelector('[role="radio"][aria-checked="true"]')?.getAttribute('value')).toBe('方案乙')
    await act(async () => {
      await page.getByRole('textbox', { name: '自定义回答' }).fill('中文回答')
    })
    await settleBrowserTest(() => render('other'))
    expect(document.querySelector('textarea')!.value).toBe('')
    await settleBrowserTest(() => render('session'))
    expect(document.querySelector('textarea')!.value).toBe('中文回答')
    await act(async () => {
      await page.getByRole('button', { name: '提交回答' }).click()
    })
    expect(document.querySelector('textarea')!.value).toBe('中文回答')
    accepted = true
    await act(async () => {
      await page.getByRole('button', { name: '提交回答' }).click()
    })
    expect(document.querySelector('textarea')!.value).toBe('')
    expect(sent).toHaveLength(2)
  } finally {
    await fixture.dispose()
  }
})

test('provider form identifies required and integer fields and keeps a failed key until confirmed save', async () => {
  let accepted = false
  let saves = 0
  let storedModels = local.models
  const dialog = (): HTMLElement => {
    const node = document.querySelector<HTMLElement>('[role="dialog"]')
    if (!node) throw new Error('模型配置对话框尚未打开')
    return node
  }
  const fixture = mountBrowserTest({
    saveModelProvider: async (input) => {
      saves++
      if (!accepted) throw new Error('写入失败')
      const previous = storedModels.providers.find((provider) => provider.id === input.provider.id)
      storedModels = {
        selection: storedModels.selection,
        providers: [
          ...storedModels.providers.filter((provider) => provider.id !== input.provider.id),
          {
            ...input.provider,
            hasKey: !!input.key || !!previous?.hasKey,
            catalog: { revision: 1, status: 'disabled', updatedAt: null, error: null, models: [] },
          },
        ],
      }
      return storedModels
    },
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
    discoverModels: async (): Promise<string[]> => [],
    getLocalSnapshot: async () => ({ ...local, models: storedModels }),
    checkLocalSequence: async () => ({ scopeId: local.scopeId, generation: local.generation, version: 1, sequence: 0, resyncRequired: false }),
    loadUiPreferences: async () => ({ ...local, preferences: defaultPreferences() }),
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      fixture.root.render(
        <>
          <MemoryRouter>
            <ModelSettings snapshot={local} busy={false} />
          </MemoryRouter>
          <AppToaster />
        </>,
      )
    })
    await expect.element(page.getByRole('heading', { name: '模型', exact: true })).toBeVisible()
    await act(async () => {
      await page.getByRole('button', { name: /^自定义/u }).click()
    })
    await settleBrowserTest()
    await expect.element(page.getByRole('dialog', { name: '连接 自定义兼容接口', exact: true })).toBeVisible()
    expect(dialog().querySelector('#provider-id')).toBeNull()

    await act(async () => {
      await page.getByRole('button', { name: '连接', exact: true }).click()
    })
    expect(dialog().querySelector('#provider-url')!.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement?.id).toBe('provider-url')
    await expect.poll(() => fixture.container.textContent).toContain('Base URL')
    expect(saves).toBe(0)

    await act(async () => {
      await page.getByLabelText('Base URL', { exact: true }).fill('https://example.test/v1')
      await page.getByLabelText('API Key', { exact: true }).fill('session-only-key')
    })
    expect(document.querySelector('#provider-id')).toBeNull()
    expect(dialog().querySelector('.model-provider-extra > .settings-details')).toBeNull()
    expect(dialog().textContent).not.toContain('高级选项')
    await act(async () => {
      await page.getByLabelText('接口名称', { exact: true }).fill('示例接口')
    })
    await act(async () => {
      await page.getByRole('button', { name: '手动添加模型', exact: true }).click()
    })
    await expect.element(page.getByRole('dialog', { name: '添加手动模型', exact: true })).toBeVisible()
    const childDialog = (): HTMLElement => {
      const node = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].at(-1)
      if (!node) throw new Error('模型编辑对话框尚未打开')
      return node
    }
    await act(async () => {
      await page.getByRole('textbox', { name: '模型 ID', exact: true }).fill('model')
    })
    const context = childDialog().querySelector<HTMLInputElement>('#model-entry-context')!
    await act(async () => {
      await page.getByRole('spinbutton', { name: '上下文窗口', exact: true }).fill('1.5')
    })
    await settleBrowserTest(() => childDialog().querySelector('form')!.requestSubmit())
    expect(context.validity.stepMismatch).toBe(true)
    expect(context.getAttribute('aria-invalid')).toBe('true')
    expect(saves).toBe(0)
    await act(async () => {
      await page.getByRole('spinbutton', { name: '上下文窗口', exact: true }).fill('4096')
    })
    expect([...childDialog().querySelectorAll('input')].filter((input) => !input.validity.valid).map((input) => [input.id, input.validationMessage])).toEqual([])
    await settleBrowserTest(() => childDialog().querySelector('form')!.requestSubmit())
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1)
    await expect.element(page.getByRole('button', { name: /^model /u })).toBeVisible()
    await settleBrowserTest(() => dialog().querySelector('form')!.requestSubmit())
    expect(saves).toBe(1)
    expect(dialog().querySelector<HTMLInputElement>('#provider-key')!.value).toBe('session-only-key')
    accepted = true
    await settleBrowserTest(() => dialog().querySelector('form')!.requestSubmit())
    expect(saves).toBe(2)
    expect(storedModels.providers.find((provider) => provider.id === 'custom')?.hasKey).toBe(true)
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    const saved = { ...local, models: storedModels }
    await settleBrowserTest(() =>
      fixture.root.render(
        <>
          <MemoryRouter>
            <ModelSettings snapshot={saved} busy={false} />
          </MemoryRouter>
          <AppToaster />
        </>,
      ),
    )
    await expect.element(page.getByRole('heading', { name: '模型', exact: true })).toBeVisible()
    expect(document.querySelector('#provider-key')).toBeNull()
    await act(async () => {
      await page.getByRole('button', { name: /^示例接口 /u }).click()
    })
    await settleBrowserTest()
    await expect.element(page.getByRole('dialog', { name: '编辑 示例接口', exact: true })).toBeVisible()
    expect(dialog().querySelector<HTMLInputElement>('#provider-key')!.value).toBe('')
  } finally {
    toast.dismiss()
    await fixture.dispose()
  }
})

test('skill root edits stay with each entity and survive fresh server revisions', async () => {
  const settings: BuiltinSettingResults = {
    browser: { revision: 1, value: false },
    ptc: { revision: 1, value: defaultPtcUserSettings() },
    skills: {
      revision: 1,
      roots: [
        { id: 'first', path: '/skills/first', scope: 'user', enabled: true },
        { id: 'second', path: '/skills/second', scope: 'user', enabled: true },
      ],
    },
  }
  const unavailable = async (): Promise<never> => {
    throw new Error('not used')
  }
  const bridge: BuiltinPluginBridge = { readSetting: async (id) => settings[id], readResource: unavailable, writeSetting: unavailable }
  const fixture = mountBrowserTest({ getSkillCatalog: async () => ({ skills: [], diagnostics: [], complete: true }), onSkillsChanged: () => () => {} })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      fixture.root.render(<SkillSettingsPanel bridge={bridge} />)
    })
    const edit = async (index: number): Promise<void> => {
      await act(async () => {
        await page.getByRole('button', { name: '编辑', exact: true }).nth(index).click()
      })
    }
    await edit(0)
    await act(async () => {
      await page.getByRole('textbox', { name: 'Skill 根绝对路径' }).fill('/未保存/目录')
    })
    await edit(1)
    expect(fixture.container.querySelector<HTMLInputElement>('#skill-root-path')!.value).toBe('/skills/second')
    await edit(0)
    expect(fixture.container.querySelector<HTMLInputElement>('#skill-root-path')!.value).toBe('/未保存/目录')
    settings.skills = { revision: 2, roots: settings.skills.roots.map((root) => ({ ...root, path: `${root.path}/latest` })) }
    await act(async () => {
      await page.getByRole('button', { name: '刷新 Skills' }).click()
    })
    expect(fixture.container.querySelector<HTMLInputElement>('#skill-root-path')!.value).toBe('/未保存/目录')
    expect([...fixture.container.querySelectorAll('button')].find((button) => button.textContent === '保存根路径')!.disabled).toBe(true)
    await act(async () => {
      await page.getByRole('button', { name: '保留修改并采用最新版本' }).click()
    })
    expect(fixture.container.querySelector<HTMLInputElement>('#skill-root-path')!.value).toBe('/未保存/目录')
    expect([...fixture.container.querySelectorAll('button')].find((button) => button.textContent === '保存根路径')!.disabled).toBe(false)
  } finally {
    await fixture.dispose()
  }
})

test('skill root write failures use toast while root and preview read errors stay inline', async () => {
  const settings: BuiltinSettingResults = {
    browser: { revision: 1, value: false },
    ptc: { revision: 1, value: defaultPtcUserSettings() },
    skills: { revision: 1, roots: [] },
  }
  const unavailable = async (): Promise<never> => {
    throw new Error('not used')
  }
  let failRead = false
  const bridge: BuiltinPluginBridge = {
    readSetting: async (id) => {
      if (id === 'skills' && failRead) throw new Error('read failed')
      return settings[id]
    },
    readResource: unavailable,
    writeSetting: async () => {
      throw new Error('write failed')
    },
  }
  const fixture = mountBrowserTest({
    getSkillCatalog: async () => ({
      skills: [{ name: 'demo', version: '1.0.0', hash: 'a'.repeat(64), description: 'demo', available: true, reason: '', invocation: { modelInvocable: true, userInvocable: true } }],
      diagnostics: [],
      complete: true,
    }),
    onSkillsChanged: () => () => {},
    readSkill: async () => {
      throw new Error('preview failed')
    },
  })
  try {
    toast.dismiss()
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      fixture.root.render(
        <>
          <SkillSettingsPanel bridge={bridge} />
          <AppToaster />
        </>,
      )
    })
    await act(async () => {
      await page.getByRole('textbox', { name: 'Skill 根绝对路径' }).fill('/missing/root')
    })
    await act(async () => {
      await page.getByRole('button', { name: '添加 Skill 根', exact: true }).click()
    })
    await settleBrowserTest()
    await expect.poll(() => fixture.container.querySelector('[data-sonner-toast][data-type="error"]')?.textContent ?? '').toContain('根设置未保存')
    expect(fixture.container.querySelector('.settings-status-line.is-error')?.textContent ?? '').not.toContain('根设置未保存')
    failRead = true
    await act(async () => {
      await page.getByRole('button', { name: '刷新 Skills', exact: true }).click()
    })
    await settleBrowserTest()
    await expect.poll(() => fixture.container.querySelector('.settings-status-line.is-error')?.textContent ?? '').toContain('Skills 刷新失败')
    failRead = false
    await act(async () => {
      await page.getByRole('button', { name: '刷新 Skills', exact: true }).click()
    })
    await settleBrowserTest()
    await expect.poll(() => fixture.container.querySelector('.settings-status-line.is-error')).toBeNull()
    await act(async () => {
      await page.getByRole('button', { name: '加载正文', exact: true }).click()
    })
    await settleBrowserTest()
    await expect.poll(() => fixture.container.querySelector('.settings-status-line.is-error')?.textContent ?? '').toContain('Skill 读取失败：preview failed')
  } finally {
    toast.dismiss()
    await fixture.dispose()
  }
})
