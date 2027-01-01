import { act, type ReactElement } from 'react'
import { expect, test } from 'vitest'
import { page } from 'vitest/browser'
import { emptyResourceLayout, resourceKey } from '@workspace/shared/resources'
import type { TaskView } from '@workspace/shared/tasks'
import { ResourceWorkspaces } from '../../src/workbench/resources/resource-workspace.tsx'
import { LoadedResource } from '../../src/workbench/resources/resource-preview-content.tsx'
import { resourceSessionKey, useResourceState } from '../../src/workbench/resources/resource-state.ts'
import { useWorkbench } from '../../src/workbench/workbench-state.ts'
import { clickButton, mountBrowserTest, settleBrowserTest, workbenchSnapshot } from './fixture.tsx'
import '../../src/styles/globals.css'

const scope = { scopeId: 'audit-fixes', generation: 'one', projectId: 'project', conversationId: 'session', taskId: 'task' }

const buttonNamed = (container: HTMLElement, name: string): HTMLButtonElement | undefined => Array.from(container.querySelectorAll('button')).find((button) => button.textContent?.trim() === name)

const completedTaskView = (taskId: string, conversationId: string): TaskView => ({
  tasks: [
    {
      task: {
        task_id: taskId,
        project_id: 'project',
        task_version: 1,
        revision: 1,
        attempt: 1,
        phase: 'completed',
        owner_device_id: 'owner',
        question_id: null,
        project_version: 1,
        conversation: {
          id: conversationId,
          rootTaskId: taskId,
          firstTurnId: 'turn-one',
          latestTaskId: taskId,
          revision: 1,
          held: false,
          turns: [],
        },
      },
      current_project_version: 1,
    },
  ],
  commands: [],
})

test('returning from a child focuses its opener or falls back to the parent conversation', async () => {
  const key = resourceSessionKey(scope)
  const resource = { kind: 'subagent' as const, taskId: scope.taskId, taskVersion: 1, id: 'child', attempt: 1 }
  const active = resourceKey(resource)
  const fixture = mountBrowserTest({
    sessionWorktree: async () => {
      throw new Error('No worktree')
    },
    listResources: async () => [],
    onBuiltinChanged: () => () => {},
    getSubagents: async () => [],
    saveResourceLayout: async ({ layout }) => ({ layout, repaired: false }),
  })
  const View = ({ hasOpener }: { hasOpener: boolean }): ReactElement => {
    const shown = useResourceState((state) => state.sessions[key]?.layout.mode !== 'hidden')
    return (
      <>
        <div hidden={shown} className="task-chat" data-conversation-key={key}>
          {hasOpener ? <button data-child-opener={active}>查看子对话</button> : null}
          <div className="conversation-scroll" tabIndex={0}>
            主对话
          </div>
        </div>
        <div hidden={!shown}>
          <ResourceWorkspaces selected={key} visible={shown} />
        </div>
      </>
    )
  }
  try {
    for (const hasOpener of [true, false]) {
      await settleBrowserTest(() => {
        useWorkbench.setState({ snapshot: workbenchSnapshot(scope, 1) })
        useResourceState.setState({
          sessions: {
            [key]: { scope, layout: { ...emptyResourceLayout(), tabs: [resource], active, primary: active, mode: 'normal' }, ready: true, saved: true, error: '' },
          },
        })
        fixture.root.render(<View hasOpener={hasOpener} />)
      })
      await clickButton('返回主对话')
      const target = hasOpener ? page.getByRole('button', { name: '查看子对话' }) : page.getByText('主对话', { exact: true })
      await expect.element(target).toHaveFocus()
      expect(useResourceState.getState().sessions[key]?.layout.mode).toBe('hidden')
    }
  } finally {
    await fixture.dispose()
  }
})

