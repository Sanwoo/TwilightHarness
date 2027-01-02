import { act } from 'react'
import { expect, test } from 'vitest'
import { page } from 'vitest/browser'
import type { CapabilityUsage, JobView, WebSearchResult, WorkflowDirectory } from '@workspace/shared/capabilities'
import { createEveryScheduleRecord } from '@workspace/shared/schedules'
import { ScheduleDeliveries } from '../../src/automation/schedule-deliveries.tsx'
import { JobsPanel } from '../../src/automation/jobs-panel.tsx'
import { WorkflowsPanel } from '../../src/automation/workflows-panel.tsx'
import { CapabilityPanel } from '../../src/workbench/execution/capability-panel.tsx'
import { WebResultCard } from '../../src/workbench/resources/web-result.tsx'
import { clickButton, mountBrowserTest, settleBrowserTest } from './fixture.tsx'
import '../../src/styles/globals.css'

const scope = { scopeId: 'shadcn', generation: 'one', projectId: 'project', conversationId: 'session', taskId: 'task' }

test('schedule deliveries disclosure lazily reveals confirmed receipts', async () => {
  const fixture = mountBrowserTest()
  try {
    const record = createEveryScheduleRecord('deliveries', 'Prompt', 60, Date.now(), '定时投递')
    await settleBrowserTest(() =>
      fixture.root.render(
        <ScheduleDeliveries
          task={{
            projectId: scope.projectId,
            target: { kind: 'session', sessionId: scope.conversationId },
            record,
            completedRuns: 0,
            status: 'active',
            earlierRecordsPruned: false,
            runs: [],
            deliveries: [{ scheduledAt: record.scheduledAt, deliveredAt: record.scheduledAt, messageId: 'message-one', prompt: '已确认投递内容' }],
          }}
          turns={new Map([['message-one', { status: 'completed' }]])}
        />,
      ),
    )
    const disclosure = fixture.container.querySelector<HTMLElement>('[data-disclosure]')!
    expect(disclosure.getAttribute('data-state')).toBe('closed')
    await act(async () => {
      disclosure.querySelector<HTMLElement>('[data-slot="collapsible-trigger"]')!.click()
    })
    await settleBrowserTest()
    expect(disclosure.getAttribute('data-state')).toBe('open')
    expect(disclosure.textContent).toContain('投递已确认')
    expect(disclosure.textContent).toContain('已确认投递内容')
  } finally {
    await fixture.dispose()
  }
})

test('capability and web usage disclosures expand with keyboard-accessible triggers', async () => {
  const usage: CapabilityUsage = [{ actorId: 'main-actor', role: 'main', skills: [], tools: [] }]
  const search: WebSearchResult = {
    kind: 'search',
    provider: 'exa',
    queries: ['twilight'],
    sources: [],
    truncated: false,
    usage: [{ query: 'twilight', endpoint: 'https://example.test/search', model: 'search-model', inputTokens: 10, outputTokens: 20, cacheReadTokens: null, cacheWriteTokens: null, searches: 1 }],
  }
  const fixture = mountBrowserTest()
  try {
    await settleBrowserTest(() =>
      fixture.root.render(
        <>
          <CapabilityPanel usage={usage} localSkills={undefined} />
          <WebResultCard value={search} />
        </>,
      ),
    )
    const capability = [...fixture.container.querySelectorAll<HTMLElement>('[data-disclosure]')].find((node) => node.textContent?.includes('本次已用技能'))!
    await act(async () => {
      capability.querySelector<HTMLElement>('[data-slot="collapsible-trigger"]')!.click()
    })
    expect(capability.getAttribute('data-state')).toBe('open')
    expect(capability.textContent).toContain('尚未加载')
    const usageDisclosure = [...fixture.container.querySelectorAll<HTMLElement>('[data-disclosure]')].find((node) => node.textContent?.includes('搜索请求用量'))!
    await act(async () => {
      usageDisclosure.querySelector<HTMLElement>('[data-slot="collapsible-trigger"]')!.click()
    })
    expect(usageDisclosure.textContent).toContain('search-model')
  } finally {
    await fixture.dispose()
  }
})

test('workflow job links expand the related jobs panel', async () => {
  const job: JobView = {
    id: 'job-one',
    owner: 'host',
    kind: 'workflow',
    label: '后台 Workflow',
    source: { ...scope, taskVersion: 1, toolId: 'workflow' },
    status: 'running',
    delivery: 'quiet',
    startedAt: 1,
    output: { earliest: 0, total: 0 },
  }
  const start = { namespace: 'harness.workflow', runId: 'run-one', time: 1, type: 'workflow/start' } as const
  const rows: WorkflowDirectory = [
    {
      record: { revision: 1, runId: 'run-one', owner: 'host', source: job.source, meta: { name: 'Nightly', description: 'Nightly workflow' }, jobId: job.id, event: start },
      events: [start],
    },
  ]
  const fixture = mountBrowserTest({
    getActivitySummary: async () => ({ jobs: { count: 1, active: 1 }, workflows: { count: 1, active: 1 } }),
    getJobs: async () => ({ live: [job], history: [] }),
    getWorkflows: async () => rows,
  })
  try {
    await settleBrowserTest(() =>
      fixture.root.render(
        <>
          <JobsPanel input={scope} />
          <WorkflowsPanel input={scope} />
        </>,
      ),
    )
    const jobsPanel = fixture.container.querySelector<HTMLElement>('[data-jobs-panel]')!
    const jobsTrigger = jobsPanel.querySelector<HTMLElement>('[data-slot="collapsible-trigger"]')!
    await settleBrowserTest(() => {
      fixture.container.querySelector<HTMLElement>('[data-workflows-panel] [data-slot="collapsible-trigger"]')!.click()
    })
    await expect.poll(() => fixture.container.querySelector('[data-workflow-id="run-one"] [data-slot="collapsible-trigger"]')).not.toBeNull()
    await settleBrowserTest(() => {
      fixture.container.querySelector<HTMLElement>('[data-workflow-id="run-one"] [data-slot="collapsible-trigger"]')!.click()
    })
    await clickButton('查看所属 Job')
    expect(jobsTrigger.getAttribute('data-state')).toBe('open')
    await expect.element(page.getByRole('button', { name: /后台 Workflow/u })).toBeVisible()
  } finally {
    await fixture.dispose()
  }
})
