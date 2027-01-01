import { act } from 'react'
import { MemoryRouter } from 'react-router'
import { expect, test } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import type { SpeechStatus } from '@workspace/shared/capabilities'
import type { ConversationTurnDisplay, SubagentDirectory, TaskConversationView, TaskTools } from '@workspace/shared/resources'
import type { DesktopBridge } from '@workspace/shared/shell'
import type { TaskViewRow } from '@workspace/shared/tasks'
import { TaskConversation } from '../../src/workbench/conversation/task-conversation.tsx'
import { useWorkbench } from '../../src/workbench/workbench-state.ts'
import { useLocalView } from '../../src/app/local-state.ts'
import { clickButton, localSnapshot, mountBrowserTest, settleBrowserTest, workbenchSnapshot } from './fixture.tsx'
import '../../src/styles/globals.css'

const scope = { scopeId: 'timeline-test', generation: 'one', projectId: 'project', conversationId: 'session', taskId: 'task-b' }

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

const turn = (id: string, taskId: string, order: number, preview: string): ConversationTurnDisplay => ({
  id,
  taskId,
  taskVersion: 1,
  attempt: 0,
  revision: 1,
  order,
  phase: 'completed',
  elapsedMs: 1200,
  toolCount: 1,
  completedTools: 1,
  preview,
})

const conversationView: TaskConversationView = {
  messages: [
    { id: 'm1', role: 'user', text: '第一轮输入', at: 1, turnId: 'turn-a', taskId: 'task-a', order: 1 },
    { id: 'm2', role: 'assistant', text: '第一轮回复', at: 2, turnId: 'turn-a', taskId: 'task-a', order: 2 },
    { id: 'm3', role: 'user', text: '第二轮输入', at: 3, turnId: 'turn-b', taskId: 'task-b', order: 3 },
    { id: 'm4', role: 'assistant', text: '第二轮回复', at: 4, turnId: 'turn-b', taskId: 'task-b', order: 4 },
  ],
  truncated: false,
  unavailable: false,
  turns: [turn('turn-a', 'task-a', 0, '第一轮输入'), turn('turn-b', 'task-b', 1, '第二轮输入')],
}

const row: TaskViewRow = {
  task: {
    task_id: scope.taskId,
    project_id: scope.projectId,
    task_version: 1,
    revision: 1,
    attempt: 1,
    phase: 'completed',
    owner_device_id: 'owner',
    question_id: null,
    project_version: 1,
  },
  current_project_version: 1,
}

const toolFor = (taskId: string, output: string): TaskTools[number] => ({
  id: `tool-${taskId}`,
  actorId: 'actor',
  runId: 'run',
  name: 'read_text',
  status: 'completed',
  parameters: '{"path":"notes.txt"}',
  elapsedMs: 120,
  result: output,
})

const subagentFor = (taskId: string): SubagentDirectory => [
  {
    id: `child-${taskId}`,
    attempt: 1,
    role: 'agent',
    title: `子代理 ${taskId}`,
    phase: 'running',
    dependencies: [],
    required: true,
    attempts: [1],
    elapsedMs: 1000,
    usage: null,
    usageKind: 'fake-placeholder',
    capability: { history: false, continuable: true, reason: '', parentAttempt: 1, revision: 1 },
  },
]

const mountTimeline = (
  options: {
    tools?: boolean
    subagents?: boolean
    readTools?: (input: Parameters<DesktopBridge['getTaskTools']>[0]) => Promise<TaskTools>
  } = {},
): {
  fixture: ReturnType<typeof mountBrowserTest>
  toolReads: Parameters<DesktopBridge['getTaskTools']>[0][]
  historyReads: Parameters<DesktopBridge['getConversationHistory']>[0][]
  subagentReads: Parameters<DesktopBridge['getSubagents']>[0][]
} => {
  const toolReads: Parameters<DesktopBridge['getTaskTools']>[0][] = []
  const historyReads: Parameters<DesktopBridge['getConversationHistory']>[0][] = []
  const subagentReads: Parameters<DesktopBridge['getSubagents']>[0][] = []
  const bridge: Partial<DesktopBridge> = {
    getReadingAnchor: async () => null,
    saveReadingAnchor: async () => {},
    getConversationHistory: async (input) => {
      historyReads.push(input)
      return conversationView
    },
    getSubagents: async (input) => {
      subagentReads.push(input)
      return options.subagents ? subagentFor(input.taskId) : []
    },
    getActivitySummary: async () => ({ jobs: { count: 0, active: 0 }, workflows: { count: 0, active: 0 } }),
    getTaskStream: async () => null,
    onTaskStream: () => () => {},
    listPresentedTurns: async () => [],
    loadChatDraft: async () => ({ revision: 1, document: { version: 1, parts: [], attachments: [] }, issues: [] }),
    saveChatDraft: async ({ expectedRevision, document }) => ({ revision: expectedRevision + 1, document, issues: [] }),
    getSpeechStatus: speechStatus,
    ...(options.tools || options.readTools
      ? {
          getTaskTools: async (input) => {
            toolReads.push(input)
            return options.readTools ? options.readTools(input) : [toolFor(input.taskId, input.taskId === 'task-a' ? 'history output' : 'active output')]
          },
        }
      : {}),
  }
  return { fixture: mountBrowserTest(bridge), toolReads, historyReads, subagentReads }
}

