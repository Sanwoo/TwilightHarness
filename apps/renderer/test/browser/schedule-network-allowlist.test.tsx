import { act } from 'react'
import { MemoryRouter } from 'react-router'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { page } from 'vitest/browser'
import { toast } from 'sonner'
import type { ScheduleEventTrigger, ScheduleNewSessionTarget, ScheduleTask } from '@workspace/shared/schedules'
import type { DesktopBridge } from '@workspace/shared/shell'
import type { SessionEntry } from '@workspace/shared/sessions'
import { ScheduleEventTriggerEditor } from '../../src/automation/schedule-event-trigger-editor.tsx'
import { SchedulesContent } from '../../src/automation/schedules-dialog.tsx'
import { useLocalView } from '../../src/app/local-state.ts'
import { clearWorkbench, useWorkbench } from '../../src/workbench/workbench-state.ts'
import { localSnapshot, mountBrowserTest, settleBrowserTest, workbenchSnapshot } from './fixture.tsx'
import '../../src/styles/globals.css'

const animationStyleId = 'schedule-network-disable-radix-animations'
beforeAll(() => {
  const style = document.createElement('style')
  style.id = animationStyleId
  style.textContent = '[data-slot="dialog-content"], [data-slot="dialog-overlay"], [data-slot="select-content"] { animation: none !important; transition: none !important; }'
  document.head.append(style)
})
afterAll(() => {
  document.getElementById(animationStyleId)?.remove()
})

const scope = { scopeId: 'schedule-network', generation: 'one', projectId: 'project', conversationId: 'session', taskId: 'task' }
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
const projectRow = (id: string, name: string) => ({
  id,
  name,
  folder: { grantId: `grant-${id}`, name, path: `/tmp/${id}` },
  permissions: { fileAccess: true },
  networkAllowlist: [] as string[],
  files: [],
  grants: [{ id: `grant-${id}`, name, active: true }],
})
const models = {
  selection: { provider: 'local', model: 'm1' },
  providers: [
    {
      id: 'local',
      name: 'Local',
      baseURL: 'https://local.invalid/v1',
      api: 'openai-completions' as const,
      models: [{ id: 'm1', name: 'M1', contextWindow: 100000, maxTokens: 1024, input: ['text' as const], reasoning: false }],
      hasKey: true,
      catalog: {
        revision: 0,
        status: 'ready' as const,
        updatedAt: 1,
        error: null,
        models: [{ id: 'm1', name: 'M1', contextWindow: 100000, maxTokens: 1024, input: ['text' as const], reasoning: false }],
      },
    },
  ],
}
const setLocal = (projects = [projectRow('project', '项目一'), projectRow('project-two', '项目二')]): void => {
  useLocalView.setState({ snapshot: localSnapshot(scope, { projects, models }), projectAccess: {}, accessKey: '{}', busy: false, error: null })
}
const setWorkbench = (sessions: SessionEntry[] = [session]): void => {
  useWorkbench.setState({
    snapshot: {
      ...workbenchSnapshot(scope, 1),
      projects: [
        { id: 'project', name: '项目一' },
        { id: 'project-two', name: '项目二' },
      ],
      sessions: { revision: 1, sort: 'recent', entries: sessions },
    },
    projectId: scope.projectId,
  })
}
const waitUntil = async (predicate: () => boolean, label: string): Promise<void> => {
  const deadline = Date.now() + 5000
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`等待超时：${label}`)
    await settleBrowserTest()
  }
  await settleBrowserTest()
}
const openSelect = async (name: string): Promise<string[]> => {
  await act(async () => {
    await page.getByRole('combobox', { name, exact: true }).click()
  })
  await waitUntil(() => document.querySelector('[data-slot="select-content"][data-state="open"] [role="option"]') !== null, `${name} 下拉框打开`)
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
const fill = async (label: string, value: string): Promise<void> => {
  await act(async () => {
    await page.getByLabelText(label, { exact: true }).fill(value)
  })
  await settleBrowserTest()
}
const submitDialog = async (): Promise<void> => {
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')!.click()
  })
  await settleBrowserTest()
  await waitUntil(() => document.querySelector('[role="dialog"]') === null, '编辑器对话框关闭')
}
const renderSchedules = async (fixture: ReturnType<typeof mountBrowserTest>): Promise<void> => {
  await settleBrowserTest(() => {
    toast.dismiss()
    setLocal()
    setWorkbench([session])
    fixture.root.render(
      <MemoryRouter>
        <SchedulesContent scope={scope} projectId={scope.projectId} close={() => {}} />
      </MemoryRouter>,
    )
  })
}
const listTask = (id: string, title: string, target: ScheduleTask['target']): ScheduleTask => ({
  projectId: scope.projectId,
  target,
  record: { id, title, prompt: 'echo old', kind: 'at', scheduledAt: '2030-01-01T00:00:00.000Z' },
  status: 'active',
  deliveries: [],
  earlierRecordsPruned: false,
  runs: [],
})

