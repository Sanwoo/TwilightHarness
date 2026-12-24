import { act } from 'react'
import { expect, test } from 'vitest'
import { page } from 'vitest/browser'
import type { RuntimeResources, SandboxSupport, SpeechStatus } from '@workspace/shared/capabilities'
import { defaultPreferences, type DesktopBridge, type LocalSnapshot, type RuntimeStatus } from '@workspace/shared/shell'
import { useLocalView } from '../../src/app/local-state.ts'
import { ExecutionRuntimeSettings } from '../../src/settings/execution-runtime-settings.tsx'
import { ExecutionSettings } from '../../src/settings/execution-settings.tsx'
import { LocalResourcesSettings } from '../../src/settings/local-resources.tsx'
import { PluginProvider } from '../../src/plugins/plugin-runtime.tsx'
import { RuntimeResourcesPanel } from '../../src/workbench/resources/runtime-resources.tsx'
import { clickButton, mountBrowserTest, settleBrowserTest } from './fixture.tsx'
import '../../src/styles/globals.css'

const base: LocalSnapshot = {
  scopeId: 'settings-pages',
  generation: 'one',
  version: 1,
  revision: 1,
  sequence: 0,
  projects: [],
  protectedStorage: false,
  models: { providers: [], selection: null },
  executionSettings: { revision: 1, settings: { maxActiveSubagents: 8, maxDepth: 1 } },
}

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

    await act(async () => {
      await page.getByRole('checkbox', { name: '模型发送', exact: true }).click()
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
      fixture.container.querySelector<HTMLDetailsElement>('details.settings-disclosure')!.open = true
    })
    expect(fixture.container.textContent).toContain(`SHA-256 ${'a'.repeat(64)}`)

    await clickButton('本地资源')
    await act(async () => {
      await page.getByRole('button', { name: /^本地语音输入/u }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.textContent).toContain('识别配置')
    expect(fixture.container.textContent).toContain('模型文件')
    await clickButton('下载并准备模型')
    expect(configured).toBe(1)
    expect(prepared).toBe(1)
    await clickButton('刷新资源状态')
    expect(inspected).toBe(1)
    await act(async () => {
      await page.getByText('高级选项', { exact: true }).click()
    })
    expect(fixture.container.textContent).toContain('SenseVoice')
  } finally {
    await fixture.dispose()
  }
})

test('execution settings save and execution runtime views report status and plugin failures', async () => {
  let current: LocalSnapshot = base
  const saves: Parameters<DesktopBridge['saveExecutionSettings']>[0][] = []
  let probes = 0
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
    getPlugins: async () => [{ id: 'general', version: '1', settings: ['ptc'], resources: [], clientEntry: 'unapproved/client.js' }],
    onPluginsChanged: () => () => {},
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: base })
      fixture.root.render(
        <PluginProvider>
          <ExecutionRuntimeSettings snapshot={base} busy={false} status={runtimeStatus} error={null} readError={null} startProbe={async () => void probes++} />
        </PluginProvider>,
      )
    })
    expect(fixture.container.textContent).toContain('本机执行')
    await act(async () => {
      await page.getByRole('button', { name: /^执行设置/u }).click()
    })
    await settleBrowserTest()
    await act(async () => {
      await page.getByText('高级选项', { exact: true }).click()
    })
    await act(async () => {
      await page.getByLabelText('最大活跃子代理', { exact: true }).fill('9')
      await page.getByRole('checkbox', { name: '允许多项待办同时进行', exact: true }).click()
    })
    await act(async () => {
      await page.getByRole('checkbox', { name: '超时后继续独立工作', exact: true }).click()
    })
    await act(async () => {
      await page.getByLabelText('默认等待秒数', { exact: true }).fill('60')
    })
    await clickButton('保存执行设置')
    expect(saves[0]?.settings.maxActiveSubagents).toBe(9)
    expect(saves[0]?.settings.allowParallelInProgress).toBe(false)
    expect(saves[0]?.settings.userQuestions).toEqual({ mode: 'timed', timeout: 60 })
    expect(fixture.container.textContent).toContain('已保存')
    await clickButton('执行与运行')

    await act(async () => {
      await page.getByRole('button', { name: /^运行环境/u }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.textContent).toContain('Electron 33 · Node 24 · Pi 0.8')
    expect(fixture.container.textContent).toContain('内置运行环境')
    expect(runtimeReads).toBeGreaterThanOrEqual(1)
    await clickButton('运行离线探针')
    expect(probes).toBe(1)
    await clickButton('执行与运行')

    await act(async () => {
      await page.getByRole('button', { name: /^进程沙箱/u }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.textContent).toContain('seatbelt')
    const beforeSandbox = sandboxReads
    await clickButton('重新检查支持状态')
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
