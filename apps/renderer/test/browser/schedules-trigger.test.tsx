import { act } from 'react'
import { MemoryRouter } from 'react-router'
import { expect, test } from 'vitest'
import { toast } from 'sonner'
import type { AutomationApiView } from '@workspace/shared/shell'
import type { ScheduleTask } from '@workspace/shared/schedules'
import { AppToaster } from '../../src/app/app-toaster.tsx'
import { SchedulesContent } from '../../src/automation/schedules-dialog.tsx'
import { useLocalView } from '../../src/app/local-state.ts'
import { useWorkbench } from '../../src/workbench/workbench-state.ts'
import { localSnapshot, mountBrowserTest, settleBrowserTest, workbenchSnapshot } from './fixture.tsx'
import '../../src/styles/globals.css'

const scope = { scopeId: 'schedule-trigger', generation: 'one', projectId: 'project', conversationId: 'session', taskId: 'task' }
const route = {
  provider: 'local',
  model: 'm1',
  baseURL: 'https://local.invalid/v1',
  api: 'openai-completions' as const,
  summary: { provider: 'local', model: 'm1', baseURL: 'https://local.invalid/v1', api: 'openai-completions' as const },
}
const task = (overrides: Partial<ScheduleTask> = {}): ScheduleTask => ({
  projectId: scope.projectId,
  target: { kind: 'new-session', model: { provider: 'local', model: 'm1' }, route, networkAllowlist: [] },
  record: { id: 'schedule-one', title: 'Daily schedule', prompt: 'Prompt', kind: 'every', everySeconds: 60, scheduledAt: '2026-01-01T00:00:00.000Z' },
  completedRuns: 0,
  status: 'active',
  deliveries: [],
  earlierRecordsPruned: false,
  runs: [],
  ...overrides,
})
const view = (overrides: Partial<AutomationApiView> = {}): AutomationApiView => ({
  revision: 1,
  enabled: true,
  port: 4789,
  running: true,
  boundPort: 4789,
  tokenConfigured: true,
  tokenHint: '••••1234',
  ...overrides,
})
const setSnapshot = (): void => {
  useLocalView.setState({
    snapshot: localSnapshot(scope, {
      projects: [
        {
          id: scope.projectId,
          name: 'Schedule Project',
          folder: { grantId: 'grant', name: 'Schedule Project', path: '/tmp/schedule-project' },
          permissions: { fileAccess: true },
          networkAllowlist: [],
          files: [],
          grants: [{ id: 'grant', name: 'Schedule Project', active: true }],
        },
      ],
    }),
    projectAccess: {},
    accessKey: '{}',
    busy: false,
    error: null,
  })
  useWorkbench.setState({ snapshot: workbenchSnapshot(scope, 1) })
}
const renderSchedules = async (fixture: ReturnType<typeof mountBrowserTest>): Promise<void> => {
  await settleBrowserTest(() => {
    toast.dismiss()
    setSnapshot()
    fixture.root.render(
      <>
        <MemoryRouter>
          <SchedulesContent scope={scope} projectId={scope.projectId} close={() => {}} />
        </MemoryRouter>
        <AppToaster />
      </>,
    )
  })
}
const openTrigger = async (title: string): Promise<HTMLElement> => {
  await act(async () => {
    const card = document.querySelector<HTMLElement>(`[data-schedule-id="${title}"]`) ?? document.body
    const trigger = [...card.querySelectorAll<HTMLElement>('[data-disclosure] [data-slot="collapsible-trigger"]')].find((node) => node.textContent?.includes('外部触发'))!
    trigger.click()
  })
  await settleBrowserTest()
  return document.body
}

