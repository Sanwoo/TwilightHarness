import { act } from 'react'
import { MemoryRouter } from 'react-router'
import { expect, test } from 'vitest'
import { page } from 'vitest/browser'
import type { LocalSnapshot } from '@workspace/shared/shell'
import { defaultPtcSettings, type McpSettings } from '@workspace/shared/capabilities'
import { SidebarProvider } from '@workspace/ui/components/sidebar'
import { useLocalView } from '../../src/app/local-state.ts'
import type { BuiltinPluginBridge, BuiltinSettingResults } from '../../src/plugins/builtin-plugin-types.ts'
import { ParallelSetting } from '../../src/settings/tool-settings.tsx'
import { PtcSettingsPanel } from '../../src/settings/ptc-settings.tsx'
import { McpSettingsPanel } from '../../src/settings/mcp-settings.tsx'
import { SettingsPage } from '../../src/settings/settings-page.tsx'
import { clickButton, mountBrowserTest, settleBrowserTest } from './fixture.tsx'
import '../../src/styles/globals.css'

const local: LocalSnapshot = {
  scopeId: 'optimizations',
  generation: 'one',
  version: 1,
  revision: 1,
  sequence: 0,
  projects: [],
  protectedStorage: false,
  models: { providers: [], selection: null },
  executionSettings: { revision: 1, settings: { maxActiveSubagents: 8, maxDepth: 1 } },
}
const scope = { scopeId: local.scopeId, generation: local.generation, projectId: 'project', conversationId: 'session', taskId: 'task' }
const fill = async (name: string, value: string): Promise<void> => {
  await act(async () => {
    await page.getByLabelText(name, { exact: true }).fill(value)
  })
}
const pause = async (milliseconds: number): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, milliseconds))
  })
}

test('PTC settings show sanitized IPC cancellation text', async () => {
  const fixture = mountBrowserTest({})
  const settings: BuiltinSettingResults = {
    browser: { revision: 1, value: false },
    parallel: { revision: 1, value: 1 },
    ptc: { revision: 1, value: defaultPtcSettings() },
    skills: { revision: 1, roots: [] },
  }
  const bridge: BuiltinPluginBridge = {
    readSetting: async (key) => settings[key],
    writeSetting: async () => {
      throw new Error("Error invoking remote method 'plugins:write': OperationCancelledError: 操作已取消。")
    },
    readResource: async () => [],
  }
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      fixture.root.render(<PtcSettingsPanel bridge={bridge} />)
    })
    await clickButton('保存 Node 程序设置')
    await settleBrowserTest()
    expect(fixture.container.textContent).toContain('操作已取消。')
    expect(fixture.container.textContent).not.toContain('Error invoking remote method')
    expect(fixture.container.textContent).not.toContain('OperationCancelledError')
  } finally {
    await fixture.dispose()
  }
})

test.each(['parallel', 'ptc'] as const)('%s settings show read failures after saving and preserve invalid drafts with field errors', async (id) => {
  let failRead = false
  let writes = 0
  const settings: BuiltinSettingResults = {
    browser: { revision: 1, value: false },
    parallel: { revision: 1, value: 1 },
    ptc: { revision: 1, value: defaultPtcSettings() },
    skills: { revision: 1, roots: [] },
  }
  const bridge: BuiltinPluginBridge = {
    readSetting: async (key) => {
      if (failRead) throw new Error('Read failed')
      return settings[key]
    },
    writeSetting: async (key) => {
      writes++
      return settings[key]
    },
    readResource: async () => [],
  }
  const fixture = mountBrowserTest({})
  const save = id === 'parallel' ? '保存工具设置' : '保存 Node 程序设置'
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      fixture.root.render(id === 'parallel' ? <ParallelSetting bridge={bridge} /> : <PtcSettingsPanel bridge={bridge} />)
    })
    await clickButton(save)
    expect(fixture.container.textContent).toContain('已保存')
    failRead = true
    await clickButton('重新读取设置')
    expect(fixture.container.querySelector('[role="alert"]')?.textContent).toContain('读取失败')
    expect(fixture.container.textContent).not.toContain('已保存')
    failRead = false
    await clickButton('重新读取设置')
    expect(fixture.container.textContent).not.toContain('读取失败')
    if (id === 'ptc')
      await settleBrowserTest(() => {
        fixture.container.querySelector('details')!.open = true
      })
    await fill(id === 'parallel' ? '工具并发上限' : '默认执行时限（毫秒）', id === 'parallel' ? '33' : '700000')
    const invalid = fixture.container.querySelector('input[aria-invalid="true"]')
    expect(invalid).not.toBeNull()
    expect(document.getElementById(invalid!.getAttribute('aria-describedby')!)?.textContent).toMatch(id === 'parallel' ? /1.*32/ : /最大执行时限/)
    await expect.element(page.getByRole('button', { name: save, exact: true })).toBeDisabled()
    if (id === 'ptc') {
      await settleBrowserTest(() => {
        fixture.container.querySelector('details')!.open = false
      })
      await expect.element(page.getByRole('alert')).toBeVisible()
    }
    expect(writes).toBe(1)
  } finally {
    await fixture.dispose()
  }
})

