import { act, type ReactElement } from 'react'
import { MemoryRouter } from 'react-router'
import { expect, test } from 'vitest'
import { toast } from 'sonner'
import { page, userEvent } from 'vitest/browser'
import type { SpeechStatus } from '@workspace/shared/capabilities'
import { defaultPreferences, type DesktopBridge, type LocalSnapshot, type Preferences, type RuntimeStatus } from '@workspace/shared/shell'
import { SidebarProvider } from '@workspace/ui/components/sidebar'
import { AppToaster } from '../../src/app/app-toaster.tsx'
import { useLocalView } from '../../src/app/local-state.ts'
import { useSpeechView } from '../../src/workbench/conversation/speech/speech-state.ts'
import { ExecutionRuntimeSettings } from '../../src/settings/execution-runtime-settings.tsx'
import { ExecutionSettings } from '../../src/settings/execution-settings.tsx'
import { LocalResourcesSettings } from '../../src/settings/local-resources.tsx'
import { PluginProvider } from '../../src/plugins/plugin-runtime.tsx'
import { SpeechSettings } from '../../src/settings/speech-settings.tsx'
import { clearPreferences, hydratePreferences, savePreferences, usePreferences, usePreferencesReady } from '../../src/settings/preferences.ts'
import { SettingsPage } from '../../src/settings/settings-page.tsx'
import { GeneralSettingsSections } from '../../src/settings/settings-page-general.tsx'
import { useSettingsPageState } from '../../src/settings/settings-page-state.ts'
import { WorkspaceSidebar } from '../../src/workbench/workspace-sidebar.tsx'
import { clickButton, mountBrowserTest, settleBrowserTest, localSnapshot } from './fixture.tsx'
import '../../src/styles/globals.css'

const base = localSnapshot({ scopeId: 'settings-pages', generation: 'one' })

const project = {
  id: 'project',
  name: '示例项目',
  folder: { grantId: 'grant', name: '示例项目', path: '/workspace/示例项目' },
  permissions: { fileAccess: true },
  networkAllowlist: [],
  grants: [{ id: 'grant', name: '示例项目', active: true }],
  files: [{ id: 'file', grantId: 'grant', name: '需求说明.md', bytes: 12, hash: 'a'.repeat(64), version: 1 as const, source: 'directory-import' as const, readable: true }],
}

const speechStatus: SpeechStatus = {
  revision: 1,
  config: { source: 'huggingface', offlineDirectory: '', language: 'auto' },
  phase: 'unprepared',
  worker: 'idle',
  directory: '',
  cacheDirectory: '/cache/speech',
  platform: 'darwin',
  stage: '',
  completedBytes: 0,
  totalBytes: 0,
  error: null,
  assets: [{ name: 'model.onnx', bytes: 2048, sha256: 'b'.repeat(64) }],
}

const runtimeStatus: RuntimeStatus = {
  phase: 'ready',
  pid: 42,
  completedProbes: 2,
  probeRunning: false,
  error: null,
  versions: { electron: '33', node: '24', abi: '1', pi: '0.8' },
}

test('local resources settings only exposes local speech input without project management', async () => {
  let configured = 0
  let prepared = 0
  let inspected = 0
  const fixture = mountBrowserTest({
    getSpeechStatus: async () => speechStatus,
    onSpeechChanged: () => () => {},
    inspectSpeech: async () => {
      inspected++
      return speechStatus
    },
    configureSpeech: async () => {
      configured++
      return speechStatus
    },
    prepareSpeech: async () => {
      prepared++
      return speechStatus
    },
    cancelSpeechPreparation: async () => speechStatus,
    chooseSpeechDirectory: async () => null,
    loadUiPreferences: async () => ({ ...base, preferences: defaultPreferences() }),
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: { ...base, projects: [project] } })
      fixture.root.render(<LocalResourcesSettings />)
    })
    const text = fixture.container.textContent ?? ''
    expect(text).not.toContain('本地功能')
    expect(text).toContain('本地语音输入')
    expect(text).toContain('尚未准备 · 首次下载约 230 MiB')
    expect(text).not.toContain('打开项目文件夹')
    expect(text).not.toContain('示例项目')
    expect(fixture.container.querySelector('section[aria-label="项目"]')).toBeNull()
    await act(async () => {
      await page.getByRole('button', { name: /^本地语音输入/u }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.textContent).toContain('语音识别设置')
    expect(fixture.container.textContent).toContain('模型文件')
    const speechCrumb = fixture.container.querySelector('[data-slot="breadcrumb"]')
    expect(speechCrumb?.textContent).toMatch(/本机设置.*本地资源.*本地语音输入/u)
    expect(speechCrumb?.querySelector('[data-slot="breadcrumb-link"]')?.textContent).toBe('本地资源')
    expect([...fixture.container.querySelectorAll('button')].some((button) => button.textContent === '保存语音设置')).toBe(false)
    expect(fixture.container.querySelector('[data-slot="speech-settings"] .settings-form-actions.is-end')).not.toBeNull()
    await clickButton('下载并准备模型')
    expect(configured).toBe(1)
    expect(prepared).toBe(1)
    await clickButton('刷新资源状态')
    expect(inspected).toBe(1)
    expect(fixture.container.textContent).toContain('SenseVoice Small int8（中/英/日/韩/粤）+ Silero VAD')
    expect(fixture.container.textContent).not.toContain('高级选项')
  } finally {
    await fixture.dispose()
  }
})

