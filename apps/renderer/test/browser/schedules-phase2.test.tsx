import { act } from 'react'
import { MemoryRouter } from 'react-router'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { toast } from 'sonner'
import { cdp, page } from 'vitest/browser'
import { AppToaster } from '../../src/app/app-toaster.tsx'
import type { ScheduleDirectory, ScheduleEventTargetWish, ScheduleEventTrigger, ScheduleHistoryRecord, ScheduleNewSessionTarget, SchedulePolicy, ScheduleTask } from '@workspace/shared/schedules'
import { formatScheduleLocalDateTime } from '@workspace/shared/schedules'
import type { SessionEntry } from '@workspace/shared/sessions'
import { SchedulesContent } from '../../src/automation/schedules-dialog.tsx'
import { ScheduleEventTriggerEditor } from '../../src/automation/schedule-event-trigger-editor.tsx'
import { useLocalView } from '../../src/app/local-state.ts'
import { clearWorkbench, useWorkbench } from '../../src/workbench/workbench-state.ts'
import { clickButton as baseClickButton, localSnapshot, mountBrowserTest, settleBrowserTest, workbenchSnapshot } from './fixture.tsx'
import '../../src/styles/globals.css'

const animationStyleId = 'schedules-phase2-disable-radix-animations'
beforeAll(() => {
  const style = document.createElement('style')
  style.id = animationStyleId
  style.textContent = '[data-slot="dialog-content"], [data-slot="dialog-overlay"], [data-slot="select-content"] { animation: none !important; transition: none !important; }'
  document.head.append(style)
})
afterAll(() => {
  document.getElementById(animationStyleId)?.remove()
})

const scope = { scopeId: 'schedule-phase2', generation: 'one', projectId: 'project', conversationId: 'session', taskId: 'task' }
const route: ScheduleNewSessionTarget['route'] = {
  provider: 'local',
  model: 'm1',
  baseURL: 'https://local.invalid/v1',
  api: 'openai-completions',
  summary: { provider: 'local', model: 'm1', baseURL: 'https://local.invalid/v1', api: 'openai-completions' },
}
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
const resultSession: SessionEntry = { ...session, id: 'result-session', projectId: scope.projectId, rootTaskId: 'result-task', taskId: 'result-task', title: 'Result Session', order: 2 }
const projectRow = (id: string, name: string, path: string) => ({
  id,
  name,
  folder: { grantId: `grant-${id}`, name, path },
  permissions: { fileAccess: true },
  networkAllowlist: [],
  files: [],
  grants: [{ id: `grant-${id}`, name, active: true }],
})
const modelCatalog = (ids: string[]) => {
  const models = ids.map((id) => ({ id, name: id.toUpperCase(), contextWindow: 100000, maxTokens: 1024, input: ['text' as const], reasoning: false }))
  return {
    selection: { provider: 'local', model: ids[0] ?? 'm1' },
    providers: [
      {
        id: 'local',
        name: 'Local',
        baseURL: 'https://local.invalid/v1',
        api: 'openai-completions' as const,
        models,
        hasKey: true,
        catalog: { revision: 0, status: 'ready' as const, updatedAt: 1, error: null, models },
      },
    ],
  }
}
const setLocalSnapshot = (projects: ReturnType<typeof projectRow>[], modelIds = ['m1']): void => {
  useLocalView.setState({
    snapshot: localSnapshot(scope, { projects, models: modelCatalog(modelIds) }),
    projectAccess: {},
    accessKey: '{}',
    busy: false,
    error: null,
  })
}
const setSessions = (entries: SessionEntry[]): void => {
  useWorkbench.setState({ snapshot: { ...workbenchSnapshot(scope, 1), sessions: { revision: 1, sort: 'recent', projectSorts: {}, entries } } })
}
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const runningAnimations = (): Animation[] => document.getAnimations().filter((animation) => animation.playState === 'running')
const waitUntil = async (predicate: () => boolean, label: string): Promise<void> => {
  await act(async () => {
    const deadline = Date.now() + 5000
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error(`等待超时：${label}`)
      await wait(10)
    }
    const animationDeadline = Date.now() + 3000
    while (runningAnimations().length && Date.now() < animationDeadline) await wait(10)
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    await wait(0)
    await wait(20)
  })
}
const flushRadix = async (): Promise<void> => waitUntil(() => true, 'Radix 动画结束')
const clickButton = async (name: string | RegExp): Promise<void> => {
  await baseClickButton(name)
  await flushRadix()
}
const fill = async (name: string, value: string): Promise<void> => {
  await act(async () => {
    await page.getByLabelText(name, { exact: true }).fill(value)
  })
}
const openSelect = async (combobox: string): Promise<string[]> => {
  await act(async () => {
    await page.getByRole('combobox', { name: combobox }).click()
  })
  await waitUntil(() => document.querySelector('[data-slot="select-content"][data-state="open"] [role="option"]') !== null, `${combobox} 下拉框打开`)
  return [...document.querySelectorAll('[data-slot="select-content"][data-state="open"] [role="option"]')].map((node) => node.textContent?.trim() ?? '')
}
const chooseOption = async (option: string): Promise<void> => {
  await act(async () => {
    await page.getByRole('option', { name: option, exact: true }).click()
  })
  await waitUntil(() => document.querySelector('[data-slot="select-content"][data-state="open"]') === null, '下拉框关闭')
}
const choose = async (combobox: string, option: string): Promise<void> => {
  await openSelect(combobox)
  await chooseOption(option)
}
const clickWithin = async (selector: string, buttonName: string): Promise<void> => {
  await act(async () => {
    const root = document.querySelector<HTMLElement>(selector)
    const button = [...(root?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find((node) => node.textContent?.trim() === buttonName)
    if (!button) throw new Error(`未找到按钮：${buttonName}`)
    button.click()
  })
  await settleBrowserTest()
  await flushRadix()
}
const clickTab = async (name: string): Promise<void> => {
  await act(async () => {
    await page.getByRole('tab', { name }).click()
  })
  await settleBrowserTest()
  await flushRadix()
}
const buttonsWithin = (selector: string): HTMLButtonElement[] => [...(document.querySelector(selector)?.querySelectorAll<HTMLButtonElement>('button') ?? [])]
type HistoryPage = { revision: number; records: ScheduleHistoryRecord[]; nextCursor?: string; unreadCount: number }
const submitDialog = async (): Promise<void> => {
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')!.click()
  })
  await waitUntil(() => document.querySelector('[role="dialog"]') === null, '编辑器对话框关闭')
}
const renderApp = (fixture: ReturnType<typeof mountBrowserTest>, options: { sessionId?: string; withToaster?: boolean } = {}): void => {
  const content = (
    <MemoryRouter>
      <SchedulesContent scope={scope} projectId={scope.projectId} sessionId={options.sessionId} close={() => {}} />
    </MemoryRouter>
  )
  fixture.root.render(
    options.withToaster ? (
      <>
        {content}
        <AppToaster />
      </>
    ) : (
      content
    ),
  )
}
const openHistory = async (): Promise<void> => clickTab('收件箱 / 运行历史')

