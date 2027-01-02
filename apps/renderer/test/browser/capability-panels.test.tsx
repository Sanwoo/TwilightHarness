import { act } from 'react'
import { expect, test } from 'vitest'
import { page } from 'vitest/browser'
import type { BrowserView, ForgeView, JobOutput, JobView } from '@workspace/shared/capabilities'
import { mountBrowserTest, settleBrowserTest } from './fixture.tsx'
import { BrowserResource } from '../../src/workbench/resources/browser-resource.tsx'
import { WorkflowsPanel } from '../../src/automation/workflows-panel.tsx'
import { JobsPanel } from '../../src/automation/jobs-panel.tsx'
import { ForgePanel } from '../../src/workbench/resources/forge-panel.tsx'
import { useLocalView } from '../../src/app/local-state.ts'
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

test('Forge keeps an announced busy status while an existing view refreshes', async () => {
  const view: ForgeView = { repository: null, branch: null, binding: null, candidates: [], snapshot: null, updatedAt: 1, refreshing: false, error: null, action: null, operationError: null }
  const pending = Promise.withResolvers<ForgeView>()
  const fixture = mountBrowserTest({
    watchForge: async () => view,
    onForgeChanged: () => () => {},
    refreshForge: () => pending.promise,
  })
  try {
    await settleBrowserTest(() => fixture.root.render(<ForgePanel scope={scope} visible />))
    await act(async () => {
      await page.getByRole('button', { name: '刷新 PR', exact: true }).click()
    })
    expect(fixture.container.querySelector('section[aria-label="GitHub PR"]')?.getAttribute('aria-busy')).toBe('true')
    const status = fixture.container.querySelector<HTMLElement>('[role="status"]')
    expect(status?.textContent).toContain('正在更新 PR 状态…')
    expect(fixture.container.querySelector('[aria-label="正在读取 PR 状态…"]')).toBeNull()
    await settleBrowserTest(() => pending.resolve(view))
    expect(fixture.container.textContent).not.toContain('正在更新 PR 状态…')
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
      fixture.container.querySelector<HTMLElement>('[data-slot="collapsible-trigger"]')!.click()
    })
    await settleBrowserTest(() => {
      fixture.container.querySelector<HTMLElement>('[data-job-id] [data-slot="collapsible-trigger"]')!.click()
    })
    await act(async () => {
      await page.getByRole('button', { name: '下一页输出', exact: true }).click()
    })
    expect(fixture.container.textContent).toContain('Job 输出读取失败：temporary IPC error')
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

test('read-only job history hides cancellation while live jobs remain actionable', async () => {
  const job: JobView = {
    id: 'live-job',
    owner: 'host',
    kind: 'process',
    label: 'running job',
    source: { ...scope, taskVersion: 1, toolId: 'tool' },
    status: 'running',
    delivery: 'quiet',
    startedAt: 1,
    output: { earliest: 0, total: 0 },
  }
  const fixture = mountBrowserTest({
    getActivitySummary: async () => ({ jobs: { count: 1, active: 1 }, workflows: { count: 0, active: 0 } }),
    getJobs: async () => ({ live: [job], history: [] }),
    cancelJob: async () => ({ outcome: 'requested', job: { ...job, status: 'stopping' } }),
  })
  try {
    await settleBrowserTest(() => fixture.root.render(<JobsPanel input={scope} readOnly />))
    await settleBrowserTest(() => {
      fixture.container.querySelector<HTMLElement>('[data-slot="collapsible-trigger"]')!.click()
    })
    await expect.poll(() => fixture.container.textContent).toContain('running job')
    expect(fixture.container.textContent).not.toContain('取消 Job')
    await settleBrowserTest(() => fixture.root.render(<JobsPanel input={scope} />))
    await settleBrowserTest(() => {
      fixture.container.querySelector<HTMLElement>('[data-job-id] [data-slot="collapsible-trigger"]')!.click()
    })
    await expect.element(page.getByRole('button', { name: '取消 Job', exact: true })).toBeVisible()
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
      fixture.container.querySelector<HTMLElement>('[data-slot="collapsible-trigger"]')!.click()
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
