import { act } from 'react'
import { MemoryRouter } from 'react-router'
import { expect, test } from 'vitest'
import { cdp, page } from 'vitest/browser'
import { type ScheduleRecord, type ScheduleUpdate, createEveryScheduleRecord, formatScheduleLocalDateTime, createDailyScheduleRecord } from '@workspace/shared/schedules'
import type { SessionEntry } from '@workspace/shared/sessions'
import { SchedulesContent } from '../../src/automation/schedules-dialog.tsx'
import { ReadingVisibility } from '../../src/hooks/reading-visibility.ts'
import { clearWorkbench, useWorkbench } from '../../src/workbench/workbench-state.ts'
import { clickButton, mountBrowserTest, settleBrowserTest, workbenchSnapshot } from './fixture.tsx'
import '../../src/styles/globals.css'

const scope = { scopeId: 'settings-lifecycle', generation: 'one', projectId: 'project', conversationId: 'session', taskId: 'task' }
const session: SessionEntry = {
  id: scope.conversationId,
  projectId: scope.projectId,
  rootTaskId: scope.taskId,
  taskId: scope.taskId,
  taskVersion: 1,
  title: 'Session',
  titleSource: 'manual',
  pinned: false,
  archived: false,
  order: 1,
  updatedAt: 1,
  observed: '',
  seen: '',
  local: true,
  draft: false,
  blank: false,
  status: '',
  completion: '',
  unread: false,
  needsAttention: false,
}
const fill = async (name: string, value: string): Promise<void> => {
  await act(async () => {
    await page.getByLabelText(name, { exact: true }).fill(value)
  })
}

test('relative previews describe save time and unchanged intervals retain the original scheduled instant', async () => {
  const record = createEveryScheduleRecord('every', 'Original prompt', 600, Date.now() - 300000, 'Original title')
  const updates: ScheduleUpdate[] = []
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, tasks: [{ projectId: scope.projectId, sessionId: scope.conversationId, record, status: 'active', deliveries: [], earlierRecordsPruned: false }] }),
    updateSchedule: async ({ request }) => {
      updates.push(request)
      return { ...record, title: request.title ?? record.title }
    },
  })
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot: { ...workbenchSnapshot(scope, 1), sessions: { revision: 1, sort: 'recent', entries: [session] } } })
      fixture.root.render(
        <MemoryRouter>
          <SchedulesContent scope={scope} sessionId={scope.conversationId} close={() => {}} />
        </MemoryRouter>,
      )
    })
    await clickButton('新建日程')
    expect(document.querySelector('[role="dialog"] [role="status"]')?.textContent).toContain('保存后 60 秒')
    await act(async () => {
      await page.getByRole('combobox', { name: '定时规则' }).click()
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250))
    })
    await act(async () => {
      await page.getByRole('option', { name: '固定间隔', exact: true }).click()
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250))
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1100))
    })
    expect(document.querySelector('[role="dialog"] [role="status"]')?.textContent).toContain('保存后 60 秒')
    expect(document.querySelector('[role="dialog"] [role="status"]')?.textContent).toContain('之后每 60 秒')
    await clickButton('取消')
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300))
    })
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    await clickButton('编辑日程')
    expect(document.querySelector('[role="dialog"] time')?.getAttribute('datetime')).toBe(record.scheduledAt)
    await fill('日程名称', 'Changed title')
    expect(document.querySelector('[role="dialog"] time')?.getAttribute('datetime')).toBe(record.scheduledAt)
    await clickButton('保存日程')
    expect(updates).toEqual([{ id: record.id, expected: record, title: 'Changed title', prompt: record.prompt }])
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300))
    })
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    await clickButton('编辑日程')
    await fill('间隔秒数（至少 60）', '1200')
    expect(document.querySelector('[role="dialog"] [role="status"]')?.textContent).toContain('保存后 1200 秒')
    await clickButton('保存日程')
    expect(updates[1]?.change).toEqual({ kind: 'every', every_seconds: 1200 })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300))
    })
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

test('editing the description of the second New York 01:30 keeps the saved instant', async () => {
  const record: ScheduleRecord = { kind: 'at', id: 'overlap', title: 'Original', prompt: 'Prompt', scheduledAt: '2026-11-01T06:30:00.000Z' }
  const updates: ScheduleUpdate[] = []
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, tasks: [{ projectId: scope.projectId, sessionId: scope.conversationId, record, status: 'active', deliveries: [], earlierRecordsPruned: false }] }),
    updateSchedule: async ({ request }) => {
      updates.push(request)
      return record
    },
  })
  try {
    await cdp().send('Emulation.setTimezoneOverride', { timezoneId: 'America/New_York' })
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot: { ...workbenchSnapshot(scope, 1), sessions: { revision: 1, sort: 'recent', entries: [session] } } })
      fixture.root.render(
        <MemoryRouter>
          <SchedulesContent scope={scope} sessionId={scope.conversationId} close={() => {}} />
        </MemoryRouter>,
      )
    })
    await clickButton('编辑日程')
    expect(document.querySelector<HTMLInputElement>('#schedule-at')?.value).toMatch(/^2026-11-01T01:30/)
    await fill('日程名称', 'Renamed')
    await fill('投递内容', 'Updated prompt')
    expect(document.querySelector('[role="dialog"] time')?.getAttribute('datetime')).toBe(record.scheduledAt)
    await clickButton('保存日程')
    expect(updates).toEqual([{ id: record.id, expected: record, title: 'Renamed', prompt: 'Updated prompt' }])
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300))
    })
  } finally {
    await cdp().send('Emulation.setTimezoneOverride', { timezoneId: '' })
    await fixture.dispose()
    clearWorkbench()
  }
})