test('local resources uses a full-row skeleton while speech status is pending', async () => {
  const pending = Promise.withResolvers<SpeechStatus>()
  const previous = useSpeechView.getState()
  useSpeechView.setState({ status: null, error: '' })
  const fixture = mountBrowserTest({
    getSpeechStatus: () => pending.promise,
    onSpeechChanged: () => () => {},
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: base })
      fixture.root.render(<LocalResourcesSettings />)
    })
    const loading = fixture.container.querySelector<HTMLElement>('[role="status"][aria-label="正在读取本地资源"]')
    expect(loading).not.toBeNull()
    expect(loading!.querySelectorAll('.settings-row-skeleton')).toHaveLength(1)
    expect(loading!.querySelectorAll('.settings-skeleton-copy')).toHaveLength(1)
    expect(loading!.querySelectorAll('.settings-skeleton-chevron')).toHaveLength(1)
    expect(fixture.container.textContent).not.toContain('本地语音输入')
    await settleBrowserTest(() => pending.resolve(speechStatus))
    expect(fixture.container.querySelector('[data-slot="skeleton"]')).toBeNull()
    expect(fixture.container.textContent).toContain('本地语音输入')
    expect(fixture.container.textContent).toContain('尚未准备 · 首次下载约 230 MiB')
  } finally {
    await fixture.dispose()
    useSpeechView.setState({ status: previous.status, error: previous.error })
  }
})

test('speech settings detail shows an accessible skeleton while speech status is pending', async () => {
  const pending = Promise.withResolvers<SpeechStatus>()
  const previous = useSpeechView.getState()
  useSpeechView.setState({ status: null, error: '' })
  const fixture = mountBrowserTest({
    getSpeechStatus: () => pending.promise,
    onSpeechChanged: () => () => {},
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: base })
      fixture.root.render(<SpeechSettings />)
    })
    const loading = fixture.container.querySelector<HTMLElement>('[role="status"][aria-label="正在读取语音设置"]')
    expect(loading).not.toBeNull()
    expect(loading!.getAttribute('aria-busy')).toBe('true')
    expect(loading!.querySelectorAll('.settings-row-skeleton')).toHaveLength(3)
    expect(fixture.container.querySelector('[role="status"][aria-label="正在读取本地资源"]')).toBeNull()
    await settleBrowserTest(() => pending.resolve(speechStatus))
    expect(fixture.container.querySelector('[aria-label="正在读取语音设置"]')).toBeNull()
    expect(fixture.container.textContent).toContain('语音识别设置')
    expect(fixture.container.textContent).toContain('尚未准备 · 首次下载约 230 MiB')
  } finally {
    await fixture.dispose()
    useSpeechView.setState({ status: previous.status, error: previous.error })
  }
})

