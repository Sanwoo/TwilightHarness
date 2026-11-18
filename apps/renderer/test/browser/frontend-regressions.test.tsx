import { act } from 'react'
import { MemoryRouter } from 'react-router'
import { expect, test } from 'vitest'
import { page } from 'vitest/browser'
import type { GoalView, LocalSnapshot, SpreadsheetPreview } from '@workspace/shared'
import { emptyResourceLayout, resourceKey } from '@workspace/shared/resources'
import { Sidebar, SidebarProvider, SidebarTrigger } from '@workspace/ui/components/sidebar'
import '../../src/styles/globals.css'
import { mountBrowserTest, settleBrowserTest } from './fixture.tsx'
import { SettingsPage } from '../../src/settings/settings-page.tsx'
import { PtcSettingsPanel } from '../../src/settings/ptc-settings.tsx'
import { useLocalView } from '../../src/app/local-state.ts'
import { GoalControls } from '../../src/workbench/execution/goal-controls.tsx'
import { SpreadsheetFilePreview } from '../../src/workbench/resources/spreadsheet-preview.tsx'
import { ResourceWorkspaces } from '../../src/workbench/resources/resource-workspace.tsx'
import { resourceSessionKey, useResourceState } from '../../src/workbench/resources/resource-state.ts'

test('collapsed offcanvas sidebars are inert while icon sidebars remain interactive', async () => {
  const fixture = mountBrowserTest()
  try {
    await page.viewport(1280, 900)
    await settleBrowserTest(() =>
      fixture.root.render(
        <SidebarProvider defaultOpen={false}>
          <Sidebar>
            <button id="audit-hidden-control">Hidden sidebar action</button>
          </Sidebar>
        </SidebarProvider>,
      ),
    )
    const control = document.getElementById('audit-hidden-control')!
    control.focus()
    expect(document.activeElement).not.toBe(control)
    expect(control.closest('[data-collapsible]')?.getAttribute('data-collapsible')).toBe('offcanvas')
    expect(control.closest('[inert]')).not.toBeNull()
    await settleBrowserTest(() =>
      fixture.root.render(
        <SidebarProvider key="expanded">
          <SidebarTrigger />
          <Sidebar>
            <button id="focus-return">Action</button>
          </Sidebar>
        </SidebarProvider>,
      ),
    )
    document.getElementById('focus-return')!.focus()
    await settleBrowserTest(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, bubbles: true })))
    expect(document.activeElement?.getAttribute('data-sidebar')).toBe('trigger')
    await settleBrowserTest(() =>
      fixture.root.render(
        <SidebarProvider defaultOpen={false}>
          <Sidebar collapsible="icon">
            <button id="icon-action">Action</button>
          </Sidebar>
        </SidebarProvider>,
      ),
    )
    document.getElementById('icon-action')!.focus()
    expect(document.activeElement?.id).toBe('icon-action')
  } finally {
    await fixture.dispose()
  }
})

test('settings category changes retain unsubmitted provider input', async () => {
  const local: LocalSnapshot = {
    scopeId: 'audit',
    generation: 'one',
    version: 1,
    revision: 1,
    sequence: 0,
    projects: [],
    protectedStorage: false,
    models: { providers: [], selection: null },
    executionSettings: { revision: 1, settings: { maxActiveSubagents: 8, maxDepth: 1 } },
  }
  const fixture = mountBrowserTest({
    onStatus: () => () => {},
    getStatus: async () => {
      throw new Error('not needed for this audit')
    },
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      fixture.root.render(
        <MemoryRouter initialEntries={['/settings?tab=models']}>
          <SidebarProvider>
            <SettingsPage />
          </SidebarProvider>
        </MemoryRouter>,
      )
    })
    await act(async () => {
      await page.getByRole('textbox', { name: '接口名称', exact: true }).fill('Unsaved provider')
    })
    expect(fixture.container.querySelector<HTMLInputElement>('#provider-name')!.value).toBe('Unsaved provider')
    await act(async () => {
      await page.getByRole('tab', { name: '通用偏好', exact: true }).click()
    })
    await act(async () => {
      await page.getByRole('tab', { name: '模型接口', exact: true }).click()
    })
    expect(fixture.container.querySelector<HTMLInputElement>('#provider-name')!.value).toBe('Unsaved provider')
  } finally {
    await fixture.dispose()
  }
})