test('new-session schedule network allowlist defaults to inherit and sends explicit empty custom lists', async () => {
  const creates: unknown[] = []
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, tasks: [] }),
    createSchedule: async (input) => {
      creates.push(input)
      return undefined as never
    },
  })
  try {
    await renderSchedules(fixture)
    await act(async () => {
      await page.getByRole('button', { name: '新建日程', exact: true }).click()
    })
    await settleBrowserTest()
    expect(page.getByRole('combobox', { name: '网络白名单', exact: true }).element().textContent).toContain('继承项目白名单')
    expect(document.querySelector('#schedule-network-allowlist')).toBeNull()
    await fill('日程名称', 'Inherit New')
    await fill('投递内容', 'Prompt')
    await submitDialog()
    expect(creates).toHaveLength(1)
    expect((creates[0] as { target: Record<string, unknown> }).target).not.toHaveProperty('networkAllowlist')

    await act(async () => {
      await page.getByRole('button', { name: '新建日程', exact: true }).click()
    })
    await settleBrowserTest()
    await choose('网络白名单', '自定义白名单')
    expect(document.querySelector('#schedule-network-allowlist')).not.toBeNull()
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('留空表示拒绝全部网络')
    await fill('日程名称', 'Reject All New')
    await fill('投递内容', 'Prompt')
    await submitDialog()
    expect(creates).toHaveLength(2)
    const target = (creates[1] as { target: Record<string, unknown> }).target
    expect(target).toMatchObject({ kind: 'new-session' })
    expect(target).toHaveProperty('networkAllowlist')
    expect(target.networkAllowlist).toEqual([])
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

test('command and script schedules normalize custom network allowlists and validate invalid entries inline', async () => {
  const creates: unknown[] = []
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, tasks: [] }),
    createSchedule: async (input) => {
      creates.push(input)
      return undefined as never
    },
  })
  try {
    await renderSchedules(fixture)
    await act(async () => {
      await page.getByRole('button', { name: '新建日程', exact: true }).click()
    })
    await settleBrowserTest()
    await choose('日程目标', '固定命令（Shell）')
    await choose('网络白名单', '自定义白名单')
    await fill('自定义网络白名单', ' API.example.com\n127.0.0.1:8080 ')
    await fill('日程名称', 'Command Network')
    await fill('命令', 'echo net')
    await submitDialog()
    expect(creates).toHaveLength(1)
    expect((creates[0] as { target: Record<string, unknown> }).target).toMatchObject({
      kind: 'command',
      networkAllowlist: ['api.example.com', '127.0.0.1:8080'],
    })

    await act(async () => {
      await page.getByRole('button', { name: '新建日程', exact: true }).click()
    })
    await settleBrowserTest()
    await choose('日程目标', '定时脚本（JS）')
    await choose('网络白名单', '自定义白名单')
    await fill('日程名称', 'Script Network')
    await fill('脚本内容', 'console.log(1)')
    await submitDialog()
    expect(creates).toHaveLength(2)
    const scriptTarget = (creates[1] as { target: Record<string, unknown> }).target
    expect(scriptTarget).toMatchObject({ kind: 'script' })
    expect(scriptTarget).toHaveProperty('networkAllowlist')
    expect(scriptTarget.networkAllowlist).toEqual([])

    await act(async () => {
      await page.getByRole('button', { name: '新建日程', exact: true }).click()
    })
    await settleBrowserTest()
    await choose('网络白名单', '自定义白名单')
    await fill('自定义网络白名单', 'https://invalid.example.com')
    await fill('日程名称', 'Invalid Network')
    await fill('投递内容', 'Prompt')
    await settleBrowserTest()
    const invalidTextarea = document.querySelector<HTMLTextAreaElement>('#schedule-network-allowlist')!
    expect(page.getByLabelText('自定义网络白名单', { exact: true }).element()).toBe(invalidTextarea)
    expect(invalidTextarea.getAttribute('aria-invalid')).toBe('true')
    expect(invalidTextarea.getAttribute('aria-describedby')).toBe('schedule-network-allowlist-hint schedule-network-allowlist-error')
    expect(document.querySelector('#schedule-network-allowlist-hint')?.textContent).toContain('每行一个域名')
    expect(document.querySelector('#schedule-network-allowlist-error')?.textContent).toContain('网络白名单格式无效')
    expect(document.querySelector('[role="dialog"] [role="alert"]')?.textContent).toContain('网络白名单格式无效')
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('Invalid network allowlist')
    expect(document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')?.disabled).toBe(true)
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')!.click()
    })
    await settleBrowserTest()
    expect(creates).toHaveLength(2)
    await act(async () => {
      await page.getByRole('button', { name: '取消', exact: true }).click()
    })
    await settleBrowserTest()
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