test('sidebar project settings dialog edits file permission and grant actions without content tabs or snapshot import', async () => {
  let current: LocalSnapshot = { ...base, projects: [project] }
  const permissionInputs: { [key: string]: unknown }[] = []
  const revoked: string[] = []
  let chosen = 0
  const fixture = mountBrowserTest({
    setLocalPermissions: async (input) => {
      permissionInputs.push(input)
      current = { ...current, revision: current.revision + 1, projects: current.projects.map((row) => (row.id === input.projectId ? { ...row, permissions: input.permissions } : row)) }
      return current
    },
    chooseDirectory: async () => {
      chosen++
      return current
    },
    revokeDirectory: async (input) => {
      revoked.push(input.grantId)
      current = {
        ...current,
        revision: current.revision + 1,
        projects: current.projects.map((row) => (row.id === input.projectId ? { ...row, grants: row.grants.map((grant) => ({ ...grant, active: false })) } : row)),
      }
      return current
    },
    loadUiPreferences: async () => ({ ...current, preferences: defaultPreferences() }),
  })
  try {
    await page.viewport(1280, 900)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: current })
      fixture.root.render(
        <MemoryRouter>
          <SidebarProvider>
            <WorkspaceSidebar />
          </SidebarProvider>
        </MemoryRouter>,
      )
    })
    const settingsButton = page.getByRole('button', { name: '项目设置 示例项目', exact: true })
    await expect.element(settingsButton).toBeVisible()
    expect(settingsButton.element().getAttribute('aria-haspopup')).toBe('dialog')
    await act(async () => {
      await page.getByRole('button', { name: '示例项目', exact: true }).hover()
      await settingsButton.click()
    })
    await settleBrowserTest()
    await expect.element(page.getByRole('dialog', { name: '项目设置 · 示例项目', exact: true })).toBeVisible()
    await expect.element(page.getByRole('switch', { name: '文件访问', exact: true })).toBeVisible()
    const dialog = (): HTMLElement => document.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog().textContent).toContain('/workspace/示例项目')
    expect(dialog().textContent).not.toContain('/workspace/示例项目 · 已授权')
    expect(dialog().textContent).toContain('权限')
    expect(dialog().textContent).toContain('目录授权')
    expect(dialog().textContent).not.toContain('需求说明.md')
    const path = dialog().querySelector<HTMLElement>('[data-slot="dialog-description"]')
    expect(path?.textContent).toBe('/workspace/示例项目')
    expect(path?.title).toBe('/workspace/示例项目')
    expect(dialog().querySelector('[data-slot="breadcrumb"]')).toBeNull()
    expect(dialog().querySelector('#project-project-fileAccess')?.getAttribute('aria-describedby')).toBeNull()
    expect(dialog().querySelectorAll('[role="switch"]')).toHaveLength(1)
    expect(dialog().querySelector('[role="switch"][aria-label="模型发送"]')).toBeNull()
    expect(dialog().querySelector('[role="switch"][aria-label="浏览器访问"]')).toBeNull()
    expect(dialog().querySelector('[role="tab"]')).toBeNull()
    expect(dialog().querySelectorAll('textarea')).toHaveLength(1)
    expect(dialog().querySelector<HTMLTextAreaElement>('#project-project-network-allowlist')?.value).toBe('')
    expect(dialog().querySelector('.project-settings-file')).toBeNull()
    expect(dialog().textContent).not.toContain('文件快照')
    expect(dialog().textContent).not.toContain('草稿')

    await act(async () => {
      await page.getByRole('switch', { name: '文件访问', exact: true }).click()
    })
    await settleBrowserTest()
    expect(permissionInputs[0]).toMatchObject({ projectId: 'project', permissions: { fileAccess: false } })

    await clickButton('添加目录')
    expect(chosen).toBe(1)
    await act(async () => {
      await page.getByRole('button', { name: '示例项目 操作', exact: true }).click()
    })
    await expect.element(page.getByRole('menuitem', { name: '撤销授权', exact: true })).toBeVisible()
    expect([...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent?.trim())).toEqual(['撤销授权'])
    await act(async () => {
      await page.getByRole('menuitem', { name: '撤销授权', exact: true }).click()
    })
    await settleBrowserTest()
    expect(revoked).toEqual(['grant'])
    await expect.poll(() => document.querySelector('[role="menu"]')).toBeNull()
    await expect.element(page.getByText('已撤销', { exact: true })).toBeVisible()
    expect(dialog().querySelector('button[aria-label="示例项目 操作"]')).toBeNull()
    expect(dialog().textContent).not.toContain('已授权')
    const addDirectory = page.getByRole('button', { name: '添加目录', exact: true })
    await expect.poll(() => document.activeElement === addDirectory.element()).toBe(true)
    await act(async () => {
      await userEvent.keyboard('{Escape}')
    })
    await settleBrowserTest()
    await expect.poll(() => document.querySelector('[role="dialog"]')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('project settings shows revoked grants without snapshot import or file inventory', async () => {
  const mutedProject = {
    id: 'muted',
    name: '归档项目',
    folder: { grantId: 'grant', name: '归档项目', path: '/workspace/归档项目' },
    permissions: { fileAccess: false },
    networkAllowlist: [],
    grants: [
      { id: 'grant', name: '归档项目', active: true },
      { id: 'revoked', name: 'old-snapshots', active: false },
    ],
    files: [{ id: 'locked', grantId: 'grant', name: 'tokens.json', bytes: 2048, hash: 'b'.repeat(64), version: 1 as const, source: 'directory-import' as const, readable: false }],
  }
  const fixture = mountBrowserTest({
    loadUiPreferences: async () => ({ ...base, projects: [mutedProject], preferences: defaultPreferences() }),
  })
  try {
    await page.viewport(1280, 900)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: { ...base, projects: [mutedProject] } })
      fixture.root.render(
        <MemoryRouter>
          <SidebarProvider>
            <WorkspaceSidebar />
          </SidebarProvider>
        </MemoryRouter>,
      )
    })
    await act(async () => {
      await page.getByRole('button', { name: '归档项目', exact: true }).hover()
      await page.getByRole('button', { name: '项目设置 归档项目', exact: true }).click()
    })
    await settleBrowserTest()
    await expect.element(page.getByRole('dialog', { name: '项目设置 · 归档项目', exact: true })).toBeVisible()
    await expect.element(page.getByRole('button', { name: '归档项目 操作', exact: true })).toBeVisible()
    const dialog = (): HTMLElement => document.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog().querySelectorAll('.project-settings-row.is-muted')).toHaveLength(1)
    expect(dialog().querySelector('.project-settings-row.is-muted')?.textContent).toContain('old-snapshots')
    expect(dialog().querySelector('.project-settings-row.is-muted')?.textContent).toContain('已撤销')
    expect(dialog().querySelector('button[aria-label="old-snapshots 操作"]')).toBeNull()
    expect(dialog().querySelector('[role="tab"]')).toBeNull()
    expect(dialog().querySelector<HTMLTextAreaElement>('#project-muted-network-allowlist')?.value).toBe('')
    expect(dialog().textContent).not.toContain('tokens.json')
    expect(dialog().textContent).not.toContain('文件快照')
    await act(async () => {
      await page.getByRole('button', { name: '归档项目 操作', exact: true }).click()
    })
    await expect.element(page.getByRole('menuitem', { name: '撤销授权', exact: true })).toBeVisible()
    expect([...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent?.trim())).toEqual(['撤销授权'])
    await act(async () => {
      await userEvent.keyboard('{Escape}')
    })
    await settleBrowserTest()
    await expect.poll(() => document.querySelector('[role="menu"]')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('execution settings save and secondary pages report plugin failures without a runtime entry', async () => {
  let current: LocalSnapshot = base
  const saves: Parameters<DesktopBridge['saveExecutionSettings']>[0][] = []
  let sandboxReads = 0
  let runtimeReads = 0
  const fixture = mountBrowserTest({
    getLocalSnapshot: async () => current,
    checkLocalSequence: async () => ({ ...current, resyncRequired: false }),
    loadUiPreferences: async () => ({ ...current, preferences: defaultPreferences() }),
    saveExecutionSettings: async (input) => {
      saves.push(input)
      current = { ...current, revision: current.revision + 1, executionSettings: { revision: input.expectedRevision + 1, settings: input.settings } }
      return current.executionSettings
    },
    getRuntimeResources: async () => {
      runtimeReads++
      throw new Error('unexpected runtime read')
    },
    onRuntimeResourcesChanged: () => () => {},
    prepareRuntimeResources: async () => {
      throw new Error('unexpected runtime prepare')
    },
    cancelRuntimeResources: async () => {
      throw new Error('unexpected runtime cancel')
    },
    getSandboxSupport: async () => {
      sandboxReads++
      throw new Error('unexpected sandbox read')
    },
    getBuiltinCatalog: (async () => [{ id: 'general', version: '1', settings: ['ptc'], resources: [], clientEntry: 'unapproved/client.js' }]) as never,
    onBuiltinChanged: () => () => {},
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: base })
      fixture.root.render(
        <>
          <PluginProvider>
            <ExecutionRuntimeSettings snapshot={base} busy={false} />
          </PluginProvider>
          <AppToaster />
        </>,
      )
    })
    expect(fixture.container.textContent).toContain('执行与运行')
    expect(fixture.container.textContent).toContain('工作区可写 · 需要时询问')
    expect(fixture.container.textContent).not.toContain('最多 8 个并行子代理')
    expect(fixture.container.textContent).toContain('受管 Node 环境 · TypeScript 工具调用')
    expect(fixture.container.textContent).not.toContain('QuickJS 隔离 VM · 运行模型生成的 TypeScript')
    expect(fixture.container.textContent).not.toContain('运行环境')
    expect(fixture.container.textContent).not.toContain('应用 Runtime')
    expect(fixture.container.querySelector('[data-slot="breadcrumb"]')).toBeNull()
    await act(async () => {
      await page.getByRole('button', { name: /^执行设置/u }).click()
    })
    await settleBrowserTest()
    const executionCrumb = fixture.container.querySelector('[data-slot="breadcrumb"]')
    expect(executionCrumb?.textContent).toMatch(/本机设置.*执行与运行.*执行设置/u)
    expect(executionCrumb?.querySelector('[data-slot="breadcrumb-page"]')?.textContent).toBe('执行设置')
    expect(executionCrumb?.querySelector('[data-slot="breadcrumb-link"]')?.textContent).toBe('执行与运行')
    const executionSave = [...fixture.container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === '保存')
    expect(executionSave?.disabled).toBe(false)
    expect(fixture.container.textContent).not.toContain('高级选项')
    expect(fixture.container.textContent).not.toContain('提问等待')
    expect(fixture.container.textContent).not.toContain('超时后继续独立工作')
    expect(fixture.container.textContent).not.toContain('允许多项待办同时进行')
    expect(fixture.container.textContent).not.toContain('适用于本机新任务与子代理')
    expect(fixture.container.textContent).not.toContain('需要审批的操作会请求本机确认')
    expect(fixture.container.textContent).not.toContain('每个根任务独立计算')
    expect(fixture.container.textContent).not.toContain('每个根任务独立计数')
    expect(fixture.container.textContent).not.toContain('提高并发或深度会增加模型调用与费用')
    expect(fixture.container.textContent).not.toContain('当前生效')
    expect(fixture.container.textContent).not.toContain('保存时需系统原生确认')
    expect(fixture.container.textContent).not.toContain('子代理')
    expect(fixture.container.textContent).not.toContain('最大活跃子代理')
    expect(fixture.container.textContent).not.toContain('最大嵌套深度')
    expect(fixture.container.querySelector('section[aria-label="子代理"]')).toBeNull()
    expect(fixture.container.querySelector('#execution-maxActiveSubagents')).toBeNull()
    expect(fixture.container.querySelector('#execution-maxDepth')).toBeNull()
    await act(async () => {
      await page.getByRole('combobox', { name: '沙箱权限', exact: true }).click()
    })
    await act(async () => {
      await page.getByRole('option', { name: '完全访问', exact: true }).click()
    })
    await settleBrowserTest()
    await expect.poll(() => document.querySelector('[data-slot="select-content"]')).toBeNull()
    expect(fixture.container.textContent).toContain('高风险')
    expect(fixture.container.textContent).toContain('保存时需系统原生确认')
    await expect.element(page.getByRole('combobox', { name: '审批策略', exact: true })).toHaveTextContent('需要时询问')
    await act(async () => {
      await page.getByRole('combobox', { name: '沙箱权限', exact: true }).click()
    })
    await act(async () => {
      await page.getByRole('option', { name: '工作区可写', exact: true }).click()
    })
    await settleBrowserTest()
    await expect.poll(() => document.querySelector('[data-slot="select-content"]')).toBeNull()
    await act(async () => {
      await page.getByRole('combobox', { name: '审批策略', exact: true }).click()
    })
    await act(async () => {
      await page.getByRole('option', { name: '不询问，直接拒绝', exact: true }).click()
    })
    await settleBrowserTest()
    await expect.poll(() => document.querySelector('[data-slot="select-content"]')).toBeNull()
    expect(fixture.container.textContent).toContain('保存时需系统原生确认')
    expect(fixture.container.textContent).not.toContain('恢复默认')
    await clickButton('保存')
    expect(saves[0]?.settings.maxActiveSubagents).toBe(64)
    expect(saves[0]?.settings.maxDepth).toBe(2)
    expect(saves[0]?.settings.permissionPreset).toBe('workspace-write')
    expect(saves[0]?.settings.approvalPolicy).toBe('never')
    expect('allowParallelInProgress' in saves[0]!.settings).toBe(false)
    expect('userQuestions' in saves[0]!.settings).toBe(false)
    expect(fixture.container.textContent).toContain('已保存；用于后续启动，不中断正在执行的代理。')
    await clickButton('执行与运行')
    expect(fixture.container.querySelector('[data-slot="breadcrumb"]')).toBeNull()
    expect(fixture.container.querySelector('section[aria-label="运行状态"]')).toBeNull()
    expect(fixture.container.querySelector('section[aria-label="运行环境"]')).toBeNull()
    expect(fixture.container.textContent).not.toContain('环境详情')
    expect(fixture.container.textContent).not.toContain('Python 文档依赖')
    expect(fixture.container.textContent).not.toContain('Office 引擎')
    expect(fixture.container.textContent).not.toContain('重新读取')
    expect(fixture.container.textContent).not.toContain('本地探针')
    expect(fixture.container.textContent).not.toContain('运行离线探针')
    expect(fixture.container.textContent).not.toContain('探针运行中')
    expect(fixture.container.textContent).not.toMatch(/已完成 \d+ 次/u)
    expect(fixture.container.querySelectorAll('.settings-details')).toHaveLength(0)
    expect(runtimeReads).toBe(0)
    expect(sandboxReads).toBe(0)

    await act(async () => {
      await page.getByRole('button', { name: /^Node 程序调用/u }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.textContent).not.toContain('在受管 Node 环境中通过 QuickJS')
    expect(fixture.container.textContent).not.toContain('无 require、模块加载或宿主进程访问')
    expect(fixture.container.textContent).not.toContain('当前模式')
    expect(fixture.container.textContent).toContain('插件 general 客户端加载失败')
    expect(fixture.container.textContent).toContain('重试插件 general')
  } finally {
    await fixture.dispose()
  }
})