test('rrule editor validates and previews rules, enforces read-only worktree restriction and sends worktree cleanup days', async () => {
  const creates: unknown[] = []
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [] }),
    createSchedule: async (input) => {
      creates.push(input)
      return undefined as never
    },
  })
  try {
    await settleBrowserTest(() => {
      setSessions([session])
      setLocalSnapshot([projectRow(scope.projectId, 'Schedule Project', '/tmp/schedule-project')])
      renderApp(fixture)
    })
    await clickButton('新建日程')
    await choose('日程目标', '新建会话')
    await fill('日程名称', 'RRULE Schedule')
    await fill('投递内容', 'Prompt')
    await choose('定时规则', 'RRULE 高级规则')
    await fill('RRULE 表达式', 'FREQ=SECONDLY')
    await settleBrowserTest()
    expect(document.querySelector('[role="dialog"] [role="status"]')?.textContent).toContain('SECONDLY')
    await act(async () => {
      await expect.element(page.getByRole('button', { name: '保存日程', exact: true })).toBeDisabled()
    })
    await fill('RRULE 表达式', 'FREQ=WEEKLY;BYDAY=MO,WE;BYHOUR=9;BYMINUTE=0')
    await fill('时区（UTC 或 IANA 名称）', 'UTC')
    await settleBrowserTest()
    expect(document.querySelector('[role="dialog"] [role="status"]')?.textContent).toContain('预计下次')

    const policyOptions = await openSelect('执行策略')
    expect(policyOptions).toEqual(['继承默认', '无人值守：只读 + 不询问', '无人值守：工作区写入 + 不询问'])
    await chooseOption('无人值守：只读 + 不询问')
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('需要逐次确认的操作会被拒绝而不是挂起')
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('不会自动批准高风险操作')
    expect(document.querySelector<HTMLButtonElement>('#schedule-worktree-enabled')?.disabled).toBe(true)
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('只读执行策略不能使用 Worktree')
    await act(async () => {
      document.querySelector<HTMLElement>('#schedule-worktree-enabled')!.click()
    })
    await settleBrowserTest()
    expect(document.querySelector('#schedule-worktree-repository')).toBeNull()

    await choose('执行策略', '无人值守：工作区写入 + 不询问')
    await act(async () => {
      document.querySelector<HTMLElement>('#schedule-worktree-enabled')!.click()
    })
    await settleBrowserTest()
    expect(document.querySelector<HTMLInputElement>('#schedule-worktree-repository')?.value).toBe('/tmp/schedule-project')
    await fill('Worktree 起点（ref）', 'main')
    await fill('Worktree 清理天数（1-90，可留空）', '3')
    await choose('执行策略', '无人值守：只读 + 不询问')
    expect(document.querySelector<HTMLButtonElement>('#schedule-worktree-enabled')?.disabled).toBe(true)
    expect(document.querySelector('#schedule-worktree-repository')).toBeNull()
    expect(document.querySelector('#schedule-worktree-enabled')?.getAttribute('data-state')).toBe('unchecked')
    await choose('执行策略', '无人值守：工作区写入 + 不询问')
    await act(async () => {
      document.querySelector<HTMLElement>('#schedule-worktree-enabled')!.click()
    })
    await settleBrowserTest()
    await fill('Worktree 起点（ref）', 'main')
    await fill('Worktree 清理天数（1-90，可留空）', '3')
    await submitDialog()
    expect(creates).toHaveLength(1)
    expect(creates[0]).toMatchObject({
      projectId: scope.projectId,
      target: {
        kind: 'new-session',
        model: { provider: 'local', model: 'm1' },
        executionPolicy: { permissionPreset: 'workspace-write', approvalPolicy: 'never' },
        worktree: { repository: '/tmp/schedule-project', from: 'main', cleanupAfterDays: 3 },
      },
      request: {
        title: 'RRULE Schedule',
        prompt: 'Prompt',
        rrule: {
          expression: 'FREQ=WEEKLY;BYDAY=MO,WE;BYHOUR=9;BYMINUTE=0',
          time_zone: 'UTC',
          start_at: { time_zone: 'UTC' },
        },
      },
    })
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

test('editing a legacy read-only worktree target warns and blocks saving', async () => {
  const legacyTask: ScheduleTask = {
    projectId: scope.projectId,
    target: {
      kind: 'new-session',
      model: { provider: 'local', model: 'm1' },
      route,
      worktree: { repository: '/tmp/repo', from: 'main' },
      executionPolicy: { permissionPreset: 'read-only', approvalPolicy: 'never' },
      networkAllowlist: [],
    },
    record: { id: 'legacy-readonly', title: 'Legacy Readonly Worktree', prompt: 'Prompt', kind: 'at', scheduledAt: '2026-02-01T00:00:00.000Z' },
    completedRuns: 0,
    status: 'active',
    deliveries: [],
    earlierRecordsPruned: false,
    runs: [],
  }
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [legacyTask] }),
  })
  try {
    await settleBrowserTest(() => {
      setSessions([session])
      setLocalSnapshot([projectRow(scope.projectId, 'Schedule Project', '/tmp/schedule-project')])
      renderApp(fixture)
    })
    await clickButton(/^编辑日程 /)
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('只读执行策略不能使用 Worktree')
    await act(async () => {
      await expect.element(page.getByRole('button', { name: '保存日程', exact: true })).toBeDisabled()
    })
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

const sessionTask = (
  record: ScheduleTask['record'],
  overrides: Partial<Pick<ScheduleTask, 'status' | 'runs' | 'target' | 'pendingLaunch' | 'policy' | 'completedRuns' | 'retryState'>> = {},
): ScheduleTask => ({
  projectId: scope.projectId,
  target: { kind: 'session', sessionId: scope.conversationId },
  record,
  completedRuns: 0,
  status: 'active',
  deliveries: [],
  earlierRecordsPruned: false,
  runs: [],
  ...overrides,
})

test('active schedules run now, pending launches disable actions and recurring session schedules pause and reconfirm', async () => {
  const runInputs: unknown[] = []
  const paused: unknown[] = []
  const reconfirmed: unknown[] = []
  const activeRecurring = sessionTask({ id: 'session-active', title: 'Active Session', prompt: 'Prompt', kind: 'every', everySeconds: 60, scheduledAt: '2026-02-01T00:00:00.000Z' })
  const pausedRecurring = sessionTask(
    { id: 'session-paused', title: 'Paused Session', prompt: 'Prompt', kind: 'every', everySeconds: 60, scheduledAt: '2026-01-01T00:00:00.000Z' },
    { status: 'inactive' },
  )
  const inactiveOneShot = sessionTask({ id: 'session-once', title: 'Finished Once', prompt: 'Prompt', kind: 'at', scheduledAt: '2025-12-31T00:00:00.000Z' }, { status: 'inactive' })
  const pendingRecurring = sessionTask(
    { id: 'session-pending', title: 'Pending Session', prompt: 'Prompt', kind: 'every', everySeconds: 60, scheduledAt: '2026-02-01T00:00:00.000Z' },
    { pendingLaunch: { runId: 'pending-run', source: 'timer', occurrenceAt: '2026-02-01T00:00:00.000Z', startedAt: '2026-02-01T00:00:01.000Z' } },
  )
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [activeRecurring, pausedRecurring, inactiveOneShot, pendingRecurring] }),
    runSchedule: async (input) => {
      runInputs.push(input)
      return {
        runId: 'run-now',
        source: 'manual',
        occurrenceAt: '2026-02-01T00:00:00.000Z',
        startedAt: '2026-02-01T00:00:01.000Z',
        status: 'launched',
      }
    },
    pauseSchedule: async (input) => {
      paused.push(input)
      return activeRecurring.record
    },
    reconfirmSchedule: async (input) => {
      reconfirmed.push(input)
      return pausedRecurring.record
    },
  })
  try {
    await settleBrowserTest(() => {
      setSessions([session])
      setLocalSnapshot([projectRow(scope.projectId, 'Schedule Project', '/tmp/schedule-project')])
      renderApp(fixture)
    })
    await clickWithin('[data-schedule-id="session-active"]', '立即运行')
    expect(runInputs).toEqual([{ ...scope, projectId: scope.projectId, id: activeRecurring.record.id }])
    await clickWithin('[data-schedule-id="session-active"]', '暂停日程')
    expect(paused).toEqual([{ ...scope, projectId: scope.projectId, id: activeRecurring.record.id }])
    await clickWithin('[data-schedule-id="session-paused"]', '重新确认并启用')
    expect(reconfirmed).toEqual([
      {
        ...scope,
        projectId: scope.projectId,
        request: { id: pausedRecurring.record.id, expected: { record: pausedRecurring.record, target: pausedRecurring.target } },
      },
    ])
    expect(document.querySelector('[data-schedule-id="session-once"]')?.textContent).toContain('一次性日程已停用，无法恢复；可重新创建日程。')

    const pendingButtons = buttonsWithin('[data-schedule-id="session-pending"]')
    for (const label of ['立即运行', '暂停日程', '编辑日程', '删除日程']) {
      const button = pendingButtons.find((node) => node.textContent?.trim() === label)
      expect(button, `pending button ${label}`).toBeDefined()
      expect(button!.disabled).toBe(true)
      expect(button!.getAttribute('aria-label')).toContain('Pending Session')
    }
    expect(document.querySelector('[data-schedule-id="session-pending"]')?.textContent).toContain('正在启动结果会话，暂不能运行、暂停、编辑或删除。')
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

const historyRecord = (input: Omit<Partial<ScheduleHistoryRecord>, 'runId' | 'title'> & { runId: string; title: string }): ScheduleHistoryRecord => {
  const originKind = input.originKind ?? 'schedule'
  return {
    projectId: scope.projectId,
    originKind,
    source: 'timer',
    startedAt: '2026-01-01T00:00:00.000Z',
    status: 'launched',
    ...(originKind === 'schedule' ? { scheduleId: input.scheduleId ?? 'sched-1' } : { eventTriggerId: input.eventTriggerId ?? 'trigger-1' }),
    ...input,
  }
}

test('schedule inbox paginates, tracks server unread state, archives, opens results and cleans worktrees with blocked reasons', async () => {
  let records: ScheduleHistoryRecord[] = [
    historyRecord({
      runId: 'r1',
      title: 'Failed Run',
      source: 'timer',
      finishedAt: '2026-01-01T00:00:05.000Z',
      status: 'failed',
      reason: '模型失败',
      detail: '失败详情',
      taskId: 'result-task',
      sessionId: 'result-session',
      worktree: { path: '/tmp/wt', cleanupAfterDays: 5 },
      worktreeCleanupState: 'blocked',
      worktreeCleanupReason: '目录被锁定',
    }),
    historyRecord({
      runId: 'r2',
      title: 'Launched Run',
      source: 'manual',
      finishedAt: '2026-01-01T00:00:06.000Z',
      status: 'launched',
      taskId: 'missing-task',
      sessionId: 'missing-session',
    }),
    historyRecord({
      runId: 'r3',
      title: 'Read Run',
      source: 'timer',
      finishedAt: '2026-01-01T00:00:07.000Z',
      status: 'launched',
      readAt: '2026-01-01T00:01:00.000Z',
    }),
    historyRecord({
      runId: 'r4',
      originKind: 'event-trigger',
      eventTriggerId: 'trigger-1',
      title: 'Skipped Trigger',
      source: 'mcp-event',
      finishedAt: '2026-01-01T00:00:08.000Z',
      status: 'skipped',
      reason: '重叠跳过',
    }),
  ]
  const listInputs: { archived?: boolean; unread?: boolean; cursor?: string; limit?: number; projectId?: string }[] = []
  const updates: { runId: string; action: string }[] = []
  const cleanups: unknown[] = []
  const listPage = (input: { archived?: boolean; unread?: boolean; scheduleId?: string; eventTriggerId?: string; projectId: string }) => {
    const matching = records.filter(
      (record) =>
        record.projectId === input.projectId &&
        (input.archived === undefined || (record.archivedAt !== undefined) === input.archived) &&
        (!input.scheduleId || record.scheduleId === input.scheduleId) &&
        (!input.eventTriggerId || record.eventTriggerId === input.eventTriggerId),
    )
    const unreadCount = matching.filter((record) => record.readAt === undefined).length
    const filtered = input.unread === undefined ? matching : matching.filter((record) => (record.readAt === undefined) === input.unread)
    return { filtered, unreadCount }
  }
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [] }),
    listScheduleRuns: async (input) => {
      listInputs.push(input)
      const { filtered, unreadCount } = listPage(input)
      if (input.cursor === 'cursor-2') {
        return {
          revision: 1,
          records: [records.find((record) => record.runId === 'r4')!, records.find((record) => record.runId === 'r3')!],
          unreadCount,
        }
      }
      return {
        revision: 1,
        records: filtered.filter((record) => record.runId !== 'r4'),
        nextCursor: 'cursor-2',
        unreadCount,
      }
    },
    updateScheduleRun: async (input) => {
      updates.push({ runId: input.runId, action: input.action })
      const current = records.find((record) => record.runId === input.runId)!
      let next = current
      if (input.action === 'read') next = { ...current, readAt: '2026-01-02T00:00:00.000Z' }
      else if (input.action === 'unread') {
        const { readAt: _readAt, ...rest } = current
        next = rest
      } else if (input.action === 'archive') next = { ...current, archivedAt: '2026-01-02T00:00:00.000Z' }
      else {
        const { archivedAt: _archivedAt, ...rest } = current
        next = rest
      }
      records = records.map((record) => (record.runId === input.runId ? next : record))
      return next
    },
    cleanupScheduleWorktree: async (input) => {
      cleanups.push(input)
      records = records.map((record) => (record.runId === input.runId ? { ...record, worktreeCleanupState: 'removed' } : record))
      return true
    },
  })
  try {
    await settleBrowserTest(() => {
      setSessions([session, resultSession])
      setLocalSnapshot([projectRow(scope.projectId, 'Schedule Project', '/tmp/schedule-project')])
      renderApp(fixture)
    })
    await openHistory()
    await act(async () => {
      await expect.poll(() => document.querySelector('[data-schedule-run-id="r1"]')).not.toBeNull()
    })
    expect(listInputs[0]).toMatchObject({ scopeId: scope.scopeId, generation: scope.generation, projectId: scope.projectId, archived: false, limit: 30 })
    expect(listInputs[0]).not.toHaveProperty('cursor')
    const bodyText = (): string => document.body.textContent ?? ''
    expect(bodyText()).toContain('[定时 · 启动失败]')
    expect(bodyText()).toContain('模型失败')
    expect(bodyText()).toContain('失败详情')
    expect(bodyText()).toContain('清理受阻：目录被锁定')
    await act(async () => {
      await expect.element(page.getByRole('button', { name: /打开结果会话 · Result Session/ })).toBeEnabled()
    })
    await act(async () => {
      await expect.element(page.getByRole('button', { name: /结果会话不可用 Launched Run/ })).toBeDisabled()
    })
    expect([...document.querySelectorAll('[data-slot="badge"]')].map((node) => node.textContent)).toContain('未读 3')

    await clickWithin('[data-schedule-run-id="r1"]', '清理工作区')
    expect(cleanups).toEqual([{ scopeId: scope.scopeId, generation: scope.generation, projectId: scope.projectId, runId: 'r1', taskId: 'result-task' }])
    await act(async () => {
      await expect.poll(() => document.querySelector('[data-schedule-run-id="r1"]')?.textContent).toContain('工作区已清理')
    })
    expect(buttonsWithin('[data-schedule-run-id="r1"]').some((button) => button.textContent?.trim() === '清理工作区')).toBe(false)

    await clickWithin('[data-schedule-run-id="r1"]', '标为已读')
    expect(updates[0]).toEqual({ runId: 'r1', action: 'read' })
    await act(async () => {
      await expect.poll(() => document.querySelector('[data-schedule-run-id="r1"] [data-slot="badge"]')).toBeNull()
    })

    await clickButton('加载更多')
    expect(listInputs.at(-1)).toMatchObject({ cursor: 'cursor-2', archived: false, limit: 30 })
    await act(async () => {
      await expect.poll(() => document.querySelector('[data-schedule-run-id="r4"]')).not.toBeNull()
    })
    expect(document.querySelectorAll('[data-schedule-run-id="r3"]')).toHaveLength(1)
    expect(bodyText()).toContain('[MCP事件 · 已跳过]')
    expect(bodyText()).toContain('重叠跳过')

    await clickWithin('[data-schedule-run-id="r2"]', '归档')
    expect(updates.at(-1)).toEqual({ runId: 'r2', action: 'archive' })
    expect(document.querySelector('[data-schedule-run-id="r2"]')).toBeNull()
    await choose('归档筛选', '已归档')
    await act(async () => {
      await expect.poll(() => document.querySelector('[data-schedule-run-id="r2"]')).not.toBeNull()
    })
    expect(listInputs.at(-1)).toMatchObject({ archived: true })
    expect(document.querySelector('[data-schedule-run-id="r2"]')?.textContent).toContain('已归档')
    expect([...document.querySelectorAll('button')].find((button) => button.textContent?.trim() === '全部已读')?.disabled).toBe(true)
    expect(document.body.textContent).toContain('“全部已读”作用于当前项目及所选日程/触发器范围内的全部未读记录（包含已归档记录）')
    await clickWithin('[data-schedule-run-id="r2"]', '取消归档')
    expect(updates.at(-1)).toEqual({ runId: 'r2', action: 'unarchive' })
    await act(async () => {
      await expect.poll(() => document.querySelector('[data-schedule-run-id="r2"]')).toBeNull()
    })
    await act(async () => {
      await expect.poll(() => document.body.textContent).toContain('暂无运行历史')
    })
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

test('history uses server unreadCount, unread/schedule/trigger filters and mark-all-read scope', async () => {
  const initialRecords: ScheduleHistoryRecord[] = [
    ...Array.from({ length: 35 }, (_, index) =>
      historyRecord({
        runId: `h-${index}`,
        title: `History Run ${index}`,
        scheduleId: 'sched-1',
        ...(index < 10 ? {} : { readAt: '2026-01-01T00:01:00.000Z' }),
        finishedAt: '2026-01-01T00:00:05.000Z',
      }),
    ),
    historyRecord({
      runId: 'trigger-run',
      title: 'Trigger Run',
      originKind: 'event-trigger',
      eventTriggerId: 'trg-1',
      source: 'mcp-event',
      finishedAt: '2026-01-01T00:00:05.000Z',
    }),
  ]
  let records = [...initialRecords]
  const listInputs: { unread?: boolean; cursor?: string; limit?: number; archived?: boolean; scheduleId?: string; eventTriggerId?: string; projectId?: string }[] = []
  const markAllInputs: unknown[] = []
  const historyTask: ScheduleTask = sessionTask({ id: 'sched-1', title: 'Timed Schedule', prompt: 'Prompt', kind: 'every', everySeconds: 60, scheduledAt: '2026-02-01T00:00:00.000Z' })
  const historyTrigger: ScheduleEventTrigger = {
    id: 'trg-1',
    title: 'Trigger One',
    prompt: 'Prompt',
    projectId: scope.projectId,
    target: { kind: 'session', sessionId: scope.conversationId },
    serverName: 'mcp-one',
    method: 'notifications/message',
    completedRuns: 0,
    status: 'active',
    runs: [],
  }
  const fixture = mountBrowserTest({
    getSchedules: async (input) => ({
      revision: 1,
      eventTriggers: [],
      tasks: input.projectId && input.projectId !== historyTask.projectId ? [] : [historyTask],
    }),
    getScheduleEventTriggers: async () => ({ revision: 1, eventTriggers: [historyTrigger] }),
    listScheduleRuns: async (input) => {
      listInputs.push(input)
      const matching = records.filter(
        (record) =>
          record.projectId === input.projectId &&
          (input.archived === undefined || (record.archivedAt !== undefined) === input.archived) &&
          (!input.scheduleId || record.scheduleId === input.scheduleId) &&
          (!input.eventTriggerId || record.eventTriggerId === input.eventTriggerId),
      )
      const unreadCount = matching.filter((record) => record.readAt === undefined).length
      const filtered = input.unread === undefined ? matching : matching.filter((record) => (record.readAt === undefined) === input.unread)
      const offset = input.cursor ? Number(input.cursor.replace('cursor-', '')) : 0
      const page = filtered.slice(offset, offset + 30)
      const nextOffset = offset + page.length
      return {
        revision: 1,
        records: page,
        ...(nextOffset < filtered.length ? { nextCursor: `cursor-${nextOffset}` } : {}),
        unreadCount,
      }
    },
    markAllScheduleRunsRead: async (input) => {
      markAllInputs.push(input)
      const matching = records.filter(
        (record) =>
          record.projectId === input.projectId &&
          (!input.scheduleId || record.scheduleId === input.scheduleId) &&
          (!input.eventTriggerId || record.eventTriggerId === input.eventTriggerId) &&
          record.readAt === undefined,
      )
      records = records.map((record) => (matching.some((entry) => entry.runId === record.runId) ? { ...record, readAt: '2026-01-02T00:00:00.000Z' } : record))
      return { updated: matching.length }
    },
  })
  try {
    await settleBrowserTest(() => {
      setSessions([session])
      setLocalSnapshot([projectRow(scope.projectId, 'Schedule Project', '/tmp/schedule-project')])
      renderApp(fixture)
    })
    await openHistory()
    await act(async () => {
      await expect.poll(() => document.querySelector('[data-schedule-run-id="h-0"]')).not.toBeNull()
    })
    expect(listInputs[0]).toMatchObject({ projectId: scope.projectId, archived: false, limit: 30 })
    expect(listInputs[0]).not.toHaveProperty('unread')
    expect(listInputs[0]).not.toHaveProperty('scheduleId')
    expect(listInputs[0]).not.toHaveProperty('eventTriggerId')
    expect(document.querySelectorAll('[data-schedule-run-id]')).toHaveLength(30)
    expect([...document.querySelectorAll('[data-slot="badge"]')].map((node) => node.textContent)).toContain('未读 11')

    await clickButton('加载更多')
    expect(listInputs.at(-1)).toMatchObject({ cursor: 'cursor-30', limit: 30 })
    await act(async () => {
      await expect.poll(() => document.querySelector('[data-schedule-run-id="trigger-run"]')).not.toBeNull()
    })
    expect(document.querySelectorAll('[data-schedule-run-id]')).toHaveLength(36)
    expect([...document.querySelectorAll('[data-slot="badge"]')].map((node) => node.textContent)).toContain('未读 11')

    await choose('未读筛选', '仅未读')
    expect(listInputs.at(-1)).toMatchObject({ unread: true, projectId: scope.projectId })
    await act(async () => {
      await expect.poll(() => document.querySelector('[data-schedule-run-id="h-10"]')).toBeNull()
    })
    await act(async () => {
      await expect.poll(() => document.querySelector('[data-schedule-run-id="h-0"]')).not.toBeNull()
    })
    expect(listInputs.at(-1)).not.toHaveProperty('cursor')
    await choose('未读筛选', '仅已读')
    expect(listInputs.at(-1)).toMatchObject({ unread: false, projectId: scope.projectId })
    expect([...document.querySelectorAll('button')].find((button) => button.textContent?.trim() === '全部已读')?.disabled).toBe(true)
    await act(async () => {
      await expect.poll(() => document.querySelector('[data-schedule-run-id="h-10"]')).not.toBeNull()
    })
    await act(async () => {
      await expect.poll(() => document.querySelector('[data-schedule-run-id="h-0"]')).toBeNull()
    })
    await choose('未读筛选', '全部')
    expect(listInputs.at(-1)).not.toHaveProperty('unread')

    await choose('日程筛选', 'Timed Schedule')
    expect(listInputs.at(-1)).toMatchObject({ scheduleId: 'sched-1' })
    await act(async () => {
      await expect.poll(() => [...document.querySelectorAll('[data-slot="badge"]')].map((node) => node.textContent)).toContain('未读 10')
    })
    await clickButton('全部已读')
    expect(markAllInputs[0]).toEqual({ scopeId: scope.scopeId, generation: scope.generation, projectId: scope.projectId, scheduleId: 'sched-1' })
    await act(async () => {
      await expect.poll(() => [...document.querySelectorAll('[data-slot="badge"]')].map((node) => node.textContent)).toContain('未读 0')
    })

    await choose('日程筛选', '全部日程')
    await choose('事件触发器筛选', 'Trigger One')
    expect(listInputs.at(-1)).toMatchObject({ eventTriggerId: 'trg-1', archived: false })
    expect(listInputs.at(-1)).not.toHaveProperty('scheduleId')
    await act(async () => {
      await expect.poll(() => [...document.querySelectorAll('[data-slot="badge"]')].map((node) => node.textContent)).toContain('未读 1')
    })
    await clickButton('全部已读')
    expect(markAllInputs[1]).toEqual({ scopeId: scope.scopeId, generation: scope.generation, projectId: scope.projectId, eventTriggerId: 'trg-1' })
    await act(async () => {
      await expect.poll(() => [...document.querySelectorAll('[data-slot="badge"]')].map((node) => node.textContent)).toContain('未读 0')
    })
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

test('history discards stale load-more responses and keeps loaded records when refresh fails', async () => {
  const fresh = historyRecord({ runId: 'fresh-1', title: 'Fresh Run', finishedAt: '2026-01-01T00:00:05.000Z' })
  const archived = historyRecord({ runId: 'archived-1', title: 'Archived Run', archivedAt: '2026-01-02T00:00:00.000Z', readAt: '2026-01-02T00:00:00.000Z' })
  const stale = historyRecord({ runId: 'stale-1', title: 'Stale Run', finishedAt: '2026-01-01T00:00:05.000Z' })
  const listInputs: { archived?: boolean; cursor?: string }[] = []
  let resolveStale: ((output: HistoryPage) => void) | undefined
  let fail = false
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [] }),
    listScheduleRuns: async (input) => {
      listInputs.push(input)
      if (fail) throw new Error('历史读取失败')
      if (input.cursor === 'stale-cursor') {
        return new Promise<HistoryPage>((resolve) => {
          resolveStale = resolve
        })
      }
      if (input.archived === true) return { revision: 1, records: [archived], unreadCount: 0 }
      return { revision: 1, records: [fresh], nextCursor: 'stale-cursor', unreadCount: 1 }
    },
  })
  try {
    await settleBrowserTest(() => {
      setSessions([session])
      setLocalSnapshot([projectRow(scope.projectId, 'Schedule Project', '/tmp/schedule-project')])
      renderApp(fixture)
    })
    await openHistory()
    await act(async () => {
      await expect.poll(() => document.querySelector('[data-schedule-run-id="fresh-1"]')).not.toBeNull()
    })
    await act(async () => {
      await expect.poll(() => [...document.querySelectorAll('[data-slot="badge"]')].map((node) => node.textContent)).toContain('未读 1')
    })
    await clickButton('加载更多')
    await act(async () => {
      await expect.poll(() => resolveStale !== undefined).toBe(true)
    })
    await choose('归档筛选', '已归档')
    await act(async () => {
      await expect.poll(() => document.querySelector('[data-schedule-run-id="archived-1"]')).not.toBeNull()
    })
    await act(async () => {
      resolveStale?.({
        revision: 1,
        records: [stale],
        nextCursor: 'bad-cursor',
        unreadCount: 9,
      })
      await wait(0)
    })
    await settleBrowserTest()
    expect(document.querySelector('[data-schedule-run-id="stale-1"]')).toBeNull()
    expect(document.querySelector('[data-schedule-run-id="archived-1"]')).not.toBeNull()
    expect([...document.querySelectorAll('[data-slot="badge"]')].map((node) => node.textContent)).toContain('未读 0')
    expect([...document.querySelectorAll('[data-slot="badge"]')].map((node) => node.textContent)).not.toContain('未读 9')

    fail = true
    await clickButton('刷新历史')
    await act(async () => {
      await expect.poll(() => document.body.textContent).toContain('历史读取失败')
    })
    expect(document.querySelector('[data-schedule-run-id="archived-1"]')).not.toBeNull()
    await act(async () => {
      await expect.element(page.getByRole('button', { name: '重试', exact: true })).toBeVisible()
    })
    expect(listInputs.at(-1)).toMatchObject({ archived: true })
    fail = false
    await clickButton('重试')
    await act(async () => {
      await expect.poll(() => document.body.textContent).not.toContain('历史读取失败')
    })
    expect(document.querySelector('[data-schedule-run-id="archived-1"]')).not.toBeNull()
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

test('history reports refresh progress and hides previous filter results while loading', async () => {
  const initial = historyRecord({ runId: 'refresh-1', title: 'Initial Run', finishedAt: '2026-01-01T00:00:05.000Z' })
  const refreshed = historyRecord({ runId: 'refresh-2', title: 'Refreshed Run', finishedAt: '2026-01-01T00:01:05.000Z' })
  const archived = historyRecord({
    runId: 'archived-loading-1',
    title: 'Archived Run',
    archivedAt: '2026-01-02T00:00:00.000Z',
    readAt: '2026-01-02T00:00:00.000Z',
    finishedAt: '2026-01-01T00:00:05.000Z',
  })
  let hold = false
  let held: { resolve: (page: HistoryPage) => void } | undefined
  const listInputs: { archived?: boolean }[] = []
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [] }),
    listScheduleRuns: async (input) => {
      listInputs.push(input)
      const result: HistoryPage = input.archived === true ? { revision: 1, records: [archived], unreadCount: 0 } : { revision: 1, records: [initial], unreadCount: 1 }
      if (!hold) return result
      return new Promise<HistoryPage>((resolve) => {
        held = { resolve }
      })
    },
  })
  try {
    await settleBrowserTest(() => {
      setSessions([session])
      setLocalSnapshot([projectRow(scope.projectId, 'Schedule Project', '/tmp/schedule-project')])
      renderApp(fixture)
    })
    await openHistory()
    await waitUntil(() => document.querySelector('[data-schedule-run-id="refresh-1"]') !== null, '初始历史加载')

    hold = true
    held = undefined
    await clickButton('刷新历史')
    await waitUntil(() => held !== undefined, '刷新请求发出')
    expect(document.querySelector('[data-schedule-run-id="refresh-1"]')).not.toBeNull()
    const refreshStatus = [...document.querySelectorAll('[role="status"]')].find((node) => node.textContent?.includes('正在刷新运行历史…'))
    expect(refreshStatus).toBeDefined()
    expect(refreshStatus?.getAttribute('aria-busy')).toBe('true')
    expect(document.querySelector('.grid[aria-busy="true"]')).not.toBeNull()
    await act(async () => {
      held!.resolve({ revision: 1, records: [refreshed], unreadCount: 1 })
      await wait(0)
    })
    await waitUntil(() => document.querySelector('[data-schedule-run-id="refresh-2"]') !== null, '刷新历史完成')
    expect(document.querySelector('[data-schedule-run-id="refresh-1"]')).toBeNull()
    expect([...document.querySelectorAll('[role="status"]')].some((node) => node.textContent?.includes('正在刷新运行历史…'))).toBe(false)

    hold = true
    held = undefined
    await choose('归档筛选', '已归档')
    await waitUntil(() => held !== undefined, '筛选请求发出')
    expect(document.querySelector('[data-schedule-run-id="refresh-2"]')).toBeNull()
    expect(document.body.textContent).not.toContain('Refreshed Run')
    const loadingStatus = document.querySelector('[role="status"][aria-label="正在读取运行历史…"]')
    expect(loadingStatus).not.toBeNull()
    expect(loadingStatus?.getAttribute('aria-busy')).toBe('true')
    const loadingBadges = [...document.querySelectorAll('[data-slot="badge"]')].map((node) => node.textContent ?? '')
    expect(loadingBadges.some((text) => text.startsWith('未读'))).toBe(false)
    expect(document.querySelector('[data-slot="skeleton"]')).not.toBeNull()
    await act(async () => {
      held!.resolve({ revision: 1, records: [archived], unreadCount: 0 })
      await wait(0)
    })
    await waitUntil(() => document.querySelector('[data-schedule-run-id="archived-loading-1"]') !== null, '筛选历史加载完成')
    expect(listInputs.at(-1)).toMatchObject({ archived: true })
    expect(document.querySelector('[role="status"][aria-label="正在读取运行历史…"]')).toBeNull()
    expect([...document.querySelectorAll('[data-slot="badge"]')].map((node) => node.textContent)).toContain('未读 0')
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

test('history hides a failed filter error after switching filters and loads the new filter normally', async () => {
  const active = historyRecord({ runId: 'error-active-1', title: 'Active Failure Run', finishedAt: '2026-01-01T00:00:05.000Z' })
  const archived = historyRecord({
    runId: 'error-archived-1',
    title: 'Archived After Failure',
    archivedAt: '2026-01-02T00:00:00.000Z',
    finishedAt: '2026-01-01T00:00:05.000Z',
  })
  let failActive = true
  let holdArchived = false
  let resolveArchived: ((page: HistoryPage) => void) | undefined
  const listInputs: { archived?: boolean }[] = []
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [] }),
    listScheduleRuns: async (input) => {
      listInputs.push(input)
      if (input.archived === true) {
        const page: HistoryPage = { revision: 1, records: [archived], unreadCount: 1 }
        if (!holdArchived) return page
        return new Promise<HistoryPage>((resolve) => {
          resolveArchived = resolve
        })
      }
      if (failActive) throw new Error('当前筛选读取失败')
      return { revision: 1, records: [active], unreadCount: 1 }
    },
  })
  try {
    await settleBrowserTest(() => {
      setSessions([session])
      setLocalSnapshot([projectRow(scope.projectId, 'Schedule Project', '/tmp/schedule-project')])
      renderApp(fixture)
    })
    await openHistory()
    await waitUntil(() => document.body.textContent?.includes('当前筛选读取失败') === true, '初始筛选失败提示')
    await act(async () => {
      await expect.element(page.getByRole('button', { name: '重试', exact: true })).toBeVisible()
    })

    holdArchived = true
    resolveArchived = undefined
    await choose('归档筛选', '已归档')
    await waitUntil(() => resolveArchived !== undefined, '新筛选请求发出')
    expect(document.body.textContent).not.toContain('当前筛选读取失败')
    expect(document.querySelector('[role="alert"]')).toBeNull()
    expect([...document.querySelectorAll('button')].some((button) => button.textContent?.trim() === '重试')).toBe(false)
    expect(document.querySelector('.grid[aria-busy="true"]')).not.toBeNull()
    const loadingBadges = [...document.querySelectorAll('[data-slot="badge"]')].map((node) => node.textContent ?? '')
    expect(loadingBadges.some((text) => text.startsWith('未读'))).toBe(false)
    await act(async () => {
      resolveArchived!({ revision: 1, records: [archived], unreadCount: 1 })
      await wait(0)
    })
    await waitUntil(() => document.querySelector('[data-schedule-run-id="error-archived-1"]') !== null, '归档筛选加载完成')
    expect(document.querySelector('[role="alert"]')).toBeNull()
    expect([...document.querySelectorAll('[data-slot="badge"]')].map((node) => node.textContent)).toContain('未读 1')

    holdArchived = false
    failActive = false
    await choose('归档筛选', '未归档')
    await waitUntil(() => document.querySelector('[data-schedule-run-id="error-active-1"]') !== null, '切回未归档加载完成')
    expect(listInputs.at(-1)).toMatchObject({ archived: false })
    expect(document.querySelector('[role="alert"]')).toBeNull()
    expect([...document.querySelectorAll('[data-slot="badge"]')].map((node) => node.textContent)).toContain('未读 1')
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

test('history ignores a stale record update response after the unread filter changes', async () => {
  let records: ScheduleHistoryRecord[] = [
    historyRecord({
      runId: 'update-stale-1',
      title: 'Filtered Update Run',
      finishedAt: '2026-01-01T00:00:05.000Z',
      readAt: '2026-01-01T00:01:00.000Z',
    }),
  ]
  let resolveUpdate: (() => void) | undefined
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [] }),
    listScheduleRuns: async (input) => {
      const matching = records.filter((record) => record.projectId === input.projectId && (input.archived === undefined || (record.archivedAt !== undefined) === input.archived))
      const unreadCount = matching.filter((record) => record.readAt === undefined).length
      const filtered = input.unread === undefined ? matching : matching.filter((record) => (record.readAt === undefined) === input.unread)
      return { revision: 1, records: filtered, unreadCount }
    },
    updateScheduleRun: async (input) => {
      const current = records.find((record) => record.runId === input.runId)!
      const { readAt: _readAt, ...unread } = current
      records = records.map((record) => (record.runId === input.runId ? unread : record))
      return new Promise<ScheduleHistoryRecord>((resolve) => {
        resolveUpdate = () => resolve(unread)
      })
    },
  })
  try {
    await settleBrowserTest(() => {
      setSessions([session])
      setLocalSnapshot([projectRow(scope.projectId, 'Schedule Project', '/tmp/schedule-project')])
      renderApp(fixture)
    })
    await openHistory()
    await choose('未读筛选', '仅已读')
    await waitUntil(() => document.querySelector('[data-schedule-run-id="update-stale-1"]') !== null, '仅已读筛选加载完成')
    await clickWithin('[data-schedule-run-id="update-stale-1"]', '标为未读')
    await act(async () => {
      await expect.poll(() => resolveUpdate !== undefined).toBe(true)
    })
    await choose('未读筛选', '仅未读')
    await waitUntil(() => buttonsWithin('[data-schedule-run-id="update-stale-1"]').some((button) => button.textContent?.trim() === '标为已读'), '仅未读筛选加载完成')
    expect([...document.querySelectorAll('[data-slot="badge"]')].map((node) => node.textContent)).toContain('未读 1')
    await act(async () => {
      resolveUpdate?.()
      await wait(0)
    })
    await settleBrowserTest()
    expect(document.querySelector('[data-schedule-run-id="update-stale-1"]')).not.toBeNull()
    expect([...document.querySelectorAll('[data-slot="badge"]')].map((node) => node.textContent)).toContain('未读 1')
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

test('worktree cleanup false refreshes history and shows the recorded blocked reason without dropping records', async () => {
  let blocked = false
  const cleanups: unknown[] = []
  const listInputs: unknown[] = []
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [] }),
    listScheduleRuns: async (input) => {
      listInputs.push(input)
      return {
        revision: 1,
        records: [
          historyRecord({
            runId: 'cleanup-blocked',
            title: 'Cleanup Blocked Run',
            finishedAt: '2026-01-01T00:00:05.000Z',
            readAt: '2026-01-01T00:00:06.000Z',
            taskId: 'missing-task',
            sessionId: 'missing-session',
            worktree: { path: '/tmp/blocked-worktree' },
            ...(blocked ? { worktreeCleanupState: 'blocked' as const, worktreeCleanupReason: '目录被占用' } : {}),
          }),
        ],
        unreadCount: 0,
      }
    },
    cleanupScheduleWorktree: async (input) => {
      cleanups.push(input)
      blocked = true
      return false
    },
  })
  try {
    await settleBrowserTest(() => {
      toast.dismiss()
      setSessions([session])
      setLocalSnapshot([projectRow(scope.projectId, 'Schedule Project', '/tmp/schedule-project')])
      renderApp(fixture, { withToaster: true })
    })
    await openHistory()
    await act(async () => {
      await expect.poll(() => document.querySelector('[data-schedule-run-id="cleanup-blocked"]')).not.toBeNull()
    })
    expect(buttonsWithin('[data-schedule-run-id="cleanup-blocked"]').some((button) => button.textContent?.trim() === '清理工作区')).toBe(true)
    await act(async () => {
      await expect.element(page.getByRole('button', { name: /结果会话不可用 Cleanup Blocked Run/ })).toBeDisabled()
    })
    const callsBefore = listInputs.length
    await clickWithin('[data-schedule-run-id="cleanup-blocked"]', '清理工作区')
    expect(cleanups).toEqual([{ scopeId: scope.scopeId, generation: scope.generation, projectId: scope.projectId, runId: 'cleanup-blocked', taskId: 'missing-task' }])
    await act(async () => {
      await expect.poll(() => document.body.textContent).toContain('工作区清理受阻：目录被占用')
    })
    await expect.poll(() => document.querySelector('[data-sonner-toast][data-type="error"]')?.textContent ?? '').toContain('工作区未清理，请查看运行记录中的受阻原因。')
    expect([...document.querySelectorAll('[role="alert"]')].some((node) => node.textContent?.includes('工作区未清理'))).toBe(false)
    expect(document.querySelector('[data-schedule-run-id="cleanup-blocked"]')).not.toBeNull()
    expect(listInputs.length).toBeGreaterThan(callsBefore)
    expect(buttonsWithin('[data-schedule-run-id="cleanup-blocked"]').some((button) => button.textContent?.trim() === '清理工作区')).toBe(true)
  } finally {
    toast.dismiss()
    await fixture.dispose()
    clearWorkbench()
  }
})

