import { act, type ReactElement } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, test, vi } from 'vitest'
import { toast } from 'sonner'
import { page, userEvent } from 'vitest/browser'
import type { SpeechStatus, SpeechTranscript } from '@workspace/shared/capabilities'
import { chatDocument, type ChatAttachment, type ChatDocument } from '@workspace/shared/sessions'
import type { TaskCommand, TaskViewRow } from '@workspace/shared/tasks'
import type { DesktopBridge, LocalSnapshot } from '@workspace/shared/shell'
import { AppToaster } from '../../src/app/app-toaster.tsx'
import { useLocalView } from '../../src/app/local-state.ts'
import { acknowledgeStructuredDraft, clearStructuredDrafts, currentStructuredDraft, restoreStructuredDraft } from '../../src/workbench/conversation/editor/structured-drafts.ts'
import { sendTaskAction, type TaskSubmissionRuntime } from '../../src/workbench/execution/task-submission-operations.ts'
import { useSpeechView } from '../../src/workbench/conversation/speech/speech-state.ts'
import { hasPendingNativeSelection } from '../../src/workbench/conversation/editor/chat-attachment-state.ts'
import { ChatAttachmentList } from '../../src/workbench/conversation/editor/chat-attachments.tsx'
import { ConversationComposer } from '../../src/workbench/conversation/conversation-composer.tsx'
import { TaskModelModeContext } from '../../src/workbench/conversation/task-conversation-state.ts'
import { NewTask } from '../../src/workbench/conversation/new-task.tsx'
import { TaskComposer } from '../../src/workbench/conversation/task-composer.tsx'
import { HomeComposerSkeleton } from '../../src/workbench/workbench-skeletons.tsx'
import { useWorkspaceShell } from '../../src/workbench/workspace-shell.ts'
import { mountBrowserTest, localSnapshot, settleBrowserTest } from './fixture.tsx'
import '../../src/styles/globals.css'

vi.mock('../../src/workbench/conversation/speech/speech-recording.ts', () => ({
  SpeechRecording: class {
    start = async (): Promise<void> => {}
    finish = async (): Promise<string> => 'audio'
    dispose = async (): Promise<void> => {}
  },
}))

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

const readyLocal = (scope: { scopeId: string; generation: string }): LocalSnapshot => ({
  ...localSnapshot(scope),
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
          models: [{ id: 'm1', name: 'M1 with an intentionally long model name', contextWindow: 4096, maxTokens: 256, input: ['text'], reasoning: true }],
        },
      },
    ],
  },
})

const attachment = (index: number): ChatAttachment => ({
  id: `attachment-${index}`,
  name: `attachment-${index}-${'very-long-name-'.repeat(index % 3)}.txt`,
  state: 'ready',
  file: { kind: 'file', id: `file-${index}`, label: `attachment-${index}.txt`, version: 1, hash: 'a'.repeat(64) },
})

const rectOf = (element: Element): DOMRect => element.getBoundingClientRect()

const expectInside = (child: DOMRect, parent: DOMRect, tolerance = 1): void => {
  expect(child.left).toBeGreaterThanOrEqual(parent.left - tolerance)
  expect(child.right).toBeLessThanOrEqual(parent.right + tolerance)
  expect(child.top).toBeGreaterThanOrEqual(parent.top - tolerance)
  expect(child.bottom).toBeLessThanOrEqual(parent.bottom + tolerance)
}

const expectToolbarControls = (toolbar: HTMLElement, card: HTMLElement): void => {
  expect(toolbar.scrollWidth).toBeLessThanOrEqual(toolbar.clientWidth + 1)
  expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth + 1)
  const toolbarRect = rectOf(toolbar)
  const controls = [...toolbar.querySelectorAll<HTMLElement>('button, a[data-slot="button"]')].filter((element) => getComputedStyle(element).display !== 'none')
  expect(controls.length).toBeGreaterThan(0)
  controls.forEach((control) => expectInside(rectOf(control), toolbarRect))
  controls.forEach((first, index) => {
    controls.slice(index + 1).forEach((second) => {
      const a = rectOf(first)
      const b = rectOf(second)
      const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left)
      const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
      const label = (control: HTMLElement): string => control.getAttribute('aria-label') ?? control.textContent?.trim() ?? control.className
      expect(
        overlapX <= 0.5 || overlapY <= 0.5,
        `${label(first)} overlaps ${label(second)}: ${JSON.stringify({ a: { left: a.left, right: a.right, top: a.top, bottom: a.bottom }, b: { left: b.left, right: b.right, top: b.top, bottom: b.bottom } })}`,
      ).toBe(true)
    })
  })
}

const expectSingleLineToolbar = (toolbar: HTMLElement, card: HTMLElement): void => {
  const style = getComputedStyle(toolbar)
  expect(rectOf(toolbar).height).toBeCloseTo(44, 0)
  expect(style.flexWrap).toBe('nowrap')
  expectToolbarControls(toolbar, card)
}

const expectWrappedToolbar = (toolbar: HTMLElement, card: HTMLElement): void => {
  const toolbarRect = rectOf(toolbar)
  const leading = toolbar.querySelector<HTMLElement>('.composer-toolbar-leading')!
  const trailing = toolbar.querySelector<HTMLElement>('.composer-toolbar-trailing')!
  expect(getComputedStyle(toolbar).flexWrap).toBe('wrap')
  expect(toolbarRect.height).toBeGreaterThan(44)
  expect(rectOf(trailing).top).toBeGreaterThanOrEqual(rectOf(leading).bottom - 0.5)
  expectToolbarControls(toolbar, card)
}

const expectReadableModelControls = (card: HTMLElement, minimumLabelWidth = 32): void => {
  const chip = card.querySelector<HTMLElement>('.model-picker-chip')!
  const label = chip.querySelector<HTMLElement>('.model-picker-chip-label')!
  const reasoning = card.querySelector<HTMLElement>('.model-picker-reasoning-chip')!
  expect(label.clientWidth).toBeGreaterThanOrEqual(minimumLabelWidth)
  expect(chip.getAttribute('aria-label')).toMatch(/^模型：/u)
  expect(reasoning.getAttribute('aria-label')).toBe('推理强度')
  expect(reasoning.textContent?.trim()).toBe('默认')
  expect(rectOf(reasoning).width).toBeGreaterThanOrEqual(36)
  expect(reasoning.clientWidth).toBeGreaterThanOrEqual(reasoning.scrollWidth - 1)
  expect(page.getByRole('combobox', { name: '推理强度', exact: true }).element()).toBe(reasoning)
}

const expectSubmitGeometry = (container: HTMLElement, label: string): void => {
  const card = container.querySelector<HTMLElement>('form.composer-card')!
  const submit = [...container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.getAttribute('aria-label') === label)!
  const submitRect = rectOf(submit)
  expect(submitRect.width).toBeCloseTo(28, 0)
  expect(submitRect.height).toBeCloseTo(28, 0)
  expect(submitRect.right).toBeLessThanOrEqual(rectOf(card).right - 7)
  expect(submitRect.left).toBeGreaterThanOrEqual(rectOf(card).left)
}

const expectCardStructure = (container: HTMLElement, editorName: string, options: { singleLine?: boolean } = {}): HTMLElement => {
  const card = container.querySelector<HTMLElement>('form.composer-card')!
  expect(card).not.toBeNull()
  expect(card.getAttribute('aria-label')).toBe(editorName)
  expect(page.getByRole('form', { name: editorName, exact: true }).element()).toBe(card)
  const children = [...card.children].map((child) => child.className)
  expect(children[0]).toBe('composer-attachment-slot')
  expect(children[1]).toBe('composer-above-editor')
  expect(children[2]).toContain('composer-editor-viewport')
  expect(children.at(-1)).toBe('composer-toolbar')
  expect(Math.round(Number.parseFloat(getComputedStyle(card).borderTopLeftRadius))).toBe(10)
  expect(card.querySelector('.composer-editor-viewport .composer-editor')?.getAttribute('aria-label')).toBe(editorName)
  const toolbar = card.querySelector<HTMLElement>('.composer-toolbar')!
  expect(toolbar.querySelector('.composer-toolbar-leading')).not.toBeNull()
  expect(toolbar.querySelector('.composer-toolbar-trailing')).not.toBeNull()
  if (options.singleLine ?? true) expectSingleLineToolbar(toolbar, card)
  else expectWrappedToolbar(toolbar, card)
  return card
}

const resetSpeech = (): void => {
  useSpeechView.setState({ status: null, phase: 'idle', message: '', error: '', pending: [] })
}

afterEach(() => {
  resetSpeech()
  clearStructuredDrafts()
  toast.dismiss()
})