test('execution settings save stays available without changing permission or approval values', async () => {
  let current: LocalSnapshot = {
    ...base,
    scopeId: 'execution-unchanged',
    executionSettings: { revision: 1, settings: { maxActiveSubagents: 64, maxDepth: 2, permissionPreset: 'workspace-write', approvalPolicy: 'ask' } },
  }
  const saves: Parameters<DesktopBridge['saveExecutionSettings']>[0][] = []
  const fixture = mountBrowserTest({
    getLocalSnapshot: async () => current,
    checkLocalSequence: async () => ({ ...current, resyncRequired: false }),
    loadUiPreferences: async () => ({ ...current, preferences: defaultPreferences() }),
    saveExecutionSettings: async (input) => {
      saves.push(input)
      current = { ...current, revision: current.revision + 1, executionSettings: { revision: input.expectedRevision + 1, settings: input.settings } }
      return current.executionSettings
    },
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: current })
      fixture.root.render(
        <>
          <ExecutionSettings snapshot={current} busy={false} />
          <AppToaster />
        </>,
      )
    })
    const save = [...fixture.container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === '保存')
    expect(save?.disabled).toBe(false)
    await clickButton('保存')
    expect(saves).toHaveLength(1)
    expect(saves[0]).toMatchObject({
      expectedRevision: 1,
      settings: { permissionPreset: 'workspace-write', approvalPolicy: 'ask' },
    })
    expect(fixture.container.textContent).toContain('已保存；用于后续启动，不中断正在执行的代理。')
  } finally {
    await fixture.dispose()
  }
})