test('multi-project group schedules send and clear explicit network allowlists', async () => {
  const groupCreates: unknown[] = []
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, tasks: [] }),
    createScheduleGroup: async (input) => {
      groupCreates.push(input)
      return { revision: 2, tasks: [] }
    },
    createSchedule: async () => undefined as never,
  })
  try {
    await renderSchedules(fixture)
    await act(async () => {
      await page.getByRole('button', { name: '新建日程', exact: true }).click()
    })
    await settleBrowserTest()
    await act(async () => {
      await page.getByRole('checkbox', { name: '项目二' }).click()
    })
    await settleBrowserTest()
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('保存时按各项目当前白名单快照')
    await choose('网络白名单', '自定义白名单')
    await fill('自定义网络白名单', ' Shared.Example.com ')
    await fill('日程名称', 'Group Network')
    await fill('投递内容', 'Prompt')
    await submitDialog()
    expect(groupCreates).toHaveLength(1)
    expect((groupCreates[0] as { target: Record<string, unknown> }).target).toMatchObject({
      kind: 'new-session',
      networkAllowlist: ['shared.example.com'],
    })
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }

  const groupTarget: ScheduleNewSessionTarget = {
    kind: 'new-session',
    model: { provider: 'local', model: 'm1' },
    route,
    executionPolicy: { permissionPreset: 'read-only', approvalPolicy: 'never' },
    networkAllowlist: ['shared.example.com'],
  }
  const task: ScheduleTask = {
    projectId: scope.projectId,
    groupId: 'group-network',
    target: groupTarget,
    record: { id: 'group-network-task', title: 'Group Custom', prompt: 'Prompt', kind: 'at', scheduledAt: '2030-01-01T00:00:00.000Z' },
    status: 'active',
    deliveries: [],
    earlierRecordsPruned: false,
    runs: [],
  }
  const updates: unknown[] = []
  const groupFixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, tasks: [task] }),
    getScheduleGroup: async () => ({ revision: 2, tasks: [task] }),
    updateScheduleGroup: async (input) => {
      updates.push(input)
      return { revision: 2, tasks: [task] }
    },
  })
  try {
    await renderSchedules(groupFixture)
    await waitUntil(() => !document.querySelector<HTMLButtonElement>('button[aria-label="编辑组日程 Group Custom"]')?.disabled, '组日程可编辑')
    await act(async () => {
      await page.getByRole('button', { name: '编辑组日程 Group Custom', exact: true }).click()
    })
    await settleBrowserTest()
    expect(page.getByRole('combobox', { name: '网络白名单', exact: true }).element().textContent).toContain('保留各副本现有快照')
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('保存时不提交新的白名单（不传新列表），保留各副本现有快照（不会按当前项目白名单重算）')
    expect(document.querySelector('#schedule-network-allowlist')).toBeNull()
    await fill('日程名称', 'Group Renamed')
    await submitDialog()
    expect(updates).toHaveLength(1)
    expect((updates[0] as { request: Record<string, unknown> }).request).toMatchObject({ id: 'group-network-task', title: 'Group Renamed', prompt: 'Prompt' })
    expect((updates[0] as { request: Record<string, unknown> }).request).not.toHaveProperty('target')

    await waitUntil(() => !document.querySelector<HTMLButtonElement>('button[aria-label="编辑组日程 Group Custom"]')?.disabled, '组日程可再次编辑')
    await act(async () => {
      await page.getByRole('button', { name: '编辑组日程 Group Custom', exact: true }).click()
    })
    await settleBrowserTest()
    await choose('网络白名单', '自定义白名单')
    expect(document.querySelector<HTMLTextAreaElement>('#schedule-network-allowlist')?.value).toBe('shared.example.com')
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('保存时会显式提交此列表覆盖组内全部副本')
    await choose('网络白名单', '保留各副本现有快照')
    expect(document.querySelector('#schedule-network-allowlist')).toBeNull()
    await choose('执行策略', '无人值守：工作区写入 + 不询问')
    await submitDialog()
    expect(updates).toHaveLength(2)
    const policyChangedTarget = (updates[1] as { request: { target: Record<string, unknown> } }).request.target
    expect(policyChangedTarget).toMatchObject({
      kind: 'new-session',
      model: { provider: 'local', model: 'm1' },
      executionPolicy: { permissionPreset: 'workspace-write', approvalPolicy: 'never' },
    })
    expect(policyChangedTarget).not.toHaveProperty('networkAllowlist')

    await waitUntil(() => !document.querySelector<HTMLButtonElement>('button[aria-label="编辑组日程 Group Custom"]')?.disabled, '组日程可再次编辑')
    await act(async () => {
      await page.getByRole('button', { name: '编辑组日程 Group Custom', exact: true }).click()
    })
    await settleBrowserTest()
    await choose('网络白名单', '自定义白名单')
    await fill('自定义网络白名单', '')
    await submitDialog()
    expect(updates).toHaveLength(3)
    const clearedTarget = (updates[2] as { request: { target: Record<string, unknown> } }).request.target
    expect(clearedTarget).toMatchObject({
      kind: 'new-session',
      model: { provider: 'local', model: 'm1' },
      executionPolicy: { permissionPreset: 'read-only', approvalPolicy: 'never' },
    })
    expect(clearedTarget).toHaveProperty('networkAllowlist')
    expect(clearedTarget.networkAllowlist).toEqual([])
  } finally {
    await groupFixture.dispose()
    clearWorkbench()
  }
})

