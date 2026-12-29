import { act } from 'react'
import { MemoryRouter } from 'react-router'
import { expect, test } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import type { RuntimeResources, SandboxSupport, SpeechStatus } from '@workspace/shared/capabilities'
import { defaultPreferences, type DesktopBridge, type LocalSnapshot, type RuntimeStatus } from '@workspace/shared/shell'
import { SidebarProvider } from '@workspace/ui/components/sidebar'
import { useLocalView } from '../../src/app/local-state.ts'
import { ExecutionRuntimeSettings } from '../../src/settings/execution-runtime-settings.tsx'
import { ExecutionSettings } from '../../src/settings/execution-settings.tsx'
import { LocalResourcesSettings } from '../../src/settings/local-resources.tsx'
import { PluginProvider } from '../../src/plugins/plugin-runtime.tsx'
import { RuntimeResourcesPanel } from '../../src/workbench/resources/runtime-resources.tsx'
import { SpeechSettings } from '../../src/settings/speech-settings.tsx'
import { SettingsPage } from '../../src/settings/settings-page.tsx'
import { GeneralSettingsSections } from '../../src/settings/settings-page-general.tsx'
import { clickButton, mountBrowserTest, settleBrowserTest, localSnapshot } from './fixture.tsx'
import '../../src/styles/globals.css'

const base = localSnapshot({ scopeId: 'settings-pages', generation: 'one' })