test('new-task composer holds a single-line toolbar at 720, 480 and 320px cards and wraps inside a real 320px viewport', async () => {
  const scope = { scopeId: 'composer-layout-new', generation: 'one', projectId: 'project', conversationId: 'new-session', taskId: 'task' }
  const fixture = mountBrowserTest({
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
    worktreeOptions: async () => ({ status: 'not-applicable', reason: '', repository: null, currentBranch: null, branches: [], worktrees: [] }),
    loadChatDraft: async () => ({ revision: 1, document: chatDocument(), issues: [] }),
    saveChatDraft: async ({ document, expectedRevision }) => ({ revision: expectedRevision + 1, document, issues: [] }),
    getSpeechStatus: speechStatus,
  })
  const NewTaskView = (): ReactElement => {
    const sessionId = useWorkspaceShell((state) => state.sessionId)!
    return (
      <MemoryRouter>
        <NewTask key={sessionId} sessionId={sessionId} scope={scope} projectId={scope.projectId} onCreated={() => {}} />
      </MemoryRouter>
    )
  }
  const renderWidth = (width: number): void => {
    fixture.root.render(
      <div data-layout-frame="true" style={{ width: `${width}px`, maxWidth: '100%' }}>
        <NewTaskView />
      </div>,
    )
  }
  try {
    await page.viewport(1024, 900)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: readyLocal(scope) })
      useWorkspaceShell.setState({ sessionId: scope.conversationId })
      renderWidth(720)
    })
    await expect.element(page.getByRole('textbox', { name: '任务要求', exact: true })).toBeVisible()
    for (const width of [720, 480, 320]) {
      await settleBrowserTest(() => renderWidth(width))
      const card = expectCardStructure(fixture.container, '任务要求')
      expect(rectOf(card).width).toBeCloseTo(width, 0)
      expectSubmitGeometry(fixture.container, '创建本机任务')
      const slot = card.querySelector<HTMLElement>('.composer-attachment-slot')!
      expect(rectOf(slot).height).toBe(0)
      const viewport = card.querySelector<HTMLElement>('.composer-editor-viewport')!
      expect(getComputedStyle(viewport).overflowY).toBe('auto')
      expect(Math.round(rectOf(viewport).height)).toBeGreaterThanOrEqual(48)
      const editor = card.querySelector<HTMLElement>('.composer-editor')!
      const editorStyle = getComputedStyle(editor)
      expect(editorStyle.paddingTop).toBe('16px')
      expect(editorStyle.paddingRight).toBe('12px')
      expect(editorStyle.paddingBottom).toBe('8px')
      expect(editorStyle.paddingLeft).toBe('16px')
      expect(editorStyle.overflowWrap).toBe('anywhere')
      const mic = page.getByRole('button', { name: '语音输入', exact: true }).element()
      const submit = page.getByRole('button', { name: '创建本机任务', exact: true }).element()
      expect(Math.round(rectOf(mic).width)).toBe(28)
      expect(Math.round(rectOf(mic).height)).toBe(28)
      const gap = rectOf(submit).left - rectOf(mic).right
      expect(gap).toBeGreaterThanOrEqual(3)
      expect(gap).toBeLessThanOrEqual(8)
    }
    const card = fixture.container.querySelector<HTMLElement>('form.composer-card')!
    const viewport = card.querySelector<HTMLElement>('.composer-editor-viewport')!
    await act(async () => {
      await page.getByRole('textbox', { name: '任务要求', exact: true }).fill('x'.repeat(1200))
    })
    expect(viewport.clientHeight).toBeLessThanOrEqual(160)
    expect(viewport.scrollHeight).toBeGreaterThan(viewport.clientHeight)
    expect(viewport.scrollWidth).toBeLessThanOrEqual(viewport.clientWidth + 1)
    expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth + 1)
    expectSingleLineToolbar(card.querySelector<HTMLElement>('.composer-toolbar')!, card)

    await page.viewport(320, 900)
    await settleBrowserTest(() => {
      fixture.root.render(
        <div data-layout-frame="true" style={{ width: '100%', padding: '0 20px', boxSizing: 'border-box' }}>
          <NewTaskView />
        </div>,
      )
    })
    const narrowCard = expectCardStructure(fixture.container, '任务要求', { singleLine: false })
    expect(rectOf(narrowCard).width).toBeCloseTo(280, 0)
    expectReadableModelControls(narrowCard)
    expectSubmitGeometry(fixture.container, '创建本机任务')
  } finally {
    await page.viewport(1024, 900)
    await fixture.dispose()
  }
})

const conversationScope = { scopeId: 'composer-layout-followup', generation: 'one', projectId: 'project', conversationId: 'session', taskId: 'task' }

const conversationRow = (): TaskViewRow => ({
  task: {
    task_id: conversationScope.taskId,
    project_id: conversationScope.projectId,
    task_version: 1,
    revision: 1,
    attempt: 1,
    phase: 'running',
    owner_device_id: 'owner',
    question_id: null,
    project_version: 1,
    conversation: { id: conversationScope.conversationId, rootTaskId: conversationScope.taskId, firstTurnId: 'turn', latestTaskId: conversationScope.taskId, revision: 1, held: false, turns: [] },
  },
  current_project_version: 1,
})

const conversationDocument = (text = '已有草稿', attachments = 0): ChatDocument => ({
  ...chatDocument(text),
  attachments: Array.from({ length: attachments }, (_, index) => attachment(index)),
})

const mountConversation = (document = conversationDocument(), overrides: Partial<DesktopBridge> = {}): ReturnType<typeof mountBrowserTest> => {
  const bridge: Partial<DesktopBridge> = {
    getLocalSnapshot: async () => localSnapshot(conversationScope),
    loadChatDraft: async () => ({ revision: 1, document, issues: [] }),
    saveChatDraft: async ({ document: saved, expectedRevision }) => ({ revision: expectedRevision + 1, document: saved, issues: [] }),
    getSpeechStatus: speechStatus,
    onSpeechChanged: () => () => {},
    ...overrides,
  }
  return mountBrowserTest(bridge)
}

const ConversationLayout = ({
  width,
  busy = false,
  height,
  send = async () => true,
  chatScope = conversationScope,
  modelMode = 'real',
}: {
  width: number
  busy?: boolean
  height?: number
  send?: (action: TaskCommand['action']) => Promise<boolean>
  chatScope?: typeof conversationScope
  modelMode?: 'real' | 'fake' | 'unknown'
}): ReactElement => (
  <MemoryRouter>
    <TaskModelModeContext.Provider value={modelMode === 'unknown' ? undefined : modelMode}>
      <div
        data-layout-frame="true"
        style={{
          width: `${width}px`,
          maxWidth: '100%',
          ...(height ? { height: `${height}px`, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' } : {}),
        }}
      >
        <ConversationComposer row={conversationRow()} archived={false} disabled={false} readOnly={false} status="running" submission={{ chatScope, busy, send }} />
      </div>
    </TaskModelModeContext.Provider>
  </MemoryRouter>
)

test('followup composer stays within the card with attachments, plan, stop, steer and speech actions at 720, 480 and 320px', async () => {
  const fixture = mountConversation(conversationDocument('已有草稿', 2))
  const renderWidth = async (width: number): Promise<void> => {
    await settleBrowserTest(() => fixture.root.render(<ConversationLayout width={width} />))
  }
  try {
    await page.viewport(1024, 900)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: localSnapshot(conversationScope) })
      resetSpeech()
    })
    await renderWidth(720)
    await expect.element(page.getByRole('textbox', { name: '后续要求', exact: true })).toBeVisible()
    for (const width of [720, 480, 320]) {
      await renderWidth(width)
      const card = expectCardStructure(fixture.container, '后续要求')
      expect(rectOf(card).width).toBeCloseTo(width, 0)
      expectSubmitGeometry(fixture.container, '发送后续要求')
      const toolbar = card.querySelector<HTMLElement>('.composer-toolbar')!
      const actions = [...toolbar.querySelectorAll<HTMLButtonElement>('button, a[data-slot="button"]')]
      const attachmentButton = actions.find((element) => element.getAttribute('aria-label') === '添加附件')!
      const planButton = actions.find((element) => element.getAttribute('aria-label') === '切换规划模式')!
      const stopButton = actions.find((element) => element.getAttribute('aria-label') === '停止当前执行')!
      const steerButton = actions.find((element) => element.textContent?.trim() === '引导')!
      expect(attachmentButton).toBeDefined()
      expect(planButton).toBeDefined()
      expect(stopButton).toBeDefined()
      expect(steerButton).toBeDefined()
      expect(Math.round(rectOf(stopButton).width)).toBe(28)
      expect(Math.round(rectOf(stopButton).height)).toBe(28)
      expect(planButton.getAttribute('title')).toContain('切换规划模式')
      expect(planButton.getAttribute('title')).toContain('执行模式')
      expect(planButton.getAttribute('aria-label')).toBe('切换规划模式')
      expect(planButton.getAttribute('aria-pressed')).toBe('false')
      expect(Math.round(rectOf(planButton).width)).toBe(28)
      expect(Math.round(rectOf(planButton).height)).toBe(28)
      const attachmentRect = rectOf(attachmentButton)
      const planRect = rectOf(planButton)
      const toolbarRect = rectOf(toolbar)
      expectInside(attachmentRect, toolbarRect)
      expectInside(planRect, toolbarRect)
      const leadingRect = rectOf(toolbar.querySelector<HTMLElement>('.composer-toolbar-leading')!)
      expect(attachmentRect.left).toBeGreaterThanOrEqual(leadingRect.left - 1)
      expect(planRect.right).toBeLessThanOrEqual(leadingRect.right + 1)
      const viewport = card.querySelector<HTMLElement>('.composer-editor-viewport')!
      expect(Math.round(Number.parseFloat(getComputedStyle(viewport).maxHeight))).toBe(width <= 480 ? 160 : 180)
      const slot = card.querySelector<HTMLElement>('.composer-attachment-slot')!
      const items = [...slot.querySelectorAll<HTMLElement>('.chat-attachment')]
      expect(items).toHaveLength(2)
      expect(getComputedStyle(slot.querySelector<HTMLElement>('.chat-attachments')!).flexWrap).toBe('wrap')
      if (width === 720) {
        expect(rectOf(items[0]!).top).toBeCloseTo(rectOf(items[1]!).top, 0)
        expect(rectOf(items[0]!).left).toBeLessThan(rectOf(items[1]!).left)
      } else {
        expect(rectOf(items[0]!).left).toBeCloseTo(rectOf(items[1]!).left, 0)
        expect(rectOf(items[0]!).bottom).toBeLessThanOrEqual(rectOf(items[1]!).top + 1)
      }
    }
    await act(async () => {
      await page.getByRole('textbox', { name: '后续要求', exact: true }).fill('连续输入'.repeat(260))
    })
    const card = fixture.container.querySelector<HTMLElement>('form.composer-card')!
    const viewport = card.querySelector<HTMLElement>('.composer-editor-viewport')!
    expect(viewport.clientHeight).toBeLessThanOrEqual(160)
    expect(viewport.scrollHeight).toBeGreaterThan(viewport.clientHeight)
    expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth + 1)
    await act(async () => {
      useSpeechView.setState({ phase: 'requesting', message: '等待麦克风许可…', error: '' })
    })
    await settleBrowserTest()
    expectSingleLineToolbar(card.querySelector<HTMLElement>('.composer-toolbar')!, card)
    expectSubmitGeometry(fixture.container, '发送后续要求')
  } finally {
    await fixture.dispose()
  }
})