test('group edit submits an explicit empty allowlist matching the source snapshot after switching to custom mode', async () => {
  const sourceTarget: ScheduleNewSessionTarget = {
    kind: 'new-session',
    model: { provider: 'local', model: 'm1' },
    route,
    executionPolicy: { permissionPreset: 'read-only', approvalPolicy: 'never' },
    networkAllowlist: [],
  }
  const sourceTask: ScheduleTask = {
    projectId: scope.projectId,
    groupId: 'group-empty-source',
    target: sourceTarget,
    record: { id: 'group-empty-source-task', title: 'Group Empty Source', prompt: 'Prompt', kind: 'at', scheduledAt: '2030-01-01T00:00:00.000Z' },
    status: 'active',
    deliveries: [],
    earlierRecordsPruned: false,
    runs: [],
  }
  const otherTask: ScheduleTask = {
    ...sourceTask,
    projectId: 'project-two',
    target: { ...sourceTarget, networkAllowlist: ['other.example.com'] },
    record: { ...sourceTask.record, id: 'group-empty-source-other' },
  }
  const updates: unknown[] = []
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, tasks: [sourceTask] }),
    getScheduleGroup: async () => ({ revision: 2, tasks: [sourceTask, otherTask] }),
    updateScheduleGroup: async (input) => {
      updates.push(input)
      return { revision: 2, tasks: [sourceTask, otherTask] }
    },
  })
  try {
    await renderSchedules(fixture)
    await waitUntil(() => !document.querySelector<HTMLButtonElement>('button[aria-label="编辑组日程 Group Empty Source"]')?.disabled, '空快照组日程可编辑')
    await act(async () => {
      await page.getByRole('button', { name: '编辑组日程 Group Empty Source', exact: true }).click()
    })
    await settleBrowserTest()
    expect(page.getByRole('combobox', { name: '网络白名单', exact: true }).element().textContent).toContain('保留各副本现有快照')
    expect(document.querySelector('#schedule-network-allowlist')).toBeNull()
    await fill('日程名称', 'Group Title Only')
    await submitDialog()
    expect(updates).toHaveLength(1)
    expect((updates[0] as { request: Record<string, unknown> }).request).toMatchObject({ id: 'group-empty-source-task', title: 'Group Title Only' })
    expect((updates[0] as { request: Record<string, unknown> }).request).not.toHaveProperty('target')

    await waitUntil(() => !document.querySelector<HTMLButtonElement>('button[aria-label="编辑组日程 Group Empty Source"]')?.disabled, '空快照组日程可再次编辑')
    await act(async () => {
      await page.getByRole('button', { name: '编辑组日程 Group Empty Source', exact: true }).click()
    })
    await settleBrowserTest()
    await choose('网络白名单', '自定义白名单')
    expect(document.querySelector<HTMLTextAreaElement>('#schedule-network-allowlist')?.value).toBe('')
    await submitDialog()
    expect(updates).toHaveLength(2)
    const request = (updates[1] as { request: Record<string, unknown> }).request
    expect(request).toMatchObject({
      id: 'group-empty-source-task',
      target: {
        kind: 'new-session',
        model: { provider: 'local', model: 'm1' },
        executionPolicy: { permissionPreset: 'read-only', approvalPolicy: 'never' },
        networkAllowlist: [],
      },
    })
    expect((request.target as Record<string, unknown>).networkAllowlist).toEqual([])
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

test('editing existing custom targets backfills and allows switching back to inheritance', async () => {
  const commandTask = listTask('command-custom', 'Active Command', {
    kind: 'command',
    cwd: '/tmp',
    timeoutSeconds: 30,
    permissionPreset: 'workspace-write',
    networkAllowlist: ['api.example.com'],
  })
  const newSessionTask: ScheduleTask = {
    projectId: scope.projectId,
    target: {
      kind: 'new-session',
      model: { provider: 'local', model: 'm1' },
      route,
      executionPolicy: { permissionPreset: 'workspace-write', approvalPolicy: 'never', networkAllowlist: ['cdn.example.com'] },
    },
    record: { id: 'new-session-custom', title: 'Active New', prompt: 'Prompt', kind: 'at', scheduledAt: '2030-01-01T00:00:00.000Z' },
    status: 'active',
    deliveries: [],
    earlierRecordsPruned: false,
    runs: [],
  }
  const updates: unknown[] = []
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, tasks: [commandTask, newSessionTask] }),
    updateSchedule: async (input) => {
      updates.push(input)
      return commandTask.record
    },
  })
  try {
    await renderSchedules(fixture)
    await waitUntil(() => document.querySelector('button[aria-label="编辑日程 Active Command"]') !== null, '命令日程显示')
    await act(async () => {
      await page.getByRole('button', { name: '编辑日程 Active Command', exact: true }).click()
    })
    await settleBrowserTest()
    expect(page.getByRole('combobox', { name: '网络白名单', exact: true }).element().textContent).toContain('自定义白名单')
    expect(document.querySelector<HTMLTextAreaElement>('#schedule-network-allowlist')?.value).toBe('api.example.com')
    await choose('网络白名单', '继承项目白名单')
    await submitDialog()
    expect(updates).toHaveLength(1)
    const commandTarget = (updates[0] as { request: { target: Record<string, unknown> } }).request.target
    expect(commandTarget).toMatchObject({ kind: 'command', cwd: '/tmp', timeoutSeconds: 30, permissionPreset: 'workspace-write' })
    expect(commandTarget).not.toHaveProperty('networkAllowlist')

    await act(async () => {
      await page.getByRole('button', { name: '编辑日程 Active New', exact: true }).click()
    })
    await settleBrowserTest()
    expect(page.getByRole('combobox', { name: '网络白名单', exact: true }).element().textContent).toContain('自定义白名单')
    expect(document.querySelector<HTMLTextAreaElement>('#schedule-network-allowlist')?.value).toBe('cdn.example.com')
    await fill('自定义网络白名单', 'New.Example.com\nnew.example.com')
    await submitDialog()
    expect(updates).toHaveLength(2)
    const sessionTarget = (updates[1] as { request: { target: Record<string, unknown> } }).request.target
    expect(sessionTarget).toMatchObject({
      kind: 'new-session',
      executionPolicy: { permissionPreset: 'workspace-write', approvalPolicy: 'never' },
      networkAllowlist: ['new.example.com'],
    })
    expect(sessionTarget.executionPolicy as Record<string, unknown>).not.toHaveProperty('networkAllowlist')
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

test('event trigger editor drafts, validates and submits network allowlists and omits inherit on legacy targets', async () => {
  const creates: Parameters<DesktopBridge['createScheduleEventTrigger']>[0][] = []
  const updates: Parameters<DesktopBridge['updateScheduleEventTrigger']>[0][] = []
  const trigger = (id: string, target: ScheduleEventTrigger['target']): ScheduleEventTrigger => ({
    id,
    title: 'Trigger',
    prompt: 'Prompt',
    projectId: scope.projectId,
    target,
    serverName: 'mcp-one',
    method: 'notifications/message',
    status: 'active',
    runs: [],
  })
  const dummyTrigger = trigger('saved', { kind: 'session', sessionId: session.id })
  const fixture = mountBrowserTest({
    createScheduleEventTrigger: async (input) => {
      creates.push(input)
      return dummyTrigger
    },
    updateScheduleEventTrigger: async (input) => {
      updates.push(input)
      return dummyTrigger
    },
  })
  const fillTrigger = async (title: string): Promise<void> => {
    await act(async () => {
      await page.getByLabelText('触发器标题', { exact: true }).fill(title)
      await page.getByLabelText('提示词', { exact: true }).fill('Prompt')
      await page.getByLabelText('MCP 服务器名称', { exact: true }).fill('mcp-one')
    })
    await settleBrowserTest()
  }
  const submitTrigger = async (): Promise<void> => {
    await act(async () => {
      document.querySelector<HTMLButtonElement>('form button[type="submit"]')!.click()
    })
    await settleBrowserTest()
  }
  const renderEditor = async (key: string, current?: ScheduleEventTrigger): Promise<void> => {
    await settleBrowserTest(() => {
      toast.dismiss()
      setLocal()
      fixture.root.render(
        <ScheduleEventTriggerEditor
          key={key}
          scope={scope}
          projectId={scope.projectId}
          sessions={[]}
          trigger={current}
          enabledServers={['mcp-one']}
          serverCatalogReady
          done={() => {}}
          close={() => {}}
        />,
      )
    })
  }
  try {
    await renderEditor('create')
    expect(page.getByRole('combobox', { name: '网络白名单', exact: true }).element().textContent).toContain('继承项目白名单')
    expect(document.querySelector('#schedule-network-allowlist-hint')?.textContent).toContain('保存新目标时按当前项目白名单快照')
    expect(document.querySelector('#schedule-network-allowlist-hint')?.textContent).toContain('此触发器')
    expect(document.querySelector('#schedule-network-allowlist')).toBeNull()
    await choose('网络白名单', '自定义白名单')
    await fill('自定义网络白名单', 'https://invalid.example.com')
    await settleBrowserTest()
    const textarea = document.querySelector<HTMLTextAreaElement>('#schedule-network-allowlist')!
    expect(textarea.getAttribute('aria-invalid')).toBe('true')
    expect(textarea.getAttribute('aria-describedby')).toBe('schedule-network-allowlist-hint schedule-network-allowlist-error')
    expect(document.querySelector('#schedule-network-allowlist-error')?.textContent).toContain('网络白名单格式无效')
    expect(document.querySelector<HTMLButtonElement>('form button[type="submit"]')?.disabled).toBe(true)
    await fillTrigger('Invalid Trigger')
    await submitTrigger()
    expect(creates).toHaveLength(0)

    await fill('自定义网络白名单', ' API.example.com\n127.0.0.1:8080 ')
    await settleBrowserTest()
    expect(document.querySelector('#schedule-network-allowlist-error')).toBeNull()
    expect(textarea.getAttribute('aria-invalid')).toBeNull()
    expect(textarea.getAttribute('aria-describedby')).toBe('schedule-network-allowlist-hint')
    await submitTrigger()
    expect(creates).toHaveLength(1)
    expect(creates[0]!.target).toMatchObject({
      kind: 'new-session',
      networkAllowlist: ['api.example.com', '127.0.0.1:8080'],
    })

    await renderEditor('legacy', trigger('legacy', { kind: 'new-session', model: { provider: 'local', model: 'm1' }, route }))
    expect(page.getByRole('combobox', { name: '网络白名单', exact: true }).element().textContent).toContain('继承项目白名单')
    expect(document.querySelector('#schedule-network-allowlist')).toBeNull()
    await submitTrigger()
    expect(updates).toHaveLength(1)
    expect(updates[0]!.target).toMatchObject({ kind: 'new-session' })
    expect(updates[0]!.target).not.toHaveProperty('networkAllowlist')

    await renderEditor(
      'custom',
      trigger('custom', {
        kind: 'new-session',
        model: { provider: 'local', model: 'm1' },
        route,
        executionPolicy: { permissionPreset: 'read-only', approvalPolicy: 'never', networkAllowlist: ['cdn.example.com'] },
      }),
    )
    expect(page.getByRole('combobox', { name: '网络白名单', exact: true }).element().textContent).toContain('自定义白名单')
    expect(document.querySelector<HTMLTextAreaElement>('#schedule-network-allowlist')?.value).toBe('cdn.example.com')
    await choose('网络白名单', '继承项目白名单')
    await submitTrigger()
    expect(updates).toHaveLength(2)
    expect(updates[1]!.target).toMatchObject({ kind: 'new-session' })
    expect(updates[1]!.target).not.toHaveProperty('networkAllowlist')
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

test('event trigger switching from a session target to a new target inherits project allowlist without sending one', async () => {
  const updates: Parameters<DesktopBridge['updateScheduleEventTrigger']>[0][] = []
  const sessionTrigger: ScheduleEventTrigger = {
    id: 'trigger-session-switch',
    title: 'Session Trigger',
    prompt: 'Prompt',
    projectId: scope.projectId,
    target: { kind: 'session', sessionId: session.id },
    serverName: 'mcp-one',
    method: 'notifications/message',
    status: 'active',
    runs: [],
  }
  const fixture = mountBrowserTest({
    updateScheduleEventTrigger: async (input) => {
      updates.push(input)
      return sessionTrigger
    },
  })
  try {
    await settleBrowserTest(() => {
      toast.dismiss()
      setLocal()
      fixture.root.render(
        <ScheduleEventTriggerEditor
          scope={scope}
          projectId={scope.projectId}
          sessions={[session]}
          trigger={sessionTrigger}
          enabledServers={['mcp-one']}
          serverCatalogReady
          done={() => {}}
          close={() => {}}
        />,
      )
    })
    expect(page.getByRole('combobox', { name: '触发器目标', exact: true }).element().textContent).toContain('已有会话')
    expect(document.querySelector('#schedule-network-allowlist-mode')).toBeNull()
    await choose('触发器目标', '新建会话')
    expect(page.getByRole('combobox', { name: '网络白名单', exact: true }).element().textContent).toContain('继承项目白名单')
    expect(document.querySelector('#schedule-network-allowlist-hint')?.textContent).toContain('保存新目标时按当前项目白名单快照')
    expect(document.querySelector('#schedule-network-allowlist-hint')?.textContent).toContain('此触发器')
    expect(document.querySelector('#schedule-network-allowlist')).toBeNull()
    const submitTrigger = async (): Promise<void> => {
      await act(async () => {
        document.querySelector<HTMLButtonElement>('form button[type="submit"]')!.click()
      })
      await settleBrowserTest()
    }
    await submitTrigger()
    expect(updates).toHaveLength(1)
    expect(updates[0]!.target).toMatchObject({ kind: 'new-session' })
    expect(updates[0]!.target).not.toHaveProperty('networkAllowlist')

    await choose('网络白名单', '自定义白名单')
    expect(document.querySelector('#schedule-network-allowlist')).not.toBeNull()
    await choose('触发器目标', '已有会话')
    await choose('触发器目标', '新建会话')
    expect(page.getByRole('combobox', { name: '网络白名单', exact: true }).element().textContent).toContain('继承项目白名单')
    expect(document.querySelector('#schedule-network-allowlist')).toBeNull()
    await submitTrigger()
    expect(updates).toHaveLength(2)
    expect(updates[1]!.target).toMatchObject({ kind: 'new-session' })
    expect(updates[1]!.target).not.toHaveProperty('networkAllowlist')
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})