test('execution settings save failure retains draft and revision then reuses toast id on retry', async () => {
  const scopeId = 'execution-save-failure'
  let current: LocalSnapshot = {
    ...base,
    scopeId,
    executionSettings: { revision: 3, settings: { maxActiveSubagents: 64, maxDepth: 2, permissionPreset: 'workspace-write', approvalPolicy: 'ask' } },
  }
  const saves: Parameters<DesktopBridge['saveExecutionSettings']>[0][] = []
  const pendingSave = Promise.withResolvers<LocalSnapshot['executionSettings']>()
  let failing = true
  const fixture = mountBrowserTest({
    getLocalSnapshot: async () => current,
    checkLocalSequence: async () => ({ ...current, resyncRequired: false }),
    loadUiPreferences: async () => ({ ...current, preferences: defaultPreferences() }),
    saveExecutionSettings: (input) => {
      saves.push(input)
      if (failing) return pendingSave.promise
      current = { ...current, revision: current.revision + 1, executionSettings: { revision: input.expectedRevision + 1, settings: input.settings } }
      return Promise.resolve(current.executionSettings)
    },
  })
  const saveButton = (): HTMLButtonElement => [...fixture.container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === '保存')!
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: current })
      fixture.root.render(
        <>
          <ExecutionSettings snapshot={current} busy={false} />
          <AppToaster />
        </>,
      )
    })
    await act(async () => {
      await page.getByRole('combobox', { name: '沙箱权限', exact: true }).click()
    })
    await act(async () => {
      await page.getByRole('option', { name: '只读', exact: true }).click()
    })
    await settleBrowserTest()
    await expect.poll(() => document.querySelector('[data-slot="select-content"]')).toBeNull()

    await clickButton('保存')
    expect(saveButton().disabled).toBe(true)
    expect(saves).toHaveLength(1)
    expect(saves[0]).toMatchObject({ scopeId, expectedRevision: 3, settings: { permissionPreset: 'read-only', approvalPolicy: 'ask' } })
    await settleBrowserTest(() => pendingSave.reject(new Error('unconfirmed')))
    expect(fixture.container.textContent).toContain('执行设置未保存：unconfirmed')
    expect(fixture.container.textContent).not.toContain('已保存；用于后续启动，不中断正在执行的代理。')
    expect(saveButton().disabled).toBe(false)
    await expect.element(page.getByRole('combobox', { name: '沙箱权限', exact: true })).toHaveTextContent('只读')

    failing = false
    await clickButton('保存')
    expect(saves).toHaveLength(2)
    expect(saves[1]).toMatchObject({ scopeId, expectedRevision: 3, settings: { permissionPreset: 'read-only', approvalPolicy: 'ask' } })
    expect(saveButton().disabled).toBe(false)
    expect(fixture.container.textContent).toContain('已保存；用于后续启动，不中断正在执行的代理。')
    await expect.poll(() => fixture.container.textContent?.includes('执行设置未保存')).toBe(false)
  } finally {
    await fixture.dispose()
  }
})

test('missing approval policy falls back to preset default and switching sandbox keeps approval independent', async () => {
  const snapshot: LocalSnapshot = {
    ...base,
    scopeId: 'legacy-execution-authority',
    executionSettings: { revision: 1, settings: { maxActiveSubagents: 64, maxDepth: 2, permissionPreset: 'danger-full-access' } },
  }
  const fixture = mountBrowserTest({
    getLocalSnapshot: async () => snapshot,
    checkLocalSequence: async () => ({ ...snapshot, resyncRequired: false }),
    loadUiPreferences: async () => ({ ...snapshot, preferences: defaultPreferences() }),
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot })
      fixture.root.render(
        <>
          <ExecutionSettings snapshot={snapshot} busy={false} />
          <AppToaster />
        </>,
      )
    })
    expect(fixture.container.textContent).not.toContain('当前生效')
    expect(fixture.container.textContent).toContain('高风险')
    expect(fixture.container.textContent).toContain('保存时需系统原生确认')
    await act(async () => {
      await page.getByRole('combobox', { name: '沙箱权限', exact: true }).click()
    })
    await act(async () => {
      await page.getByRole('option', { name: '工作区可写', exact: true }).click()
    })
    await settleBrowserTest()
    await expect.poll(() => document.querySelector('[data-slot="select-content"]')).toBeNull()
    expect(fixture.container.textContent).toContain('保存时需系统原生确认')
    await expect.element(page.getByRole('combobox', { name: '审批策略', exact: true })).toHaveTextContent('不询问，直接拒绝')
  } finally {
    await fixture.dispose()
  }
})