test('calendar previews pause while hidden, resume with current time and revalidate a queued submission', async () => {
  let writes = 0
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, tasks: [] }),
    createSchedule: async () => {
      writes++
      throw new Error('Expired input must not reach IPC')
    },
  })
  const render = (visible: boolean): void =>
    fixture.root.render(
      <MemoryRouter>
        <ReadingVisibility value={visible}>
          <SchedulesContent scope={scope} sessionId={scope.conversationId} close={() => {}} />
        </ReadingVisibility>
      </MemoryRouter>,
    )
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot: { ...workbenchSnapshot(scope, 1), sessions: { revision: 1, sort: 'recent', entries: [session] } } })
      render(true)
    })
    await clickButton('新建日程')
    await fill('日程名称', 'Expires soon')
    await fill('投递内容', 'Prompt')
    await act(async () => {
      await page.getByRole('combobox', { name: '定时规则' }).click()
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250))
    })
    await act(async () => {
      await page.getByRole('option', { name: '指定时间', exact: true }).click()
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250))
    })
    await fill('时区（UTC 或 IANA 名称）', 'UTC')
    const target = new Date(Math.floor(Date.now() / 10) * 10 + 2007).toISOString()
    await fill('当地日期与时间', formatScheduleLocalDateTime(target, 'UTC'))
    await settleBrowserTest()
    await expect.element(page.getByRole('button', { name: '保存日程', exact: true })).toBeEnabled()
    await settleBrowserTest(() => render(false))
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2200))
    })
    expect(document.querySelector('[role="dialog"] time')?.getAttribute('datetime')).toBe(target)
    // A submit already queued by the UI must validate against its own clock, even before the next preview tick.
    await settleBrowserTest(() => document.querySelector('[role="dialog"] form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    expect(writes).toBe(0)
    expect(document.querySelector('[role="dialog"] [role="alert"]')).not.toBeNull()
    await settleBrowserTest(() => render(true))
    expect(document.querySelector('[role="dialog"] time')).toBeNull()
    await expect.element(page.getByRole('button', { name: '保存日程', exact: true })).toBeDisabled()
    const next = new Date(Math.floor(Date.now() / 10) * 10 + 1507).toISOString()
    await fill('当地日期与时间', formatScheduleLocalDateTime(next, 'UTC'))
    await expect.element(page.getByRole('button', { name: '保存日程', exact: true })).toBeEnabled()
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1700))
    })
    expect(document.querySelector('[role="dialog"] time')).toBeNull()
    await expect.element(page.getByRole('button', { name: '保存日程', exact: true })).toBeDisabled()
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

test('new schedules use the local IANA zone and existing schedules retain their zone with a shared-rule preview', async () => {
  const record = createDailyScheduleRecord('daily', 'Review', { time: '09:00:00', time_zone: 'Europe/London' }, Date.now(), 'Daily review')
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, tasks: [{ projectId: scope.projectId, sessionId: scope.conversationId, record, status: 'active', deliveries: [], earlierRecordsPruned: false }] }),
  })
  const session = {
    id: scope.conversationId,
    projectId: scope.projectId,
    rootTaskId: 'task',
    taskId: 'task',
    taskVersion: 1,
    title: 'Session',
    titleSource: 'manual' as const,
    pinned: false,
    archived: false,
    order: 1,
    updatedAt: 1,
    observed: '',
    seen: '',
    local: true,
    draft: false,
    blank: false,
    status: '',
    completion: '',
    unread: false,
    needsAttention: false,
  }
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot: { ...workbenchSnapshot(scope, 1), sessions: { revision: 1, sort: 'recent', entries: [session] } } })
      fixture.root.render(
        <MemoryRouter>
          <SchedulesContent scope={scope} sessionId={scope.conversationId} close={() => {}} />
        </MemoryRouter>,
      )
    })
    await clickButton('新建日程')
    await act(async () => {
      await page.getByRole('combobox', { name: '定时规则' }).click()
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250))
    })
    await act(async () => {
      await page.getByRole('option', { name: '每天', exact: true }).click()
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250))
    })
    await settleBrowserTest()
    expect(document.querySelector<HTMLInputElement>('#schedule-zone')!.value).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone)
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain('本机时间')
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300))
    })
    expect(getComputedStyle(document.querySelector('[role="dialog"]')!).pointerEvents).toBe('auto')
    await act(async () => {
      await page.getByText('取消', { exact: true }).click()
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300))
    })
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    await clickButton('编辑日程')
    expect(document.querySelector<HTMLInputElement>('#schedule-zone')!.value).toBe('Europe/London')
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain('日程时区 Europe/London')
  } finally {
    await fixture.dispose()
  }
})