const toPersistedTarget = (target: ScheduleEventTargetWish): ScheduleEventTrigger['target'] => {
  if (target.kind === 'session') return target
  const networkAllowlist = target.networkAllowlist ?? (target.kind === 'new-session' ? target.executionPolicy?.networkAllowlist : undefined) ?? []
  return target.kind === 'new-session' ? { ...target, route, networkAllowlist } : { ...target, networkAllowlist }
}
const eventTrigger = (): ScheduleEventTrigger => ({
  id: 'trigger-1',
  title: 'Existing Trigger',
  prompt: 'Existing prompt',
  projectId: scope.projectId,
  target: {
    kind: 'new-session',
    model: { provider: 'local', model: 'm1' },
    route,
    worktree: { repository: '/tmp/repo', from: 'main', cleanupAfterDays: 4 },
    executionPolicy: { permissionPreset: 'workspace-write', approvalPolicy: 'never' },
    networkAllowlist: [],
  },
  serverName: 'mcp-one',
  method: 'notifications/message',
  filter: { level: 'error' },
  status: 'active',
  completedRuns: 0,
  runs: [
    {
      runId: 'trigger-run',
      source: 'mcp-event',
      occurrenceAt: '2025-12-31T23:59:00.000Z',
      startedAt: '2025-12-31T23:59:01.000Z',
      status: 'failed',
      reason: '旧错误',
      detail: '旧详情',
      taskId: 'result-task',
      sessionId: 'result-session',
    },
  ],
})