test('MCP polling clears recovered read errors while retaining independent operation failures', async () => {
  let reads = 0
  const fixture = mountBrowserTest({
    getMcpSettings: async () => {
      if (++reads === 1) throw new Error('Offline')
      return { revision: 1, servers: [], connections: [], secretRefs: [], protectedStorage: false }
    },
  })
  try {
    await settleBrowserTest(() => fixture.root.render(<McpSettingsPanel {...scope} />))
    expect(fixture.container.textContent).toContain('MCP 设置读取失败')
    await pause(1100)
    expect(reads).toBeGreaterThan(1)
    expect(fixture.container.textContent).not.toContain('MCP 设置读取失败')
    await clickButton('添加服务')
    await act(async () => {
      await page.getByRole('button', { name: /^stdio 本地进程/ }).click()
    })
    await settleBrowserTest()
    await fill('服务名称', 'test')
    await fill('启动命令', 'test')
    await act(async () => {
      await page.getByText('高级选项', { exact: true }).click()
    })
    await fill('Env（JSON）', 'invalid json')
    await clickButton('保存服务')
    const error = fixture.container.querySelector('[role="alert"]')?.textContent
    expect(error).toBeTruthy()
    await pause(1100)
    expect(fixture.container.querySelector('[role="alert"]')?.textContent).toBe(error)
  } finally {
    await fixture.dispose()
  }
})

test('settings category changes retain unsubmitted provider input', async () => {
  const local: LocalSnapshot = {
    scopeId: 'audit',
    generation: 'one',
    version: 1,
    revision: 1,
    sequence: 0,
    projects: [],
    protectedStorage: false,
    models: { providers: [], selection: null },
    executionSettings: { revision: 1, settings: { maxActiveSubagents: 8, maxDepth: 1 } },
  }
  const fixture = mountBrowserTest({
    onStatus: () => () => {},
    getStatus: async () => {
      throw new Error('not needed for this audit')
    },
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      fixture.root.render(
        <MemoryRouter initialEntries={['/settings?tab=models']}>
          <SidebarProvider>
            <SettingsPage />
          </SidebarProvider>
        </MemoryRouter>,
      )
    })
    await act(async () => {
      await page.getByRole('button', { name: /^自定义/u }).click()
    })
    await settleBrowserTest()
    await act(async () => {
      await page.getByText('高级选项', { exact: true }).click()
    })
    await act(async () => {
      await page.getByRole('textbox', { name: '接口名称', exact: true }).fill('Unsaved provider')
    })
    expect(fixture.container.querySelector<HTMLInputElement>('#provider-name')!.value).toBe('Unsaved provider')
    await act(async () => {
      await page.getByRole('tab', { name: '通用偏好', exact: true }).click()
    })
    await act(async () => {
      await page.getByRole('tab', { name: '模型', exact: true }).click()
    })
    expect(fixture.container.querySelector<HTMLInputElement>('#provider-name')!.value).toBe('Unsaved provider')
  } finally {
    await fixture.dispose()
  }
})

test('initial PTC read failures can be retried in place', async () => {
  const fixture = mountBrowserTest()
  try {
    let calls = 0
    const unavailable = async (): Promise<never> => {
      calls++
      throw new Error('temporary IPC failure')
    }
    await settleBrowserTest(() => fixture.root.render(<PtcSettingsPanel bridge={{ readSetting: unavailable, readResource: unavailable, writeSetting: unavailable }} />))
    expect(fixture.container.textContent).toContain('Node 程序设置读取失败。')
    const buttons = [...fixture.container.querySelectorAll('button')]
    expect(buttons.some((button) => /重试|重新读取/.test(button.textContent ?? ''))).toBe(true)
    await act(async () => {
      await page.getByRole('button', { name: /重新读取/ }).click()
    })
    expect(calls).toBe(2)
    expect(buttons.find((button) => button.textContent === '保存 Node 程序设置')?.disabled).toBe(true)
  } finally {
    await fixture.dispose()
  }
})

test('MCP detail cancel discards drafts and reopening add starts clean', async () => {
  const settings: McpSettings = {
    revision: 1,
    protectedStorage: false,
    secretRefs: [],
    connections: [],
    servers: [{ serverName: 'First', transport: 'stdio', command: 'example', args: [], env: {}, enabled: false }],
  }
  const fixture = mountBrowserTest({ getMcpSettings: async () => settings })
  const openRow = async (pattern: RegExp): Promise<void> => {
    await act(async () => {
      await page.getByRole('button', { name: pattern }).click()
    })
    await settleBrowserTest()
  }
  try {
    await settleBrowserTest(() => fixture.root.render(<McpSettingsPanel {...scope} />))
    await openRow(/^First/u)
    await fill('服务名称', 'Renamed')
    await clickButton('MCP 服务')
    await openRow(/^First/u)
    expect(fixture.container.querySelector<HTMLInputElement>('#mcp-name')!.value).toBe('Renamed')
    await clickButton('取消')
    await openRow(/^First/u)
    expect(fixture.container.querySelector<HTMLInputElement>('#mcp-name')!.value).toBe('First')
    await clickButton('取消')

    await clickButton('添加服务')
    await openRow(/^stdio 本地进程/u)
    await fill('服务名称', 'Draft')
    await clickButton('取消')
    await clickButton('添加服务')
    await openRow(/^stdio 本地进程/u)
    expect(fixture.container.querySelector<HTMLInputElement>('#mcp-name')!.value).toBe('')
  } finally {
    await fixture.dispose()
  }
})