test('schedule detail copies a loopback trigger command with ids, payload example and token placeholder when running', async () => {
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [task()] }),
    getAutomationApi: async () => view(),
  })
  const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  let clipboardFail = false
  const copied: string[] = []
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: async (text: string): Promise<void> => {
        if (clipboardFail) throw new Error('clipboard denied')
        copied.push(text)
      },
    },
  })
  try {
    await renderSchedules(fixture)
    const body = await openTrigger('schedule-one')
    expect(body.textContent).toContain('外部触发')
    expect(body.textContent).not.toContain('外部触发 ·')
    const code = body.querySelector('pre')?.textContent ?? ''
    expect(code).toContain("curl -X POST 'http://127.0.0.1:4789/v1/projects/project/schedules/schedule-one/run'")
    expect(code).toContain('Authorization: Bearer $TWILIGHT_TOKEN')
    expect(code).toContain('Content-Type: application/json')
    expect(code).toContain('"input"')
    expect(body.textContent).toContain('$TWILIGHT_TOKEN 请替换为设置页保存的令牌')
    expect(body.textContent).not.toContain('••••1234')

    await act(async () => {
      await document.querySelectorAll<HTMLButtonElement>('button[aria-label^="复制触发命令"]')[0]!.click()
    })
    await settleBrowserTest()
    expect(copied).toEqual([code])
    await expect.poll(() => document.querySelector('[data-sonner-toast][data-type="success"]')?.textContent ?? '').toContain('已复制触发命令。')
    expect([...body.querySelectorAll('p[role="status"]')].some((node) => node.textContent?.includes('已复制触发命令。'))).toBe(false)
    expect([...body.querySelectorAll('[role="alert"]')].some((node) => node.textContent?.includes('复制失败'))).toBe(false)

    clipboardFail = true
    await act(async () => {
      await document.querySelectorAll<HTMLButtonElement>('button[aria-label^="复制触发命令"]')[0]!.click()
    })
    await settleBrowserTest()
    await expect.poll(() => document.querySelector('[data-sonner-toast][data-type="error"]')?.textContent ?? '').toContain('复制失败，请手动选择命令并复制。')
    expect([...body.querySelectorAll('p[role="alert"]')].some((node) => node.textContent?.includes('复制失败，请手动选择命令并复制。'))).toBe(false)

    Reflect.deleteProperty(navigator, 'clipboard')
    await act(async () => {
      await document.querySelectorAll<HTMLButtonElement>('button[aria-label^="复制触发命令"]')[0]!.click()
    })
    await settleBrowserTest()
    await expect.poll(() => document.querySelector('[data-sonner-toast][data-type="error"]')?.textContent ?? '').toContain('复制失败，请手动选择命令并复制。')
    expect([...body.querySelectorAll('p[role="alert"]')].some((node) => node.textContent?.includes('复制失败，请手动选择命令并复制。'))).toBe(false)
  } finally {
    toast.dismiss()
    if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard)
    else Reflect.deleteProperty(navigator, 'clipboard')
    await fixture.dispose()
  }
})

test('schedule detail shows short unavailable states with a disabled copy action when the trigger interface is disabled or not running', async () => {
  const cases: { getAutomationApi: () => Promise<AutomationApiView>; task?: ScheduleTask; status: string; hint: string }[] = [
    {
      getAutomationApi: async () => view({ enabled: false, running: false, boundPort: null }),
      status: '已停用',
      hint: '本机触发接口已停用，可在“执行与运行 → 本机触发接口”启用。',
    },
    {
      getAutomationApi: async () => view({ running: false, boundPort: null }),
      status: '未运行',
      hint: '本机触发接口未运行，请检查令牌或端口。',
    },
    {
      getAutomationApi: async (): Promise<AutomationApiView> => {
        throw new Error('bridge unavailable')
      },
      status: '状态不可用',
      hint: '本机触发接口状态不可用。',
    },
    {
      getAutomationApi: async () => view(),
      task: task({ status: 'inactive' }),
      status: '日程已停用',
      hint: '日程已停用，不能通过本机触发接口运行。',
    },
    {
      getAutomationApi: async () => view(),
      task: task({
        pendingLaunch: { runId: 'run-pending', source: 'timer', occurrenceAt: '2026-01-01T00:00:00.000Z', startedAt: '2026-01-01T00:00:01.000Z' },
      }),
      status: '日程正在启动',
      hint: '日程正在启动，暂不能触发。',
    },
  ]
  for (const scenario of cases) {
    const fixture = mountBrowserTest({
      getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [scenario.task ?? task()] }),
      getAutomationApi: scenario.getAutomationApi,
    })
    try {
      await renderSchedules(fixture)
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
      })
      await settleBrowserTest()
      const body = await openTrigger('schedule-one')
      expect(body.textContent).toContain(`外部触发 · ${scenario.status}`)
      expect(body.textContent).toContain(scenario.hint)
      expect(body.querySelector('pre')).toBeNull()
      const copy = [...body.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim() === '复制触发命令')
      expect(copy?.disabled).toBe(true)
    } finally {
      await fixture.dispose()
    }
  }
})