test('speech offline directory uses a folder button and settings omit explanatory copy', async () => {
  const previous = useSpeechView.getState()
  const fixture = mountBrowserTest({
    getSpeechStatus: async () => speechStatus,
    onSpeechChanged: () => () => {},
    chooseSpeechDirectory: async () => '/models/speech',
  })
  try {
    await settleBrowserTest(() => {
      useSpeechView.setState({ status: speechStatus, error: '' })
      useLocalView.setState({ snapshot: base })
      fixture.root.render(<SpeechSettings />)
    })
    const text = fixture.container.textContent ?? ''
    expect(text).not.toContain('每次最多 60 秒')
    expect(text).not.toContain('识别结果只写入当前草稿')
    expect(text).not.toContain('不访问网络，从该目录读取模型资源')
    expect(text).not.toContain('自动识别或指定转写语言')
    await act(async () => {
      await page.getByRole('combobox', { name: '语音资源来源', exact: true }).click()
    })
    await act(async () => {
      await page.getByRole('option', { name: '本地文件夹 · 不联网', exact: true }).click()
    })
    await expect.poll(() => document.querySelector('[data-slot="select-content"]')).toBeNull()
    await settleBrowserTest()
    expect(fixture.container.querySelector('#speech-offline-directory')).toBeNull()
    const help = page.getByRole('button', { name: '离线资源目录所需文件', exact: true })
    await expect.element(help).toBeVisible()
    await act(async () => {
      await help.hover()
    })
    await expect.element(page.getByText('model.int8.onnx', { exact: true })).toBeVisible()
    await expect.element(page.getByText('tokens.txt', { exact: true })).toBeVisible()
    await expect.element(page.getByText('silero_vad.onnx', { exact: true })).toBeVisible()
    await clickButton('选择文件夹')
    expect(fixture.container.textContent).toContain('/models/speech')
  } finally {
    await fixture.dispose()
    useSpeechView.setState({ status: previous.status, error: previous.error })
  }
})

test('speech settings dialog view omits hierarchical breadcrumb without back navigation', async () => {
  const fixture = mountBrowserTest({
    getSpeechStatus: async () => speechStatus,
    onSpeechChanged: () => () => {},
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: base })
      fixture.root.render(<SpeechSettings />)
    })
    expect(fixture.container.textContent).toContain('本地语音输入')
    expect(fixture.container.querySelector('[data-slot="breadcrumb"]')).toBeNull()
    expect(fixture.container.querySelector('.settings-view-head.is-top')).not.toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('settings detail breadcrumb renders in the shared workspace toolbar and returns to category root', async () => {
  const fixture = mountBrowserTest({
    onStatus: () => () => {},
    getStatus: async () => runtimeStatus,
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: base })
      fixture.root.render(
        <MemoryRouter initialEntries={['/settings?tab=execution']}>
          <SidebarProvider>
            <SettingsPage />
          </SidebarProvider>
        </MemoryRouter>,
      )
    })
    const toolbar = fixture.container.querySelector<HTMLElement>('header.workspace-toolbar')!
    const content = fixture.container.querySelector<HTMLElement>('.settings-content')!
    expect(toolbar.querySelector('[data-slot="breadcrumb"]')?.textContent).toMatch(/本机设置.*执行与运行/u)
    expect(toolbar.querySelector('[data-slot="breadcrumb-page"]')?.textContent).toBe('执行与运行')
    expect(content.querySelector('[data-slot="breadcrumb"]')).toBeNull()

    await act(async () => {
      await page.getByRole('button', { name: /^执行设置/u }).click()
    })
    await settleBrowserTest()
    expect(toolbar.querySelector('[data-slot="breadcrumb"]')?.textContent).toMatch(/本机设置.*执行与运行.*执行设置/u)
    expect(toolbar.querySelector('[data-slot="breadcrumb-page"]')?.getAttribute('aria-current')).toBe('page')
    expect(toolbar.querySelector('[data-slot="breadcrumb-link"]')?.textContent).toBe('执行与运行')
    expect(content.querySelector('[data-slot="breadcrumb"]')).toBeNull()

    await act(async () => {
      await page.getByRole('button', { name: '执行与运行', exact: true }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.textContent).toContain('执行与运行')
    expect(toolbar.querySelector('[data-slot="breadcrumb"]')?.textContent).toMatch(/本机设置.*执行与运行/u)
    expect(toolbar.querySelector('[data-slot="breadcrumb-page"]')?.textContent).toBe('执行与运行')
    expect(content.querySelector('[data-slot="breadcrumb"]')).toBeNull()

    await act(async () => {
      await page.getByRole('tab', { name: '模型', exact: true }).click()
    })
    await settleBrowserTest()
    expect(toolbar.querySelector('[data-slot="breadcrumb"]')?.textContent).toMatch(/本机设置.*模型/u)
    expect(toolbar.querySelector('[data-slot="breadcrumb-page"]')?.textContent).toBe('模型')
    expect(toolbar.querySelector('[data-slot="breadcrumb"]')?.textContent).not.toContain('执行设置')

    await act(async () => {
      await page.getByRole('button', { name: /^Anthropic/u }).click()
    })
    await settleBrowserTest()
    await expect.element(page.getByRole('dialog', { name: '连接 Anthropic', exact: true })).toBeVisible()
    expect(toolbar.querySelector('[data-slot="breadcrumb"]')?.textContent).toMatch(/本机设置.*模型/u)
    expect(toolbar.querySelector('[data-slot="breadcrumb-page"]')?.textContent).toBe('模型')
    expect(document.querySelector('[role="dialog"] [data-slot="breadcrumb"]')).toBeNull()
    await act(async () => {
      await userEvent.keyboard('{Escape}')
    })
    await settleBrowserTest()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(toolbar.querySelector('[data-slot="breadcrumb-page"]')?.textContent).toBe('模型')
  } finally {
    await fixture.dispose()
  }
})