const renderTimeline = async (fixture: ReturnType<typeof mountBrowserTest>): Promise<void> => {
  await settleBrowserTest(() => {
    useLocalView.setState({ snapshot: localSnapshot(scope) })
    useWorkbench.setState({ snapshot: { ...workbenchSnapshot(scope, 1), control: { tasks: [row], commands: [] } } })
    fixture.root.render(
      <MemoryRouter>
        <div data-layout-frame="true" style={{ width: '100%', maxWidth: '100%' }}>
          <TaskConversation scope={scope} row={row} visible detailsOpen={false} onDetailsOpenChange={() => {}} />
        </div>
      </MemoryRouter>,
    )
  })
}

test('historical turn processes start collapsed and load tool details only when expanded', async () => {
  const { fixture, toolReads } = mountTimeline({ tools: true })
  try {
    await renderTimeline(fixture)
    const historyTrigger = page.getByRole('button', { name: '查看第 1 轮执行过程', exact: true })
    const activeTrigger = page.getByRole('button', { name: '查看执行过程', exact: true })
    await expect.element(historyTrigger).toBeVisible()
    await expect.element(historyTrigger).toHaveAttribute('aria-expanded', 'false')
    await expect.element(activeTrigger).toHaveAttribute('aria-expanded', 'false')
    expect(toolReads).toEqual([])
    expect(fixture.container.querySelectorAll('[data-tool-id]')).toHaveLength(0)
    expect(fixture.container.querySelector('[aria-label="工具调用记录"]')).toBeNull()

    await clickButton('查看第 1 轮执行过程')
    await expect.poll(() => toolReads.length).toBe(1)
    expect(toolReads[0]).toMatchObject({ taskId: 'task-a' })
    await expect.element(page.getByRole('button', { name: /读取文本/u })).toBeVisible()
    expect(fixture.container.querySelectorAll('[data-tool-id="tool-task-a"][data-status="success"]').length).toBe(1)

    await clickButton(/读取文本/u)
    await expect.element(page.getByText('history output', { exact: true })).toBeVisible()
    const toolOutput = fixture.container.querySelector<HTMLElement>('[data-slot="code-block-content"][aria-label="工具输出文本"]')
    expect(toolOutput?.textContent).toBe('history output')
    expect(fixture.container.querySelector('[data-tool-id="tool-task-a"] [data-slot="collapsible-content"] > code')?.textContent).toBe('read_text')
    expect(toolReads).toHaveLength(1)

    await clickButton(/读取文本/u)
    expect(toolReads).toHaveLength(1)
    await clickButton('查看第 1 轮执行过程')
    await clickButton('查看第 1 轮执行过程')
    await expect.poll(() => toolReads.length).toBe(2)
    expect(toolReads[1]).toMatchObject({ taskId: 'task-a' })
  } finally {
    await fixture.dispose()
  }
})

test('collapsed historical turns do not read subagents while the active turn loads and expanded history refreshes on reopen', async () => {
  const { fixture, subagentReads } = mountTimeline({ subagents: true, tools: true })
  try {
    await renderTimeline(fixture)
    await expect.poll(() => subagentReads.some((read) => read.taskId === 'task-b')).toBe(true)
    expect(subagentReads.filter((read) => read.taskId === 'task-a')).toHaveLength(0)
    expect(fixture.container.querySelectorAll('[aria-label="子代理目录"]')).toHaveLength(1)
    expect(fixture.container.textContent).toContain('子代理 task-b')
    expect(fixture.container.textContent).not.toContain('子代理 task-a')

    await clickButton('查看第 1 轮执行过程')
    await expect.poll(() => subagentReads.filter((read) => read.taskId === 'task-a').length).toBeGreaterThan(0)
    const expandedHistoryReads = subagentReads.filter((read) => read.taskId === 'task-a').length
    expect(fixture.container.querySelectorAll('[aria-label="子代理目录"]')).toHaveLength(2)
    expect(fixture.container.textContent).toContain('子代理 task-a')

    await clickButton('查看第 1 轮执行过程')
    expect(fixture.container.querySelectorAll('[aria-label="子代理目录"]')).toHaveLength(1)
    expect(fixture.container.textContent).not.toContain('子代理 task-a')
    expect(subagentReads.filter((read) => read.taskId === 'task-a')).toHaveLength(expandedHistoryReads)

    await clickButton('查看第 1 轮执行过程')
    await expect.poll(() => subagentReads.filter((read) => read.taskId === 'task-a').length).toBeGreaterThan(expandedHistoryReads)
    expect(fixture.container.querySelectorAll('[aria-label="子代理目录"]')).toHaveLength(2)
  } finally {
    await fixture.dispose()
  }
})