test('MCP event triggers list, edit, clear filters, validate enabled servers, create and delete through the bridge', async () => {
  let triggers: ScheduleEventTrigger[] = [eventTrigger()]
  const creates: unknown[] = []
  const updates: { clearFilter?: boolean; filter?: unknown; target?: unknown; id?: string }[] = []
  const deletes: unknown[] = []
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [] }),
    getScheduleEventTriggers: async () => ({ revision: 1, eventTriggers: triggers }),
    getMcpSettings: async () => ({
      revision: 1,
      servers: [
        { serverName: 'mcp-one', enabled: true, transport: 'stdio', command: 'npx', args: [], env: {} },
        { serverName: 'mcp-disabled', enabled: false, transport: 'stdio', command: 'npx', args: [], env: {} },
      ],
      secretRefs: [],
      protectedStorage: false,
      connections: [],
    }),
    createScheduleEventTrigger: async (input) => {
      creates.push(input)
      const created: ScheduleEventTrigger = {
        id: 'trigger-created',
        projectId: input.projectId,
        title: input.title,
        prompt: input.prompt,
        serverName: input.serverName,
        method: input.method,
        ...(input.filter !== undefined ? { filter: input.filter } : {}),
        ...(input.policy ? { policy: input.policy } : {}),
        target: toPersistedTarget(input.target),
        status: 'active',
        completedRuns: 0,
        runs: [],
      }
      triggers = [...triggers, created]
      return created
    },
    updateScheduleEventTrigger: async (input) => {
      updates.push(input)
      const current = triggers.find((trigger) => trigger.id === input.id)!
      const nextBase: ScheduleEventTrigger = {
        ...current,
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.prompt !== undefined ? { prompt: input.prompt } : {}),
        ...(input.serverName !== undefined ? { serverName: input.serverName } : {}),
        ...(input.method !== undefined ? { method: input.method } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        target: input.target ? toPersistedTarget(input.target) : current.target,
      }
      let next = nextBase
      if (input.policy !== undefined) {
        if (Object.keys(input.policy).length) {
          next = { ...nextBase, policy: input.policy }
        } else {
          const { policy: _removedPolicy, ...rest } = nextBase
          next = rest
        }
      }
      if (input.clearFilter) {
        const { filter: _filter, ...rest } = next
        next = rest
      } else if (input.filter !== undefined) {
        next = { ...next, filter: input.filter }
      }
      triggers = triggers.map((trigger) => (trigger.id === input.id ? next : trigger))
      return next
    },
    deleteScheduleEventTrigger: async (input) => {
      deletes.push(input)
      triggers = triggers.filter((trigger) => trigger.id !== input.id)
      return true
    },
  })
  try {
    await settleBrowserTest(() => {
      setSessions([session, resultSession])
      setLocalSnapshot([projectRow(scope.projectId, 'Schedule Project', '/tmp/schedule-project')])
      renderApp(fixture)
    })
    await clickTab('事件触发器')
    await act(async () => {
      await expect.poll(() => document.querySelector('[data-event-trigger-id="trigger-1"]')).not.toBeNull()
    })
    const text = (): string => document.body.textContent ?? ''
    expect(text()).toContain('Existing Trigger')
    expect(text()).toContain('模型 local/m1')
    expect(text()).toContain('执行策略 无人值守：工作区写入 + 不询问')
    expect(text()).toContain('Worktree /tmp/repo @ main · 4 天后清理')
    expect(text()).toContain('MCP：mcp-one · 方法 notifications/message')
    expect(text()).toContain('{"level":"error"}')
    expect(text()).toContain('旧错误')
    expect(text()).toContain('旧详情')
    expect(text()).toContain('MCP 事件 payload 为不可信数据')
    expect(text()).toContain('频率限制')
    await act(async () => {
      await expect.element(page.getByRole('button', { name: /打开结果会话 · Result Session/ })).toBeEnabled()
    })

    await clickWithin('[data-event-trigger-id="trigger-1"]', '编辑触发器')
    await choose('状态', '已暂停')
    await fill('触发器标题', 'Updated Trigger')
    await submitDialog()
    expect(updates[0]).toMatchObject({
      scopeId: scope.scopeId,
      generation: scope.generation,
      projectId: scope.projectId,
      id: 'trigger-1',
      title: 'Updated Trigger',
      prompt: 'Existing prompt',
      serverName: 'mcp-one',
      method: 'notifications/message',
      filter: { level: 'error' },
      status: 'inactive',
      target: {
        kind: 'new-session',
        model: { provider: 'local', model: 'm1' },
        worktree: { repository: '/tmp/repo', from: 'main', cleanupAfterDays: 4 },
        executionPolicy: { permissionPreset: 'workspace-write', approvalPolicy: 'never' },
      },
    })
    expect(updates[0]).not.toHaveProperty('clearFilter')
    expect(updates[0]).not.toHaveProperty('policy')
    await act(async () => {
      await expect.poll(() => document.querySelector('[data-event-trigger-id="trigger-1"]')?.textContent).toContain('Updated Trigger')
    })
    expect(document.querySelector('[data-event-trigger-id="trigger-1"]')?.textContent).toContain('已暂停')

    await clickWithin('[data-event-trigger-id="trigger-1"]', '编辑触发器')
    await fill('可选过滤 JSON', '')
    await submitDialog()
    expect(updates[1]).toMatchObject({ id: 'trigger-1', clearFilter: true })
    expect(updates[1]).not.toHaveProperty('filter')
    await act(async () => {
      await expect.poll(() => document.querySelector('[data-event-trigger-id="trigger-1"]')?.textContent).not.toContain('过滤：')
    })

    await clickWithin('[data-event-trigger-id="trigger-1"]', '删除触发器')
    expect(deletes).toEqual([{ ...scope, projectId: scope.projectId, id: 'trigger-1' }])
    await act(async () => {
      await expect.poll(() => document.querySelector('[data-event-trigger-id="trigger-1"]')).toBeNull()
    })
    expect(document.querySelector('[role="dialog"]')).toBeNull()

    await clickButton('新建触发器')
    const triggerTargets = await openSelect('触发器目标')
    expect(triggerTargets).toEqual(['已有会话', '新建会话', '固定命令（Shell）', '定时脚本（JS）'])
    await chooseOption('新建会话')
    await fill('触发器标题', 'Created Trigger')
    await fill('提示词', 'Created prompt')
    await act(async () => {
      await expect.poll(() => document.querySelector('[role="dialog"]')?.textContent).toContain('mcp-one')
    })
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('仅支持已启用的服务器')
    await fill('MCP 服务器名称', 'mcp-disabled')
    await settleBrowserTest()
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('未启用或不存在')
    await act(async () => {
      await expect.element(page.getByRole('button', { name: '保存触发器', exact: true })).toBeDisabled()
    })
    await fill('MCP 服务器名称', 'missing-server')
    await settleBrowserTest()
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('未启用或不存在')
    await act(async () => {
      await expect.element(page.getByRole('button', { name: '保存触发器', exact: true })).toBeDisabled()
    })
    await fill('MCP 服务器名称', 'mcp-one')
    await fill('可选过滤 JSON', '{')
    await settleBrowserTest()
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('过滤 JSON 无效')
    await act(async () => {
      await expect.element(page.getByRole('button', { name: '保存触发器', exact: true })).toBeDisabled()
    })
    await fill('可选过滤 JSON', '')
    await choose('执行策略', '无人值守：工作区写入 + 不询问')
    await act(async () => {
      document.querySelector<HTMLElement>('#schedule-worktree-enabled')!.click()
    })
    await settleBrowserTest()
    await fill('Worktree 清理天数（1-90，可留空）', '2')
    await submitDialog()
    expect(creates).toEqual([
      {
        ...scope,
        projectId: scope.projectId,
        target: {
          kind: 'new-session',
          model: { provider: 'local', model: 'm1' },
          worktree: { repository: '/tmp/schedule-project', from: 'HEAD', cleanupAfterDays: 2 },
          executionPolicy: { permissionPreset: 'workspace-write', approvalPolicy: 'never' },
        },
        title: 'Created Trigger',
        prompt: 'Created prompt',
        serverName: 'mcp-one',
        method: 'notifications/message',
      },
    ])
    expect(creates[0]).not.toHaveProperty('filter')
    expect(creates[0]).not.toHaveProperty('clearFilter')
    await act(async () => {
      await expect.poll(() => document.querySelector('[data-event-trigger-id="trigger-created"]')).not.toBeNull()
    })
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

test('event trigger command and script cards show target policy limits completed runs output, disable pending actions and editors create/update/clear policy', async () => {
  const commandExpiresAt = '2099-12-31T02:00:00.000Z'
  const scriptExpiresAt = '2099-12-31T03:00:00.000Z'
  const base = eventTrigger()
  const commandTrigger: ScheduleEventTrigger = {
    ...base,
    id: 'trigger-cmd',
    title: 'Command Trigger',
    prompt: 'echo <b>cmd</b>',
    target: { kind: 'command', cwd: '/tmp', timeoutSeconds: 45, permissionPreset: 'read-only', networkAllowlist: [] },
    policy: { expiresAt: commandExpiresAt, maxRuns: 3 },
    completedRuns: 1,
    status: 'active',
    runs: [
      {
        runId: 'trigger-cmd-run',
        source: 'mcp-event',
        occurrenceAt: '2026-01-31T23:59:00.000Z',
        startedAt: '2026-01-31T23:59:01.000Z',
        status: 'launched',
        reason: '旧命令',
        detail: '命令详情',
        taskId: 'result-task',
        sessionId: 'result-session',
      },
    ],
  }
  const scriptTrigger: ScheduleEventTrigger = {
    ...base,
    id: 'trigger-script',
    title: 'Script Trigger',
    prompt: "console.log('<script>alert(1)</script>')",
    target: { kind: 'script', timeoutSeconds: 60, permissionPreset: 'workspace-write', networkAllowlist: [] },
    policy: { expiresAt: scriptExpiresAt, maxRuns: 2 },
    completedRuns: 1,
    status: 'active',
    runs: [],
  }
  const pendingTrigger: ScheduleEventTrigger = {
    ...base,
    id: 'trigger-script-pending',
    title: 'Pending Script Trigger',
    prompt: 'console.log("pending")',
    target: { kind: 'script', timeoutSeconds: 30, permissionPreset: 'read-only', networkAllowlist: [] },
    completedRuns: 0,
    status: 'active',
    pendingLaunch: { runId: 'trigger-pending', source: 'mcp-event', occurrenceAt: '2026-01-01T00:00:00.000Z', startedAt: '2026-01-01T00:00:01.000Z' },
    runs: [],
  }
  const historyRecords: ScheduleHistoryRecord[] = [
    historyRecord({
      runId: 'trigger-cmd-history',
      originKind: 'event-trigger',
      eventTriggerId: 'trigger-cmd',
      title: 'Command Trigger',
      source: 'mcp-event',
      executionKind: 'command',
      finishedAt: '2026-01-01T00:00:02.000Z',
      command: { exitCode: 0, output: '<b>cmd out</b>', durationMs: 12, timedOut: false, truncated: false },
      taskId: 'result-task',
      sessionId: 'result-session',
    }),
    historyRecord({
      runId: 'trigger-script-history',
      originKind: 'event-trigger',
      eventTriggerId: 'trigger-script',
      title: 'Script Trigger',
      source: 'mcp-event',
      executionKind: 'script',
      finishedAt: '2026-01-01T00:00:03.000Z',
      command: { exitCode: 0, output: "<script>alert('x')</script>", durationMs: 34, timedOut: false, truncated: false },
      taskId: 'result-task',
      sessionId: 'result-session',
    }),
  ]
  let triggers: ScheduleEventTrigger[] = [commandTrigger, scriptTrigger, pendingTrigger]
  const creates: unknown[] = []
  const updates: unknown[] = []
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [] }),
    getScheduleEventTriggers: async () => ({ revision: 1, eventTriggers: triggers }),
    listScheduleRuns: async () => ({ revision: 1, records: historyRecords, unreadCount: historyRecords.length }),
    getMcpSettings: async () => ({
      revision: 1,
      servers: [{ serverName: 'mcp-one', enabled: true, transport: 'stdio', command: 'npx', args: [], env: {} }],
      secretRefs: [],
      protectedStorage: false,
      connections: [],
    }),
    createScheduleEventTrigger: async (input) => {
      creates.push(input)
      const created: ScheduleEventTrigger = {
        id: `trigger-created-${creates.length}`,
        projectId: input.projectId,
        title: input.title,
        prompt: input.prompt,
        serverName: input.serverName,
        method: input.method,
        ...(input.policy ? { policy: input.policy } : {}),
        target: toPersistedTarget(input.target),
        status: 'active',
        completedRuns: 0,
        runs: [],
      }
      triggers = [...triggers, created]
      return created
    },
    updateScheduleEventTrigger: async (input) => {
      updates.push(input)
      return triggers.find((trigger) => trigger.id === input.id)!
    },
  })
  try {
    await settleBrowserTest(() => {
      setSessions([session, resultSession])
      setLocalSnapshot([projectRow(scope.projectId, 'Schedule Project', '/tmp/schedule-project')])
      renderApp(fixture)
    })
    await clickTab('事件触发器')
    await waitUntil(() => document.querySelector('[data-event-trigger-id="trigger-cmd"]') !== null, '事件触发器卡片加载')
    await waitUntil(() => document.querySelector('[data-event-trigger-id="trigger-cmd"]')?.textContent?.includes('最近执行输出') === true, '最近执行输出加载')
    const commandCard = document.querySelector('[data-event-trigger-id="trigger-cmd"]')!
    expect(commandCard.textContent).toContain('目标：固定命令（Shell）')
    expect(commandCard.textContent).toContain('项目 Schedule Project')
    expect(commandCard.textContent).toContain('cwd /tmp')
    expect(commandCard.textContent).toContain('超时 45 秒')
    expect(commandCard.textContent).toContain('沙箱 只读（read-only）')
    expect(commandCard.textContent).toContain('策略：过期')
    expect(commandCard.textContent).toContain('最大自动执行 3 次（已完成 1 次）')
    expect(commandCard.textContent).toContain('旧命令')
    expect(commandCard.textContent).toContain('命令 · 退出码：0')
    expect(commandCard.textContent).not.toContain('打开结果会话')
    expect(commandCard.textContent).not.toContain('结果会话不可用')
    expect(commandCard.textContent).not.toContain('立即运行')
    const commandPrompt = commandCard.querySelector('pre:not([data-command-output])')!
    expect(commandPrompt.textContent).toBe('echo <b>cmd</b>')
    expect(commandPrompt.querySelector('b')).toBeNull()
    const commandOutput = commandCard.querySelector<HTMLElement>('[data-command-output]')!
    expect(commandOutput.tagName).toBe('PRE')
    expect(commandOutput.textContent).toBe('<b>cmd out</b>')
    expect(commandOutput.querySelector('b')).toBeNull()

    const scriptCard = document.querySelector('[data-event-trigger-id="trigger-script"]')!
    expect(scriptCard.textContent).toContain('目标：定时脚本（JS）')
    expect(scriptCard.textContent).toContain('超时 60 秒')
    expect(scriptCard.textContent).toContain('沙箱 工作区写入（workspace-write）')
    expect(scriptCard.textContent).toContain('最大自动执行 2 次（已完成 1 次）')
    expect(scriptCard.textContent).not.toContain('cwd ')
    expect(scriptCard.textContent).toContain('脚本 · 退出码：0')
    expect(scriptCard.textContent).not.toContain('打开结果会话')
    expect(scriptCard.textContent).not.toContain('结果会话不可用')
    expect(scriptCard.textContent).not.toContain('立即运行')
    const scriptPrompt = scriptCard.querySelector('pre:not([data-command-output])')!
    expect(scriptPrompt.textContent).toBe("console.log('<script>alert(1)</script>')")
    expect(scriptPrompt.querySelector('script')).toBeNull()
    const scriptOutput = scriptCard.querySelector<HTMLElement>('[data-command-output]')!
    expect(scriptOutput.tagName).toBe('PRE')
    expect(scriptOutput.textContent).toBe("<script>alert('x')</script>")
    expect(scriptOutput.querySelector('script')).toBeNull()

    const pendingCard = document.querySelector('[data-event-trigger-id="trigger-script-pending"]')!
    expect(pendingCard.textContent).toContain('目标：定时脚本（JS）')
    expect(pendingCard.textContent).toContain('策略：已完成执行 0 次')
    expect(pendingCard.textContent).toContain('正在启动脚本执行…')
    expect(pendingCard.textContent).toContain('触发器正在启动，暂不能编辑、删除或切换状态。')
    expect(pendingCard.textContent).toContain('正在启动')
    for (const label of ['编辑触发器', '删除触发器']) {
      const button = buttonsWithin('[data-event-trigger-id="trigger-script-pending"]').find((node) => node.textContent?.trim() === label)
      expect(button, `pending trigger button ${label}`).toBeDefined()
      expect(button!.disabled).toBe(true)
    }
    expect(pendingCard.textContent).not.toContain('立即运行')

    await clickButton('新建触发器')
    const triggerTargets = await openSelect('触发器目标')
    expect(triggerTargets).toEqual(['已有会话', '新建会话', '固定命令（Shell）', '定时脚本（JS）'])
    await chooseOption('固定命令（Shell）')
    expect(document.querySelector('#schedule-command-cwd')).not.toBeNull()
    expect(document.querySelector('#schedule-script-timeout')).toBeNull()
    expect(document.querySelector('#schedule-model')).toBeNull()
    expect(document.querySelector('#schedule-execution-policy')).toBeNull()
    await fill('触发器标题', 'Event Command')
    await fill('命令', '  echo hi  ')
    await fill('工作目录（可选）', '  logs  ')
    await fill('超时秒数（1-300）', '301')
    await settleBrowserTest()
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('超时秒数必须为 1-300 的整数。')
    await act(async () => {
      await expect.element(page.getByRole('button', { name: '保存触发器', exact: true })).toBeDisabled()
    })
    await fill('超时秒数（1-300）', '30')
    await choose('沙箱策略', '只读（read-only）')
    await act(async () => {
      await expect.poll(() => document.querySelector('[role="dialog"]')?.textContent).toContain('已启用的 MCP 服务器（仅支持已启用的服务器）：mcp-one')
    })
    await clickWithin('[role="dialog"]', '触发器策略（可选）')
    expect(document.querySelector('#event-policy-jitter')).toBeNull()
    expect(document.querySelector('#event-policy-overlap')).toBeNull()
    expect(document.querySelector('#event-policy-retry-max')).toBeNull()
    await fill('最大自动执行次数（1-1000000，可留空）', '0')
    await settleBrowserTest()
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('最大执行次数必须为 1-1000000 的整数。')
    await act(async () => {
      await expect.element(page.getByRole('button', { name: '保存触发器', exact: true })).toBeDisabled()
    })
    await fill('最大自动执行次数（1-1000000，可留空）', '7')
    await fill('过期时间（本机时区，可留空）', '2099-12-31T10:00')
    await fill('MCP 服务器名称', 'mcp-one')
    await submitDialog()
    expect(creates).toHaveLength(1)
    expect(creates[0]).toMatchObject({
      projectId: scope.projectId,
      title: 'Event Command',
      prompt: 'echo hi',
      target: { kind: 'command', cwd: 'logs', timeoutSeconds: 30, permissionPreset: 'read-only' },
      policy: { expiresAt: new Date('2099-12-31T10:00').toISOString(), maxRuns: 7 },
      serverName: 'mcp-one',
      method: 'notifications/message',
    })
    const commandCreate = creates[0] as { target: Record<string, unknown>; policy: Record<string, unknown> }
    expect(commandCreate.target).not.toHaveProperty('model')
    expect(commandCreate.target).not.toHaveProperty('worktree')
    expect(commandCreate.target).not.toHaveProperty('executionPolicy')
    expect(commandCreate.policy).not.toHaveProperty('jitterSeconds')
    expect(commandCreate.policy).not.toHaveProperty('overlap')
    expect(commandCreate.policy).not.toHaveProperty('retry')

    await clickButton('新建触发器')
    await choose('触发器目标', '定时脚本（JS）')
    expect(document.querySelector('#schedule-command-cwd')).toBeNull()
    expect(document.querySelector<HTMLInputElement>('#schedule-script-timeout')?.value).toBe('300')
    expect(document.querySelector('#schedule-script-preset')?.textContent).toContain('工作区写入（workspace-write）')
    await fill('触发器标题', 'Event Script')
    await fill('脚本内容', '   ')
    await settleBrowserTest()
    await act(async () => {
      await expect.element(page.getByRole('button', { name: '保存触发器', exact: true })).toBeDisabled()
    })
    await fill('脚本内容', '  console.log("event")  ')
    await fill('超时秒数（1-300）', '0')
    await settleBrowserTest()
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('超时秒数必须为 1-300 的整数。')
    await act(async () => {
      await expect.element(page.getByRole('button', { name: '保存触发器', exact: true })).toBeDisabled()
    })
    await fill('超时秒数（1-300）', '120')
    await choose('沙箱策略', '只读（read-only）')
    await act(async () => {
      await expect.poll(() => document.querySelector('[role="dialog"]')?.textContent).toContain('已启用的 MCP 服务器（仅支持已启用的服务器）：mcp-one')
    })
    await fill('MCP 服务器名称', 'mcp-one')
    await submitDialog()
    expect(creates).toHaveLength(2)
    expect(creates[1]).toMatchObject({
      projectId: scope.projectId,
      title: 'Event Script',
      prompt: 'console.log("event")',
      target: { kind: 'script', timeoutSeconds: 120, permissionPreset: 'read-only' },
      serverName: 'mcp-one',
      method: 'notifications/message',
    })
    expect((creates[1] as { request?: unknown; target: Record<string, unknown> }).target).not.toHaveProperty('cwd')
    expect(creates[1]).not.toHaveProperty('policy')

    await clickWithin('[data-event-trigger-id="trigger-cmd"]', '编辑触发器')
    expect(document.querySelector<HTMLTextAreaElement>('#event-prompt')?.value).toBe('echo <b>cmd</b>')
    expect(document.querySelector<HTMLInputElement>('#schedule-command-cwd')?.value).toBe('/tmp')
    expect(document.querySelector<HTMLInputElement>('#schedule-command-timeout')?.value).toBe('45')
    expect(document.querySelector('#schedule-command-preset')?.textContent).toContain('只读（read-only）')
    await clickWithin('[role="dialog"]', '触发器策略（可选）')
    expect(document.querySelector<HTMLInputElement>('#event-policy-max-runs')?.value).toBe('3')
    expect(document.querySelector<HTMLInputElement>('#event-policy-expires')?.value).toBe(formatScheduleLocalDateTime(commandExpiresAt, Intl.DateTimeFormat().resolvedOptions().timeZone).slice(0, 16))
    await fill('最大自动执行次数（1-1000000，可留空）', '5')
    await fill('触发器标题', 'Command Trigger Updated')
    await submitDialog()
    expect(updates[0]).toMatchObject({
      scopeId: scope.scopeId,
      generation: scope.generation,
      projectId: scope.projectId,
      id: 'trigger-cmd',
      title: 'Command Trigger Updated',
      prompt: 'echo <b>cmd</b>',
      target: { kind: 'command', cwd: '/tmp', timeoutSeconds: 45, permissionPreset: 'read-only' },
      policy: { expiresAt: commandExpiresAt, maxRuns: 5 },
    })
    const commandUpdatePolicy = (updates[0] as { policy: Record<string, unknown> }).policy
    expect(commandUpdatePolicy).not.toHaveProperty('jitterSeconds')
    expect(commandUpdatePolicy).not.toHaveProperty('overlap')
    expect(commandUpdatePolicy).not.toHaveProperty('retry')

    await clickWithin('[data-event-trigger-id="trigger-cmd"]', '编辑触发器')
    await clickWithin('[role="dialog"]', '触发器策略（可选）')
    await fill('过期时间（本机时区，可留空）', '')
    await fill('最大自动执行次数（1-1000000，可留空）', '')
    await submitDialog()
    expect(updates[1]).toMatchObject({ id: 'trigger-cmd', policy: {} })
    expect((updates[1] as { policy: unknown }).policy).toEqual({})

    await clickWithin('[data-event-trigger-id="trigger-script"]', '编辑触发器')
    expect(document.querySelector<HTMLTextAreaElement>('#event-prompt')?.value).toBe("console.log('<script>alert(1)</script>')")
    expect(document.querySelector<HTMLInputElement>('#schedule-script-timeout')?.value).toBe('60')
    expect(document.querySelector('#schedule-script-preset')?.textContent).toContain('工作区写入（workspace-write）')
    expect(document.querySelector('#schedule-command-cwd')).toBeNull()
    await clickWithin('[role="dialog"]', '触发器策略（可选）')
    expect(document.querySelector<HTMLInputElement>('#event-policy-max-runs')?.value).toBe('2')
    await fill('脚本内容', "  console.log('updated')  ")
    await fill('超时秒数（1-300）', '90')
    await choose('沙箱策略', '只读（read-only）')
    await fill('过期时间（本机时区，可留空）', '')
    await fill('最大自动执行次数（1-1000000，可留空）', '')
    await submitDialog()
    expect(updates[2]).toMatchObject({
      id: 'trigger-script',
      prompt: "console.log('updated')",
      target: { kind: 'script', timeoutSeconds: 90, permissionPreset: 'read-only' },
      policy: {},
    })
    expect((updates[2] as { target: Record<string, unknown> }).target).not.toHaveProperty('cwd')
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

test('expired event trigger policy stays omitted on untouched edits, clearing sends empty policy and creating expired expiry is validated', async () => {
  const expiredAt = '2020-01-01T00:00:00.000Z'
  const { filter: _filter, ...base } = eventTrigger()
  const expiredTrigger: ScheduleEventTrigger = {
    ...base,
    id: 'trigger-expired',
    title: 'Expired Trigger',
    prompt: 'echo expired',
    target: { kind: 'command', timeoutSeconds: 30, permissionPreset: 'read-only', networkAllowlist: [] },
    policy: { expiresAt: expiredAt },
    completedRuns: 1,
    status: 'active',
    runs: [],
  }
  const updates: unknown[] = []
  const creates: unknown[] = []
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [] }),
    getScheduleEventTriggers: async () => ({ revision: 1, eventTriggers: [expiredTrigger] }),
    listScheduleRuns: async () => ({ revision: 1, records: [], unreadCount: 0 }),
    getMcpSettings: async () => ({
      revision: 1,
      servers: [{ serverName: 'mcp-one', enabled: true, transport: 'stdio', command: 'npx', args: [], env: {} }],
      secretRefs: [],
      protectedStorage: false,
      connections: [],
    }),
    updateScheduleEventTrigger: async (input) => {
      updates.push(input)
      return expiredTrigger
    },
    createScheduleEventTrigger: async (input) => {
      creates.push(input)
      return undefined as never
    },
  })
  try {
    await settleBrowserTest(() => {
      setSessions([session])
      setLocalSnapshot([projectRow(scope.projectId, 'Schedule Project', '/tmp/schedule-project')])
      renderApp(fixture)
    })
    await clickTab('事件触发器')
    await waitUntil(() => document.querySelector('[data-event-trigger-id="trigger-expired"]') !== null, '过期策略触发器显示')

    await clickWithin('[data-event-trigger-id="trigger-expired"]', '编辑触发器')
    await act(async () => {
      await expect.element(page.getByRole('button', { name: '保存触发器', exact: true })).toBeEnabled()
    })
    await clickWithin('[role="dialog"]', '触发器策略（可选）')
    expect(document.querySelector<HTMLInputElement>('#event-policy-expires')?.value).toBe(formatScheduleLocalDateTime(expiredAt, Intl.DateTimeFormat().resolvedOptions().timeZone).slice(0, 16))
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('过期时间必须晚于当前时间。')
    await fill('触发器标题', 'Expired Trigger Renamed')
    await choose('状态', '已暂停')
    await submitDialog()
    expect(updates[0]).toMatchObject({ id: 'trigger-expired', title: 'Expired Trigger Renamed', status: 'inactive' })
    expect(updates[0]).not.toHaveProperty('policy')
    expect(updates[0]).not.toHaveProperty('filter')
    expect(updates[0]).not.toHaveProperty('clearFilter')

    await clickWithin('[data-event-trigger-id="trigger-expired"]', '编辑触发器')
    await clickWithin('[role="dialog"]', '触发器策略（可选）')
    await fill('过期时间（本机时区，可留空）', '')
    await submitDialog()
    expect(updates[1]).toMatchObject({ id: 'trigger-expired', policy: {} })
    expect((updates[1] as { policy: unknown }).policy).toEqual({})

    await clickButton('新建触发器')
    await act(async () => {
      await expect.poll(() => document.querySelector('[role="dialog"]')?.textContent).toContain('已启用的 MCP 服务器（仅支持已启用的服务器）：mcp-one')
    })
    await fill('触发器标题', 'Expired Create')
    await fill('提示词', 'Prompt')
    await fill('MCP 服务器名称', 'mcp-one')
    await clickWithin('[role="dialog"]', '触发器策略（可选）')
    await fill('过期时间（本机时区，可留空）', '2020-01-01T10:00')
    await settleBrowserTest()
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('过期时间必须晚于当前时间。')
    await act(async () => {
      await expect.element(page.getByRole('button', { name: '保存触发器', exact: true })).toBeDisabled()
    })
    await fill('过期时间（本机时区，可留空）', '2099-01-01T10:00')
    await settleBrowserTest()
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('过期时间必须晚于当前时间。')
    await act(async () => {
      await expect.element(page.getByRole('button', { name: '保存触发器', exact: true })).toBeEnabled()
    })
    expect(creates).toEqual([])
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

test('event trigger recent output follows the latest history record without showing stale command output', async () => {
  const { filter: _filter, ...base } = eventTrigger()
  const makeTrigger = (id: string, title: string): ScheduleEventTrigger => ({
    ...base,
    id,
    title,
    prompt: 'echo latest',
    target: { kind: 'command', timeoutSeconds: 30, permissionPreset: 'read-only', networkAllowlist: [] },
    status: 'active',
    completedRuns: 0,
    runs: [],
  })
  const skippedTrigger = makeTrigger('trigger-latest-skipped', 'Latest Skipped')
  const failedTrigger = makeTrigger('trigger-latest-failed', 'Latest Failed')
  const commandTrigger = makeTrigger('trigger-latest-command', 'Latest Command')
  const records: ScheduleHistoryRecord[] = [
    historyRecord({
      runId: 'skip-latest',
      originKind: 'event-trigger',
      eventTriggerId: 'trigger-latest-skipped',
      title: 'Latest Skipped',
      source: 'mcp-event',
      startedAt: '2026-01-01T00:00:10.000Z',
      status: 'skipped',
      reason: '重叠跳过',
    }),
    historyRecord({
      runId: 'skip-old',
      originKind: 'event-trigger',
      eventTriggerId: 'trigger-latest-skipped',
      title: 'Old Skipped Output',
      source: 'mcp-event',
      startedAt: '2026-01-01T00:00:00.000Z',
      status: 'launched',
      command: { exitCode: 0, output: '不应显示的旧输出A', durationMs: 10, timedOut: false, truncated: false },
    }),
    historyRecord({
      runId: 'fail-latest',
      originKind: 'event-trigger',
      eventTriggerId: 'trigger-latest-failed',
      title: 'Latest Failed',
      source: 'mcp-event',
      startedAt: '2026-01-01T00:00:11.000Z',
      status: 'failed',
      reason: '预检失败',
    }),
    historyRecord({
      runId: 'fail-old',
      originKind: 'event-trigger',
      eventTriggerId: 'trigger-latest-failed',
      title: 'Old Failed Output',
      source: 'mcp-event',
      startedAt: '2026-01-01T00:00:01.000Z',
      status: 'launched',
      command: { exitCode: 0, output: '不应显示的旧输出B', durationMs: 11, timedOut: false, truncated: false },
    }),
    historyRecord({
      runId: 'cmd-latest',
      originKind: 'event-trigger',
      eventTriggerId: 'trigger-latest-command',
      title: 'Latest Command',
      source: 'mcp-event',
      startedAt: '2026-01-01T00:00:12.000Z',
      status: 'launched',
      executionKind: 'command',
      command: { exitCode: 0, output: '<b>最新正确输出</b>', durationMs: 20, timedOut: false, truncated: false },
    }),
    historyRecord({
      runId: 'cmd-old-skip',
      originKind: 'event-trigger',
      eventTriggerId: 'trigger-latest-command',
      title: 'Older Skip',
      source: 'mcp-event',
      startedAt: '2026-01-01T00:00:02.000Z',
      status: 'skipped',
      reason: '较旧跳过',
    }),
  ]
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [] }),
    getScheduleEventTriggers: async () => ({ revision: 1, eventTriggers: [skippedTrigger, failedTrigger, commandTrigger] }),
    listScheduleRuns: async () => ({ revision: 1, records, unreadCount: records.length }),
  })
  try {
    await settleBrowserTest(() => {
      setSessions([session])
      setLocalSnapshot([projectRow(scope.projectId, 'Schedule Project', '/tmp/schedule-project')])
      renderApp(fixture)
    })
    await clickTab('事件触发器')
    await waitUntil(
      () =>
        document.querySelector('[data-event-trigger-id="trigger-latest-command"]')?.textContent?.includes('最近执行输出') === true &&
        document.querySelector('[data-event-trigger-id="trigger-latest-skipped"]')?.textContent?.includes('最近执行状态') === true,
      '最近执行状态与输出加载',
    )
    const skippedCard = document.querySelector('[data-event-trigger-id="trigger-latest-skipped"]')!
    expect(skippedCard.textContent).toContain('最近执行状态：已跳过 · 重叠跳过')
    expect(skippedCard.textContent).not.toContain('最近执行输出')
    expect(skippedCard.textContent).not.toContain('不应显示的旧输出A')
    expect(skippedCard.querySelector('[data-command-output]')).toBeNull()
    const failedCard = document.querySelector('[data-event-trigger-id="trigger-latest-failed"]')!
    expect(failedCard.textContent).toContain('最近执行状态：启动失败 · 预检失败')
    expect(failedCard.textContent).not.toContain('最近执行输出')
    expect(failedCard.textContent).not.toContain('不应显示的旧输出B')
    expect(failedCard.querySelector('[data-command-output]')).toBeNull()
    const commandCard = document.querySelector('[data-event-trigger-id="trigger-latest-command"]')!
    expect(commandCard.textContent).toContain('最近执行输出')
    expect(commandCard.textContent).not.toContain('最近执行状态')
    expect(commandCard.textContent).not.toContain('较旧跳过')
    const output = commandCard.querySelector<HTMLElement>('[data-command-output]')!
    expect(output.tagName).toBe('PRE')
    expect(output.textContent).toBe('<b>最新正确输出</b>')
    expect(output.querySelector('b')).toBeNull()
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

test('event trigger panel surfaces MCP server catalog and trigger history read failures', async () => {
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [] }),
    getScheduleEventTriggers: async () => ({ revision: 1, eventTriggers: [] }),
    getMcpSettings: async () => {
      throw new Error('MCP 目录读取失败')
    },
    listScheduleRuns: async () => {
      throw new Error('事件历史读取失败')
    },
  })
  try {
    await settleBrowserTest(() => {
      setSessions([session])
      setLocalSnapshot([projectRow(scope.projectId, 'Schedule Project', '/tmp/schedule-project')])
      renderApp(fixture)
    })
    await clickTab('事件触发器')
    await act(async () => {
      await expect.poll(() => document.body.textContent).toContain('读取已启用的 MCP 服务器失败：MCP 目录读取失败')
    })
    await act(async () => {
      await expect.poll(() => document.body.textContent).toContain('读取最近运行记录失败：事件历史读取失败')
    })
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

test('pending event trigger disables edit, delete and status changes', async () => {
  const pending = {
    ...eventTrigger(),
    pendingLaunch: { runId: 'pending-launch', source: 'mcp-event', occurrenceAt: '2026-01-01T00:00:00.000Z', startedAt: '2026-01-01T00:00:01.000Z' },
  } satisfies ScheduleEventTrigger
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [] }),
    getScheduleEventTriggers: async () => ({ revision: 1, eventTriggers: [pending] }),
    getMcpSettings: async () => ({ revision: 1, servers: [], secretRefs: [], protectedStorage: false, connections: [] }),
  })
  try {
    await settleBrowserTest(() => {
      setSessions([session, resultSession])
      setLocalSnapshot([projectRow(scope.projectId, 'Schedule Project', '/tmp/schedule-project')])
      renderApp(fixture)
    })
    await clickTab('事件触发器')
    await act(async () => {
      await expect.poll(() => document.querySelector('[data-event-trigger-id="trigger-1"]')).not.toBeNull()
    })
    const buttons = buttonsWithin('[data-event-trigger-id="trigger-1"]')
    for (const label of ['编辑触发器', '删除触发器']) {
      const button = buttons.find((node) => node.textContent?.trim() === label)
      expect(button, `pending trigger button ${label}`).toBeDefined()
      expect(button!.disabled).toBe(true)
      expect(button!.getAttribute('aria-label')).toContain('Existing Trigger')
    }
    expect(document.body.textContent).toContain('触发器正在启动，暂不能编辑、删除或切换状态。')
    expect(document.body.textContent).toContain('正在启动结果会话')
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }

  const editorFixture = mountBrowserTest()
  try {
    await settleBrowserTest(() => {
      setSessions([session])
      setLocalSnapshot([projectRow(scope.projectId, 'Schedule Project', '/tmp/schedule-project')])
      editorFixture.root.render(
        <MemoryRouter>
          <ScheduleEventTriggerEditor
            scope={scope}
            projectId={scope.projectId}
            sessions={[session]}
            trigger={pending}
            enabledServers={['mcp-one']}
            serverCatalogReady
            done={() => {}}
            close={() => {}}
          />
        </MemoryRouter>,
      )
    })
    await act(async () => {
      await expect.element(page.getByRole('combobox', { name: '状态' })).toBeDisabled()
    })
    await act(async () => {
      await expect.element(page.getByRole('button', { name: '保存触发器', exact: true })).toBeDisabled()
    })
    expect(document.body.textContent).toContain('触发器正在启动，暂不能修改或切换状态。')
  } finally {
    await editorFixture.dispose()
    clearWorkbench()
  }
})