test('resource workspace reads the session worktree only for the visible selected session', async () => {
  const first = { scopeId: 'worktrees', generation: 'one', projectId: 'project', conversationId: 'session-a', taskId: 'task-a' }
  const second = { ...first, conversationId: 'session-b', taskId: 'task-b' }
  const firstKey = resourceSessionKey(first)
  const secondKey = resourceSessionKey(second)
  const reads: string[] = []
  const binding = (name: string) => ({
    repositoryRoot: '/repo',
    path: `/repo/.agents/worktrees/${name}`,
    branch: name,
    baseCommit: 'a'.repeat(40),
    originalDirectory: '/repo',
    gitCommonDir: '/repo/.git',
    gitDirectory: `/repo/.git/worktrees/${name}`,
  })
  const fixture = mountBrowserTest({
    listResources: async () => [],
    onBuiltinChanged: () => () => {},
    sessionWorktree: async (input) => {
      reads.push(input.conversationId)
      const worktree = binding(input.conversationId === 'session-a' ? 'first-a' : 'second-b')
      return { cwd: worktree.path, worktree, status: 'ready', message: '' }
    },
  })
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot: workbenchSnapshot(first, 1) })
      useResourceState.setState({
        mountedSessions: [firstKey, secondKey],
        sessions: {
          [firstKey]: { scope: first, layout: { ...emptyResourceLayout(), mode: 'normal' }, ready: true, saved: true, error: '' },
          [secondKey]: { scope: second, layout: { ...emptyResourceLayout(), mode: 'normal' }, ready: true, saved: true, error: '' },
        },
      })
      fixture.root.render(<ResourceWorkspaces selected={firstKey} visible />)
    })
    expect(reads).toEqual(['session-a'])
    const visiblePanel = (): HTMLElement => fixture.container.querySelector<HTMLElement>('section[aria-label="资源区"]:not([hidden])')!
    expect(visiblePanel().textContent).toContain('/repo/.agents/worktrees/first-a')
    expect(visiblePanel().textContent).not.toContain('/repo/.agents/worktrees/second-b')
    await settleBrowserTest(() => {
      fixture.root.render(<ResourceWorkspaces selected={secondKey} visible />)
    })
    expect(reads).toEqual(['session-a', 'session-b'])
    expect(visiblePanel().textContent).toContain('/repo/.agents/worktrees/second-b')
    expect(visiblePanel().textContent).not.toContain('/repo/.agents/worktrees/first-a')
  } finally {
    await fixture.dispose()
  }
})

