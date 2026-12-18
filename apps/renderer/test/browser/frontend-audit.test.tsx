import { act, type ReactElement } from 'react'
import { expect, test } from 'vitest'
import { page } from 'vitest/browser'
import type { BrowserView, ForgeView, JobOutput, JobView, LocalSnapshot } from '@workspace/shared'
import { emptyResourceLayout, resourceKey } from '@workspace/shared/resources'
import { clickButton, mountBrowserTest, settleBrowserTest, workbenchSnapshot } from './fixture.tsx'
import { BrowserResource } from '../../src/workbench/resources/browser-resource.tsx'
import { WorkflowsPanel } from '../../src/automation/workflows-panel.tsx'
import { JobsPanel } from '../../src/automation/jobs-panel.tsx'
import { ForgePanel } from '../../src/workbench/resources/forge-panel.tsx'
import { SentChatInput } from '../../src/workbench/conversation/sent-chat-input.tsx'
import { ReadingVisibility } from '../../src/hooks/reading-visibility.ts'
import { ResourceWorkspaces } from '../../src/workbench/resources/resource-workspace.tsx'
import { ChatFilePreview } from '../../src/workbench/conversation/editor/chat-attachments.tsx'
import { resourceSessionKey, useResourceState } from '../../src/workbench/resources/resource-state.ts'
import { useLocalView } from '../../src/app/local-state.ts'
import { useWorkbench } from '../../src/workbench/workbench-state.ts'
import '../../src/styles/globals.css'

const scope = { scopeId: 'audit-fixes', generation: 'one', projectId: 'project', conversationId: 'session', taskId: 'task' }

test('browser polling preserves a failed action until the next action', async () => {
  const view: BrowserView = { available: true, paused: false, busy: false, actionState: 'settled', reason: '', tabs: [], downloads: [], screenshots: [] }
  let reads = 0
  let fail = true
  const fixture = mountBrowserTest({
    getBrowserView: async () => {
      reads++
      return view
    },
    controlBrowser: async () => {
      if (fail) throw new Error('截图操作失败')
      return view
    },
  })
  try {
    await settleBrowserTest(() => fixture.root.render(<BrowserResource scope={scope} visible />))
    await act(async () => {
      await page.getByRole('button', { name: '截图', exact: true }).click()
    })
    expect(fixture.container.textContent).toContain('截图操作失败')
    const before = reads
    await act(async () => {
      await expect.poll(() => reads, { timeout: 4000 }).toBeGreaterThan(before)
    })
    expect(fixture.container.textContent).toContain('截图操作失败')
    fail = false
    await act(async () => {
      await page.getByRole('button', { name: '截图', exact: true }).click()
    })
    expect(fixture.container.textContent).not.toContain('截图操作失败')
  } finally {
    await fixture.dispose()
  }
})

test('Forge observations preserve operation failures until the next operation', async () => {
  const view: ForgeView = { repository: null, branch: null, binding: null, candidates: [], snapshot: null, updatedAt: 1, refreshing: false, error: null, action: null, operationError: null }
  let changed = (): void => {}
  let fail = true
  const fixture = mountBrowserTest({
    watchForge: async () => view,
    onForgeChanged: (listener) => {
      changed = listener
      return () => {}
    },
    refreshForge: async () => {
      if (fail) throw new Error("Error invoking remote method 'forge:refresh': Error: 刷新操作失败")
      return view
    },
  })
  try {
    await settleBrowserTest(() => fixture.root.render(<ForgePanel scope={scope} visible />))
    await act(async () => {
      await page.getByRole('button', { name: '刷新 PR', exact: true }).click()
    })
    await settleBrowserTest(changed)
    expect(fixture.container.textContent).toContain('刷新操作失败')
    expect(fixture.container.textContent).not.toContain('Error invoking remote method')
    fail = false
    await act(async () => {
      await page.getByRole('button', { name: '刷新 PR', exact: true }).click()
    })
    expect(fixture.container.textContent).not.toContain('刷新操作失败')
  } finally {
    await fixture.dispose()
  }
})