test('new-session event trigger ignores stale selection and requires an explicit available model', async () => {
  const creates: unknown[] = []
  let doneCount = 0
  const fixture = mountBrowserTest({
    createScheduleEventTrigger: async (input) => {
      creates.push(input)
      return eventTrigger()
    },
  })
  try {
    await settleBrowserTest(() => {
      setSessions([session])
      const ready = localSnapshot(scope, { projects: [projectRow(scope.projectId, 'Schedule Project', '/tmp/schedule-project')], models: modelCatalog(['m1']) })
      useLocalView.setState({
        snapshot: { ...ready, models: { ...ready.models, selection: { provider: 'removed', model: 'gone' } } },
        projectAccess: {},
        accessKey: '{}',
        busy: false,
        error: null,
      })
      fixture.root.render(
        <MemoryRouter>
          <ScheduleEventTriggerEditor
            scope={scope}
            projectId={scope.projectId}
            sessions={[session]}
            enabledServers={['mcp-one']}
            serverCatalogReady
            done={() => {
              doneCount++
            }}
            close={() => {}}
          />
        </MemoryRouter>,
      )
    })
    await choose('触发器目标', '新建会话')
    await expect.element(page.getByRole('combobox', { name: '模型' })).toBeEnabled()
    await expect.element(page.getByRole('combobox', { name: '模型' })).toHaveTextContent('请选择模型')
    expect(document.body.textContent).not.toContain('（已保存）')
    expect(document.body.textContent).toContain('请选择可用模型后再保存。')
    await expect.element(page.getByRole('button', { name: '保存触发器', exact: true })).toBeDisabled()
    const options = await openSelect('模型')
    expect(options).toEqual(['Local / M1'])
    expect(options.some((option) => option.includes('已保存'))).toBe(false)
    await chooseOption('Local / M1')
    await fill('触发器标题', 'Explicit Trigger')
    await fill('提示词', 'Prompt')
    await fill('MCP 服务器名称', 'mcp-one')
    await settleBrowserTest()
    await expect.element(page.getByRole('button', { name: '保存触发器', exact: true })).toBeEnabled()
    await act(async () => {
      await page.getByRole('button', { name: '保存触发器', exact: true }).click()
    })
    await settleBrowserTest()
    expect(creates).toHaveLength(1)
    expect(creates[0]).toMatchObject({
      projectId: scope.projectId,
      target: { kind: 'new-session', model: { provider: 'local', model: 'm1' } },
      title: 'Explicit Trigger',
      prompt: 'Prompt',
      serverName: 'mcp-one',
    })
    expect(doneCount).toBe(1)
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }

  const emptyFixture = mountBrowserTest()
  try {
    await settleBrowserTest(() => {
      setSessions([session])
      const ready = localSnapshot(scope, { projects: [projectRow(scope.projectId, 'Schedule Project', '/tmp/schedule-project')], models: modelCatalog([]) })
      useLocalView.setState({ snapshot: ready, projectAccess: {}, accessKey: '{}', busy: false, error: null })
      emptyFixture.root.render(
        <MemoryRouter>
          <ScheduleEventTriggerEditor scope={scope} projectId={scope.projectId} sessions={[session]} enabledServers={['mcp-one']} serverCatalogReady done={() => {}} close={() => {}} />
        </MemoryRouter>,
      )
    })
    await choose('触发器目标', '新建会话')
    await expect.element(page.getByRole('combobox', { name: '模型' })).toBeDisabled()
    expect(document.body.textContent).not.toContain('（已保存）')
    expect(document.body.textContent).toContain('暂无可选模型，请先在“本机设置 → 模型”连接服务并同步模型目录。')
    await expect.element(page.getByRole('button', { name: '保存触发器', exact: true })).toBeDisabled()
  } finally {
    await emptyFixture.dispose()
    clearWorkbench()
  }
})