test('general preferences expose appearance and runtime details without a compact layout toggle', async () => {
  const fixture = mountBrowserTest()
  try {
    await settleBrowserTest(() => fixture.root.render(<GeneralSettingsSections preferences={defaultPreferences()} hydrated saving={false} updatePreferences={async (): Promise<void> => {}} />))
    expect(fixture.container.textContent).toContain('通用偏好')
    expect(fixture.container.textContent).toContain('外观')
    expect(fixture.container.textContent).toContain('显示运行环境')
    expect(fixture.container.textContent).not.toContain('紧凑布局')
    expect(fixture.container.querySelector('#compact-preference')).toBeNull()
    expect(fixture.container.querySelectorAll('[data-slot="switch"]')).toHaveLength(1)
  } finally {
    await fixture.dispose()
  }
})

test('general preferences keep controls enabled while a save is in flight', async () => {
  const fixture = mountBrowserTest({})
  try {
    await settleBrowserTest(() => fixture.root.render(<GeneralSettingsSections preferences={defaultPreferences()} hydrated saving updatePreferences={async (): Promise<void> => {}} />))
    await expect.element(page.getByRole('combobox', { name: '主题', exact: true })).toBeEnabled()
    await expect.element(page.getByRole('switch', { name: '显示运行环境', exact: true })).toBeEnabled()
  } finally {
    await fixture.dispose()
  }
})

test('general preferences keep optimistic control values while saves are pending', async () => {
  const scope = { scopeId: 'preferences-optimistic-controls', generation: 'one' }
  const firstSave = Promise.withResolvers<void>()
  let revision = 1
  let confirmed = defaultPreferences()
  const saved: Preferences[] = []
  const fixture = mountBrowserTest({
    loadUiPreferences: async () => ({ ...localSnapshot(scope), revision, preferences: confirmed }),
    saveUiPreferences: async (input) => {
      saved.push(input.preferences)
      if (saved.length === 1) await firstSave.promise
      revision = input.expectedRevision + 1
      confirmed = input.preferences
      return { ...localSnapshot(scope), revision, preferences: confirmed }
    },
  })
  const PreferencesHarness = (): ReactElement => {
    const preferences = usePreferences()
    const hydrated = usePreferencesReady()
    const { saving, updatePreferences } = useSettingsPageState()
    return <GeneralSettingsSections preferences={preferences} hydrated={hydrated} saving={saving} updatePreferences={updatePreferences} />
  }
  try {
    await hydratePreferences(scope)
    await settleBrowserTest(() => fixture.root.render(<PreferencesHarness />))
    const runtimeToggle = page.getByRole('switch', { name: '显示运行环境', exact: true })
    await act(async () => {
      await runtimeToggle.click()
    })
    await expect.element(runtimeToggle).toBeChecked()
    await act(async () => {
      await runtimeToggle.click()
    })
    await expect.element(runtimeToggle).not.toBeChecked()
    await act(async () => {
      await page.getByRole('combobox', { name: '主题', exact: true }).click()
    })
    await act(async () => {
      await page.getByRole('option', { name: '夜间', exact: true }).click()
    })
    await expect.poll(() => document.querySelectorAll('[data-slot="select-content"]').length).toBe(0)
    await expect.element(page.getByRole('combobox', { name: '主题', exact: true })).toHaveTextContent('夜间')
    expect(saved).toHaveLength(1)
    firstSave.resolve()
    await expect.poll(() => saved.length).toBe(3)
    expect(saved).toEqual([
      { ...defaultPreferences(), showRuntimeDetails: true },
      { ...defaultPreferences(), showRuntimeDetails: false },
      { ...defaultPreferences(), showRuntimeDetails: false, theme: 'dark' },
    ])
    await expect.element(runtimeToggle).not.toBeChecked()
    await expect.element(page.getByRole('combobox', { name: '主题', exact: true })).toHaveTextContent('夜间')
  } finally {
    clearPreferences()
    await fixture.dispose()
  }
})

test('queued preference updates merge against the latest confirmed preferences', async () => {
  const scope = { scopeId: 'preferences-queue', generation: 'one' }
  const firstSave = Promise.withResolvers<void>()
  let revision = 1
  let confirmed = defaultPreferences()
  const saved: Preferences[] = []
  const fixture = mountBrowserTest({
    loadUiPreferences: async () => ({ ...localSnapshot(scope), revision, preferences: confirmed }),
    saveUiPreferences: async (input) => {
      saved.push(input.preferences)
      if (saved.length === 1) await firstSave.promise
      revision = input.expectedRevision + 1
      confirmed = input.preferences
      return { ...localSnapshot(scope), revision, preferences: confirmed }
    },
  })
  try {
    await hydratePreferences(scope)
    const pending = Promise.all([savePreferences((current) => ({ ...current, showRuntimeDetails: true })), savePreferences((current) => ({ ...current, theme: 'dark' }))])
    await expect.poll(() => saved.length).toBe(1)
    firstSave.resolve()
    await pending
    expect(saved).toEqual([
      { ...defaultPreferences(), showRuntimeDetails: true },
      { ...defaultPreferences(), showRuntimeDetails: true, theme: 'dark' },
    ])
  } finally {
    clearPreferences()
    await fixture.dispose()
  }
})