test('Job output retries the failed page and rejects output from retired authority', async () => {
  const job: JobView = {
    id: 'job',
    owner: 'host',
    kind: 'process',
    label: 'output job',
    source: { ...scope, taskVersion: 1, toolId: 'tool' },
    status: 'completed',
    delivery: 'quiet',
    startedAt: 1,
    output: { earliest: 0, total: 40000 },
  }
  const offsets: number[] = []
  const late = Promise.withResolvers<JobOutput>()
  const fixture = mountBrowserTest({
    getActivitySummary: async () => ({ jobs: { count: 1, active: 0 }, workflows: { count: 0, active: 0 } }),
    getJobs: async () => ({ live: [job], history: [] }),
    getJobOutput: async ({ from }) => {
      offsets.push(from)
      if (offsets.length === 2) throw new Error('temporary IPC error')
      if (offsets.length === 4) return late.promise
      return { job, text: `output-${offsets.length}`, from, next: from + 16384, lossy: false }
    },
  })
  try {
    await settleBrowserTest(() => fixture.root.render(<JobsPanel input={scope} />))
    await settleBrowserTest(() => {
      fixture.container.querySelector('details')!.open = true
    })
    await settleBrowserTest(() => {
      fixture.container.querySelector<HTMLDetailsElement>('[data-job-id]')!.open = true
    })
    await act(async () => {
      await page.getByRole('button', { name: '下一页输出', exact: true }).click()
    })
    expect(fixture.container.textContent).toContain('输出读取失败，请重试')
    expect(fixture.container.textContent).not.toContain('权限或 Job 已失效')
    await act(async () => {
      await page.getByRole('button', { name: '重试读取输出', exact: true }).click()
    })
    await expect.poll(() => fixture.container.textContent).toContain('output-3')
    expect(offsets).toEqual([0, 16384, 16384])
    await settleBrowserTest(() => useLocalView.setState({ projectAccess: { project: 'changed' } }))
    expect(fixture.container.textContent).not.toContain('output-3')
    await settleBrowserTest(() => useLocalView.setState({ projectAccess: { project: 'newer' } }))
    await settleBrowserTest(() => late.resolve({ job, text: 'retired secret', from: 0, next: 10, lossy: false }))
    expect(fixture.container.textContent).not.toContain('retired secret')
    expect(fixture.container.textContent).toContain('output-5')
  } finally {
    await fixture.dispose()
  }
})

test('returning to a long conversation reuses sent-input metadata until authority changes', async () => {
  let reads = 0
  const fixture = mountBrowserTest({
    readChatInput: async () => {
      reads++
      return { version: 1, parts: [{ kind: 'text', text: 'private metadata' }], attachments: [] }
    },
  })
  const render = (visible: boolean, taskVersion = 1): void =>
    fixture.root.render(
      <ReadingVisibility value={visible}>
        {Array.from({ length: 40 }, (_, index) => (
          <SentChatInput key={index} scope={scope} taskId={`task-${index}`} taskVersion={taskVersion} text="public history" />
        ))}
      </ReadingVisibility>,
    )
  try {
    await settleBrowserTest(() => render(true))
    expect(reads).toBe(40)
    await settleBrowserTest(() => render(false))
    await settleBrowserTest(() => render(true))
    expect(reads).toBe(40)
    await settleBrowserTest(() => fixture.root.render(null))
    await settleBrowserTest(() => render(true))
    expect(reads).toBe(40)
    await settleBrowserTest(() => render(true, 2))
    expect(reads).toBe(80)
    await settleBrowserTest(() => render(false, 2))
    await settleBrowserTest(() => render(true, 2))
    expect(reads).toBe(80)
    await settleBrowserTest(() => render(false, 2))
    await settleBrowserTest(() => useLocalView.setState({ projectAccess: { project: 'changed' } }))
    expect(fixture.container.textContent).not.toContain('private metadata')
    await settleBrowserTest(() => render(true, 2))
    expect(reads).toBe(120)
  } finally {
    await fixture.dispose()
  }
})

test('Workflow refresh retries its failed scoped summary', async () => {
  let summaries = 0
  const fixture = mountBrowserTest({
    getActivitySummary: async () => {
      if (++summaries === 1) throw new Error('temporary failure')
      return { jobs: { count: 0, active: 0 }, workflows: { count: 1, active: 0 } }
    },
    getWorkflows: async () => [],
  })
  try {
    await settleBrowserTest(() => fixture.root.render(<WorkflowsPanel input={scope} />))
    await settleBrowserTest(() => {
      fixture.container.querySelector('details')!.open = true
    })
    await act(async () => {
      await page.getByRole('button', { name: '刷新 Workflow', exact: true }).click()
    })
    await expect.poll(() => summaries).toBe(2)
    await expect.poll(() => fixture.container.textContent).not.toContain('后台活动状态读取失败')
  } finally {
    await fixture.dispose()
  }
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
    onPluginsChanged: () => () => {},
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

test('file preview ignores unrelated snapshot revisions and retires changed authority', async () => {
  let reads = 0
  const local: LocalSnapshot = {
    ...scope,
    version: 1,
    revision: 1,
    sequence: 0,
    projects: [],
    protectedStorage: false,
    models: { providers: [], selection: null },
    executionSettings: { revision: 1, settings: { maxActiveSubagents: 8, maxDepth: 1 } },
  }
  const fixture = mountBrowserTest({
    readResource: async () => {
      reads++
      return { kind: 'file', name: 'note.txt', text: `content-${reads}`, offset: 0, total: 9, next: null }
    },
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local, projectAccess: { project: 'first' } })
      fixture.root.render(<ChatFilePreview scope={scope} reference={{ kind: 'file', id: 'file', version: 1, label: 'note.txt', hash: 'a'.repeat(64) }} onClose={() => {}} />)
    })
    expect(reads).toBe(1)
    await settleBrowserTest(() => useLocalView.setState({ snapshot: { ...local, revision: 2 } }))
    expect(reads).toBe(1)
    await settleBrowserTest(() => useLocalView.setState({ projectAccess: { project: 'second' } }))
    expect(reads).toBe(2)
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('content-1')
  } finally {
    await fixture.dispose()
  }
})