test('group copy load failure keeps the current project copy and shows a warning', async () => {
  const projectOne = projectRow(scope.projectId, 'Project One', '/tmp/project-one')
  const projectTwo = projectRow('project-two', 'Project Two', '/tmp/project-two')
  const groupFirst: ScheduleTask = {
    projectId: projectOne.id,
    groupId: 'group-failed',
    target: {
      kind: 'new-session',
      model: { provider: 'local', model: 'm1' },
      route,
      executionPolicy: { permissionPreset: 'read-only', approvalPolicy: 'never' },
      networkAllowlist: [],
    },
    record: { id: 'group-copy', title: 'Fallback Group', prompt: 'Prompt', kind: 'every', everySeconds: 60, scheduledAt: '2026-02-01T00:00:00.000Z' },
    completedRuns: 0,
    status: 'active',
    deliveries: [],
    earlierRecordsPruned: false,
    runs: [],
  }
  let rejectGroup: ((error: Error) => void) | undefined
  const fixture = mountBrowserTest({
    getSchedules: async (input) => ({
      revision: 1,
      eventTriggers: [],
      tasks: input.projectId === projectOne.id ? [groupFirst] : [],
    }),
    getScheduleGroup: async () =>
      new Promise<ScheduleDirectory>((_resolve, reject) => {
        rejectGroup = reject
      }),
  })
  try {
    await settleBrowserTest(() => {
      setSessions([session])
      setLocalSnapshot([projectOne, projectTwo])
      renderApp(fixture)
    })
    await act(async () => {
      await expect.poll(() => document.querySelector('[data-schedule-group-id="group-failed"]')?.textContent).toContain('读取副本')
    })
    const loadingButtons = buttonsWithin('[data-schedule-group-id="group-failed"]')
    expect(loadingButtons.find((button) => button.textContent?.trim() === '编辑组日程')?.disabled).toBe(true)
    expect(loadingButtons.find((button) => button.textContent?.trim() === '删除组日程')?.disabled).toBe(true)
    expect(document.querySelector('[data-schedule-group-id="group-failed"]')?.textContent).toContain('组副本尚未完整加载，暂不能编辑或删除组。')
    await act(async () => {
      rejectGroup?.(new Error('分组不可达'))
      await wait(0)
    })
    await act(async () => {
      await expect.poll(() => document.querySelector('[data-schedule-group-id="group-failed"]')?.textContent).toContain('分组不可达')
    })
    const group = document.querySelector('[data-schedule-group-id="group-failed"]')!
    expect(group.textContent).toContain('仅本项目副本')
    expect(group.textContent).toContain('仅显示当前项目副本')
    expect(group.querySelector('[data-schedule-id="group-copy"]')).not.toBeNull()
    const errorButtons = buttonsWithin('[data-schedule-group-id="group-failed"]')
    expect(errorButtons.find((button) => button.textContent?.trim() === '编辑组日程')?.disabled).toBe(true)
    expect(errorButtons.find((button) => button.textContent?.trim() === '删除组日程')?.disabled).toBe(true)
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

test('group copy result sessions from another project open across projects while archived results stay disabled', async () => {
  const projectOne = projectRow(scope.projectId, 'Project One', '/tmp/project-one')
  const projectTwo = projectRow('project-two', 'Project Two', '/tmp/project-two')
  const target: ScheduleNewSessionTarget = {
    kind: 'new-session',
    model: { provider: 'local', model: 'm1' },
    route,
    executionPolicy: { permissionPreset: 'read-only', approvalPolicy: 'never' },
    networkAllowlist: [],
  }
  const archivedSession: SessionEntry = {
    ...session,
    id: 'archived-session',
    projectId: scope.projectId,
    rootTaskId: 'archived-task',
    taskId: 'archived-task',
    title: 'Archived Result',
    archived: true,
    order: 3,
  }
  const crossSession: SessionEntry = {
    ...session,
    id: 'cross-session',
    projectId: projectTwo.id,
    rootTaskId: 'cross-task',
    taskId: 'cross-task',
    title: 'Cross Project Result',
    order: 4,
  }
  const groupFirst: ScheduleTask = {
    projectId: projectOne.id,
    groupId: 'group-sessions',
    target,
    record: { id: 'gs1', title: 'Group Sessions', prompt: 'Prompt', kind: 'every', everySeconds: 120, scheduledAt: '2026-02-01T00:00:00.000Z' },
    completedRuns: 0,
    status: 'active',
    deliveries: [],
    earlierRecordsPruned: false,
    runs: [
      {
        runId: 'archived-run',
        source: 'timer',
        occurrenceAt: '2026-01-01T00:00:00.000Z',
        startedAt: '2026-01-01T00:00:01.000Z',
        status: 'launched',
        taskId: 'archived-task',
        sessionId: 'archived-session',
      },
    ],
  }
  const groupSecond: ScheduleTask = {
    ...groupFirst,
    projectId: projectTwo.id,
    record: { id: 'gs2', title: 'Group Sessions', prompt: 'Prompt', kind: 'every', everySeconds: 120, scheduledAt: '2026-02-01T00:00:00.000Z' },
    runs: [
      {
        runId: 'cross-run',
        source: 'timer',
        occurrenceAt: '2026-01-01T00:00:00.000Z',
        startedAt: '2026-01-01T00:00:01.000Z',
        status: 'launched',
        taskId: 'cross-task',
        sessionId: 'cross-session',
      },
    ],
  }
  const entries = [session, archivedSession, crossSession]
  const fixture = mountBrowserTest({
    getSchedules: async (input) => ({
      revision: 1,
      eventTriggers: [],
      tasks: input.projectId === projectOne.id ? [groupFirst] : [],
    }),
    getScheduleGroup: async () => ({ revision: 2, eventTriggers: [], tasks: [groupFirst, groupSecond] }),
    getWorkbenchSnapshot: async () => ({
      ...workbenchSnapshot(scope, 1),
      projects: [
        { id: projectOne.id, name: 'Project One' },
        { id: projectTwo.id, name: 'Project Two' },
      ],
      projectAccess: { [projectOne.id]: 'a'.repeat(64), [projectTwo.id]: 'a'.repeat(64) },
      sessions: { revision: 1, sort: 'recent' as const, projectSorts: {}, entries },
      control: null,
      localTasks: [],
    }),
    getWorkbenchDetails: async (input) => ({
      scopeId: input.scopeId,
      generation: input.generation,
      projectId: input.projectId,
      taskId: input.taskId,
      pi: [],
    }),
  })
  try {
    await settleBrowserTest(() => {
      setSessions(entries)
      setLocalSnapshot([projectOne, projectTwo])
      renderApp(fixture)
    })
    await waitUntil(() => document.querySelector('[data-schedule-group-id="group-sessions"]')?.textContent?.includes('多项目组 · 2 个副本') === true, '组副本加载')
    const archivedButton = buttonsWithin('[data-schedule-id="gs1"]').find((button) => button.textContent?.includes('结果会话不可用'))
    expect(archivedButton).toBeDefined()
    expect(archivedButton!.disabled).toBe(true)
    const crossButton = buttonsWithin('[data-schedule-id="gs2"]').find((button) => button.textContent?.includes('打开结果会话 · Cross Project Result'))
    expect(crossButton).toBeDefined()
    expect(crossButton!.disabled).toBe(false)
    await clickWithin('[data-schedule-id="gs2"]', '打开结果会话 · Cross Project Result')
    await waitUntil(() => useWorkbench.getState().projectId === projectTwo.id && useWorkbench.getState().taskId === 'cross-task', '打开跨项目结果会话')
    await settleBrowserTest()
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

test('multi-project schedule groups load every copy from getScheduleGroup, edit all projects and delete through the guarded bridge', async () => {
  const projectOne = projectRow(scope.projectId, 'Project One', '/tmp/project-one')
  const projectTwo = projectRow('project-two', 'Project Two', '/tmp/project-two')
  const target: ScheduleNewSessionTarget = {
    kind: 'new-session',
    model: { provider: 'local', model: 'm1' },
    route,
    executionPolicy: { permissionPreset: 'read-only', approvalPolicy: 'never' },
    networkAllowlist: [],
  }
  const groupFirst: ScheduleTask = {
    projectId: projectOne.id,
    groupId: 'group-1',
    target,
    record: { id: 'g1', title: 'Group Schedule', prompt: 'Group prompt', kind: 'every', everySeconds: 120, scheduledAt: '2026-02-01T00:00:00.000Z' },
    completedRuns: 0,
    status: 'active',
    deliveries: [],
    earlierRecordsPruned: false,
    runs: [],
  }
  let groupSecond: ScheduleTask = {
    ...groupFirst,
    projectId: projectTwo.id,
    record: { id: 'g2', title: 'Group Schedule', prompt: 'Group prompt', kind: 'every', everySeconds: 120, scheduledAt: '2026-01-01T00:00:00.000Z' },
    status: 'inactive',
  }
  const listInputs: { projectId?: string }[] = []
  const groupGets: unknown[] = []
  const singleCreates: unknown[] = []
  const groupCreates: unknown[] = []
  const groupUpdates: unknown[] = []
  const groupDeletes: unknown[] = []
  const fixture = mountBrowserTest({
    getSchedules: async (input) => {
      listInputs.push(input)
      const allTasks = [groupFirst, groupSecond]
      return { revision: 1, eventTriggers: [], tasks: allTasks.filter((task) => !input.projectId || task.projectId === input.projectId) }
    },
    getScheduleGroup: async (input) => {
      groupGets.push(input)
      return { revision: 2, eventTriggers: [], tasks: [groupFirst, groupSecond] }
    },
    createSchedule: async (input) => {
      singleCreates.push(input)
      return undefined as never
    },
    createScheduleGroup: async (input) => {
      groupCreates.push(input)
      return { revision: 2, eventTriggers: [], tasks: [groupFirst, groupSecond] }
    },
    updateScheduleGroup: async (input) => {
      groupUpdates.push(input)
      return { revision: 2, eventTriggers: [], tasks: [groupFirst, groupSecond] }
    },
    deleteScheduleGroup: async (input) => {
      groupDeletes.push(input)
      return true
    },
  })
  try {
    await settleBrowserTest(() => {
      setSessions([session])
      setLocalSnapshot([projectOne, projectTwo])
      renderApp(fixture)
    })
    await act(async () => {
      await expect.poll(() => document.querySelector('[data-schedule-group-id="group-1"]')?.textContent).toContain('多项目组 · 2 个副本')
    })
    expect(listInputs.every((input) => input.projectId === projectOne.id)).toBe(true)
    expect(groupGets[0]).toMatchObject({ scopeId: scope.scopeId, generation: scope.generation, projectId: projectOne.id, groupId: 'group-1' })
    const group = document.querySelector('[data-schedule-group-id="group-1"]')!
    expect(group.textContent).toContain('已启用 1')
    expect(group.textContent).toContain('已停用 1')
    expect(group.textContent).toContain('Project One、Project Two')
    expect(group.querySelector('[data-schedule-id="g1"]')?.textContent).toContain('已启用')
    expect(group.querySelector('[data-schedule-id="g2"]')?.textContent).toContain('已停用')
    expect(group.querySelector('[data-schedule-id="g1"]')?.textContent).toContain('执行策略 无人值守：只读 + 不询问')
    expect([...group.querySelectorAll('button')].some((button) => button.textContent?.trim() === '编辑日程')).toBe(false)
    const initialButtons = buttonsWithin('[data-schedule-group-id="group-1"]')
    expect(initialButtons.find((button) => button.textContent?.trim() === '编辑组日程')?.disabled).toBe(true)
    expect(initialButtons.find((button) => button.textContent?.trim() === '删除组日程')?.disabled).toBe(false)
    expect(group.textContent).toContain('组内存在已停用副本，组日程已结束，不能编辑；请删除组日程后重新创建。')
    expect(buttonsWithin('[data-schedule-id="g1"]').some((button) => button.textContent?.trim() === '暂停日程')).toBe(false)
    expect(buttonsWithin('[data-schedule-id="g2"]').some((button) => button.textContent?.trim() === '重新确认并启用')).toBe(false)
    groupSecond = { ...groupSecond, status: 'active' }
    await clickButton('刷新日程')
    await waitUntil(
      () =>
        document.querySelector('[data-schedule-group-id="group-1"]')?.textContent?.includes('已启用 2') === true &&
        buttonsWithin('[data-schedule-group-id="group-1"]').find((button) => button.textContent?.trim() === '编辑组日程')?.disabled === false,
      '组副本恢复活跃后可编辑',
    )

    await clickButton(/^编辑组日程 /)
    await act(async () => {
      await expect.poll(() => document.querySelector('[role="dialog"]')?.textContent).toContain('多项目组项目已锁定，保存会同步更新所有副本。')
    })
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Project One')
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Project Two')
    expect(document.querySelector<HTMLButtonElement>(`#schedule-project-${projectOne.id}`)?.disabled).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('#schedule-project-project-two')?.disabled).toBe(true)
    expect(document.querySelector(`#schedule-project-${projectOne.id}`)?.getAttribute('data-state')).toBe('checked')
    expect(document.querySelector('#schedule-project-project-two')?.getAttribute('data-state')).toBe('checked')
    await fill('日程名称', 'Group Renamed')
    await submitDialog()
    expect(groupUpdates).toEqual([
      {
        ...scope,
        sourceProjectId: projectOne.id,
        groupId: 'group-1',
        request: {
          id: 'g1',
          expected: { record: groupFirst.record, target: groupFirst.target },
          title: 'Group Renamed',
          prompt: 'Group prompt',
        },
      },
    ])

    await waitUntil(() => buttonsWithin('[data-schedule-group-id="group-1"]').find((button) => button.textContent?.trim() === '删除组日程')?.disabled === false, '删除组日程按钮可用')
    await clickButton(/^删除组日程 /)
    expect(groupDeletes).toEqual([{ ...scope, projectId: projectOne.id, groupId: 'group-1' }])
    expect(document.querySelector('[role="dialog"]')).toBeNull()

    await clickButton('新建日程')
    await choose('日程目标', '新建会话')
    await act(async () => {
      document.querySelector<HTMLElement>('#schedule-project-project-two')!.click()
    })
    await settleBrowserTest()
    expect(document.querySelector<HTMLButtonElement>('#schedule-worktree-enabled')?.disabled).toBe(true)
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('多项目组日程不支持 Worktree。')
    await fill('日程名称', 'Group New')
    await fill('投递内容', 'Group new prompt')
    await choose('执行策略', '无人值守：工作区写入 + 不询问')
    await submitDialog()
    expect(singleCreates).toEqual([])
    expect(groupCreates).toHaveLength(1)
    expect(groupCreates[0]).toMatchObject({
      scopeId: scope.scopeId,
      generation: scope.generation,
      projectIds: [projectOne.id, projectTwo.id],
      target: {
        kind: 'new-session',
        model: { provider: 'local', model: 'm1' },
        executionPolicy: { permissionPreset: 'workspace-write', approvalPolicy: 'never' },
      },
      request: { title: 'Group New', prompt: 'Group new prompt', after_seconds: 60 },
    })
    expect((groupCreates[0] as { target: object }).target).not.toHaveProperty('worktree')
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

test('command editor creates supervised shell target with supported policy fields and collapses multi-project selection', async () => {
  const creates: unknown[] = []
  const groupCreates: unknown[] = []
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [] }),
    createSchedule: async (input) => {
      creates.push(input)
      return undefined as never
    },
    createScheduleGroup: async (input) => {
      groupCreates.push(input)
      return { revision: 2, eventTriggers: [], tasks: [] }
    },
  })
  try {
    await settleBrowserTest(() => {
      setSessions([session])
      setLocalSnapshot([projectRow(scope.projectId, 'Project One', '/tmp/project-one'), projectRow('project-two', 'Project Two', '/tmp/project-two')])
      renderApp(fixture)
    })
    await clickButton('新建日程')
    const targetOptions = await openSelect('日程目标')
    expect(targetOptions).toEqual(['已有会话', '新建会话', '固定命令（Shell）', '定时脚本（JS）'])
    await chooseOption('新建会话')
    await act(async () => {
      document.querySelector<HTMLElement>('#schedule-project-project-two')!.click()
    })
    await settleBrowserTest()
    await choose('日程目标', '固定命令（Shell）')
    expect(document.querySelector('#schedule-project-project-two')).toBeNull()
    expect(document.querySelector('#schedule-model')).toBeNull()
    expect(document.querySelector('#schedule-execution-policy')).toBeNull()
    expect(document.querySelector('#schedule-worktree-enabled')).toBeNull()
    expect(document.querySelector('#schedule-command-cwd')).not.toBeNull()
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Project One')

    await fill('日程名称', 'Nightly Shell')
    await fill('命令', '  echo hello  ')
    await fill('工作目录（可选）', 'scripts')
    await fill('超时秒数（1-300）', '301')
    await settleBrowserTest()
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('超时秒数必须为 1-300 的整数。')
    await act(async () => {
      await expect.element(page.getByRole('button', { name: '保存日程', exact: true })).toBeDisabled()
    })
    await fill('超时秒数（1-300）', '120')
    await choose('沙箱策略', '只读（read-only）')
    await clickWithin('[role="dialog"]', '调度策略（可选）')
    expect(document.querySelector('#schedule-policy-overlap')).toBeNull()
    expect(document.querySelector('#schedule-policy-retry-max')).toBeNull()
    await fill('随机延迟秒数（0-3600，可留空）', '30')
    await fill('过期时间（本机时区，可留空）', '2099-12-31T10:00')
    await fill('最大自动执行次数（1-1000000，可留空）', '5')
    await submitDialog()
    expect(groupCreates).toEqual([])
    expect(creates).toHaveLength(1)
    expect(creates[0]).toMatchObject({
      projectId: scope.projectId,
      target: { kind: 'command', cwd: 'scripts', timeoutSeconds: 120, permissionPreset: 'read-only' },
      request: {
        title: 'Nightly Shell',
        prompt: 'echo hello',
        after_seconds: 60,
        policy: { jitterSeconds: 30, expiresAt: new Date('2099-12-31T10:00').toISOString(), maxRuns: 5 },
      },
    })
    const payload = creates[0] as { target: Record<string, unknown>; request: { policy: Record<string, unknown> } }
    expect(payload.target).not.toHaveProperty('worktree')
    expect(payload.target).not.toHaveProperty('executionPolicy')
    expect(payload.target).not.toHaveProperty('model')
    expect(payload.request.policy).not.toHaveProperty('overlap')
    expect(payload.request.policy).not.toHaveProperty('retry')

    await clickButton('新建日程')
    await choose('日程目标', '固定命令（Shell）')
    await fill('日程名称', 'Default Timeout Command')
    await fill('命令', 'ls')
    await fill('工作目录（可选）', '  scripts  ')
    await submitDialog()
    expect(creates).toHaveLength(2)
    expect(creates[1]).toMatchObject({
      projectId: scope.projectId,
      target: { kind: 'command', cwd: 'scripts', timeoutSeconds: 300, permissionPreset: 'workspace-write' },
      request: { title: 'Default Timeout Command', prompt: 'ls', after_seconds: 60 },
    })
    expect((creates[1] as { request: Record<string, unknown> }).request).not.toHaveProperty('policy')
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

test('command schedule cards summarize policy, run now, pause, reconfirm and edit command target while clearing policy with an empty object', async () => {
  const expiresAt = '2099-12-31T02:00:00.000Z'
  const activeCommand: ScheduleTask = {
    projectId: scope.projectId,
    target: { kind: 'command', cwd: '/tmp/work', timeoutSeconds: 90, permissionPreset: 'read-only', networkAllowlist: [] },
    record: { id: 'cmd-active', title: 'Active Command', prompt: 'echo old', kind: 'every', everySeconds: 60, scheduledAt: '2026-02-01T00:00:00.000Z' },
    policy: { jitterSeconds: 15, expiresAt, maxRuns: 5, overlap: 'parallel', retry: { maxRetries: 1, backoffSeconds: 30 } },
    completedRuns: 2,
    status: 'active',
    deliveries: [],
    earlierRecordsPruned: false,
    runs: [
      {
        runId: 'cmd-run',
        source: 'timer',
        occurrenceAt: '2026-01-31T23:59:00.000Z',
        startedAt: '2026-01-31T23:59:01.000Z',
        status: 'launched',
      },
    ],
  }
  const pausedCommand: ScheduleTask = {
    ...activeCommand,
    record: { id: 'cmd-paused', title: 'Paused Command', prompt: 'echo paused', kind: 'every', everySeconds: 60, scheduledAt: '2026-01-01T00:00:00.000Z' },
    policy: { jitterSeconds: 5, overlap: 'parallel', retry: { maxRetries: 2, backoffSeconds: 60 } },
    completedRuns: 0,
    status: 'inactive',
    runs: [],
  }
  const { policy: _legacyPolicy, ...pendingBase } = activeCommand
  const pendingCommand: ScheduleTask = {
    ...pendingBase,
    record: { id: 'cmd-pending', title: 'Pending Command', prompt: 'echo pending', kind: 'every', everySeconds: 60, scheduledAt: '2026-02-01T00:00:00.000Z' },
    status: 'active',
    pendingLaunch: { runId: 'pending-command', source: 'timer', occurrenceAt: '2026-02-01T00:00:00.000Z', startedAt: '2026-02-01T00:00:01.000Z' },
    runs: [],
  }
  const runInputs: unknown[] = []
  const pauses: unknown[] = []
  const reconfirms: unknown[] = []
  const updates: unknown[] = []
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [activeCommand, pausedCommand, pendingCommand] }),
    runSchedule: async (input) => {
      runInputs.push(input)
      return { runId: 'run-cmd', source: 'manual', occurrenceAt: '2026-02-01T00:00:00.000Z', startedAt: '2026-02-01T00:00:01.000Z', status: 'launched' }
    },
    pauseSchedule: async (input) => {
      pauses.push(input)
      return activeCommand.record
    },
    reconfirmSchedule: async (input) => {
      reconfirms.push(input)
      return pausedCommand.record
    },
    updateSchedule: async (input) => {
      updates.push(input)
      return { ...activeCommand.record, prompt: input.request.prompt ?? activeCommand.record.prompt }
    },
  })
  try {
    await settleBrowserTest(() => {
      setSessions([session])
      setLocalSnapshot([projectRow(scope.projectId, 'Project One', '/tmp/project-one')])
      renderApp(fixture)
    })
    await waitUntil(() => document.querySelector('[data-schedule-id="cmd-active"]')?.textContent?.includes('固定命令（Shell）') === true, '命令卡片显示')
    const activeCard = document.querySelector('[data-schedule-id="cmd-active"]')!
    expect(activeCard.textContent).toContain('目标：固定命令（Shell）')
    expect(activeCard.textContent).toContain('超时 90 秒')
    expect(activeCard.textContent).toContain('cwd /tmp/work')
    expect(activeCard.textContent).toContain('沙箱 只读（read-only）')
    expect(activeCard.textContent).toContain('echo old')
    expect(activeCard.textContent).toContain('策略：随机延迟 15 秒')
    expect(activeCard.textContent).toContain('过期')
    expect(activeCard.textContent).toContain('最大自动执行 5 次（已完成 2 次）')
    expect(activeCard.textContent).not.toContain('重叠允许并行')
    expect(activeCard.textContent).not.toContain('重试 1 次')
    expect(activeCard.textContent).toContain('命令输出见运行历史')
    expect(activeCard.textContent).not.toContain('打开结果会话')
    expect(activeCard.textContent).not.toContain('结果会话不可用')
    const pausedCard = document.querySelector('[data-schedule-id="cmd-paused"]')!
    expect(pausedCard.textContent).toContain('策略：随机延迟 5 秒')
    expect(pausedCard.textContent).not.toContain('重试 2 次')
    expect(pausedCard.textContent).not.toContain('重叠允许并行')
    const pendingCard = document.querySelector('[data-schedule-id="cmd-pending"]')!
    expect(pendingCard.textContent).toContain('正在启动命令执行，暂不能运行、暂停、编辑或删除。')
    expect(pendingCard.textContent).toContain('正在启动命令执行…')
    for (const label of ['立即运行', '暂停日程', '编辑日程', '删除日程']) {
      const button = buttonsWithin('[data-schedule-id="cmd-pending"]').find((node) => node.textContent?.trim() === label)
      expect(button, `pending command button ${label}`).toBeDefined()
      expect(button!.disabled).toBe(true)
    }

    await clickWithin('[data-schedule-id="cmd-active"]', '立即运行')
    expect(runInputs).toEqual([{ ...scope, projectId: scope.projectId, id: 'cmd-active' }])
    await clickWithin('[data-schedule-id="cmd-active"]', '暂停日程')
    expect(pauses).toEqual([{ ...scope, projectId: scope.projectId, id: 'cmd-active' }])
    await clickWithin('[data-schedule-id="cmd-paused"]', '重新确认并启用')
    expect(reconfirms).toEqual([{ ...scope, projectId: scope.projectId, request: { id: 'cmd-paused', expected: { record: pausedCommand.record, target: pausedCommand.target } } }])

    await clickWithin('[data-schedule-id="cmd-active"]', '编辑日程')
    expect(document.querySelector<HTMLTextAreaElement>('#schedule-prompt')?.value).toBe('echo old')
    expect(document.querySelector<HTMLInputElement>('#schedule-command-cwd')?.value).toBe('/tmp/work')
    expect(document.querySelector<HTMLInputElement>('#schedule-command-timeout')?.value).toBe('90')
    expect(document.querySelector('#schedule-command-preset')?.textContent).toContain('只读（read-only）')
    await clickWithin('[role="dialog"]', '调度策略（可选）')
    expect(document.querySelector<HTMLInputElement>('#schedule-policy-jitter')?.value).toBe('15')
    expect(document.querySelector<HTMLInputElement>('#schedule-policy-max-runs')?.value).toBe('5')
    expect(document.querySelector<HTMLInputElement>('#schedule-policy-expires')?.value).toBe(formatScheduleLocalDateTime(expiresAt, Intl.DateTimeFormat().resolvedOptions().timeZone).slice(0, 16))
    expect(document.querySelector('#schedule-policy-overlap')).toBeNull()
    expect(document.querySelector('#schedule-policy-retry-max')).toBeNull()
    await fill('命令', 'echo updated')
    await submitDialog()
    expect(updates).toEqual([
      {
        ...scope,
        projectId: scope.projectId,
        request: {
          id: 'cmd-active',
          expected: { record: activeCommand.record, target: activeCommand.target },
          title: 'Active Command',
          prompt: 'echo updated',
          target: { kind: 'command', cwd: '/tmp/work', timeoutSeconds: 90, permissionPreset: 'read-only', networkAllowlist: [] },
          policy: { jitterSeconds: 15, expiresAt, maxRuns: 5 },
        },
      },
    ])
    expect((updates[0] as { request: { policy: Record<string, unknown> } }).request.policy).not.toHaveProperty('overlap')
    expect((updates[0] as { request: { policy: Record<string, unknown> } }).request.policy).not.toHaveProperty('retry')

    await clickWithin('[data-schedule-id="cmd-active"]', '编辑日程')
    await clickWithin('[role="dialog"]', '调度策略（可选）')
    await fill('随机延迟秒数（0-3600，可留空）', '')
    await fill('过期时间（本机时区，可留空）', '')
    await fill('最大自动执行次数（1-1000000，可留空）', '')
    await submitDialog()
    expect(updates[1]).toMatchObject({ projectId: scope.projectId, request: { id: 'cmd-active', policy: {} } })
    expect((updates[1] as { request: Record<string, unknown> }).request.policy).toEqual({})
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

test('script editor creates supervised Node sandbox target with supported policy fields and default timeout/preset', async () => {
  const creates: unknown[] = []
  const groupCreates: unknown[] = []
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [] }),
    createSchedule: async (input) => {
      creates.push(input)
      return undefined as never
    },
    createScheduleGroup: async (input) => {
      groupCreates.push(input)
      return { revision: 2, eventTriggers: [], tasks: [] }
    },
  })
  try {
    await settleBrowserTest(() => {
      setSessions([session])
      setLocalSnapshot([projectRow(scope.projectId, 'Project One', '/tmp/project-one'), projectRow('project-two', 'Project Two', '/tmp/project-two')])
      renderApp(fixture)
    })
    await clickButton('新建日程')
    const targetOptions = await openSelect('日程目标')
    expect(targetOptions).toEqual(['已有会话', '新建会话', '固定命令（Shell）', '定时脚本（JS）'])
    await chooseOption('新建会话')
    await act(async () => {
      document.querySelector<HTMLElement>('#schedule-project-project-two')!.click()
    })
    await settleBrowserTest()
    await choose('日程目标', '定时脚本（JS）')
    expect(document.querySelector('#schedule-project-project-two')).toBeNull()
    expect(document.querySelector('#schedule-model')).toBeNull()
    expect(document.querySelector('#schedule-execution-policy')).toBeNull()
    expect(document.querySelector('#schedule-worktree-enabled')).toBeNull()
    expect(document.querySelector('#schedule-command-cwd')).toBeNull()
    expect(document.querySelector<HTMLInputElement>('#schedule-script-timeout')?.value).toBe('300')
    expect(document.querySelector('#schedule-script-preset')?.textContent).toContain('工作区写入（workspace-write）')
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Project One')

    await fill('日程名称', 'Nightly Script')
    await fill('脚本内容', '  console.log("hi")  ')
    await fill('超时秒数（1-300）', '301')
    await settleBrowserTest()
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('超时秒数必须为 1-300 的整数。')
    await act(async () => {
      await expect.element(page.getByRole('button', { name: '保存日程', exact: true })).toBeDisabled()
    })
    await fill('超时秒数（1-300）', '120')
    await choose('沙箱策略', '只读（read-only）')
    await clickWithin('[role="dialog"]', '调度策略（可选）')
    expect(document.querySelector('#schedule-policy-overlap')).toBeNull()
    expect(document.querySelector('#schedule-policy-retry-max')).toBeNull()
    await fill('随机延迟秒数（0-3600，可留空）', '30')
    await fill('过期时间（本机时区，可留空）', '2099-12-31T10:00')
    await fill('最大自动执行次数（1-1000000，可留空）', '5')
    await submitDialog()
    expect(groupCreates).toEqual([])
    expect(creates).toHaveLength(1)
    expect(creates[0]).toMatchObject({
      projectId: scope.projectId,
      target: { kind: 'script', timeoutSeconds: 120, permissionPreset: 'read-only' },
      request: {
        title: 'Nightly Script',
        prompt: 'console.log("hi")',
        after_seconds: 60,
        policy: { jitterSeconds: 30, expiresAt: new Date('2099-12-31T10:00').toISOString(), maxRuns: 5 },
      },
    })
    const payload = creates[0] as { target: Record<string, unknown>; request: { policy: Record<string, unknown> } }
    expect(payload.target).not.toHaveProperty('cwd')
    expect(payload.target).not.toHaveProperty('model')
    expect(payload.target).not.toHaveProperty('worktree')
    expect(payload.target).not.toHaveProperty('executionPolicy')
    expect(payload.request.policy).not.toHaveProperty('overlap')
    expect(payload.request.policy).not.toHaveProperty('retry')

    await clickButton('新建日程')
    await choose('日程目标', '定时脚本（JS）')
    await fill('日程名称', 'Default Timeout Script')
    await fill('脚本内容', '1 + 1')
    await submitDialog()
    expect(creates).toHaveLength(2)
    expect(creates[1]).toMatchObject({
      projectId: scope.projectId,
      target: { kind: 'script', timeoutSeconds: 300, permissionPreset: 'workspace-write' },
      request: { title: 'Default Timeout Script', prompt: '1 + 1', after_seconds: 60 },
    })
    expect((creates[1] as { request: Record<string, unknown> }).request).not.toHaveProperty('policy')
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

test('script schedule cards summarize target and policy, disable pending actions, hide exhausted reconfirm and edit script target clearing policy', async () => {
  const expiresAt = '2099-12-31T02:00:00.000Z'
  const activeScript: ScheduleTask = {
    projectId: scope.projectId,
    target: { kind: 'script', timeoutSeconds: 90, permissionPreset: 'read-only', networkAllowlist: [] },
    record: { id: 'script-active', title: 'Active Script', prompt: "console.log('<b>old</b>')", kind: 'every', everySeconds: 60, scheduledAt: '2026-02-01T00:00:00.000Z' },
    policy: { jitterSeconds: 15, expiresAt, maxRuns: 5, overlap: 'parallel', retry: { maxRetries: 1, backoffSeconds: 30 } },
    completedRuns: 2,
    status: 'active',
    deliveries: [],
    earlierRecordsPruned: false,
    runs: [
      {
        runId: 'script-run',
        source: 'timer',
        occurrenceAt: '2026-01-31T23:59:00.000Z',
        startedAt: '2026-01-31T23:59:01.000Z',
        status: 'launched',
        taskId: 'result-task',
        sessionId: 'result-session',
      },
    ],
  }
  const pausedScript: ScheduleTask = {
    ...activeScript,
    record: { id: 'script-paused', title: 'Paused Script', prompt: 'console.log("paused")', kind: 'every', everySeconds: 60, scheduledAt: '2026-01-01T00:00:00.000Z' },
    policy: { jitterSeconds: 5, overlap: 'parallel', retry: { maxRetries: 2, backoffSeconds: 60 } },
    completedRuns: 0,
    status: 'inactive',
    runs: [],
  }
  const exhaustedScript: ScheduleTask = {
    ...activeScript,
    record: { id: 'script-exhausted', title: 'Exhausted Script', prompt: 'console.log("exhausted")', kind: 'every', everySeconds: 60, scheduledAt: '2026-01-01T00:00:00.000Z' },
    policy: { maxRuns: 2 },
    completedRuns: 2,
    status: 'inactive',
    runs: [],
  }
  const { policy: _legacyPolicy, ...pendingBase } = activeScript
  const pendingScript: ScheduleTask = {
    ...pendingBase,
    record: { id: 'script-pending', title: 'Pending Script', prompt: 'console.log("pending")', kind: 'every', everySeconds: 60, scheduledAt: '2026-02-01T00:00:00.000Z' },
    status: 'active',
    pendingLaunch: { runId: 'pending-script', source: 'timer', occurrenceAt: '2026-02-01T00:00:00.000Z', startedAt: '2026-02-01T00:00:01.000Z' },
    runs: [],
  }
  const runInputs: unknown[] = []
  const pauses: unknown[] = []
  const reconfirms: unknown[] = []
  const updates: unknown[] = []
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [activeScript, pausedScript, exhaustedScript, pendingScript] }),
    runSchedule: async (input) => {
      runInputs.push(input)
      return { runId: 'run-script', source: 'manual', occurrenceAt: '2026-02-01T00:00:00.000Z', startedAt: '2026-02-01T00:00:01.000Z', status: 'launched' }
    },
    pauseSchedule: async (input) => {
      pauses.push(input)
      return activeScript.record
    },
    reconfirmSchedule: async (input) => {
      reconfirms.push(input)
      return pausedScript.record
    },
    updateSchedule: async (input) => {
      updates.push(input)
      return { ...activeScript.record, prompt: input.request.prompt ?? activeScript.record.prompt }
    },
  })
  try {
    await settleBrowserTest(() => {
      setSessions([session, resultSession])
      setLocalSnapshot([projectRow(scope.projectId, 'Project One', '/tmp/project-one')])
      renderApp(fixture)
    })
    await waitUntil(() => document.querySelector('[data-schedule-id="script-active"]')?.textContent?.includes('定时脚本（JS）') === true, '脚本卡片显示')
    const activeCard = document.querySelector('[data-schedule-id="script-active"]')!
    expect(activeCard.textContent).toContain('目标：定时脚本（JS）')
    expect(activeCard.textContent).toContain('超时 90 秒')
    expect(activeCard.textContent).toContain('沙箱 只读（read-only）')
    expect(activeCard.textContent).not.toContain('cwd ')
    expect(activeCard.textContent).toContain('策略：随机延迟 15 秒')
    expect(activeCard.textContent).toContain('过期')
    expect(activeCard.textContent).toContain('最大自动执行 5 次（已完成 2 次）')
    expect(activeCard.textContent).not.toContain('重叠允许并行')
    expect(activeCard.textContent).not.toContain('重试 1 次')
    expect(activeCard.textContent).toContain('脚本输出见运行历史')
    expect(activeCard.textContent).not.toContain('打开结果会话')
    expect(activeCard.textContent).not.toContain('结果会话不可用')
    const scriptPre = activeCard.querySelector('pre')!
    expect(scriptPre.tagName).toBe('PRE')
    expect(scriptPre.textContent).toBe("console.log('<b>old</b>')")
    expect(scriptPre.querySelector('b')).toBeNull()
    const pausedCard = document.querySelector('[data-schedule-id="script-paused"]')!
    expect(pausedCard.textContent).toContain('策略：随机延迟 5 秒')
    expect(pausedCard.textContent).not.toContain('重试 2 次')
    expect(pausedCard.textContent).not.toContain('重叠允许并行')
    const exhaustedCard = document.querySelector('[data-schedule-id="script-exhausted"]')!
    expect(exhaustedCard.textContent).toContain('已达最大执行次数，请新建日程。')
    expect(buttonsWithin('[data-schedule-id="script-exhausted"]').some((button) => button.textContent?.trim() === '重新确认并启用')).toBe(false)
    const pendingCard = document.querySelector('[data-schedule-id="script-pending"]')!
    expect(pendingCard.textContent).toContain('正在启动脚本执行，暂不能运行、暂停、编辑或删除。')
    expect(pendingCard.textContent).toContain('正在启动脚本执行…')
    for (const label of ['立即运行', '暂停日程', '编辑日程', '删除日程']) {
      const button = buttonsWithin('[data-schedule-id="script-pending"]').find((node) => node.textContent?.trim() === label)
      expect(button, `pending script button ${label}`).toBeDefined()
      expect(button!.disabled).toBe(true)
    }

    await clickWithin('[data-schedule-id="script-active"]', '立即运行')
    expect(runInputs).toEqual([{ ...scope, projectId: scope.projectId, id: 'script-active' }])
    await clickWithin('[data-schedule-id="script-active"]', '暂停日程')
    expect(pauses).toEqual([{ ...scope, projectId: scope.projectId, id: 'script-active' }])
    await clickWithin('[data-schedule-id="script-paused"]', '重新确认并启用')
    expect(reconfirms).toEqual([{ ...scope, projectId: scope.projectId, request: { id: 'script-paused', expected: { record: pausedScript.record, target: pausedScript.target } } }])

    await clickWithin('[data-schedule-id="script-active"]', '编辑日程')
    expect(document.querySelector<HTMLTextAreaElement>('#schedule-prompt')?.value).toBe("console.log('<b>old</b>')")
    expect(document.querySelector('#schedule-command-cwd')).toBeNull()
    expect(document.querySelector<HTMLInputElement>('#schedule-script-timeout')?.value).toBe('90')
    expect(document.querySelector('#schedule-script-preset')?.textContent).toContain('只读（read-only）')
    await clickWithin('[role="dialog"]', '调度策略（可选）')
    expect(document.querySelector<HTMLInputElement>('#schedule-policy-jitter')?.value).toBe('15')
    expect(document.querySelector<HTMLInputElement>('#schedule-policy-max-runs')?.value).toBe('5')
    expect(document.querySelector<HTMLInputElement>('#schedule-policy-expires')?.value).toBe(formatScheduleLocalDateTime(expiresAt, Intl.DateTimeFormat().resolvedOptions().timeZone).slice(0, 16))
    expect(document.querySelector('#schedule-policy-overlap')).toBeNull()
    expect(document.querySelector('#schedule-policy-retry-max')).toBeNull()
    await fill('脚本内容', '  console.log("updated")  ')
    await submitDialog()
    expect(updates).toEqual([
      {
        ...scope,
        projectId: scope.projectId,
        request: {
          id: 'script-active',
          expected: { record: activeScript.record, target: activeScript.target },
          title: 'Active Script',
          prompt: 'console.log("updated")',
          target: { kind: 'script', timeoutSeconds: 90, permissionPreset: 'read-only', networkAllowlist: [] },
          policy: { jitterSeconds: 15, expiresAt, maxRuns: 5 },
        },
      },
    ])
    expect((updates[0] as { request: { policy: Record<string, unknown> } }).request.policy).not.toHaveProperty('overlap')
    expect((updates[0] as { request: { policy: Record<string, unknown> } }).request.policy).not.toHaveProperty('retry')

    await clickWithin('[data-schedule-id="script-active"]', '编辑日程')
    await clickWithin('[role="dialog"]', '调度策略（可选）')
    await fill('随机延迟秒数（0-3600，可留空）', '')
    await fill('过期时间（本机时区，可留空）', '')
    await fill('最大自动执行次数（1-1000000，可留空）', '')
    await submitDialog()
    expect(updates[1]).toMatchObject({ projectId: scope.projectId, request: { id: 'script-active', policy: {} } })
    expect((updates[1] as { request: Record<string, unknown> }).request.policy).toEqual({})
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

test('schedule policy editor echoes, updates, clears, preserves retry state summary and omits empty create policy', async () => {
  const expiresAt = '2099-12-31T03:00:00.000Z'
  const policyTask: ScheduleTask = {
    projectId: scope.projectId,
    target: {
      kind: 'new-session',
      model: { provider: 'local', model: 'm1' },
      route,
      executionPolicy: { permissionPreset: 'workspace-write', approvalPolicy: 'never' },
      networkAllowlist: [],
    },
    record: { id: 'policy-task', title: 'Policy Task', prompt: 'Prompt', kind: 'every', everySeconds: 60, scheduledAt: '2026-02-01T00:00:00.000Z' },
    policy: { jitterSeconds: 20, expiresAt, maxRuns: 3, overlap: 'parallel', retry: { maxRetries: 2, backoffSeconds: 60 } },
    completedRuns: 1,
    retryState: { occurrenceAt: '2026-01-31T23:59:00.000Z', attempts: 2, dueAt: '2026-01-31T23:59:30.000Z' },
    status: 'active',
    deliveries: [],
    earlierRecordsPruned: false,
    runs: [],
  }
  const { retryState: _retryState, ...policyTaskWithoutRetry } = policyTask
  const exhaustedTask: ScheduleTask = {
    ...policyTaskWithoutRetry,
    record: { id: 'exhausted-task', title: 'Exhausted Task', prompt: 'Prompt', kind: 'every', everySeconds: 60, scheduledAt: '2026-01-01T00:00:00.000Z' },
    policy: { maxRuns: 3 },
    completedRuns: 3,
    status: 'inactive',
  }
  const sessionPolicyTask: ScheduleTask = {
    ...sessionTask({ id: 'session-policy', title: 'Session Policy', prompt: 'Prompt', kind: 'every', everySeconds: 60, scheduledAt: '2026-02-01T00:00:00.000Z' }),
    policy: { jitterSeconds: 5, expiresAt },
  }
  const updates: unknown[] = []
  const creates: unknown[] = []
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [policyTask, exhaustedTask, sessionPolicyTask] }),
    updateSchedule: async (input) => {
      updates.push(input)
      return { ...policyTask.record, title: input.request.title ?? policyTask.record.title }
    },
    createSchedule: async (input) => {
      creates.push(input)
      return undefined as never
    },
  })
  try {
    await settleBrowserTest(() => {
      setSessions([session])
      setLocalSnapshot([projectRow(scope.projectId, 'Schedule Project', '/tmp/schedule-project')])
      renderApp(fixture)
    })
    await waitUntil(() => document.querySelector('[data-schedule-id="policy-task"]')?.textContent?.includes('策略：随机延迟 20 秒') === true, '策略摘要显示')
    const card = document.querySelector('[data-schedule-id="policy-task"]')!
    expect(card.textContent).toContain('最大自动执行 3 次（已完成 1 次）')
    expect(card.textContent).toContain('重叠允许并行')
    expect(card.textContent).toContain('重试 2 次 · 退避 60 秒')
    expect(card.textContent).toContain('等待重试（第 2 次')
    expect(card.textContent).toContain('已启用')
    const exhaustedCard = document.querySelector('[data-schedule-id="exhausted-task"]')!
    expect(exhaustedCard.textContent).toContain('已停用')
    expect(exhaustedCard.textContent).toContain('最后计划时间')
    expect(exhaustedCard.textContent).toContain('最大自动执行 3 次（已完成 3 次）')

    await clickWithin('[data-schedule-id="session-policy"]', '编辑日程')
    await clickWithin('[role="dialog"]', '调度策略（可选）')
    expect(document.querySelector('#schedule-policy-overlap')).toBeNull()
    expect(document.querySelector<HTMLInputElement>('#schedule-policy-jitter')?.value).toBe('5')
    expect(document.querySelector<HTMLInputElement>('#schedule-policy-retry-max')).not.toBeNull()
    await clickButton('取消')

    await clickWithin('[data-schedule-id="policy-task"]', '编辑日程')
    await clickWithin('[role="dialog"]', '调度策略（可选）')
    expect(document.querySelector<HTMLInputElement>('#schedule-policy-jitter')?.value).toBe('20')
    expect(document.querySelector<HTMLInputElement>('#schedule-policy-max-runs')?.value).toBe('3')
    expect(document.querySelector<HTMLInputElement>('#schedule-policy-expires')?.value).toBe(formatScheduleLocalDateTime(expiresAt, Intl.DateTimeFormat().resolvedOptions().timeZone).slice(0, 16))
    expect(document.querySelector('#schedule-policy-overlap')?.textContent).toContain('允许并行')
    expect(document.querySelector<HTMLInputElement>('#schedule-policy-retry-max')?.value).toBe('2')
    expect(document.querySelector<HTMLInputElement>('#schedule-policy-retry-backoff')?.value).toBe('60')
    await fill('日程名称', 'Policy Renamed')
    await submitDialog()
    expect(updates[0]).toMatchObject({
      projectId: scope.projectId,
      request: {
        id: 'policy-task',
        expected: { record: policyTask.record, target: policyTask.target },
        title: 'Policy Renamed',
        prompt: 'Prompt',
        target: {
          kind: 'new-session',
          model: { provider: 'local', model: 'm1' },
          executionPolicy: { permissionPreset: 'workspace-write', approvalPolicy: 'never' },
        },
      },
    })
    expect((updates[0] as { request: Record<string, unknown> }).request).not.toHaveProperty('policy')

    await clickWithin('[data-schedule-id="policy-task"]', '编辑日程')
    await clickWithin('[role="dialog"]', '调度策略（可选）')
    await fill('随机延迟秒数（0-3600，可留空）', '')
    await fill('过期时间（本机时区，可留空）', '')
    await fill('最大自动执行次数（1-1000000，可留空）', '')
    await fill('最多重试次数（0-5，可留空）', '')
    await fill('重试退避秒数（30-86400，可留空）', '')
    await choose('重叠策略', '跳过（默认）')
    await submitDialog()
    expect(updates[1]).toMatchObject({ projectId: scope.projectId, request: { id: 'policy-task', policy: {} } })
    expect((updates[1] as { request: Record<string, unknown> }).request.policy).toEqual({})

    await clickButton('新建日程')
    await choose('日程目标', '新建会话')
    await fill('日程名称', 'No Policy')
    await fill('投递内容', 'Prompt')
    await submitDialog()
    expect(creates).toHaveLength(1)
    expect((creates[0] as { request: Record<string, unknown> }).request).not.toHaveProperty('policy')
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

test('schedule editor blocks past expiry changes and omits an unchanged expired policy on title-only updates', async () => {
  const expiredAt = new Date(Date.now() - 3600_000).toISOString()
  const expiredTask: ScheduleTask = {
    ...sessionTask(
      { id: 'expired-policy', title: 'Expired Policy', prompt: 'Prompt', kind: 'every', everySeconds: 60, scheduledAt: '2025-12-31T00:00:00.000Z' },
      { status: 'active', policy: { expiresAt: expiredAt, jitterSeconds: 7 } },
    ),
  }
  const updates: unknown[] = []
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [expiredTask] }),
    updateSchedule: async (input) => {
      updates.push(input)
      return { ...expiredTask.record, title: input.request.title ?? expiredTask.record.title }
    },
  })
  try {
    await settleBrowserTest(() => {
      setSessions([session])
      setLocalSnapshot([projectRow(scope.projectId, 'Schedule Project', '/tmp/schedule-project')])
      renderApp(fixture)
    })
    await waitUntil(() => document.querySelector('[data-schedule-id="expired-policy"]') !== null, '过期策略日程加载')
    await clickWithin('[data-schedule-id="expired-policy"]', '编辑日程')
    await clickWithin('[role="dialog"]', '调度策略（可选）')
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('过期时间必须晚于当前时间。')
    await fill('日程名称', 'Expired Policy Renamed')
    await submitDialog()
    expect(updates[0]).toMatchObject({ projectId: scope.projectId, request: { id: 'expired-policy', title: 'Expired Policy Renamed' } })
    expect((updates[0] as { request: Record<string, unknown> }).request).not.toHaveProperty('policy')

    await clickButton('新建日程')
    await choose('日程目标', '已有会话')
    await fill('日程名称', 'Past Expiry')
    await fill('投递内容', 'Prompt')
    await clickWithin('[role="dialog"]', '调度策略（可选）')
    await fill('过期时间（本机时区，可留空）', '2020-01-01T00:00')
    await act(async () => {
      await expect.poll(() => document.querySelector('[role="dialog"]')?.textContent).toContain('过期时间必须晚于当前时间。')
    })
    expect(document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')?.disabled).toBe(true)
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

test('history status filter queries command runs and renders safe output while suppressing result session links', async () => {
  const records: ScheduleHistoryRecord[] = [
    historyRecord({
      runId: 'cmd-ok',
      title: 'Shell OK',
      status: 'launched',
      scheduleId: 'sched-cmd',
      executionKind: 'command',
      finishedAt: '2026-01-01T00:00:05.000Z',
      command: { exitCode: 0, output: '<b>hello</b>\nline2', durationMs: 123, timedOut: false, truncated: false },
    }),
    historyRecord({
      runId: 'cmd-fail',
      title: 'Shell Fail',
      status: 'failed',
      scheduleId: 'sched-cmd',
      executionKind: 'command',
      finishedAt: '2026-01-01T00:00:06.000Z',
      reason: '命令超时',
      command: { exitCode: null, output: '', durationMs: 500, timedOut: true, truncated: true },
    }),
    historyRecord({
      runId: 'other-run',
      title: 'Other Run',
      status: 'launched',
      finishedAt: '2026-01-01T00:00:07.000Z',
      readAt: '2026-01-01T00:01:00.000Z',
    }),
  ]
  const listInputs: { status?: string; unread?: boolean; archived?: boolean; projectId?: string; limit?: number }[] = []
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [] }),
    listScheduleRuns: async (input) => {
      listInputs.push(input)
      const matching = records.filter(
        (record) =>
          record.projectId === input.projectId &&
          (input.archived === undefined || (record.archivedAt !== undefined) === input.archived) &&
          (input.status === undefined || record.status === input.status),
      )
      const unreadCount = matching.filter((record) => record.readAt === undefined).length
      const filtered = input.unread === undefined ? matching : matching.filter((record) => (record.readAt === undefined) === input.unread)
      return { revision: 1, records: filtered, unreadCount }
    },
  })
  try {
    await settleBrowserTest(() => {
      setSessions([session])
      setLocalSnapshot([projectRow(scope.projectId, 'Schedule Project', '/tmp/schedule-project')])
      renderApp(fixture)
    })
    await openHistory()
    await waitUntil(() => document.querySelector('[data-schedule-run-id="cmd-ok"]') !== null, '命令历史加载')
    expect(listInputs[0]).toMatchObject({ projectId: scope.projectId, archived: false, limit: 30 })
    expect(listInputs[0]).not.toHaveProperty('status')
    expect([...document.querySelectorAll('[data-slot="badge"]')].map((node) => node.textContent)).toContain('未读 2')
    const okCard = document.querySelector('[data-schedule-run-id="cmd-ok"]')!
    expect(okCard.textContent).toContain('命令 · 退出码：0')
    expect(okCard.textContent).toContain('耗时 123 ms')
    expect(okCard.textContent).not.toContain('命令输出见历史')
    expect(okCard.querySelector('[data-slot="button"][aria-label*="结果会话"]')).toBeNull()
    expect(okCard.textContent).not.toContain('打开结果会话')
    const output = okCard.querySelector<HTMLElement>('[data-command-output]')!
    expect(output.tagName).toBe('PRE')
    expect(output.textContent).toBe('<b>hello</b>\nline2')
    expect(output.querySelector('b')).toBeNull()

    await choose('状态筛选', '失败')
    expect(listInputs.at(-1)).toMatchObject({ status: 'failed', projectId: scope.projectId })
    await waitUntil(() => document.querySelector('[data-schedule-run-id="cmd-fail"]') !== null, '失败状态筛选加载')
    expect(document.querySelector('[data-schedule-run-id="cmd-ok"]')).toBeNull()
    const failedCard = document.querySelector('[data-schedule-run-id="cmd-fail"]')!
    expect(failedCard.textContent).not.toContain('退出码：null')
    expect(failedCard.textContent).not.toContain('null')
    expect(failedCard.textContent).toContain('已超时 · 无退出码')
    expect(failedCard.textContent).toContain('耗时 500 ms')
    expect(failedCard.textContent).toContain('输出已截断')
    expect([...document.querySelectorAll('[data-slot="badge"]')].map((node) => node.textContent)).toContain('未读 1')
    expect([...document.querySelectorAll('button')].find((button) => button.textContent?.trim() === '全部已读')?.disabled).toBe(true)
    expect(document.body.textContent).toContain('状态筛选下已禁用')

    await choose('状态筛选', '已启动')
    expect(listInputs.at(-1)).toMatchObject({ status: 'launched', projectId: scope.projectId })
    await waitUntil(() => document.querySelector('[data-schedule-run-id="cmd-ok"]') !== null, '已启动状态筛选加载')
    await choose('状态筛选', '全部')
    expect(listInputs.at(-1)).not.toHaveProperty('status')
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

test('history renders command and script output by explicit executionKind without result session links', async () => {
  const records: ScheduleHistoryRecord[] = [
    historyRecord({
      runId: 'command-ok',
      title: 'Command Run',
      scheduleId: 'sched-cmd',
      executionKind: 'command',
      finishedAt: '2026-01-01T00:00:05.000Z',
      command: { exitCode: 0, output: '<b>command output</b>', durationMs: 12, timedOut: false, truncated: false },
      taskId: 'result-task',
      sessionId: 'result-session',
    }),
    historyRecord({
      runId: 'script-ok',
      title: 'Script Run',
      scheduleId: 'sched-script',
      executionKind: 'script',
      finishedAt: '2026-01-01T00:00:06.000Z',
      command: { exitCode: 0, output: "<script>alert('x')</script>", durationMs: 34, timedOut: false, truncated: false },
      taskId: 'result-task',
      sessionId: 'result-session',
    }),
    historyRecord({
      runId: 'missing-kind',
      title: 'Missing Kind Run',
      scheduleId: 'sched-cmd',
      finishedAt: '2026-01-01T00:00:07.000Z',
      command: { exitCode: 0, output: 'unlabeled output', durationMs: 8, timedOut: false, truncated: false },
      taskId: 'result-task',
      sessionId: 'result-session',
    }),
  ]
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [] }),
    listScheduleRuns: async () => ({ revision: 1, records, unreadCount: records.length }),
  })
  try {
    await settleBrowserTest(() => {
      setSessions([session, resultSession])
      setLocalSnapshot([projectRow(scope.projectId, 'Schedule Project', '/tmp/schedule-project')])
      renderApp(fixture)
    })
    await openHistory()
    await waitUntil(() => document.querySelector('[data-schedule-run-id="script-ok"]') !== null, '脚本历史加载')
    const commandCard = document.querySelector('[data-schedule-run-id="command-ok"]')!
    expect(commandCard.textContent).toContain('命令 · 退出码：0')
    expect(commandCard.textContent).not.toContain('脚本 · 退出码：0')
    expect(commandCard.textContent).not.toContain('打开结果会话')
    expect(commandCard.textContent).not.toContain('结果会话不可用')
    expect(commandCard.querySelector('[data-slot="button"][aria-label*="结果会话"]')).toBeNull()
    const missingKindCard = document.querySelector('[data-schedule-run-id="missing-kind"]')!
    expect(missingKindCard.querySelector('[data-command-output]')).toBeNull()
    expect(missingKindCard.textContent).not.toContain('unlabeled output')
    const scriptCard = document.querySelector('[data-schedule-run-id="script-ok"]')!
    expect(scriptCard.textContent).toContain('脚本 · 退出码：0')
    expect(scriptCard.textContent).toContain('耗时 34 ms')
    expect(scriptCard.textContent).not.toContain('输出见历史')
    expect(scriptCard.textContent).not.toContain('打开结果会话')
    expect(scriptCard.textContent).not.toContain('结果会话不可用')
    expect(scriptCard.querySelector('[data-slot="button"][aria-label*="结果会话"]')).toBeNull()
    const output = scriptCard.querySelector<HTMLElement>('[data-command-output]')!
    expect(output.tagName).toBe('PRE')
    expect(output.textContent).toBe("<script>alert('x')</script>")
    expect(output.querySelector('script')).toBeNull()
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

test('history labels API-triggered schedule runs', async () => {
  const record = historyRecord({
    runId: 'api-run',
    title: 'API Run',
    scheduleId: 'sched-api',
    source: 'api',
    finishedAt: '2026-01-01T00:00:05.000Z',
    readAt: '2026-01-01T00:01:00.000Z',
  })
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [] }),
    listScheduleRuns: async () => ({ revision: 1, records: [record], unreadCount: 0 }),
  })
  try {
    await settleBrowserTest(() => {
      setSessions([session])
      setLocalSnapshot([projectRow(scope.projectId, 'Schedule Project', '/tmp/schedule-project')])
      renderApp(fixture)
    })
    await openHistory()
    await waitUntil(() => document.querySelector('[data-schedule-run-id="api-run"]') !== null, 'API 来源历史加载')
    const card = document.querySelector('[data-schedule-run-id="api-run"]')!
    expect(card.textContent).toContain('API 触发 · 已启动')
    expect(card.textContent).toContain('API Run')
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

test('policy validation errors stay visible when the policy disclosure is collapsed and block saving', async () => {
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [] }),
  })
  try {
    await cdp().send('Emulation.setTimezoneOverride', { timezoneId: 'America/New_York' })
    await settleBrowserTest(() => {
      setSessions([session])
      setLocalSnapshot([projectRow(scope.projectId, 'Schedule Project', '/tmp/schedule-project')])
      renderApp(fixture)
    })
    await clickButton('新建日程')
    await choose('日程目标', '新建会话')
    await fill('日程名称', 'Policy Validation')
    await fill('投递内容', 'Prompt')
    await clickWithin('[role="dialog"]', '调度策略（可选）')
    const dialogAlert = (): string => document.querySelector('[role="dialog"] [role="alert"]')?.textContent ?? ''
    await fill('随机延迟秒数（0-3600，可留空）', '4000')
    await settleBrowserTest()
    expect(dialogAlert()).toContain('随机延迟秒数必须为 0-3600 的整数。')
    await act(async () => {
      await expect.element(page.getByRole('button', { name: '保存日程', exact: true })).toBeDisabled()
    })
    await clickWithin('[role="dialog"]', '调度策略（可选）')
    expect(dialogAlert()).toContain('随机延迟秒数必须为 0-3600 的整数。')
    await act(async () => {
      await expect.element(page.getByRole('button', { name: '保存日程', exact: true })).toBeDisabled()
    })

    await clickWithin('[role="dialog"]', '调度策略（可选）')
    await fill('随机延迟秒数（0-3600，可留空）', '')
    await fill('最大自动执行次数（1-1000000，可留空）', '0')
    await settleBrowserTest()
    expect(dialogAlert()).toContain('最大执行次数必须为 1-1000000 的整数。')
    await act(async () => {
      await expect.element(page.getByRole('button', { name: '保存日程', exact: true })).toBeDisabled()
    })

    await fill('最大自动执行次数（1-1000000，可留空）', '')
    await fill('最多重试次数（0-5，可留空）', '2')
    await settleBrowserTest()
    expect(dialogAlert()).toContain('重试次数与退避秒数需同时填写。')
    await act(async () => {
      await expect.element(page.getByRole('button', { name: '保存日程', exact: true })).toBeDisabled()
    })
    await fill('重试退避秒数（30-86400，可留空）', '60')
    await settleBrowserTest()
    expect(document.querySelector('[role="dialog"] [role="alert"]')).toBeNull()

    await fill('过期时间（本机时区，可留空）', '2026-03-08T02:30')
    await settleBrowserTest()
    expect(dialogAlert()).toContain('过期时间无效')
    await act(async () => {
      await expect.element(page.getByRole('button', { name: '保存日程', exact: true })).toBeDisabled()
    })
    await fill('过期时间（本机时区，可留空）', '')
    await settleBrowserTest()
    expect(document.querySelector('[role="dialog"] [role="alert"]')).toBeNull()
    await act(async () => {
      await expect.element(page.getByRole('button', { name: '保存日程', exact: true })).toBeEnabled()
    })
  } finally {
    await cdp().send('Emulation.setTimezoneOverride', { timezoneId: '' })
    await fixture.dispose()
    clearWorkbench()
  }
})