test('stale tool detail responses cannot overwrite a newer expanded revision', async () => {
  const pending: Array<{ input: Parameters<DesktopBridge['getTaskTools']>[0]; resolve: (rows: TaskTools) => void }> = []
  const { fixture, toolReads } = mountTimeline({
    readTools: (input) =>
      new Promise<TaskTools>((resolve) => {
        pending.push({ input, resolve })
      }),
  })
  try {
    await renderTimeline(fixture)
    await clickButton('查看执行过程')
    await expect.poll(() => toolReads.length).toBe(1)
    await settleBrowserTest(() => {
      const state = useWorkbench.getState()
      const snapshot = state.snapshot!
      useWorkbench.setState({
        snapshot: {
          ...snapshot,
          revision: 2,
          localTasks: snapshot.localTasks.map((row) => ({ ...row, revision: 2, sequence: 2 })),
        },
      })
    })
    await expect.poll(() => toolReads.length).toBe(2)

    await act(async () => {
      pending[1]!.resolve([toolFor('task-b', 'newer output')])
    })
    await settleBrowserTest()
    await clickButton(/读取文本/u)
    await expect.element(page.getByText('newer output', { exact: true })).toBeVisible()

    await act(async () => {
      pending[0]!.resolve([toolFor('task-b', 'stale output')])
    })
    await settleBrowserTest()
    await expect.element(page.getByText('newer output', { exact: true })).toBeVisible()
    expect(fixture.container.textContent).not.toContain('stale output')
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('turn navigation opens on demand, restores focus on Escape and lands on the chosen turn', async () => {
  const { fixture, historyReads } = mountTimeline()
  try {
    await renderTimeline(fixture)
    expect(fixture.container.textContent).not.toContain('定位轮次')
    const trigger = page.getByRole('button', { name: '轮次导航', exact: true })
    await expect.element(trigger).toBeVisible()

    await act(async () => {
      await trigger.click()
    })
    await expect.element(page.getByRole('navigation', { name: '轮次导航' })).toBeVisible()
    await act(async () => {
      await userEvent.keyboard('{Escape}')
    })
    await expect.poll(() => page.getByRole('navigation', { name: '轮次导航' }).query()).toBeNull()
    await expect.element(trigger).toHaveFocus()

    await act(async () => {
      await trigger.click()
    })
    await expect.element(page.getByRole('combobox', { name: '定位轮次', exact: true })).toBeVisible()
    await act(async () => {
      await page.getByRole('combobox', { name: '定位轮次', exact: true }).click()
    })
    await act(async () => {
      await page.getByRole('option', { name: /第 1 轮/u }).click()
    })
    await settleBrowserTest()
    await expect.poll(() => historyReads.some((input) => input.anchor?.taskId === 'task-a')).toBe(true)
    await expect.poll(() => document.activeElement?.getAttribute('data-message-id')).toBe('m1')
    await expect.poll(() => page.getByRole('navigation', { name: '轮次导航' }).query()).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('conversation header stays inside a 320px column without horizontal overflow', async () => {
  const { fixture } = mountTimeline()
  try {
    await page.viewport(320, 640)
    await renderTimeline(fixture)
    await expect.element(page.getByRole('button', { name: '轮次导航', exact: true })).toBeVisible()
    const header = fixture.container.querySelector<HTMLElement>('.conversation-header')!
    const toolbar = fixture.container.querySelector<HTMLElement>('.conversation-toolbar')!
    expect(header.scrollWidth).toBeLessThanOrEqual(header.clientWidth + 1)
    expect(toolbar.scrollWidth).toBeLessThanOrEqual(toolbar.clientWidth + 1)
    const frame = fixture.container.querySelector<HTMLElement>('[data-layout-frame]')!
    expect(frame.scrollWidth).toBeLessThanOrEqual(frame.clientWidth + 1)
  } finally {
    await fixture.dispose()
  }
})