test('settings root defaults to the first category', async () => {
  const fixture = mountBrowserTest({
    onStatus: () => () => {},
    getStatus: async () => runtimeStatus,
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: base })
      fixture.root.render(
        <MemoryRouter initialEntries={['/settings']}>
          <SidebarProvider>
            <SettingsPage />
          </SidebarProvider>
        </MemoryRouter>,
      )
    })
    expect(fixture.container.querySelector('[data-slot="tabs-trigger"][data-state="active"]')?.textContent).toBe('系统权限')
    expect(fixture.container.querySelector('[data-slot="breadcrumb-page"]')?.textContent).toBe('系统权限')
  } finally {
    await fixture.dispose()
  }
})

test('settings category selection uses neutral surfaces with a neutral horizontal tab underline', async () => {
  const fixture = mountBrowserTest({
    onStatus: () => () => {},
    getStatus: async () => runtimeStatus,
  })
  const probe = document.createElement('div')
  document.body.append(probe)
  const resolveColor = (variable: string): string => {
    probe.style.backgroundColor = `var(${variable})`
    return getComputedStyle(probe).backgroundColor
  }
  const renderPage = (): Promise<void> =>
    settleBrowserTest(() => {
      useLocalView.setState({ snapshot: base })
      fixture.root.render(
        <MemoryRouter initialEntries={['/settings?tab=execution']}>
          <SidebarProvider>
            <SettingsPage />
          </SidebarProvider>
        </MemoryRouter>,
      )
    })
  try {
    await page.viewport(900, 900)
    await renderPage()
    expect([...fixture.container.querySelectorAll('[data-slot="tabs-trigger"]')].map((node) => node.textContent)).toEqual([
      '系统权限',
      '本地资源',
      '执行与运行',
      '模型',
      '网页检索',
      'MCP 服务',
      '通用偏好',
    ])
    const horizontalActive = fixture.container.querySelector<HTMLElement>('[data-slot="tabs-trigger"][data-state="active"]')!
    expect(getComputedStyle(horizontalActive).backgroundColor).toBe('rgba(0, 0, 0, 0)')
    expect(getComputedStyle(horizontalActive, '::after').backgroundColor).toBe(resolveColor('--foreground'))
    expect(getComputedStyle(horizontalActive).borderRadius).toBe('8px')
    expect(getComputedStyle(horizontalActive).paddingLeft).toBe('10px')

    await settleBrowserTest(() => fixture.root.render(null))
    await page.viewport(1280, 900)
    await renderPage()
    const verticalActive = fixture.container.querySelector<HTMLElement>('[data-slot="tabs-trigger"][data-state="active"]')!
    const verticalStyle = getComputedStyle(verticalActive)
    expect(verticalStyle.backgroundColor).toBe(resolveColor('--nav-selected'))
    expect(verticalStyle.backgroundColor).not.toBe(resolveColor('--selection'))
    expect(verticalStyle.boxShadow).toBe('none')
    expect(getComputedStyle(verticalActive, '::before').content).toBe('none')
    expect(verticalStyle.borderRadius).toBe('8px')
    expect(verticalStyle.height).toBe('36px')
    expect(verticalStyle.paddingLeft).toBe('10px')
  } finally {
    probe.remove()
    await fixture.dispose()
  }
})

test('speech operation failures use toast while resource status errors stay inline', async () => {
  const previous = useSpeechView.getState()
  const fixture = mountBrowserTest({
    getSpeechStatus: async () => speechStatus,
    onSpeechChanged: () => () => {},
    configureSpeech: async () => {
      throw new Error('语音配置未确认。')
    },
    prepareSpeech: async () => speechStatus,
    cancelSpeechPreparation: async () => speechStatus,
  })
  try {
    toast.dismiss()
    await settleBrowserTest(() => {
      useSpeechView.setState({ status: speechStatus, error: '' })
      useLocalView.setState({ snapshot: base })
      fixture.root.render(
        <>
          <SpeechSettings />
          <AppToaster />
        </>,
      )
    })
    await clickButton('下载并准备模型')
    await expect.poll(() => fixture.container.querySelector('[data-sonner-toast][data-type="error"]')?.textContent ?? '').toContain('语音配置未确认。')
    expect(fixture.container.querySelector('.settings-status-line.is-error')).toBeNull()
    await settleBrowserTest(() => {
      useSpeechView.setState({ status: { ...speechStatus, phase: 'failed', error: '模型资源校验失败。' }, error: '' })
    })
    expect(fixture.container.querySelector('.settings-status-line.is-error')?.textContent).toContain('模型资源校验失败。')
  } finally {
    toast.dismiss()
    await fixture.dispose()
    useSpeechView.setState({ status: previous.status, error: previous.error })
  }
})

test('speech cancel preparation failure uses sanitized toast feedback', async () => {
  const previous = useSpeechView.getState()
  const fixture = mountBrowserTest({
    getSpeechStatus: async () => ({ ...speechStatus, phase: 'downloading' }),
    onSpeechChanged: () => () => {},
    cancelSpeechPreparation: async () => {
      throw new Error("Error invoking remote method 'speech:cancel-preparation': Error: 取消准备未确认。")
    },
  })
  try {
    toast.dismiss()
    await settleBrowserTest(() => {
      useSpeechView.setState({ status: { ...speechStatus, phase: 'downloading' }, error: '' })
      useLocalView.setState({ snapshot: base })
      fixture.root.render(
        <>
          <SpeechSettings />
          <AppToaster />
        </>,
      )
    })
    await clickButton('取消准备')
    await expect.poll(() => fixture.container.querySelector('[data-sonner-toast][data-type="error"]')?.textContent ?? '').toContain('取消准备未确认。')
    const toastText = fixture.container.querySelector('[data-sonner-toast][data-type="error"]')?.textContent ?? ''
    expect(toastText).not.toContain('Error invoking remote method')
    expect(fixture.container.querySelector('.settings-status-line.is-error')).toBeNull()
  } finally {
    toast.dismiss()
    await fixture.dispose()
    useSpeechView.setState({ status: previous.status, error: previous.error })
  }
})