test('retained hidden resource sessions pass their taskId to worktree phase reads after switching back', async () => {
  const first = { scopeId: 'retained', generation: 'one', projectId: 'project', conversationId: 'session-a', taskId: 'task-a' }
  const second = { ...first, conversationId: 'session-b', taskId: 'task-b' }
  const firstKey = resourceSessionKey(first)
  const secondKey = resourceSessionKey(second)
  const taskReads: { scopeId?: string; generation?: string; taskId: string | undefined }[] = []
  const inspectReads: string[] = []
  const binding = (name: string) => ({
    repositoryRoot: '/repo',
    path: `/repo/.agents/worktrees/${name}`,
    branch: name,
    baseCommit: 'a'.repeat(40),
    originalDirectory: '/repo',
    gitCommonDir: '/repo/.git',
    gitDirectory: `/repo/.git/worktrees/${name}`,
  })
  const fixture = mountBrowserTest({
    listResources: async () => [],
    onBuiltinChanged: () => () => {},
    sessionWorktree: async (input) => {
      inspectReads.push(input.conversationId)
      const worktree = binding(input.conversationId === first.conversationId ? 'first-hidden' : 'second-hidden')
      return { cwd: worktree.path, worktree, status: 'ready', message: '' }
    },
    getTaskView: async (input) => {
      taskReads.push({ scopeId: input.scopeId, generation: input.generation, taskId: input.taskId })
      return completedTaskView(input.taskId ?? '', input.taskId === first.taskId ? first.conversationId : second.conversationId)
    },
  })
  const visiblePanel = (): HTMLElement => fixture.container.querySelector<HTMLElement>('section[aria-label="资源区"]:not([hidden])')!
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot: { ...workbenchSnapshot(first, 1), control: { tasks: [], commands: [] } } })
      useResourceState.setState({
        mountedSessions: [firstKey, secondKey],
        sessions: {
          [firstKey]: { scope: first, layout: { ...emptyResourceLayout(), mode: 'normal' }, ready: true, saved: true, error: '' },
          [secondKey]: { scope: second, layout: { ...emptyResourceLayout(), mode: 'normal' }, ready: true, saved: true, error: '' },
        },
      })
      fixture.root.render(<ResourceWorkspaces selected={firstKey} visible />)
    })
    expect(taskReads).toEqual([{ scopeId: 'retained', generation: 'one', taskId: first.taskId }])
    expect(inspectReads).toEqual([first.conversationId])

    await settleBrowserTest(() => fixture.root.render(<ResourceWorkspaces selected={secondKey} visible />))
    expect(taskReads).toEqual([
      { scopeId: 'retained', generation: 'one', taskId: first.taskId },
      { scopeId: 'retained', generation: 'one', taskId: second.taskId },
    ])
    expect(inspectReads).toEqual([first.conversationId, second.conversationId])
    expect(visiblePanel().textContent).toContain('/repo/.agents/worktrees/second-hidden')
    expect(buttonNamed(visiblePanel(), '移除 Worktree')?.disabled).toBe(false)

    await settleBrowserTest(() => {
      useResourceState.setState((state) => ({
        sessions: {
          ...state.sessions,
          [secondKey]: { ...state.sessions[secondKey]!, layout: { ...state.sessions[secondKey]!.layout, mode: 'hidden' } },
        },
      }))
    })
    expect(taskReads).toHaveLength(2)
    expect(inspectReads).toHaveLength(2)
    expect(buttonNamed(visiblePanel(), '移除 Worktree')).toBeUndefined()

    await settleBrowserTest(() => {
      useResourceState.setState((state) => ({
        sessions: {
          ...state.sessions,
          [secondKey]: { ...state.sessions[secondKey]!, layout: { ...state.sessions[secondKey]!.layout, mode: 'normal' } },
        },
      }))
    })
    expect(taskReads).toEqual([
      { scopeId: 'retained', generation: 'one', taskId: first.taskId },
      { scopeId: 'retained', generation: 'one', taskId: second.taskId },
      { scopeId: 'retained', generation: 'one', taskId: second.taskId },
    ])
    expect(inspectReads).toEqual([first.conversationId, second.conversationId, second.conversationId])
    expect(buttonNamed(visiblePanel(), '移除 Worktree')?.disabled).toBe(false)
    expect(visiblePanel().textContent).toContain('/repo/.agents/worktrees/second-hidden')
  } finally {
    await fixture.dispose()
  }
})

test('window visibility restores resource reads without moving focus', async () => {
  let visibility: (value: boolean) => void = () => {}
  const scope = { scopeId: 'audit', generation: 'one', projectId: 'project', conversationId: 'conversation', taskId: 'task' }
  const key = resourceSessionKey(scope)
  const fixture = mountBrowserTest({
    onWindowVisibility: (listener) => {
      visibility = listener
      return () => {}
    },
    listResources: async () => [],
    onBuiltinChanged: () => () => {},
    sessionWorktree: async () => {
      throw new Error('not needed for this audit')
    },
  })
  try {
    await settleBrowserTest(() => {
      useResourceState.setState({ sessions: { [key]: { scope, layout: { ...emptyResourceLayout(), mode: 'normal' }, ready: true, saved: true, error: '' } } })
      fixture.root.render(<ResourceWorkspaces selected={key} visible />)
    })
    const picker = fixture.container.querySelector<HTMLElement>('[role="combobox"]')!
    picker.focus()
    expect(document.activeElement).toBe(picker)
    await settleBrowserTest(() => visibility(false))
    await settleBrowserTest(() => visibility(true))
    expect(document.activeElement).toBe(picker)
  } finally {
    await fixture.dispose()
  }
})