test('followup composer keeps toolbar and submit anchored while speech preview and status change', async () => {
  const fixture = mountConversation()
  try {
    await page.viewport(1024, 900)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: localSnapshot(conversationScope) })
      resetSpeech()
      fixture.root.render(<ConversationLayout width={480} height={760} />)
    })
    await expect.element(page.getByRole('textbox', { name: '后续要求', exact: true })).toBeVisible()
    const card = fixture.container.querySelector<HTMLElement>('form.composer-card')!
    const toolbar = card.querySelector<HTMLElement>('.composer-toolbar')!
    const submit = page.getByRole('button', { name: '发送后续要求', exact: true }).element()
    const initialToolbar = rectOf(toolbar)
    const initialSubmit = rectOf(submit)
    const expectAnchored = (): void => {
      const currentToolbar = rectOf(toolbar)
      const currentSubmit = rectOf(submit)
      expect(currentToolbar.top).toBeCloseTo(initialToolbar.top, 0)
      expect(currentToolbar.bottom).toBeCloseTo(initialToolbar.bottom, 0)
      expect(currentToolbar.height).toBeCloseTo(44, 0)
      expect(currentSubmit.top).toBeCloseTo(initialSubmit.top, 0)
      expect(currentSubmit.left).toBeCloseTo(initialSubmit.left, 0)
      expect(currentSubmit.right).toBeCloseTo(initialSubmit.right, 0)
      expectSingleLineToolbar(toolbar, card)
    }
    expectAnchored()
    await act(async () => {
      useSpeechView.setState({ phase: 'requesting', message: '等待麦克风许可…', error: '' })
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('.speech-preview')?.textContent).toContain('等待麦克风许可…')
    expect(fixture.container.querySelector('.speech-control-status')?.textContent).toBe('等待麦克风')
    expectAnchored()
    await act(async () => {
      useSpeechView.setState({ phase: 'recording', message: '正在录音，最多 60 秒。停止后转写到草稿。', error: '' })
    })
    await settleBrowserTest()
    await expect.element(page.getByRole('button', { name: '停止录音', exact: true })).toBeVisible()
    await expect.element(page.getByRole('button', { name: '取消语音', exact: true })).toBeVisible()
    const stopButton = page.getByRole('button', { name: '停止录音', exact: true }).element()
    expectInside(rectOf(stopButton), rectOf(toolbar))
    expectAnchored()
    await act(async () => {
      useSpeechView.setState({ phase: 'transcribing', message: '正在本机转写…可继续编辑草稿。', error: '' })
    })
    await settleBrowserTest()
    await expect.element(page.getByText('正在转写', { exact: true })).toBeVisible()
    expectAnchored()
    await act(async () => {
      useSpeechView.setState({
        phase: 'idle',
        error: '',
        message: '草稿或会话已变化，转写结果已保留。可显式插入当前草稿。',
        pending: [{ id: 'pending-1', scope: conversationScope, text: '待插入语音转写结果'.repeat(80) }],
      })
    })
    await settleBrowserTest()
    const preview = fixture.container.querySelector<HTMLElement>('.speech-preview')!
    expect(preview.closest('.composer-above-editor')).not.toBeNull()
    const editorViewport = card.querySelector<HTMLElement>('.composer-editor-viewport')!
    expect(rectOf(preview).bottom).toBeLessThanOrEqual(rectOf(editorViewport).top + 1)
    expect(preview.textContent).toContain('插入当前草稿')
    expect(preview.textContent).toContain('丢弃结果')
    expect(preview.clientHeight).toBeLessThanOrEqual(160)
    expect(preview.scrollHeight).toBeGreaterThan(preview.clientHeight)
    await expect.element(page.getByRole('button', { name: '语音输入', exact: true })).toBeVisible()
    expectAnchored()
    await act(async () => {
      useSpeechView.setState({ phase: 'idle', message: '', error: '麦克风许可被拒绝。请在系统隐私设置中允许麦克风后重试。', pending: [] })
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('.speech-preview')?.textContent).toContain('麦克风许可被拒绝')
    expectAnchored()
  } finally {
    await fixture.dispose()
  }
})

test('attachment slot wraps chips and scrolls independently within its height budget', async () => {
  const fixture = mountBrowserTest()
  const render = (width: number): void =>
    fixture.root.render(
      <div style={{ width: `${width}px`, maxWidth: '100%' }}>
        <TaskComposer
          document={chatDocument('附件草稿')}
          onDocumentChange={() => {}}
          onSubmit={() => {}}
          attachments={<ChatAttachmentList items={Array.from({ length: 16 }, (_, index) => attachment(index))} remove={() => {}} retry={() => {}} open={() => {}} />}
        />
      </div>,
    )
  try {
    await page.viewport(1024, 900)
    await settleBrowserTest(() => render(720))
    let card = fixture.container.querySelector<HTMLElement>('form.composer-card')!
    let slot = card.querySelector<HTMLElement>('.composer-attachment-slot')!
    const items = [...slot.querySelectorAll<HTMLElement>('.chat-attachment')]
    expect(items.length).toBe(16)
    expect(getComputedStyle(slot).overflowY).toBe('auto')
    expect(slot.clientHeight).toBeLessThanOrEqual(181)
    expect(slot.scrollHeight).toBeGreaterThan(slot.clientHeight)
    expect(getComputedStyle(slot.querySelector<HTMLElement>('.chat-attachments')!).flexWrap).toBe('wrap')
    const firstRow = items.filter((item) => Math.abs(rectOf(item).top - rectOf(items[0]!).top) < 1)
    expect(firstRow.length).toBeGreaterThanOrEqual(2)
    expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth + 1)
    await settleBrowserTest(() => render(480))
    card = fixture.container.querySelector<HTMLElement>('form.composer-card')!
    slot = card.querySelector<HTMLElement>('.composer-attachment-slot')!
    const narrowItems = [...slot.querySelectorAll<HTMLElement>('.chat-attachment')]
    expect(slot.clientHeight).toBeLessThanOrEqual(161)
    expect(slot.scrollHeight).toBeGreaterThan(slot.clientHeight)
    expect(rectOf(narrowItems[0]!).left).toBeCloseTo(rectOf(narrowItems[1]!).left, 0)
    expect(rectOf(narrowItems[0]!).bottom).toBeLessThanOrEqual(rectOf(narrowItems[1]!).top + 1)
    expectCardStructure(fixture.container, '任务要求')
    expectSubmitGeometry(fixture.container, '创建本机任务')
  } finally {
    await fixture.dispose()
  }
})

test('busy and disabled composer states expose secondary background, spinner and no overflow', async () => {
  const fixture = mountBrowserTest()
  try {
    await page.viewport(1024, 900)
    await settleBrowserTest(() => {
      fixture.root.render(
        <div style={{ width: '320px' }}>
          <TaskComposer document={chatDocument('准备创建')} onDocumentChange={() => {}} onSubmit={() => {}} busy />
        </div>,
      )
    })
    const card = fixture.container.querySelector<HTMLElement>('form.composer-card')!
    expect(card.getAttribute('data-disabled')).toBe('true')
    const secondary = getComputedStyle(document.documentElement).getPropertyValue('--secondary').trim()
    expect(secondary).not.toBe('')
    const probe = document.createElement('div')
    probe.style.backgroundColor = secondary
    document.body.append(probe)
    const expectedBackground = getComputedStyle(probe).backgroundColor
    probe.remove()
    expect(getComputedStyle(card).backgroundColor).toBe(expectedBackground)
    expect(page.getByRole('textbox', { name: '任务要求', exact: true }).element().getAttribute('aria-disabled')).toBe('true')
    const submit = page.getByRole('button', { name: '创建本机任务', exact: true }).element() as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    expect(submit.querySelector('svg')?.classList.contains('motion-safe:animate-spin')).toBe(true)
    expectCardStructure(fixture.container, '任务要求')
    expectSubmitGeometry(fixture.container, '创建本机任务')
    await act(async () => {
      card.click()
    })
    expect(document.activeElement?.getAttribute('role')).not.toBe('textbox')
  } finally {
    await fixture.dispose()
  }
})

test('blank card clicks focus the editor while controls do not steal focus and drop still delivers files', async () => {
  const dropped: string[] = []
  const fixture = mountBrowserTest()
  try {
    await settleBrowserTest(() => {
      fixture.root.render(
        <TaskComposer
          document={chatDocument('可提交内容')}
          onDocumentChange={() => {}}
          onSubmit={() => {}}
          onFiles={(files): void => {
            dropped.push(...files.map((file) => file.name))
          }}
        />,
      )
    })
    const card = fixture.container.querySelector<HTMLElement>('form.composer-card')!
    const editor = page.getByRole('textbox', { name: '任务要求', exact: true }).element()
    await act(async () => {
      card.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(document.activeElement).toBe(editor)
    const submit = page.getByRole('button', { name: '创建本机任务', exact: true }).element() as HTMLButtonElement
    await act(async () => {
      await userEvent.click(submit)
    })
    expect(document.activeElement).not.toBe(editor)
    const viewport = card.querySelector<HTMLElement>('.composer-editor-viewport')!
    const data = new DataTransfer()
    data.items.add(new File(['hello'], 'dropped.txt', { type: 'text/plain' }))
    await act(async () => {
      viewport.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: data }))
      viewport.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }))
    })
    expect(dropped).toEqual(['dropped.txt'])
  } finally {
    await fixture.dispose()
  }
})

test('plan control stays compact and keeps an accessible name, title and tooltip', async () => {
  const fixture = mountConversation()
  try {
    await page.viewport(1024, 900)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: localSnapshot(conversationScope) })
      resetSpeech()
      fixture.root.render(<ConversationLayout width={320} />)
    })
    await expect.element(page.getByRole('textbox', { name: '后续要求', exact: true })).toBeVisible()
    const card = fixture.container.querySelector<HTMLElement>('form.composer-card')!
    const planButton = page.getByRole('button', { name: '切换规划模式', exact: true }).element()
    expect(Math.round(rectOf(planButton).width)).toBe(28)
    expect(planButton.getAttribute('title')).toBe('切换规划模式 · 当前：执行模式')
    expect(planButton.getAttribute('aria-label')).toBe('切换规划模式')
    expect(planButton.getAttribute('aria-pressed')).toBe('false')
    await act(async () => {
      await userEvent.hover(planButton)
    })
    await expect.element(page.getByRole('tooltip')).toBeVisible()
    expect(page.getByRole('tooltip').element().textContent).toContain('切换规划模式 · 当前：执行模式')
    expectSingleLineToolbar(card.querySelector<HTMLElement>('.composer-toolbar')!, card)
  } finally {
    await fixture.dispose()
  }
})