test('goal revision conflicts keep the editor and offer explicit rebase', async () => {
  const goal: GoalView = {
    id: 'goal',
    revision: 1,
    objective: 'Original goal',
    phase: 'active',
    activation: 'armed',
    maxGoalRounds: 256,
    roundsStarted: 1,
    createdAt: 1,
    updatedAt: 1,
    lastOperation: 'create',
  }
  const fixture = mountBrowserTest()
  const render = (value: GoalView): void =>
    fixture.root.render(<GoalControls scope={{ scopeId: 'audit', generation: 'one' }} sessionId="session" goal={value} disabled={false} message="" error={false} send={async () => false} />)
  try {
    await settleBrowserTest(() => render(goal))
    await act(async () => {
      await page.getByRole('button', { name: '目标 · 进行中 · 1/256', exact: true }).click()
    })
    await act(async () => {
      await page.getByRole('button', { name: '修改目标', exact: true }).click()
    })
    await act(async () => {
      await page.getByRole('textbox', { name: '目标内容', exact: true }).fill('Unsaved goal edit')
    })
    expect(document.querySelector<HTMLTextAreaElement>('#goal-objective')!.value).toBe('Unsaved goal edit')
    await settleBrowserTest(() => render({ ...goal, revision: 2, roundsStarted: 2, updatedAt: 2 }))
    expect(document.querySelector<HTMLTextAreaElement>('#goal-objective')!.value).toBe('Unsaved goal edit')
    await act(async () => {
      await page.getByRole('button', { name: '保留修改并采用最新版本', exact: true }).click()
    })
    expect(document.querySelector<HTMLTextAreaElement>('#goal-objective')!.value).toBe('Unsaved goal edit')
  } finally {
    await fixture.dispose()
  }
})

test('spreadsheet arrows skip merged cells and expose a stable active cell', async () => {
  const workbook: SpreadsheetPreview = {
    notices: [],
    formulas: 1,
    missingResults: 1,
    styles: [
      {
        font: { family: 'Arial', size: 12, color: '#000000', bold: false, italic: false, underline: false, strike: false },
        fill: '#ffffff',
        borders: { top: '', right: '', bottom: '', left: '' },
        horizontal: 'general',
        vertical: 'middle',
        wrap: false,
        numberFormat: 'General',
      },
    ],
    sheets: [
      {
        name: 'Sheet 1',
        state: 'visible',
        rows: [{ size: 24, hidden: false }],
        columns: Array.from({ length: 4 }, () => ({ size: 100, hidden: false })),
        freeze: { rows: 0, columns: 0 },
        merges: [{ row: 0, column: 0, rows: 1, columns: 2 }],
        cells: [
          { row: 0, column: 0, text: 'Merged value', value: 'Merged value', cached: true, style: 0 },
          { row: 0, column: 3, text: '', value: null, formula: '=1+1', cached: false, style: 0 },
        ],
      },
    ],
  }
  const fixture = mountBrowserTest()
  try {
    await settleBrowserTest(() => fixture.root.render(<SpreadsheetFilePreview workbook={workbook} />))
    const grid = fixture.container.querySelector<HTMLElement>('[role="grid"]')!
    expect(grid.querySelector('[aria-selected="true"]')?.textContent).toBe('Merged value')
    expect(grid.querySelector('[aria-selected="true"]')?.getAttribute('aria-label')).toBe('A1：Merged value')
    await settleBrowserTest(() => grid.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })))
    expect(fixture.container.querySelector('[aria-label="所选单元格"]')?.textContent).toBe('C1')
    expect(grid.querySelector('[aria-selected="true"]')?.getAttribute('aria-label')).toBe('C1：空白')
    expect(fixture.container.querySelector<HTMLInputElement>('[aria-label="公式栏"]')!.value).toBe('')
    expect(grid.querySelector('[role="row"]')).not.toBeNull()
    expect(document.getElementById(grid.getAttribute('aria-activedescendant')!)?.getAttribute('aria-label')).toBe('C1：空白')
    await settleBrowserTest(() => grid.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })))
    expect(fixture.container.querySelector<HTMLInputElement>('[aria-label="公式栏"]')!.value).toBe('Merged value')
    const clipboard = new DataTransfer()
    grid.dispatchEvent(new ClipboardEvent('copy', { clipboardData: clipboard, bubbles: true }))
    expect(clipboard.getData('text/plain')).toBe('Merged value')
    await settleBrowserTest(() => grid.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })))
    await settleBrowserTest(() => grid.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })))
    expect(document.getElementById(grid.getAttribute('aria-activedescendant')!)?.getAttribute('aria-label')).toBe('D1：空白；公式缺少缓存值，无法显示计算结果')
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
    onPluginsChanged: () => () => {},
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
    onPluginsChanged: () => () => {},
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

test('initial PTC read failures can be retried in place', async () => {
  const fixture = mountBrowserTest()
  try {
    let calls = 0
    const unavailable = async (): Promise<never> => {
      calls++
      throw new Error('temporary IPC failure')
    }
    await settleBrowserTest(() => fixture.root.render(<PtcSettingsPanel bridge={{ readSetting: unavailable, readResource: unavailable, writeSetting: unavailable }} />))
    expect(fixture.container.textContent).toContain('Node 程序设置读取失败。')
    const buttons = [...fixture.container.querySelectorAll('button')]
    expect(buttons.some((button) => /重试|重新读取/.test(button.textContent ?? ''))).toBe(true)
    await act(async () => {
      await page.getByRole('button', { name: /重新读取/ }).click()
    })
    expect(calls).toBe(2)
    expect(buttons.find((button) => button.textContent === '保存 Node 程序设置')?.disabled).toBe(true)
  } finally {
    await fixture.dispose()
  }
})