test('expired or exhausted inactive recurring schedules hide reconfirm and show guidance while normal inactive ones allow reconfirm', async () => {
  const now = Date.now()
  const expiredAt = new Date(now - 3600_000).toISOString()
  const expiredTask = sessionTask(
    { id: 'expired-task', title: 'Expired Schedule', prompt: 'Prompt', kind: 'every', everySeconds: 60, scheduledAt: '2025-12-31T00:00:00.000Z' },
    { status: 'inactive', policy: { expiresAt: expiredAt } },
  )
  const exhaustedTask = sessionTask(
    { id: 'exhausted-task', title: 'Exhausted Schedule', prompt: 'Prompt', kind: 'every', everySeconds: 60, scheduledAt: '2025-12-31T00:00:00.000Z' },
    { status: 'inactive', policy: { maxRuns: 3 }, completedRuns: 3 },
  )
  const bothTask = sessionTask(
    { id: 'both-task', title: 'Expired And Exhausted', prompt: 'Prompt', kind: 'every', everySeconds: 60, scheduledAt: '2025-12-31T00:00:00.000Z' },
    { status: 'inactive', policy: { expiresAt: expiredAt, maxRuns: 2 }, completedRuns: 2 },
  )
  const normalInactive = sessionTask(
    { id: 'normal-inactive', title: 'Normal Inactive', prompt: 'Prompt', kind: 'every', everySeconds: 60, scheduledAt: '2025-12-31T00:00:00.000Z' },
    { status: 'inactive' },
  )
  const reconfirms: unknown[] = []
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [expiredTask, exhaustedTask, bothTask, normalInactive] }),
    reconfirmSchedule: async (input) => {
      reconfirms.push(input)
      return normalInactive.record
    },
  })
  try {
    await settleBrowserTest(() => {
      setSessions([session])
      setLocalSnapshot([projectRow(scope.projectId, 'Schedule Project', '/tmp/schedule-project')])
      renderApp(fixture)
    })
    await waitUntil(() => document.querySelector('[data-schedule-id="expired-task"]') !== null, '过期日程加载')
    const expiredCard = document.querySelector('[data-schedule-id="expired-task"]')!
    expect(buttonsWithin('[data-schedule-id="expired-task"]').some((button) => button.textContent?.trim() === '重新确认并启用')).toBe(false)
    expect(expiredCard.textContent).toContain('已过期')
    expect(expiredCard.textContent).toContain('请新建日程')
    const exhaustedCard = document.querySelector('[data-schedule-id="exhausted-task"]')!
    expect(buttonsWithin('[data-schedule-id="exhausted-task"]').some((button) => button.textContent?.trim() === '重新确认并启用')).toBe(false)
    expect(exhaustedCard.textContent).toContain('已达最大执行次数')
    expect(exhaustedCard.textContent).toContain('请新建日程')
    const bothCard = document.querySelector('[data-schedule-id="both-task"]')!
    expect(buttonsWithin('[data-schedule-id="both-task"]').some((button) => button.textContent?.trim() === '重新确认并启用')).toBe(false)
    expect(bothCard.textContent).toContain('已过期且已达最大执行次数')
    const normalCard = document.querySelector('[data-schedule-id="normal-inactive"]')!
    const normalButton = buttonsWithin('[data-schedule-id="normal-inactive"]').find((button) => button.textContent?.trim() === '重新确认并启用')
    expect(normalButton).toBeDefined()
    expect(normalButton!.disabled).toBe(false)
    expect(normalCard.textContent).not.toContain('请新建日程')
    await clickWithin('[data-schedule-id="normal-inactive"]', '重新确认并启用')
    expect(reconfirms).toEqual([{ ...scope, projectId: scope.projectId, request: { id: normalInactive.record.id, expected: { record: normalInactive.record, target: normalInactive.target } } }])
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

test('multi-project group editor updates policy and clears it with an empty policy object', async () => {
  const projectOne = projectRow(scope.projectId, 'Project One', '/tmp/project-one')
  const projectTwo = projectRow('project-two', 'Project Two', '/tmp/project-two')
  const target: ScheduleNewSessionTarget = {
    kind: 'new-session',
    model: { provider: 'local', model: 'm1' },
    route,
    executionPolicy: { permissionPreset: 'workspace-write', approvalPolicy: 'never' },
    networkAllowlist: [],
  }
  let currentPolicy: SchedulePolicy | undefined = { jitterSeconds: 5, maxRuns: 10 }
  const groupFirstBase: Omit<ScheduleTask, 'policy'> = {
    projectId: projectOne.id,
    groupId: 'group-policy',
    target,
    record: { id: 'gp1', title: 'Group Policy', prompt: 'Group prompt', kind: 'every', everySeconds: 120, scheduledAt: '2026-02-01T00:00:00.000Z' },
    completedRuns: 0,
    status: 'active',
    deliveries: [],
    earlierRecordsPruned: false,
    runs: [],
  }
  const groupSecondBase: Omit<ScheduleTask, 'policy'> = {
    ...groupFirstBase,
    projectId: projectTwo.id,
    record: { id: 'gp2', title: 'Group Policy', prompt: 'Group prompt', kind: 'every', everySeconds: 120, scheduledAt: '2026-02-01T00:00:00.000Z' },
  }
  const groupTasks = (): ScheduleTask[] => [
    { ...groupFirstBase, ...(currentPolicy ? { policy: currentPolicy } : {}) },
    { ...groupSecondBase, ...(currentPolicy ? { policy: currentPolicy } : {}) },
  ]
  const updates: unknown[] = []
  const fixture = mountBrowserTest({
    getSchedules: async (input) => ({
      revision: 1,
      eventTriggers: [],
      tasks: groupTasks().filter((task) => !input.projectId || task.projectId === input.projectId),
    }),
    getScheduleGroup: async () => ({ revision: 2, eventTriggers: [], tasks: groupTasks() }),
    updateScheduleGroup: async (input) => {
      updates.push(input)
      currentPolicy = input.request.policy && Object.keys(input.request.policy).length ? input.request.policy : undefined
      return { revision: 2, eventTriggers: [], tasks: groupTasks() }
    },
  })
  try {
    await settleBrowserTest(() => {
      setSessions([session])
      setLocalSnapshot([projectOne, projectTwo])
      renderApp(fixture)
    })
    await waitUntil(() => document.querySelector('[data-schedule-group-id="group-policy"]')?.textContent?.includes('多项目组 · 2 个副本') === true, '组策略日程加载')
    await clickButton(/^编辑组日程 /)
    await clickWithin('[role="dialog"]', '调度策略（可选）')
    expect(document.querySelector<HTMLInputElement>('#schedule-policy-jitter')?.value).toBe('5')
    expect(document.querySelector<HTMLInputElement>('#schedule-policy-max-runs')?.value).toBe('10')
    await fill('随机延迟秒数（0-3600，可留空）', '20')
    await submitDialog()
    expect(updates[0]).toMatchObject({
      sourceProjectId: projectOne.id,
      groupId: 'group-policy',
      request: { id: 'gp1', policy: { jitterSeconds: 20, maxRuns: 10 } },
    })
    await waitUntil(() => buttonsWithin('[data-schedule-group-id="group-policy"]').find((button) => button.textContent?.trim() === '编辑组日程')?.disabled === false, '组策略更新后可编辑')
    await clickButton(/^编辑组日程 /)
    await clickWithin('[role="dialog"]', '调度策略（可选）')
    expect(document.querySelector<HTMLInputElement>('#schedule-policy-jitter')?.value).toBe('20')
    expect(document.querySelector<HTMLInputElement>('#schedule-policy-max-runs')?.value).toBe('10')
    await fill('随机延迟秒数（0-3600，可留空）', '')
    await fill('最大自动执行次数（1-1000000，可留空）', '')
    await submitDialog()
    expect(updates[1]).toMatchObject({ sourceProjectId: projectOne.id, groupId: 'group-policy', request: { id: 'gp1', policy: {} } })
    expect((updates[1] as { request: Record<string, unknown> }).request.policy).toEqual({})
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

test('schedule editor save failures use toast while validation stays inline', async () => {
  let saves = 0
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [] }),
    createSchedule: async () => {
      saves++
      throw new Error('保存未确认，请刷新后重试。')
    },
  })
  try {
    await settleBrowserTest(() => {
      toast.dismiss()
      setSessions([session])
      setLocalSnapshot([projectRow(scope.projectId, 'Schedule Project', '/tmp/schedule-project')])
      renderApp(fixture, { withToaster: true })
    })
    await clickButton('新建日程')
    await fill('日程名称', 'Failing Schedule')
    await fill('投递内容', 'Prompt')
    await expect.element(page.getByRole('button', { name: '保存日程', exact: true })).toBeEnabled()
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')!.click()
    })
    await expect.poll(() => document.querySelector('[data-sonner-toast][data-type="error"]')?.textContent ?? '').toContain('保存未确认，请刷新后重试。')
    expect(saves).toBe(1)
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
    expect(document.querySelector('[role="dialog"] [role="alert"]')).toBeNull()
  } finally {
    toast.dismiss()
    await fixture.dispose()
    clearWorkbench()
  }
})