test('empty workspace file previews keep one placeholder without line numbers for every format', async () => {
  const fixture = mountBrowserTest()
  try {
    for (const format of ['text', 'code', 'markdown'] as const) {
      await settleBrowserTest(() =>
        fixture.root.render(
          <LoadedResource
            scope={scope}
            resource={{ kind: 'workspace-file', id: `empty-file-${format}` }}
            content={{
              kind: 'workspace-file',
              name: format === 'markdown' ? 'empty.md' : format === 'code' ? 'empty.ts' : 'empty.txt',
              target: { id: 'target', grantId: 'grant', path: '/repo/empty', displayPath: 'empty' },
              version: 'v1',
              offset: 1,
              lines: [],
              totalLines: 0,
              truncatedByBytes: false,
              truncatedLines: false,
              next: null,
              format,
            }}
            offsets={[0]}
            setOffsets={() => {}}
            selectFormat={() => {}}
            retainedHtmlActive={null}
            onHtmlActiveChange={() => {}}
          />,
        ),
      )
      expect(fixture.container.textContent).toContain('（空文件）')
      expect(fixture.container.querySelectorAll('[data-slot="code-block"]')).toHaveLength(1)
      expect(fixture.container.querySelectorAll('[data-slot="code-block-line-number"]')).toHaveLength(0)
    }
  } finally {
    await fixture.dispose()
  }
})

test('empty imported markdown and code snapshots keep the empty-file placeholder without line numbers', async () => {
  const fixture = mountBrowserTest()
  try {
    for (const name of ['empty.md', 'empty.ts']) {
      await settleBrowserTest(() =>
        fixture.root.render(
          <LoadedResource
            scope={scope}
            resource={{ kind: 'file', id: `empty-${name}`, version: 1 }}
            content={{ kind: 'file', name, text: '', offset: 0, total: 0, next: null }}
            offsets={[0]}
            setOffsets={() => {}}
            selectFormat={() => {}}
            retainedHtmlActive={null}
            onHtmlActiveChange={() => {}}
          />,
        ),
      )
      expect(fixture.container.textContent).toContain('（空文件）')
      expect(fixture.container.querySelectorAll('[data-slot="code-block"]')).toHaveLength(1)
      expect(fixture.container.querySelectorAll('[data-slot="code-block-line-number"]')).toHaveLength(0)
    }
  } finally {
    await fixture.dispose()
  }
})

test('resource panels are labelled by their visible tabs and closing restores focus', async () => {
  const scope = { scopeId: 'tabs', generation: 'one', projectId: 'project', conversationId: 'conversation', taskId: 'task' }
  const key = resourceSessionKey(scope)
  const tabs = [
    { kind: 'file' as const, id: 'first', version: 1 },
    { kind: 'file' as const, id: 'second', version: 1 },
  ]
  const fixture = mountBrowserTest({
    listResources: async () => tabs.map((resource) => ({ resource, title: resource.id })),
    readResource: async () => ({ kind: 'file', name: 'text.txt', text: 'Contents', offset: 0, total: 8, next: null }),
    cancelResourceRead: async () => ({ cancelled: true }),
    saveResourceLayout: async ({ layout }) => ({ layout, repaired: false }),
    onBuiltinChanged: () => () => {},
    sessionWorktree: async (): Promise<never> => {
      throw new Error('No worktree')
    },
  })
  try {
    await settleBrowserTest(() => {
      useResourceState.setState({
        sessions: { [key]: { scope, layout: { ...emptyResourceLayout(), mode: 'normal', tabs, active: resourceKey(tabs[0]!), primary: resourceKey(tabs[0]!) }, ready: true, saved: true, error: '' } },
      })
      fixture.root.render(<ResourceWorkspaces selected={key} visible />)
    })
    const tab = fixture.container.querySelector<HTMLElement>('[role="tab"][data-state="active"]')!
    const panel = fixture.container.querySelector<HTMLElement>('[role="tabpanel"]:not([hidden])')!
    expect(panel.getAttribute('aria-labelledby')).toBe(tab.id)
    expect(document.getElementById(panel.getAttribute('aria-labelledby')!)).toBe(tab)
    await act(async () => {
      await page.getByRole('button', { name: '关闭当前资源' }).click()
    })
    await expect.poll(() => document.activeElement?.getAttribute('role')).toBe('tab')
    expect(document.activeElement?.textContent).toBe('second')
    await act(async () => {
      await page.getByRole('button', { name: '关闭当前资源' }).click()
    })
    await expect.poll(() => document.activeElement?.getAttribute('role')).toBe('combobox')
  } finally {
    await fixture.dispose()
  }
})