test('attachment control keeps an accessible name without a title or tooltip on focus', async () => {
  const fixture = mountConversation()
  try {
    await page.viewport(1024, 900)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: localSnapshot(conversationScope) })
      resetSpeech()
      fixture.root.render(<ConversationLayout width={320} />)
    })
    await expect.element(page.getByRole('textbox', { name: '后续要求', exact: true })).toBeVisible()
    const attachmentButton = page.getByRole('button', { name: '添加附件', exact: true }).element()
    expect(attachmentButton.getAttribute('title')).toBeNull()
    await act(async () => {
      attachmentButton.focus()
      await new Promise((resolve): void => {
        setTimeout(resolve, 400)
      })
    })
    expect(document.activeElement).toBe(attachmentButton)
    expect(document.querySelector('[role="tooltip"]')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('clicking the attachment control waits for native selection without showing a placeholder', async () => {
  const first = Promise.withResolvers<ChatAttachment[]>()
  const second = Promise.withResolvers<ChatAttachment[]>()
  let calls = 0
  const fixture = mountConversation(conversationDocument('', 0), {
    chooseChatFiles: () => (++calls === 1 ? first.promise : second.promise),
  })
  try {
    await page.viewport(1024, 900)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: localSnapshot(conversationScope) })
      resetSpeech()
      fixture.root.render(<ConversationLayout width={480} />)
    })
    await expect.element(page.getByRole('textbox', { name: '后续要求', exact: true })).toBeVisible()
    const attachmentButton = page.getByRole('button', { name: '添加附件', exact: true })
    await act(async () => {
      await attachmentButton.click()
    })
    expect(fixture.container.querySelector('.chat-attachment')).toBeNull()
    expect(fixture.container.textContent).not.toContain('选择附件')
    expect(fixture.container.textContent).not.toContain('准备中')
    await act(async () => {
      first.resolve([])
    })
    expect(fixture.container.querySelector('.chat-attachment')).toBeNull()
    await act(async () => {
      await attachmentButton.click()
    })
    expect(fixture.container.querySelector('.chat-attachment')).toBeNull()
    await act(async () => {
      second.resolve([attachment(0)])
    })
    expect(fixture.container.querySelector('.chat-attachment')?.textContent).toContain('attachment-0-')
    expect(fixture.container.textContent).not.toContain('准备中')
  } finally {
    await fixture.dispose()
  }
})

test('editor validation notice stays visible above the scrolling viewport', async () => {
  const fixture = mountConversation()
  try {
    await page.viewport(1024, 900)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: localSnapshot(conversationScope) })
      resetSpeech()
      fixture.root.render(<ConversationLayout width={480} height={760} />)
    })
    await expect.element(page.getByRole('textbox', { name: '后续要求', exact: true })).toBeVisible()
    const card = fixture.container.querySelector<HTMLElement>('form.composer-card')!
    const viewport = card.querySelector<HTMLElement>('.composer-editor-viewport')!
    await act(async () => {
      await page.getByRole('textbox', { name: '后续要求', exact: true }).fill('长文本 '.repeat(200))
    })
    expect(viewport.scrollHeight).toBeGreaterThan(viewport.clientHeight)
    const pasteData = new DataTransfer()
    pasteData.setData('application/x-twilight-chat-v1', '{"version":1')
    await act(async () => {
      page
        .getByRole('textbox', { name: '后续要求', exact: true })
        .element()
        .dispatchEvent(new ClipboardEvent('paste', { clipboardData: pasteData, bubbles: true, cancelable: true }))
    })
    await settleBrowserTest()
    const pasteNotice = card.querySelector<HTMLElement>('.composer-editor-notice')!
    expect(pasteNotice.getAttribute('role')).toBe('status')
    expect(pasteNotice.textContent).toBe('粘贴引用格式无效，请使用纯文本或重新选择引用。')
    expect(pasteNotice.closest('.composer-editor-viewport')).toBeNull()
    expect(pasteNotice.closest('.composer-above-editor')).not.toBeNull()
    await expect.element(page.getByText('粘贴引用格式无效，请使用纯文本或重新选择引用。', { exact: true })).toBeVisible()
    const noticeTop = rectOf(pasteNotice).top
    expect(rectOf(pasteNotice).bottom).toBeLessThanOrEqual(rectOf(viewport).top + 1)
    expectInside(rectOf(pasteNotice), rectOf(card))
    viewport.scrollTop = viewport.scrollHeight
    expect(rectOf(pasteNotice).top).toBeCloseTo(noticeTop, 0)
    await act(async () => {
      await page.getByRole('textbox', { name: '后续要求', exact: true }).fill('x'.repeat(2100))
    })
    await settleBrowserTest()
    const lengthNotice = card.querySelector<HTMLElement>('.composer-editor-notice')!
    expect(lengthNotice.textContent).toBe('输入过长或引用过多（最多 2000 字）。')
    expect(lengthNotice.closest('.composer-editor-viewport')).toBeNull()
    expect(lengthNotice.closest('.composer-above-editor')).not.toBeNull()
    await expect.element(page.getByText('输入过长或引用过多（最多 2000 字）。', { exact: true })).toBeVisible()
    expect(rectOf(lengthNotice).bottom).toBeLessThanOrEqual(rectOf(viewport).top + 1)
  } finally {
    await fixture.dispose()
  }
})

test('attachment and speech preview regions do not pull focus to the editor', async () => {
  const fixture = mountConversation(conversationDocument('已有草稿', 1))
  try {
    await page.viewport(1024, 900)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: localSnapshot(conversationScope) })
      resetSpeech()
      useSpeechView.setState({
        phase: 'idle',
        error: '',
        message: '',
        pending: [{ id: 'pending-1', scope: conversationScope, text: '待插入语音转写结果' }],
      })
      fixture.root.render(<ConversationLayout width={480} height={760} />)
    })
    await expect.element(page.getByRole('textbox', { name: '后续要求', exact: true })).toBeVisible()
    const card = fixture.container.querySelector<HTMLElement>('form.composer-card')!
    const editor = page.getByRole('textbox', { name: '后续要求', exact: true }).element()
    const attachmentButton = page.getByRole('button', { name: '添加附件', exact: true }).element()
    await act(async () => {
      attachmentButton.focus()
    })
    const attachments = card.querySelector<HTMLElement>('.chat-attachments')!
    const preview = card.querySelector<HTMLElement>('.speech-preview')!
    expect(card.querySelector('.composer-attachment-slot .chat-attachments')).not.toBeNull()
    expect(preview.closest('.composer-above-editor')).not.toBeNull()
    expect(rectOf(preview).bottom).toBeLessThanOrEqual(rectOf(card.querySelector<HTMLElement>('.composer-editor-viewport')!).top + 1)
    await act(async () => {
      attachments.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      preview.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(document.activeElement).toBe(attachmentButton)
    expect(document.activeElement).not.toBe(editor)
    const insertButton = page.getByRole('button', { name: '插入当前草稿', exact: true }).element()
    await act(async () => {
      insertButton.focus()
      await userEvent.keyboard(' ')
    })
    expect(document.activeElement).not.toBe(editor)
  } finally {
    await fixture.dispose()
  }
})

test('narrow new-task model picker truncates cleanly and shows a visible keyboard focus ring', async () => {
  const scope = { scopeId: 'composer-layout-picker', generation: 'one', projectId: 'project', conversationId: 'new-session', taskId: 'task' }
  const fixture = mountBrowserTest({
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
    worktreeOptions: async () => ({ status: 'not-applicable', reason: '', repository: null, currentBranch: null, branches: [], worktrees: [] }),
    loadChatDraft: async () => ({ revision: 1, document: chatDocument(), issues: [] }),
    saveChatDraft: async ({ document, expectedRevision }) => ({ revision: expectedRevision + 1, document, issues: [] }),
    getSpeechStatus: speechStatus,
  })
  const NewTaskView = (): ReactElement => {
    const sessionId = useWorkspaceShell((state) => state.sessionId)!
    return (
      <MemoryRouter>
        <NewTask key={sessionId} sessionId={sessionId} scope={scope} projectId={scope.projectId} onCreated={() => {}} />
      </MemoryRouter>
    )
  }
  try {
    await page.viewport(1024, 900)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: readyLocal(scope) })
      useWorkspaceShell.setState({ sessionId: scope.conversationId })
      fixture.root.render(
        <div data-layout-frame="true" style={{ width: '320px', maxWidth: '100%' }}>
          <NewTaskView />
        </div>,
      )
    })
    await expect.element(page.getByRole('textbox', { name: '任务要求', exact: true })).toBeVisible()
    const card = expectCardStructure(fixture.container, '任务要求')
    const controls = card.querySelector<HTMLElement>('.model-picker-controls')!
    expect(getComputedStyle(controls).overflow).not.toBe('hidden')
    const toolbar = card.querySelector<HTMLElement>('.composer-toolbar')!
    expectInside(rectOf(controls), rectOf(toolbar))
    const editor = page.getByRole('textbox', { name: '任务要求', exact: true }).element()
    await act(async () => {
      editor.focus()
      await userEvent.keyboard('{Tab}')
    })
    await expect.poll(() => document.activeElement?.getAttribute('aria-label')).toBe('添加附件')
    await act(async () => {
      await userEvent.keyboard('{Tab}')
    })
    await expect.poll(() => document.activeElement?.className).toContain('model-picker-chip')
    const chip = card.querySelector<HTMLElement>('.model-picker-chip')!
    expect(document.activeElement).toBe(chip)
    expect(getComputedStyle(chip).boxShadow).not.toBe('none')
    const label = chip.querySelector<HTMLElement>('.model-picker-chip-label')!
    expect(getComputedStyle(label).textOverflow).toBe('ellipsis')
    expect(label.clientWidth).toBeGreaterThan(0)
    expect(label.scrollWidth).toBeGreaterThan(label.clientWidth)
    expect(rectOf(chip).right).toBeLessThanOrEqual(rectOf(toolbar).right)
    expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth + 1)
    await act(async () => {
      controls.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(document.activeElement).not.toBe(editor)
    expect(document.activeElement).toBe(chip)
  } finally {
    await fixture.dispose()
  }
})