test('event trigger save failures use toast while validation stays inline', async () => {
  let creates = 0
  const fixture = mountBrowserTest({
    createScheduleEventTrigger: async () => {
      creates++
      throw new Error('触发器保存未确认。')
    },
  })
  try {
    await settleBrowserTest(() => {
      toast.dismiss()
      setSessions([session])
      setLocalSnapshot([projectRow(scope.projectId, 'Schedule Project', '/tmp/schedule-project')])
      fixture.root.render(
        <>
          <MemoryRouter>
            <ScheduleEventTriggerEditor scope={scope} projectId={scope.projectId} sessions={[session]} enabledServers={['mcp-one']} serverCatalogReady done={() => {}} close={() => {}} />
          </MemoryRouter>
          <AppToaster />
        </>,
      )
    })
    await fill('触发器标题', 'Failing Trigger')
    await fill('提示词', 'Prompt')
    await fill('MCP 服务器名称', 'mcp-one')
    await fill('可选过滤 JSON', '{')
    await settleBrowserTest()
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('过滤 JSON 无效')
    await expect.element(page.getByRole('button', { name: '保存触发器', exact: true })).toBeDisabled()
    await fill('可选过滤 JSON', '')
    await settleBrowserTest()
    expect(document.querySelector('[role="alert"]')).toBeNull()
    await act(async () => {
      document.querySelector<HTMLButtonElement>('button[type="submit"]')!.click()
    })
    await expect.poll(() => document.querySelector('[data-sonner-toast][data-type="error"]')?.textContent ?? '').toContain('触发器保存未确认。')
    expect(creates).toBe(1)
    expect(document.querySelector('[role="alert"]')).toBeNull()
  } finally {
    toast.dismiss()
    await fixture.dispose()
    clearWorkbench()
  }
})

test('schedule actions and history mutations use toast feedback while read errors stay inline', async () => {
  const activeTask = sessionTask({ id: 'pause-fail', title: 'Pause Fail', prompt: 'Prompt', kind: 'every', everySeconds: 60, scheduledAt: '2026-02-01T00:00:00.000Z' })
  let pauseCalls = 0
  let updateCalls = 0
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [activeTask] }),
    pauseSchedule: async () => {
      pauseCalls++
      throw new Error('暂停未确认。')
    },
    listScheduleRuns: async () => ({
      revision: 1,
      records: [historyRecord({ runId: 'action-fail', title: 'Action Fail' })],
      unreadCount: 1,
    }),
    updateScheduleRun: async () => {
      updateCalls++
      throw new Error('更新未确认。')
    },
  })
  try {
    await settleBrowserTest(() => {
      toast.dismiss()
      setSessions([session])
      setLocalSnapshot([projectRow(scope.projectId, 'Schedule Project', '/tmp/schedule-project')])
      renderApp(fixture, { withToaster: true })
    })
    await waitUntil(() => document.querySelector('[data-schedule-id="pause-fail"]') !== null, '日程卡片加载')
    await clickWithin('[data-schedule-id="pause-fail"]', '暂停日程')
    await expect.poll(() => document.querySelector('[data-sonner-toast][data-type="error"]')?.textContent ?? '').toContain('暂停未确认。')
    expect(pauseCalls).toBe(1)
    expect(document.querySelector('[role="alert"]')).toBeNull()

    await clickTab('收件箱 / 运行历史')
    await act(async () => {
      await expect.poll(() => document.querySelector('[data-schedule-run-id="action-fail"]')).not.toBeNull()
    })
    await clickWithin('[data-schedule-run-id="action-fail"]', '标为已读')
    await expect.poll(() => document.querySelector('[data-sonner-toast][data-type="error"]')?.textContent ?? '').toContain('更新未确认。')
    expect(updateCalls).toBe(1)
    expect(document.querySelector('[role="alert"]')).toBeNull()
  } finally {
    toast.dismiss()
    await fixture.dispose()
    clearWorkbench()
  }
})
