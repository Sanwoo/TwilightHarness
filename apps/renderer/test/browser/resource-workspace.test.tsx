import { act, type ReactElement } from 'react'
import { expect, test } from 'vitest'
import { page } from 'vitest/browser'
import { emptyResourceLayout, resourceKey } from '@workspace/shared/resources'
import { ResourceWorkspaces } from '../../src/workbench/resources/resource-workspace.tsx'
import { resourceSessionKey, useResourceState } from '../../src/workbench/resources/resource-state.ts'
import { useWorkbench } from '../../src/workbench/workbench-state.ts'
import { clickButton, mountBrowserTest, settleBrowserTest, workbenchSnapshot } from './fixture.tsx'
import '../../src/styles/globals.css'

const scope = { scopeId: 'audit-fixes', generation: 'one', projectId: 'project', conversationId: 'session', taskId: 'task' }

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