test('worktree triggers and pickers stay inside 720, 480 and 320px viewports', async () => {
  const scope = { scopeId: 'composer-layout-worktree', generation: 'one', projectId: 'project', conversationId: 'new-session', taskId: 'task' }
  const repository = `/workspace/${'very-long-repository-name-'.repeat(4)}repo`
  const fixture = mountBrowserTest({
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
    worktreeOptions: async () => ({
      status: 'available',
      reason: '',
      repository,
      currentBranch: 'feature/a-very-long-current-branch-name',
      branches: ['feature/a-very-long-current-branch-name', 'main', 'feature/kept'],
      worktrees: [`${repository}/.agents/worktrees/${'very-long-existing-worktree-name-'.repeat(3)}`],
    }),
    loadChatDraft: async () => ({ revision: 1, document: chatDocument(), issues: [] }),
    saveChatDraft: async ({ document, expectedRevision }) => ({ revision: expectedRevision + 1, document, issues: [] }),
    getSpeechStatus: speechStatus,
  })
  const NewTaskView = (): ReactElement => {
    const sessionId = useWorkspaceShell((state) => state.sessionId)!
    return (
      <MemoryRouter>
        <NewTask key={sessionId} sessionId={sessionId} scope={scope} projectId={scope.projectId} onCreated={() => {}} />
      </MemoryRouter>
    )
  }
  try {
    await page.viewport(1024, 900)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: readyLocal(scope) })
      useWorkspaceShell.setState({ sessionId: scope.conversationId })
      fixture.root.render(<NewTaskView />)
    })
    await expect.element(page.getByRole('textbox', { name: '任务要求', exact: true })).toBeVisible()
    for (const width of [720, 480, 320]) {
      await page.viewport(width, 900)
      await settleBrowserTest(() => {
        fixture.root.render(
          <div data-layout-frame="true" style={{ width: `${width}px`, maxWidth: '100%' }}>
            <NewTaskView />
          </div>,
        )
      })
      const frame = fixture.container.querySelector<HTMLElement>('[data-layout-frame="true"]')!
      const selection = fixture.container.querySelector<HTMLElement>('.worktree-selection')!
      const row = fixture.container.querySelector<HTMLElement>('.worktree-location-row')!
      const location = page.getByRole('button', { name: /^会话工作区 / }).element() as HTMLElement
      expect(rectOf(selection).width).toBeCloseTo(width, 0)
      expectInside(rectOf(location), rectOf(row))
      expectInside(rectOf(row), rectOf(frame))
      expect(Math.round(rectOf(location).height)).toBe(28)
      expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth + 1)
      expect(selection.scrollWidth).toBeLessThanOrEqual(selection.clientWidth + 1)

      await act(async () => {
        await page.getByRole('button', { name: /^会话工作区 / }).click()
      })
      await settleBrowserTest()
      const locationPopover = document.body.querySelector<HTMLElement>('.worktree-location-popover')!
      const locationRect = rectOf(locationPopover)
      expect(locationRect.left).toBeGreaterThanOrEqual(0)
      expect(locationRect.right).toBeLessThanOrEqual(width)
      expect(locationRect.width).toBeLessThanOrEqual(width - 32 + 1)
      const locationList = locationPopover.querySelector<HTMLElement>('.worktree-location-list')!
      expect(locationList.scrollWidth).toBeLessThanOrEqual(locationList.clientWidth + 1)
      locationPopover.querySelectorAll<HTMLElement>('[role="option"]').forEach((option) => {
        expectInside(rectOf(option), rectOf(locationList))
      })
      await act(async () => {
        await userEvent.keyboard('{Escape}')
      })
      await settleBrowserTest()
      expect(document.body.querySelector('.worktree-location-popover')).toBeNull()

      if (fixture.container.querySelector('#worktree-from-trigger') === null) {
        await act(async () => {
          await page.getByRole('button', { name: /^会话工作区 / }).click()
        })
        await settleBrowserTest()
        await act(async () => {
          await page.getByRole('option', { name: /新 Git worktree/ }).click()
        })
        await settleBrowserTest()
      }
      const branch = page.getByRole('button', { name: /^起点分支 / }).element() as HTMLElement
      expectInside(rectOf(branch), rectOf(row))
      expect(Math.round(rectOf(branch).height)).toBe(28)
      expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth + 1)
      expect(selection.scrollWidth).toBeLessThanOrEqual(selection.clientWidth + 1)

      await act(async () => {
        await page.getByRole('button', { name: /^起点分支 / }).click()
      })
      await settleBrowserTest()
      const branchPopover = document.body.querySelector<HTMLElement>('.worktree-picker-popover')!
      const branchRect = rectOf(branchPopover)
      expect(branchRect.left).toBeGreaterThanOrEqual(0)
      expect(branchRect.right).toBeLessThanOrEqual(width)
      expect(branchRect.width).toBeLessThanOrEqual(243)
      const branchList = branchPopover.querySelector<HTMLElement>('.worktree-picker-list')!
      expect(rectOf(branchList).height).toBeLessThanOrEqual(224 + 1)
      expect(branchList.scrollWidth).toBeLessThanOrEqual(branchList.clientWidth + 1)
      branchPopover.querySelectorAll<HTMLElement>('[role="option"]').forEach((option) => {
        expectInside(rectOf(option), rectOf(branchList))
      })
      await act(async () => {
        await userEvent.keyboard('{Escape}')
      })
      await settleBrowserTest()
      expect(document.body.querySelector('.worktree-picker-popover')).toBeNull()
      expect(getComputedStyle(document.body).pointerEvents).toBe('auto')
    }

    await act(async () => {
      await page.getByRole('button', { name: /^起点分支 / }).click()
    })
    await settleBrowserTest()
    await act(async () => {
      await page.getByRole('option', { name: /使用主检出/ }).click()
    })
    await settleBrowserTest()
    await expect.element(page.getByRole('button', { name: '会话工作区 原工作目录', exact: true })).toBeVisible()
    await act(async () => {
      await page.getByRole('button', { name: '会话工作区 原工作目录', exact: true }).click()
    })
    await settleBrowserTest()
    expect(document.body.textContent).toContain(`${repository} · 当前分支 feature/a-very-long-current-branch-name`)
    const narrowPopover = document.body.querySelector<HTMLElement>('.worktree-location-popover')!
    expect(rectOf(narrowPopover).left).toBeGreaterThanOrEqual(0)
    expect(rectOf(narrowPopover).right).toBeLessThanOrEqual(320)
  } finally {
    await fixture.dispose()
  }
})

test('portal popover clicks stay in the popover without moving focus to the editor', async () => {
  const fixture = mountConversation(conversationDocument('已有草稿', 0), {
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
  })
  try {
    await page.viewport(1024, 900)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: readyLocal(conversationScope) })
      resetSpeech()
      fixture.root.render(<ConversationLayout width={480} />)
    })
    await expect.element(page.getByRole('textbox', { name: '后续要求', exact: true })).toBeVisible()
    const editor = page.getByRole('textbox', { name: '后续要求', exact: true }).element()
    await act(async () => {
      await page.getByRole('button', { name: /^模型：Local/u, exact: false }).click()
    })
    const popover = document.body.querySelector<HTMLElement>('.model-picker-popover')!
    expect(popover).not.toBeNull()
    expect(document.activeElement).toBe(popover.querySelector('input'))
    await act(async () => {
      popover.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    expect(document.activeElement).not.toBe(editor)
    expect(document.activeElement).toBe(popover.querySelector('input'))
    expect(document.body.querySelector('.model-picker-popover')).not.toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('native attachment selection blocks submit until completion and keeps late files with the same draft', async () => {
  const first = Promise.withResolvers<ChatAttachment[]>()
  const second = Promise.withResolvers<ChatAttachment[]>()
  let calls = 0
  const sent: TaskCommand['action'][] = []
  const fixture = mountConversation(conversationDocument('已有草稿', 0), {
    chooseChatFiles: () => (++calls === 1 ? first.promise : second.promise),
  })
  try {
    await page.viewport(1024, 900)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: localSnapshot(conversationScope) })
      resetSpeech()
      fixture.root.render(
        <ConversationLayout
          width={480}
          send={async (action): Promise<boolean> => {
            sent.push(action)
            return true
          }}
        />,
      )
    })
    await expect.element(page.getByRole('textbox', { name: '后续要求', exact: true })).toBeVisible()
    const attachmentButton = page.getByRole('button', { name: '添加附件', exact: true })
    const submit = page.getByRole('button', { name: '发送后续要求', exact: true })
    const editor = page.getByRole('textbox', { name: '后续要求', exact: true }).element()
    await expect.element(submit).toBeEnabled()
    await act(async () => {
      await attachmentButton.click()
    })
    await expect.element(submit).toBeDisabled()
    expect(fixture.container.querySelector('.chat-attachment')).toBeNull()
    expect(fixture.container.textContent).not.toContain('准备中')
    await act(async () => {
      editor.focus()
      await userEvent.keyboard('{Enter}')
    })
    await settleBrowserTest()
    expect(sent).toHaveLength(0)
    expect(editor.textContent).toContain('已有草稿')
    await act(async () => {
      first.resolve([])
    })
    await expect.element(submit).toBeEnabled()
    await act(async () => {
      await attachmentButton.click()
    })
    await expect.element(submit).toBeDisabled()
    await act(async () => {
      second.resolve([attachment(0)])
    })
    await expect.element(submit).toBeEnabled()
    expect(fixture.container.querySelector('.chat-attachment')?.textContent).toContain('attachment-0-')
    expect(editor.textContent).toContain('已有草稿')
    await act(async () => {
      await submit.click()
    })
    await settleBrowserTest()
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ kind: 'submit_turn', text: '已有草稿' })
  } finally {
    first.resolve([])
    second.resolve([])
    await fixture.dispose()
  }
})