const project = {
  id: 'project',
  name: '示例项目',
  folder: { grantId: 'grant', name: '示例项目', path: '/workspace/示例项目' },
  permissions: { fileAccess: true, modelSend: false, browserAccess: false },
  grants: [{ id: 'grant', name: '示例项目', active: true }],
  files: [{ id: 'file', grantId: 'grant', name: '需求说明.md', bytes: 12, hash: 'a'.repeat(64), version: 1 as const, source: 'directory-import' as const, readable: true }],
  draftId: null,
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

const runtimeResources: RuntimeResources = {
  phase: 'ready',
  platform: 'darwin',
  arch: 'arm64',
  versions: { node: '24', pnpm: '10', python: '3.12', office: '1' },
  pythonPackages: { openpyxl: '3.1' },
  officeEngine: 'wasm',
  progress: '',
  diagnostic: null,
}

const sandbox: SandboxSupport = {
  platform: 'darwin',
  arch: 'arm64',
  runner: 'seatbelt',
  enforcement: 'full',
  available: true,
  missing: [],
  shells: { bash: true, pwsh: false, pty: true },
  boundary: '沙箱限制文件与网络访问。',
}

test('local resources project detail edits permissions, grants, files and speech settings', async () => {
  let current: LocalSnapshot = { ...base, projects: [project] }
  const permissionInputs: { [key: string]: unknown }[] = []
  const imported: string[] = []
  const revoked: string[] = []
  let chosen = 0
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
    setLocalPermissions: async (input) => {
      permissionInputs.push(input)
      current = { ...current, revision: current.revision + 1, projects: current.projects.map((row) => (row.id === input.projectId ? { ...row, permissions: input.permissions } : row)) }
      return current
    },
    chooseDirectory: async () => {
      chosen++
      return current
    },
    importDirectory: async (input) => {
      imported.push(input.grantId)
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
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: current })
      fixture.root.render(<LocalResourcesSettings />)
    })
    expect(fixture.container.textContent).toContain('已授权 · 1 个目录 · 1 个文件')
    expect(fixture.container.textContent).toContain('尚未准备 · 首次下载约 230 MiB')
    await act(async () => {
      await page.getByRole('button', { name: /^示例项目/u }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.textContent).toContain('/workspace/示例项目 · 已授权')
    expect(fixture.container.textContent).toContain('权限')
    expect(fixture.container.textContent).toContain('目录授权')
    expect(fixture.container.textContent).toContain('需求说明.md')
    const projectCrumb = fixture.container.querySelector('[data-slot="breadcrumb"]')
    expect(projectCrumb?.textContent).toMatch(/本机设置.*本地资源.*示例项目/u)
    expect(projectCrumb?.querySelector('[data-slot="breadcrumb-page"]')?.getAttribute('aria-current')).toBe('page')
    expect(projectCrumb?.querySelector('[data-slot="breadcrumb-link"]')?.textContent).toBe('本地资源')
    expect(fixture.container.querySelector('#project-project-fileAccess')?.getAttribute('aria-describedby')).toBe('project-project-fileAccess-description')

    await act(async () => {
      await page.getByRole('switch', { name: '模型发送', exact: true }).click()
    })
    await settleBrowserTest()
    expect(permissionInputs[0]).toMatchObject({ projectId: 'project', permissions: { fileAccess: true, modelSend: true, browserAccess: false } })

    await clickButton('导入快照')
    await clickButton('撤销授权')
    await clickButton('添加授权目录')
    expect(imported).toEqual(['grant'])
    expect(revoked).toEqual(['grant'])
    expect(chosen).toBe(1)

    await act(async () => {
      await page.getByText('项目文件（1）', { exact: true }).click()
    })
    const fileDetails = [...fixture.container.querySelectorAll<HTMLElement>('.settings-details')].find((node) =>
      node.querySelector('[data-slot="collapsible-trigger"]')?.textContent?.startsWith('项目文件（1）'),
    )
    expect(fileDetails?.getAttribute('data-state')).toBe('open')
    const disclosure = fixture.container.querySelector<HTMLElement>('.settings-disclosure')!
    await act(async () => {
      disclosure.querySelector<HTMLElement>('[data-slot="collapsible-trigger"]')!.click()
    })
    expect(disclosure.getAttribute('data-state')).toBe('open')
    expect(disclosure.querySelector('[data-slot="collapsible-trigger"]')?.getAttribute('aria-expanded')).toBe('true')
    await expect.element(page.getByText(/SHA-256/)).toBeVisible()
    const fileTrigger = disclosure.querySelector<HTMLElement>('[data-slot="collapsible-trigger"]')!
    await act(async () => {
      fileTrigger.click()
    })
    expect(disclosure.getAttribute('data-state')).toBe('closed')
    expect(fileTrigger.getAttribute('aria-expanded')).toBe('false')
    await act(async () => {
      fileTrigger.focus()
      await userEvent.keyboard('{Enter}')
    })
    expect(disclosure.getAttribute('data-state')).toBe('open')

    await clickButton('本地资源')
    await act(async () => {
      await page.getByRole('button', { name: /^本地语音输入/u }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.textContent).toContain('识别配置')
    expect(fixture.container.textContent).toContain('模型文件')
    const speechCrumb = fixture.container.querySelector('[data-slot="breadcrumb"]')
    expect(speechCrumb?.textContent).toMatch(/本机设置.*本地资源.*本地语音输入/u)
    expect(speechCrumb?.querySelector('[data-slot="breadcrumb-link"]')?.textContent).toBe('本地资源')
    expect([...fixture.container.querySelectorAll('button')].some((button) => button.textContent === '保存语音设置')).toBe(false)
    await clickButton('下载并准备模型')
    expect(configured).toBe(1)
    expect(prepared).toBe(1)
    await clickButton('刷新资源状态')
    expect(inspected).toBe(1)
    expect(fixture.container.textContent).not.toContain('SenseVoice')
    expect(fixture.container.textContent).not.toContain('高级选项')
  } finally {
    await fixture.dispose()
  }
})

test('execution settings save and execution runtime views report status and plugin failures', async () => {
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
      return runtimeResources
    },
    onRuntimeResourcesChanged: () => () => {},
    prepareRuntimeResources: async () => runtimeResources,
    cancelRuntimeResources: async () => runtimeResources,
    getSandboxSupport: async () => {
      sandboxReads++
      return sandbox
    },
    getBuiltinCatalog: (async () => [{ id: 'general', version: '1', settings: ['ptc'], resources: [], clientEntry: 'unapproved/client.js' }]) as never,
    onBuiltinChanged: () => () => {},
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: base })
      fixture.root.render(
        <PluginProvider>
          <ExecutionRuntimeSettings snapshot={base} busy={false} status={runtimeStatus} readError={null} />
        </PluginProvider>,
      )
    })
    expect(fixture.container.textContent).toContain('本机执行')
    expect(fixture.container.textContent).toContain('工作区可写 · 需要时询问 · 最多 8 个并行子代理')
    expect(fixture.container.querySelector('[data-slot="breadcrumb"]')).toBeNull()
    await act(async () => {
      await page.getByRole('button', { name: /^执行设置/u }).click()
    })
    await settleBrowserTest()
    const executionCrumb = fixture.container.querySelector('[data-slot="breadcrumb"]')
    expect(executionCrumb?.textContent).toMatch(/本机设置.*执行与运行.*执行设置/u)
    expect(executionCrumb?.querySelector('[data-slot="breadcrumb-page"]')?.textContent).toBe('执行设置')
    expect(executionCrumb?.querySelector('[data-slot="breadcrumb-link"]')?.textContent).toBe('执行与运行')
    await act(async () => {
      await page.getByText('高级选项', { exact: true }).click()
    })
    await act(async () => {
      await page.getByRole('combobox', { name: '审批策略', exact: true }).click()
    })
    await act(async () => {
      await page.getByRole('option', { name: '不询问，直接拒绝', exact: true }).click()
    })
    await settleBrowserTest()
    await expect.poll(() => document.querySelector('[data-slot="select-content"]')).toBeNull()
    await act(async () => {
      await page.getByLabelText('最大活跃子代理', { exact: true }).fill('9')
      await page.getByRole('switch', { name: '允许多项待办同时进行', exact: true }).click()
    })
    await clickButton('恢复默认值')
    expect(fixture.container.querySelector<HTMLInputElement>('#execution-maxActiveSubagents')!.value).toBe('8')
    expect(fixture.container.querySelector<HTMLInputElement>('#execution-maxDepth')!.value).toBe('1')
    await act(async () => {
      await page.getByLabelText('最大活跃子代理', { exact: true }).fill('9')
      await page.getByRole('switch', { name: '允许多项待办同时进行', exact: true }).click()
    })
    await act(async () => {
      await page.getByRole('switch', { name: '超时后继续独立工作', exact: true }).click()
    })
    await act(async () => {
      await page.getByLabelText('等待时长', { exact: true }).fill('60')
    })
    await clickButton('保存执行设置')
    expect(saves[0]?.settings.maxActiveSubagents).toBe(9)
    expect(saves[0]?.settings.allowParallelInProgress).toBe(false)
    expect(saves[0]?.settings.permissionPreset).toBe('workspace-write')
    expect(saves[0]?.settings.approvalPolicy).toBe('ask')
    expect(saves[0]?.settings.userQuestions).toEqual({ mode: 'timed', timeout: 60 })
    expect(fixture.container.textContent).toContain('已保存')
    await clickButton('执行与运行')
    expect(fixture.container.querySelector('[data-slot="breadcrumb"]')).toBeNull()

    await act(async () => {
      await page.getByRole('button', { name: /^运行环境/u }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('section[aria-label="Runtime 状态"]')?.textContent).toContain('已就绪')
    expect(fixture.container.textContent).toContain('Electron 33 · Node 24 · Pi 0.8')
    expect(fixture.container.textContent).toContain('内置运行环境')
    expect(fixture.container.textContent).toContain('seatbelt')
    expect(fixture.container.textContent).not.toContain('本地探针')
    expect(fixture.container.textContent).not.toContain('运行离线探针')
    expect(fixture.container.textContent).not.toContain('探针运行中')
    expect(fixture.container.textContent).not.toMatch(/已完成 \d+ 次/u)
    const runtimeDetails = [...fixture.container.querySelectorAll<HTMLElement>('.settings-details')]
    expect(runtimeDetails.find((node) => node.querySelector('[data-slot="collapsible-trigger"]')?.textContent?.startsWith('组件版本'))?.getAttribute('data-state')).toBe('closed')
    expect(runtimeDetails.find((node) => node.querySelector('[data-slot="collapsible-trigger"]')?.textContent?.startsWith('Python 文档依赖'))?.getAttribute('data-state')).toBe('closed')
    expect(runtimeReads).toBeGreaterThanOrEqual(1)
    expect(sandboxReads).toBeGreaterThanOrEqual(1)
    const beforeSandbox = sandboxReads
    await clickButton('重新检查')
    await settleBrowserTest()
    expect(sandboxReads).toBeGreaterThan(beforeSandbox)
    await clickButton('执行与运行')

    await act(async () => {
      await page.getByRole('button', { name: /^Node 程序调用/u }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.textContent).toContain('插件 general 客户端加载失败')
    expect(fixture.container.textContent).toContain('重试插件 general')
  } finally {
    await fixture.dispose()
  }
})

test('runtime resources read failure shows only the single error state and can retry', async () => {
  let fail = true
  let reads = 0
  const fixture = mountBrowserTest({
    getRuntimeResources: async () => {
      reads++
      if (fail) throw new Error('offline')
      return runtimeResources
    },
    onRuntimeResourcesChanged: () => () => {},
    prepareRuntimeResources: async () => runtimeResources,
    cancelRuntimeResources: async () => runtimeResources,
  })
  try {
    await settleBrowserTest(() => fixture.root.render(<RuntimeResourcesPanel />))
    expect(fixture.container.textContent).toContain('无法读取内置运行环境，请重新读取。')
    expect(fixture.container.textContent).not.toContain('正在检查运行环境')
    expect(fixture.container.textContent).not.toContain('尚未读取状态')
    fail = false
    await clickButton('重新读取')
    expect(reads).toBeGreaterThanOrEqual(2)
    expect(fixture.container.textContent).not.toContain('无法读取内置运行环境')
    expect(fixture.container.textContent).toContain('已就绪')
    expect(fixture.container.textContent).toContain('Python 文档依赖')
  } finally {
    await fixture.dispose()
  }
})

test('legacy timed questions with timeout -1 stay on default indefinite waiting', async () => {
  const saves: Parameters<DesktopBridge['saveExecutionSettings']>[0][] = []
  const snapshot: LocalSnapshot = {
    ...base,
    scopeId: 'legacy-question-wait',
    executionSettings: { revision: 1, settings: { maxActiveSubagents: 8, maxDepth: 1, userQuestions: { mode: 'timed', timeout: -1 } } },
  }
  const fixture = mountBrowserTest({
    saveExecutionSettings: async (input) => {
      saves.push(input)
      return { revision: input.expectedRevision + 1, settings: input.settings }
    },
    getLocalSnapshot: async () => snapshot,
    checkLocalSequence: async () => ({ ...snapshot, resyncRequired: false }),
    loadUiPreferences: async () => ({ ...snapshot, preferences: defaultPreferences() }),
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot })
      fixture.root.render(<ExecutionSettings snapshot={snapshot} busy={false} />)
    })
    const timed = fixture.container.querySelector<HTMLButtonElement>('#question-timed')!
    expect(timed.getAttribute('aria-checked')).toBe('false')
    expect(fixture.container.querySelector('#question-timeout')).toBeNull()
    await clickButton('保存执行设置')
    expect(saves[0]?.settings.userQuestions).toEqual({ mode: 'legacy' })
  } finally {
    await fixture.dispose()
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
    expect(fixture.container.textContent).toContain('本机执行')
    expect(toolbar.querySelector('[data-slot="breadcrumb"]')?.textContent).toMatch(/本机设置.*执行与运行/u)
    expect(toolbar.querySelector('[data-slot="breadcrumb-page"]')?.textContent).toBe('执行与运行')
    expect(content.querySelector('[data-slot="breadcrumb"]')).toBeNull()

    await act(async () => {
      await page.getByRole('tab', { name: '模型', exact: true }).click()
    })
    await settleBrowserTest()
    expect(toolbar.querySelector('[data-slot="breadcrumb"]')?.textContent).toMatch(/本机设置.*模型.*连接模型服务/u)
    expect(toolbar.querySelector('[data-slot="breadcrumb-page"]')?.textContent).toBe('连接模型服务')
    expect(toolbar.querySelector('[data-slot="breadcrumb"]')?.textContent).not.toContain('执行设置')
  } finally {
    await fixture.dispose()
  }
})

test('general preferences expose appearance and runtime details without a compact layout toggle', async () => {
  const fixture = mountBrowserTest()
  try {
    await settleBrowserTest(() =>
      fixture.root.render(<GeneralSettingsSections preferences={defaultPreferences()} hydrated saving={false} preferenceError={null} updatePreferences={async (): Promise<void> => {}} />),
    )
    expect(fixture.container.textContent).toContain('界面偏好')
    expect(fixture.container.textContent).toContain('外观')
    expect(fixture.container.textContent).toContain('显示运行环境')
    expect(fixture.container.textContent).not.toContain('紧凑布局')
    expect(fixture.container.querySelector('#compact-preference')).toBeNull()
    expect(fixture.container.querySelectorAll('[data-slot="switch"]')).toHaveLength(1)
  } finally {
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