test('native selection discards late results after draft replacement or clearing and prepareSubmission rejects pending work', async () => {
  const first = Promise.withResolvers<ChatAttachment[]>()
  const second = Promise.withResolvers<ChatAttachment[]>()
  let calls = 0
  const sent: TaskCommand['action'][] = []
  const fixture = mountConversation(conversationDocument('已有草稿', 0), {
    chooseChatFiles: () => (++calls === 1 ? first.promise : second.promise),
  })
  try {
    await page.viewport(1024, 900)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: localSnapshot(conversationScope) })
      resetSpeech()
      fixture.root.render(
        <ConversationLayout
          width={480}
          send={async (action): Promise<boolean> => {
            sent.push(action)
            return true
          }}
        />,
      )
    })
    await expect.element(page.getByRole('textbox', { name: '后续要求', exact: true })).toBeVisible()
    const attachmentButton = page.getByRole('button', { name: '添加附件', exact: true })
    const submit = page.getByRole('button', { name: '发送后续要求', exact: true })
    await act(async () => {
      await attachmentButton.click()
    })
    await expect.element(submit).toBeDisabled()

    const messages: string[] = []
    let submitted = 0
    const runtime: TaskSubmissionRuntime = {
      scope: conversationScope,
      task: conversationRow().task,
      chatScope: conversationScope,
      draftReady: true,
      pending: [],
      sendLock: { current: false },
      submit: async () => {
        submitted++
        throw new Error('pending native selection must block submit')
      },
      acknowledged: { current: new Set() },
      setPanel: (update): void => {
        const next = typeof update === 'function' ? update({ busy: false, message: '', error: false, commandId: null, acknowledgeInput: true }) : update
        if (next.message) messages.push(next.message)
      },
    }
    const blocked = await sendTaskAction(runtime, { kind: 'submit_turn', text: '已有草稿', mode: 'queue', project_version: 1, confirm: 'inherit_authority' })
    expect(blocked).toBe(false)
    expect(submitted).toBe(0)
    expect(messages.some((message) => message.includes('附件尚未准备完成'))).toBe(true)

    await act(async () => {
      await restoreStructuredDraft(conversationScope, '替换后的草稿')
    })
    await settleBrowserTest()
    const editor = page.getByRole('textbox', { name: '后续要求', exact: true }).element()
    expect(editor.textContent).toContain('替换后的草稿')
    expect(hasPendingNativeSelection(conversationScope)).toBe(false)
    await expect.element(submit).toBeEnabled()
    await act(async () => {
      first.resolve([attachment(0)])
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('.chat-attachment')).toBeNull()
    await expect.element(submit).toBeEnabled()

    await act(async () => {
      await attachmentButton.click()
    })
    await expect.element(submit).toBeDisabled()
    const pendingDocument = currentStructuredDraft(conversationScope)!
    await act(async () => {
      await acknowledgeStructuredDraft(conversationScope, pendingDocument)
    })
    await settleBrowserTest()
    expect(editor.textContent?.trim() ?? '').toBe('')
    expect(hasPendingNativeSelection(conversationScope)).toBe(false)
    await act(async () => {
      second.resolve([attachment(1)])
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('.chat-attachment')).toBeNull()
    expect(currentStructuredDraft(conversationScope)?.attachments).toEqual([])
    expect(sent).toHaveLength(0)
  } finally {
    first.resolve([])
    second.resolve([])
    await fixture.dispose()
  }
})

test('draft replacement releases pending native selection immediately and ignores its late result without affecting a newer selection', async () => {
  const first = Promise.withResolvers<ChatAttachment[]>()
  const second = Promise.withResolvers<ChatAttachment[]>()
  let calls = 0
  const fixture = mountConversation(conversationDocument('已有草稿', 0), {
    chooseChatFiles: () => (++calls === 1 ? first.promise : second.promise),
  })
  try {
    await page.viewport(1024, 900)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: localSnapshot(conversationScope) })
      resetSpeech()
      fixture.root.render(<ConversationLayout width={480} />)
    })
    await expect.element(page.getByRole('textbox', { name: '后续要求', exact: true })).toBeVisible()
    const attachmentButton = page.getByRole('button', { name: '添加附件', exact: true })
    const submit = page.getByRole('button', { name: '发送后续要求', exact: true })
    await act(async () => {
      await attachmentButton.click()
    })
    await expect.element(submit).toBeDisabled()
    expect(hasPendingNativeSelection(conversationScope)).toBe(true)
    await act(async () => {
      await restoreStructuredDraft(conversationScope, '替换后的草稿')
    })
    expect(hasPendingNativeSelection(conversationScope)).toBe(false)
    await expect.element(submit).toBeEnabled()
    await act(async () => {
      await attachmentButton.click()
    })
    expect(calls).toBe(2)
    await expect.element(submit).toBeDisabled()
    await act(async () => {
      first.resolve([attachment(0)])
    })
    await settleBrowserTest()
    expect(hasPendingNativeSelection(conversationScope)).toBe(true)
    expect(fixture.container.querySelector('.chat-attachment')).toBeNull()
    await expect.element(submit).toBeDisabled()
    await act(async () => {
      second.resolve([attachment(1)])
    })
    await settleBrowserTest()
    expect(hasPendingNativeSelection(conversationScope)).toBe(false)
    expect(fixture.container.querySelector('.chat-attachment')?.textContent).toContain('attachment-1-')
    expect(fixture.container.querySelector('.chat-attachment')?.textContent).not.toContain('attachment-0-')
    await expect.element(submit).toBeEnabled()
  } finally {
    first.resolve([])
    second.resolve([])
    await fixture.dispose()
  }
})

test('retryable failed attachment retries successfully and keeps the failure when retry is cancelled', async () => {
  const retried = Promise.withResolvers<ChatAttachment[]>()
  const cancelled = Promise.withResolvers<ChatAttachment[]>()
  let calls = 0
  const fixture = mountConversation(conversationDocument('已有草稿', 0), {
    chooseChatFiles: () => {
      calls++
      if (calls === 1 || calls === 3) throw new Error('原生选择不可用')
      return calls === 2 ? retried.promise : cancelled.promise
    },
  })
  try {
    await page.viewport(1024, 900)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: localSnapshot(conversationScope) })
      resetSpeech()
      fixture.root.render(<ConversationLayout width={480} />)
    })
    await expect.element(page.getByRole('textbox', { name: '后续要求', exact: true })).toBeVisible()
    const attachmentButton = page.getByRole('button', { name: '添加附件', exact: true })
    const submit = page.getByRole('button', { name: '发送后续要求', exact: true })
    await act(async () => {
      await attachmentButton.click()
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('.chat-attachment[data-state="failed"]')?.textContent).toContain('原生选择不可用')
    await expect.element(submit).toBeDisabled()
    await act(async () => {
      await page.getByRole('button', { name: '重试附件 选择附件', exact: true }).click()
    })
    expect(calls).toBe(2)
    await expect.element(submit).toBeDisabled()
    await act(async () => {
      retried.resolve([attachment(0)])
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('.chat-attachment[data-state="failed"]')).toBeNull()
    expect(fixture.container.querySelector('.chat-attachment')?.textContent).toContain('attachment-0-')
    await expect.element(submit).toBeEnabled()

    await act(async () => {
      await attachmentButton.click()
    })
    await settleBrowserTest()
    expect(calls).toBe(3)
    expect(fixture.container.querySelector('.chat-attachment[data-state="failed"]')?.textContent).toContain('原生选择不可用')
    await act(async () => {
      await page.getByRole('button', { name: '重试附件 选择附件', exact: true }).click()
    })
    expect(calls).toBe(4)
    await act(async () => {
      cancelled.resolve([])
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('.chat-attachment[data-state="failed"]')?.textContent).toContain('原生选择不可用')
    expect(fixture.container.querySelectorAll('.chat-attachment')).toHaveLength(2)
    await expect.element(submit).toBeDisabled()
    await act(async () => {
      await page.getByRole('button', { name: '移除附件 选择附件', exact: true }).click()
    })
    await expect.element(submit).toBeEnabled()
    expect(fixture.container.querySelectorAll('.chat-attachment')).toHaveLength(1)
  } finally {
    retried.resolve([])
    cancelled.resolve([])
    await fixture.dispose()
  }
})

test('synchronous native picker failure clears pending and exposes a retryable failed attachment', async () => {
  let calls = 0
  const fixture = mountConversation(conversationDocument('已有草稿', 0), {
    chooseChatFiles: () => {
      calls++
      if (calls === 1) throw new Error('原生选择不可用')
      return Promise.resolve([])
    },
  })
  try {
    await page.viewport(1024, 900)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: localSnapshot(conversationScope) })
      resetSpeech()
      fixture.root.render(<ConversationLayout width={480} />)
    })
    await expect.element(page.getByRole('textbox', { name: '后续要求', exact: true })).toBeVisible()
    const attachmentButton = page.getByRole('button', { name: '添加附件', exact: true })
    const submit = page.getByRole('button', { name: '发送后续要求', exact: true })
    await act(async () => {
      await attachmentButton.click()
    })
    await settleBrowserTest()
    const failed = fixture.container.querySelector<HTMLElement>('.chat-attachment[data-state="failed"]')
    expect(failed?.textContent).toContain('原生选择不可用')
    await expect.element(submit).toBeDisabled()
    await act(async () => {
      await page.getByRole('button', { name: /^移除附件 /u }).click()
    })
    await expect.element(submit).toBeEnabled()
    await act(async () => {
      await attachmentButton.click()
    })
    await settleBrowserTest()
    expect(calls).toBe(2)
    expect(fixture.container.querySelector('.chat-attachment')).toBeNull()
    await expect.element(submit).toBeEnabled()
  } finally {
    await fixture.dispose()
  }
})

test('320px and narrower containers keep model, reasoning, running and speech actions contained without overlap', async () => {
  const fixture = mountConversation(conversationDocument('已有草稿', 1), {
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
  })
  try {
    await page.viewport(1024, 900)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: readyLocal(conversationScope) })
      resetSpeech()
      useSpeechView.setState({ phase: 'requesting', message: '等待麦克风许可…', error: '', pending: [] })
      fixture.root.render(<ConversationLayout width={320} />)
    })
    await expect.element(page.getByRole('textbox', { name: '后续要求', exact: true })).toBeVisible()
    for (const width of [320, 300, 280]) {
      await settleBrowserTest(() => {
        fixture.root.render(<ConversationLayout width={width} />)
      })
      const card = fixture.container.querySelector<HTMLElement>('form.composer-card')!
      expect(rectOf(card).width).toBeCloseTo(width, 0)
      const toolbar = card.querySelector<HTMLElement>('.composer-toolbar')!
      expectReadableModelControls(card)
      expect([...toolbar.querySelectorAll('button')].some((button) => button.textContent?.trim() === '引导')).toBe(true)
      expect(page.getByRole('button', { name: '停止当前执行', exact: true }).element().getBoundingClientRect().width).toBeGreaterThan(0)
      expect(page.getByRole('button', { name: '取消语音', exact: true }).element().getBoundingClientRect().width).toBeGreaterThan(0)
      if (width <= 314) expectWrappedToolbar(toolbar, card)
      else expectSingleLineToolbar(toolbar, card)
    }
    await act(async () => {
      useSpeechView.setState({ phase: 'idle', message: '', error: '' })
    })
    await settleBrowserTest(() => {
      fixture.root.render(<ConversationLayout width={320} />)
    })
    const card = fixture.container.querySelector<HTMLElement>('form.composer-card')!
    const toolbar = card.querySelector<HTMLElement>('.composer-toolbar')!
    expect(page.getByRole('button', { name: '语音设置', exact: true }).element().getBoundingClientRect().width).toBeGreaterThan(0)
    expect(page.getByRole('button', { name: '语音输入', exact: true }).element().getBoundingClientRect().width).toBeGreaterThan(0)
    expectReadableModelControls(card)
    expectSingleLineToolbar(toolbar, card)
  } finally {
    await fixture.dispose()
  }
})

test('unknown task execution mode hides real-model picker and catalog controls', async () => {
  const base = readyLocal(conversationScope)
  const alertLocal: LocalSnapshot = {
    ...base,
    models: {
      ...base.models!,
      providers: base.models!.providers.map((provider) => ({ ...provider, catalog: { ...provider.catalog, status: 'error' as const, error: '目录刷新失败' } })),
    },
  }
  const fixture = mountConversation(conversationDocument('已有草稿', 0))
  try {
    await page.viewport(1024, 900)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: alertLocal })
      resetSpeech()
      fixture.root.render(<ConversationLayout width={480} modelMode="unknown" />)
    })
    await expect.element(page.getByRole('textbox', { name: '后续要求', exact: true })).toBeVisible()
    const card = fixture.container.querySelector<HTMLElement>('form.composer-card')!
    expect(card.querySelector('.model-picker')).toBeNull()
    expect(card.querySelector('.model-picker-chip')).toBeNull()
    expect(card.querySelector('.model-catalog-alerts')).toBeNull()
    expect(card.textContent).not.toContain('目录刷新失败')
  } finally {
    await fixture.dispose()
  }
})

test('real 320px viewport card wraps the conversation toolbar and keeps model and reasoning labels readable', async () => {
  const fixture = mountConversation(conversationDocument('已有草稿', 1), {
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
  })
  try {
    await page.viewport(320, 900)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: readyLocal(conversationScope) })
      resetSpeech()
      useSpeechView.setState({ phase: 'requesting', message: '等待麦克风许可…', error: '', pending: [] })
      fixture.root.render(
        <div data-layout-frame="true" style={{ width: '100%', padding: '0 16px', boxSizing: 'border-box' }}>
          <ConversationLayout width={320} />
        </div>,
      )
    })
    await expect.element(page.getByRole('textbox', { name: '后续要求', exact: true })).toBeVisible()
    const card = expectCardStructure(fixture.container, '后续要求', { singleLine: false })
    expect(rectOf(card).width).toBeCloseTo(288, 0)
    expectReadableModelControls(card)
    expectSubmitGeometry(fixture.container, '发送后续要求')
    const reasoning = page.getByRole('combobox', { name: '推理强度', exact: true }).element()
    expect(reasoning).toBe(card.querySelector('.model-picker-reasoning-chip'))
    expect(page.getByRole('button', { name: /^模型：Local /u }).element()).toBe(card.querySelector('.model-picker-chip'))
  } finally {
    await page.viewport(1024, 900)
    await fixture.dispose()
  }
})

test('idle speech settings entry opens an accessible dialog and portal clicks do not focus the editor', async () => {
  const fixture = mountConversation(conversationDocument('已有草稿', 0))
  try {
    await page.viewport(1024, 900)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: localSnapshot(conversationScope) })
      resetSpeech()
      fixture.root.render(<ConversationLayout width={480} />)
    })
    await expect.element(page.getByRole('textbox', { name: '后续要求', exact: true })).toBeVisible()
    const editor = page.getByRole('textbox', { name: '后续要求', exact: true }).element()
    const settings = page.getByRole('button', { name: '语音设置', exact: true })
    await expect.element(settings).toBeVisible()
    await act(async () => {
      settings.element().focus()
      await userEvent.keyboard('{Enter}')
    })
    const dialog = page.getByRole('dialog', { name: '本地语音输入', exact: true })
    await expect.element(dialog).toBeVisible()
    await act(async () => {
      dialog.element().dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    expect(document.activeElement).not.toBe(editor)
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull()
    await act(async () => {
      await userEvent.keyboard('{Escape}')
    })
    await expect.poll(() => document.body.querySelector('[role="dialog"]')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('auto-opened speech settings dialog restores focus to the microphone after closing', async () => {
  const fixture = mountConversation(conversationDocument('已有草稿', 0), { inspectSpeech: speechStatus })
  try {
    await page.viewport(1024, 900)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: localSnapshot(conversationScope) })
      resetSpeech()
      fixture.root.render(<ConversationLayout width={480} />)
    })
    await expect.element(page.getByRole('textbox', { name: '后续要求', exact: true })).toBeVisible()
    const mic = page.getByRole('button', { name: '语音输入', exact: true })
    await act(async () => {
      mic.element().focus()
      await mic.click()
    })
    const dialog = page.getByRole('dialog', { name: '本地语音输入', exact: true })
    await expect.element(dialog).toBeVisible()
    expect(document.activeElement?.closest('[role="dialog"]')).not.toBeNull()
    await act(async () => {
      await userEvent.keyboard('{Escape}')
    })
    await expect.poll(() => document.body.querySelector('[role="dialog"]')).toBeNull()
    await expect.poll(() => document.activeElement?.getAttribute('aria-label')).toBe('语音输入')
    expect(document.activeElement).toBe(fixture.container.querySelector('.speech-control button[aria-label="语音输入"]'))
    expect(document.activeElement).not.toBe(document.body)
  } finally {
    await fixture.dispose()
  }
})

test('disabled TaskComposer disables speech capture and transcript insertion', async () => {
  const changes: ChatDocument[] = []
  let inspectCalls = 0
  const fixture = mountBrowserTest({
    getSpeechStatus: speechStatus,
    inspectSpeech: async () => {
      inspectCalls++
      return speechStatus()
    },
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: localSnapshot(conversationScope) })
      resetSpeech()
      useSpeechView.setState({ pending: [{ id: 'pending-disabled', scope: conversationScope, text: '不能插入' }] })
      fixture.root.render(
        <div style={{ width: '480px' }}>
          <TaskComposer
            scope={conversationScope}
            document={chatDocument('草稿')}
            onDocumentChange={(document): void => {
              changes.push(document)
            }}
            onSubmit={() => {}}
            disabled
          />
        </div>,
      )
    })
    const editor = page.getByRole('textbox', { name: '任务要求', exact: true })
    await expect.element(editor).toBeVisible()
    expect(editor.element().getAttribute('aria-disabled')).toBe('true')
    const mic = page.getByRole('button', { name: '语音输入', exact: true }).element() as HTMLButtonElement
    const insert = page.getByRole('button', { name: '插入当前草稿', exact: true }).element() as HTMLButtonElement
    const settings = page.getByRole('button', { name: '语音设置', exact: true }).element() as HTMLButtonElement
    expect(mic.disabled).toBe(true)
    expect(insert.disabled).toBe(true)
    expect(settings.disabled).toBe(false)
    await act(async () => {
      await userEvent.click(settings)
    })
    await expect.element(page.getByRole('dialog', { name: '本地语音输入', exact: true })).toBeVisible()
    expect(changes).toHaveLength(0)
    expect(inspectCalls).toBe(0)
    expect(useSpeechView.getState().pending).toHaveLength(1)
  } finally {
    await fixture.dispose()
  }
})

test('wake and transcription failures invalidate cached standby so the next start re-inspects', async () => {
  const standby: SpeechStatus = { ...(await speechStatus()), phase: 'standby' }
  let inspectCalls = 0
  let wakeCalls = 0
  const fixture = mountConversation(conversationDocument(), {
    getSpeechStatus: async () => standby,
    inspectSpeech: async () => {
      inspectCalls++
      return standby
    },
    wakeSpeech: async () => {
      wakeCalls++
      if (wakeCalls === 1) throw new Error('模型加载失败')
    },
    transcribeSpeech: async () => {
      throw new Error('本地模型转写失败')
    },
    cancelSpeech: async () => {},
  })
  try {
    await page.viewport(1024, 900)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: localSnapshot(conversationScope) })
      resetSpeech()
      useSpeechView.setState({ status: standby })
      fixture.root.render(<ConversationLayout width={480} />)
    })
    await expect.element(page.getByRole('textbox', { name: '后续要求', exact: true })).toBeVisible()
    await act(async () => {
      await page.getByRole('button', { name: '语音输入', exact: true }).click()
    })
    await expect.poll(() => useSpeechView.getState().message).toContain('模型加载失败')
    expect(useSpeechView.getState().status).toBeNull()
    expect(inspectCalls).toBe(0)
    await act(async () => {
      await page.getByRole('button', { name: '取消语音', exact: true }).click()
    })
    await expect.poll(() => useSpeechView.getState().phase).toBe('idle')
    await act(async () => {
      await page.getByRole('button', { name: '语音输入', exact: true }).click()
    })
    await expect.poll(() => inspectCalls).toBe(1)
    await expect.poll(() => useSpeechView.getState().phase).toBe('recording')
    await act(async () => {
      await page.getByRole('button', { name: '停止录音', exact: true }).click()
    })
    await expect.poll(() => useSpeechView.getState().phase).toBe('idle')
    expect(useSpeechView.getState().status).toBeNull()
    expect(useSpeechView.getState().message).toContain('本地模型转写失败')
    await act(async () => {
      await page.getByRole('button', { name: '语音输入', exact: true }).click()
    })
    await expect.poll(() => inspectCalls).toBe(2)
    await expect.poll(() => useSpeechView.getState().phase).toBe('recording')
    await act(async () => {
      await page.getByRole('button', { name: '取消语音', exact: true }).click()
    })
    await expect.poll(() => useSpeechView.getState().phase).toBe('idle')
  } finally {
    await fixture.dispose()
  }
})

test('speech transcription auto-inserts into the same draft after edits during transcription', async () => {
  const standby: SpeechStatus = { ...(await speechStatus()), phase: 'standby' }
  const transcript = Promise.withResolvers<SpeechTranscript>()
  const fixture = mountConversation(conversationDocument('已有草稿', 0), {
    getSpeechStatus: async () => standby,
    wakeSpeech: async () => {},
    transcribeSpeech: () => transcript.promise,
    cancelSpeech: async () => {},
  })
  try {
    await page.viewport(1024, 900)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: localSnapshot(conversationScope) })
      resetSpeech()
      useSpeechView.setState({ status: standby })
      fixture.root.render(<ConversationLayout width={480} />)
    })
    const editor = page.getByRole('textbox', { name: '后续要求', exact: true })
    await expect.element(editor).toBeVisible()
    await act(async () => {
      await page.getByRole('button', { name: '语音输入', exact: true }).click()
    })
    await expect.poll(() => useSpeechView.getState().phase).toBe('recording')
    await act(async () => {
      await page.getByRole('button', { name: '停止录音', exact: true }).click()
    })
    await expect.poll(() => useSpeechView.getState().phase).toBe('transcribing')
    await act(async () => {
      await editor.fill('已有草稿与手动编辑')
    })
    await settleBrowserTest()
    await act(async () => {
      transcript.resolve({ text: '语音结果', audioSeconds: 2 })
    })
    await expect.poll(() => editor.element().textContent).toContain('语音结果')
    expect(editor.element().textContent).toContain('已有草稿与手动编辑')
    expect(useSpeechView.getState().message).toBe('已插入草稿，点击发送后才会提交。')
    expect(useSpeechView.getState().pending).toHaveLength(0)
    await expect.poll(() => useSpeechView.getState().phase).toBe('idle')
    expect(document.activeElement).toBe(editor.element())
  } finally {
    transcript.resolve({ text: '', audioSeconds: 0 })
    await fixture.dispose()
  }
})

test('speech transcription is retained after draft replacement and inserts only when explicitly requested', async () => {
  const standby: SpeechStatus = { ...(await speechStatus()), phase: 'standby' }
  const transcript = Promise.withResolvers<SpeechTranscript>()
  const fixture = mountConversation(conversationDocument('已有草稿', 0), {
    getSpeechStatus: async () => standby,
    wakeSpeech: async () => {},
    transcribeSpeech: () => transcript.promise,
    cancelSpeech: async () => {},
  })
  try {
    await page.viewport(1024, 900)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: localSnapshot(conversationScope) })
      resetSpeech()
      useSpeechView.setState({ status: standby })
      fixture.root.render(<ConversationLayout width={480} />)
    })
    const editor = page.getByRole('textbox', { name: '后续要求', exact: true })
    await expect.element(editor).toBeVisible()
    await act(async () => {
      await page.getByRole('button', { name: '语音输入', exact: true }).click()
    })
    await expect.poll(() => useSpeechView.getState().phase).toBe('recording')
    await act(async () => {
      await page.getByRole('button', { name: '停止录音', exact: true }).click()
    })
    await expect.poll(() => useSpeechView.getState().phase).toBe('transcribing')
    await act(async () => {
      await restoreStructuredDraft(conversationScope, '替换后的草稿')
    })
    await settleBrowserTest()
    await act(async () => {
      transcript.resolve({ text: '保留的语音结果', audioSeconds: 2 })
    })
    await expect.poll(() => useSpeechView.getState().message).toContain('草稿或会话已变化')
    expect(editor.element().textContent).toBe('替换后的草稿')
    expect(editor.element().textContent).not.toContain('保留的语音结果')
    expect(useSpeechView.getState().pending).toHaveLength(1)
    expect(useSpeechView.getState().pending[0]?.text).toBe('保留的语音结果')
    await act(async () => {
      await page.getByRole('button', { name: '插入当前草稿', exact: true }).click()
    })
    await settleBrowserTest()
    expect(editor.element().textContent).toContain('替换后的草稿')
    expect(editor.element().textContent).toContain('保留的语音结果')
    expect(useSpeechView.getState().pending).toHaveLength(0)
  } finally {
    transcript.resolve({ text: '', audioSeconds: 0 })
    await fixture.dispose()
  }
})

test('speech transcription is retained when the session scope changes during transcription', async () => {
  const standby: SpeechStatus = { ...(await speechStatus()), phase: 'standby' }
  const transcript = Promise.withResolvers<SpeechTranscript>()
  const otherScope = { ...conversationScope, conversationId: 'other-session' }
  const fixture = mountConversation(conversationDocument('已有草稿', 0), {
    loadChatDraft: async (input) => ({
      revision: 1,
      document: conversationDocument(input.conversationId === otherScope.conversationId ? '另一会话草稿' : '已有草稿'),
      issues: [],
    }),
    getSpeechStatus: async () => standby,
    wakeSpeech: async () => {},
    transcribeSpeech: () => transcript.promise,
    cancelSpeech: async () => {},
  })
  try {
    await page.viewport(1024, 900)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: localSnapshot(conversationScope) })
      resetSpeech()
      useSpeechView.setState({ status: standby })
      fixture.root.render(<ConversationLayout width={480} />)
    })
    const editor = page.getByRole('textbox', { name: '后续要求', exact: true })
    await expect.element(editor).toBeVisible()
    await act(async () => {
      await page.getByRole('button', { name: '语音输入', exact: true }).click()
    })
    await expect.poll(() => useSpeechView.getState().phase).toBe('recording')
    await act(async () => {
      await page.getByRole('button', { name: '停止录音', exact: true }).click()
    })
    await expect.poll(() => useSpeechView.getState().phase).toBe('transcribing')
    await settleBrowserTest(() => {
      fixture.root.render(<ConversationLayout width={480} chatScope={otherScope} />)
    })
    await expect.poll(() => editor.element().textContent).toBe('另一会话草稿')
    await act(async () => {
      transcript.resolve({ text: '不应自动插入', audioSeconds: 2 })
    })
    await expect.poll(() => useSpeechView.getState().phase).toBe('idle')
    expect(editor.element().textContent).toBe('另一会话草稿')
    expect(editor.element().textContent).not.toContain('不应自动插入')
    expect(useSpeechView.getState().pending).toHaveLength(1)
    expect(useSpeechView.getState().pending[0]?.text).toBe('不应自动插入')
    expect(useSpeechView.getState().message).toContain('草稿或会话已变化')
  } finally {
    transcript.resolve({ text: '', audioSeconds: 0 })
    await fixture.dispose()
  }
})

test('home composer skeleton matches the real input card footprint without caption rows', async () => {
  const fixture = mountBrowserTest()
  try {
    await page.viewport(1024, 900)
    await settleBrowserTest(() => {
      fixture.root.render(
        <div style={{ width: '480px' }}>
          <TaskComposer document={chatDocument()} onDocumentChange={() => {}} onSubmit={() => {}} />
        </div>,
      )
    })
    const realCard = fixture.container.querySelector<HTMLElement>('form.composer-card')!
    const realHeight = rectOf(realCard).height
    await settleBrowserTest(() => {
      fixture.root.render(
        <div style={{ width: '480px' }}>
          <HomeComposerSkeleton />
        </div>,
      )
    })
    const stack = fixture.container.querySelector<HTMLElement>('.composer-stack')!
    expect(stack.children).toHaveLength(1)
    expect(stack.textContent).toBe('')
    const skeletonCard = stack.querySelector<HTMLElement>('.composer-card')!
    expect(Math.abs(rectOf(skeletonCard).height - realHeight)).toBeLessThanOrEqual(1)
    const skeletonEditor = skeletonCard.querySelector<HTMLElement>('.composer-editor')!
    const style = getComputedStyle(skeletonEditor)
    expect(style.paddingTop).toBe('16px')
    expect(style.paddingRight).toBe('12px')
    expect(style.paddingBottom).toBe('8px')
    expect(style.paddingLeft).toBe('16px')
    expect(Math.round(rectOf(skeletonCard.querySelector<HTMLElement>('.composer-toolbar')!).height)).toBe(44)
  } finally {
    await fixture.dispose()
  }
})

test('canceling speech capture reports IPC failures via toast without inline error state', async () => {
  const standby: SpeechStatus = { ...(await speechStatus()), phase: 'standby' }
  const fixture = mountConversation(conversationDocument(), {
    getSpeechStatus: async () => standby,
    wakeSpeech: async () => {},
    cancelSpeech: async () => {
      throw new Error("Error invoking remote method 'speech:cancel': Error: 取消确认失败。")
    },
  })
  try {
    await page.viewport(1024, 900)
    await settleBrowserTest(() => {
      toast.dismiss()
      useLocalView.setState({ snapshot: localSnapshot(conversationScope) })
      resetSpeech()
      useSpeechView.setState({ status: standby })
      fixture.root.render(
        <>
          <ConversationLayout width={480} />
          <AppToaster />
        </>,
      )
    })
    await act(async () => {
      await page.getByRole('button', { name: '语音输入', exact: true }).click()
    })
    await expect.poll(() => useSpeechView.getState().phase).toBe('recording')
    await act(async () => {
      await page.getByRole('button', { name: '取消语音', exact: true }).click()
    })
    await expect.poll(() => useSpeechView.getState().phase).toBe('idle')
    await expect.poll(() => fixture.container.querySelector('[data-sonner-toast][data-type="error"]')?.textContent ?? '').toContain('取消确认失败。')
    const toastText = fixture.container.querySelector('[data-sonner-toast][data-type="error"]')?.textContent ?? ''
    expect(toastText).not.toContain('Error invoking remote method')
    expect(useSpeechView.getState().error).toBe('')
    expect(fixture.container.querySelector('.speech-preview')?.textContent ?? '').not.toContain('取消确认失败')
  } finally {
    toast.dismiss()
    await fixture.dispose()
  }
})
