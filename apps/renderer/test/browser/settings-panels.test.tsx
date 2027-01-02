import { act } from 'react'
import { MemoryRouter } from 'react-router'
import { expect, test } from 'vitest'
import { toast } from 'sonner'
import { page, userEvent } from 'vitest/browser'
import { defaultPtcUserSettings, type McpSettings } from '@workspace/shared/capabilities'
import type { DesktopBridge } from '@workspace/shared/shell'
import { SidebarProvider } from '@workspace/ui/components/sidebar'
import { AppToaster } from '../../src/app/app-toaster.tsx'
import { useLocalView } from '../../src/app/local-state.ts'
import type { BuiltinPluginBridge, BuiltinSettingResults } from '../../src/plugins/builtin-plugin-types.ts'
import { PtcSettingsPanel } from '../../src/settings/ptc-settings.tsx'
import { McpSettingsPanel } from '../../src/settings/mcp-settings.tsx'
import { SettingsPage } from '../../src/settings/settings-page.tsx'
import { clearBrowserToasts, clickButton, mountBrowserTest, settleBrowserTest, localSnapshot } from './fixture.tsx'
import '../../src/styles/globals.css'

const local = localSnapshot({ scopeId: 'optimizations', generation: 'one' })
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
const chooseOption = async (label: string, option: string): Promise<void> => {
  await act(async () => {
    await page.getByRole('combobox', { name: label, exact: true }).click()
  })
  await act(async () => {
    await page.getByRole('option', { name: option, exact: true }).click()
  })
  await settleBrowserTest()
  await expect.poll(() => document.querySelector('[data-slot="select-content"]')).toBeNull()
}
const mcpView = (overrides: Partial<McpSettings> = {}): McpSettings => ({
  revision: 1,
  servers: [],
  connections: [],
  secretRefs: [],
  protectedStorage: true,
  ...overrides,
})
const bindingRefs = (server: McpSettings['servers'][number]): string[] =>
  server.transport === 'stdio'
    ? Object.values(server.env).flatMap((binding) => ('secretRef' in binding ? [binding.secretRef] : []))
    : Object.values(server.headers).flatMap((binding) => ('secretRef' in binding ? [binding.secretRef] : []))
const createMcpRecorder = (initial: McpSettings) => {
  let current = initial
  const saves: Parameters<DesktopBridge['saveMcpSettings']>[0][] = []
  const saveMcpSettings: DesktopBridge['saveMcpSettings'] = async (input) => {
    saves.push(input)
    const refs = new Set(current.secretRefs)
    for (const [ref, value] of Object.entries(input.secrets)) {
      if (value === null) refs.delete(ref)
      else refs.add(ref)
    }
    input.servers.forEach((server) => bindingRefs(server).forEach((ref) => refs.add(ref)))
    current = mcpView({
      ...current,
      revision: input.expectedRevision + 1,
      servers: input.servers,
      secretRefs: [...refs],
      connections: input.servers.map((server) => {
        const existing = current.connections.find((connection) => connection.serverName === server.serverName)
        if (!server.enabled) return { serverName: server.serverName, phase: 'disabled' as const, attempt: 0, retryAt: null, diagnostic: null, tools: [] }
        if (!existing) return { serverName: server.serverName, phase: 'connecting' as const, attempt: 0, retryAt: null, diagnostic: null, tools: [] }
        if (existing.phase === 'disabled') return { ...existing, phase: 'connecting' as const, attempt: 0, retryAt: null, diagnostic: null, tools: [] }
        return existing
      }),
    })
    return current
  }
  return {
    saveMcpSettings,
    saves,
    get: () => current,
    set: (next: McpSettings) => {
      current = next
    },
  }
}

const settingsFor = (ptc: BuiltinSettingResults['ptc']['value'] = defaultPtcUserSettings()): BuiltinSettingResults => ({
  browser: { revision: 1, value: false },
  ptc: { revision: 1, value: ptc },
  skills: { revision: 1, roots: [] },
})

const renderPtc = (fixture: ReturnType<typeof mountBrowserTest>, bridge: BuiltinPluginBridge): Promise<void> => {
  toast.dismiss()
  return settleBrowserTest(() => {
    useLocalView.setState({ snapshot: local })
    fixture.root.render(
      <>
        <PtcSettingsPanel bridge={bridge} />
        <AppToaster />
      </>,
    )
  })
}
const choosePtcMode = async (name: string): Promise<void> => {
  await clearBrowserToasts()
  await act(async () => {
    await page.getByRole('combobox', { name: '调用模式', exact: true }).click()
  })
  await act(async () => {
    await page.getByRole('option', { name, exact: true }).click()
  })
  await settleBrowserTest()
  await expect.poll(() => document.querySelector('[data-slot="select-content"]')).toBeNull()
}
const hasButton = (fixture: ReturnType<typeof mountBrowserTest>, name: string): boolean => [...fixture.container.querySelectorAll('button')].some((button) => button.textContent === name)
const saveDisabled = (fixture: ReturnType<typeof mountBrowserTest>): boolean =>
  [...fixture.container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === '保存')!.disabled

test('PTC settings show sanitized IPC cancellation text', async () => {
  const fixture = mountBrowserTest()
  const settings = settingsFor()
  const bridge: BuiltinPluginBridge = {
    readSetting: async (key) => settings[key],
    writeSetting: async () => {
      throw new Error("Error invoking remote method 'plugins:manage': OperationCancelledError: 操作已取消。")
    },
    readResource: async () => [],
  }
  try {
    await renderPtc(fixture, bridge)
    expect(hasButton(fixture, '保存')).toBe(true)
    expect(saveDisabled(fixture)).toBe(true)
    expect(hasButton(fixture, '重新读取设置')).toBe(false)
    await choosePtcMode('脚本语句')
    expect(saveDisabled(fixture)).toBe(false)
    await clickButton('保存')
    await settleBrowserTest()
    expect(fixture.container.textContent).toContain('操作已取消。')
    expect(fixture.container.textContent).not.toContain('Error invoking remote method')
    expect(fixture.container.textContent).not.toContain('OperationCancelledError')
  } finally {
    await fixture.dispose()
  }
})

test('PTC save failures can be retried without a reload action', async () => {
  let failWrite = true
  const settings = settingsFor()
  const bridge: BuiltinPluginBridge = {
    readSetting: async (key) => settings[key],
    writeSetting: async (key) => {
      if (failWrite) throw new Error('Write failed')
      return settings[key]
    },
    readResource: async () => [],
  }
  const fixture = mountBrowserTest()
  try {
    await renderPtc(fixture, bridge)
    expect(hasButton(fixture, '保存')).toBe(true)
    expect(saveDisabled(fixture)).toBe(true)
    expect(hasButton(fixture, '重新读取设置')).toBe(false)
    await choosePtcMode('会话 REPL')
    await clickButton('保存')
    expect(fixture.container.textContent).toContain('Node 程序设置未保存：Write failed')
    expect(hasButton(fixture, '重新读取设置')).toBe(false)
    await clearBrowserToasts()
    failWrite = false
    await clickButton('保存')
    expect(fixture.container.textContent).not.toContain('Write failed')
    expect(fixture.container.textContent).toContain('已保存')
    expect(saveDisabled(fixture)).toBe(true)
  } finally {
    await fixture.dispose()
  }
})

test('PTC revision conflicts reload latest settings and keep edits on rebase', async () => {
  const settings = settingsFor()
  const writes: number[] = []
  let nextConflict: BuiltinSettingResults['ptc'] | null = { revision: 2, value: { executionMode: 'vm-script', scriptPersistence: true } }
  const bridge: BuiltinPluginBridge = {
    readSetting: async (key) => settings[key],
    writeSetting: async (key, revision, value) => {
      writes.push(revision)
      if (nextConflict) {
        settings.ptc = nextConflict
        nextConflict = null
        throw new Error("Error invoking remote method 'plugins:write-builtin-setting': Error: 插件设置已变化，请刷新后重新确认。")
      }
      if (key === 'ptc') settings.ptc = { revision: revision + 1, value: value as BuiltinSettingResults['ptc']['value'] }
      return settings[key]
    },
    readResource: async () => [],
  }
  const fixture = mountBrowserTest()
  try {
    await renderPtc(fixture, bridge)
    await choosePtcMode('会话 REPL')
    await clickButton('保存')
    await expect.poll(() => fixture.container.textContent).toContain('已保存版本发生变化，当前修改已保留。')
    expect(saveDisabled(fixture)).toBe(true)
    await clearBrowserToasts()
    await clickButton('保留修改并采用最新版本')
    expect(saveDisabled(fixture)).toBe(false)
    await clickButton('保存')
    expect(writes).toEqual([1, 2])
    expect(settings.ptc.value.executionMode).toBe('persistent-in-memory')
    expect(settings.ptc.revision).toBe(3)

    nextConflict = { revision: 4, value: { executionMode: 'vm-script', scriptPersistence: true } }
    await choosePtcMode('脚本语句')
    await clickButton('保存')
    await expect.poll(() => fixture.container.textContent).toContain('已保存版本发生变化，当前修改已保留。')
    expect(writes).toEqual([1, 2, 3])
    await clearBrowserToasts()
    await clickButton('载入最新内容')
    await expect.poll(() => fixture.container.textContent).not.toContain('已保存版本发生变化，当前修改已保留。')
    expect(fixture.container.querySelector('#ptc-persistence')?.getAttribute('aria-checked')).toBe('true')
    expect(saveDisabled(fixture)).toBe(true)
  } finally {
    await fixture.dispose()
  }
})

test('PTC conflict reload failure keeps the draft and only discards it after a successful latest read', async () => {
  const settings = settingsFor()
  let failReads = false
  let nextConflict: BuiltinSettingResults['ptc'] | null = { revision: 2, value: { executionMode: 'vm-script', scriptPersistence: true } }
  const bridge: BuiltinPluginBridge = {
    readSetting: async (key) => {
      if (failReads) throw new Error('temporary read failure')
      return settings[key]
    },
    writeSetting: async (key) => {
      if (nextConflict) {
        settings.ptc = nextConflict
        nextConflict = null
        failReads = true
        throw new Error("Error invoking remote method 'plugins:write-builtin-setting': Error: 插件设置已变化，请刷新后重新确认。")
      }
      return settings[key]
    },
    readResource: async () => [],
  }
  const fixture = mountBrowserTest()
  try {
    await renderPtc(fixture, bridge)
    await choosePtcMode('会话 REPL')
    await clickButton('保存')
    await expect.poll(() => fixture.container.textContent).toContain('已保存版本发生变化，当前修改已保留。')
    expect(fixture.container.textContent).toContain('Node 程序设置读取失败：temporary read failure')
    expect(hasButton(fixture, '重新读取设置')).toBe(false)
    expect(saveDisabled(fixture)).toBe(true)
    const modeTrigger = (): HTMLButtonElement => fixture.container.querySelector<HTMLButtonElement>('#ptc-mode')!
    expect(modeTrigger().textContent).toContain('会话 REPL')
    expect(modeTrigger().disabled).toBe(true)

    await clearBrowserToasts()
    await clickButton('载入最新内容')
    await expect.poll(() => fixture.container.textContent).toContain('Node 程序设置读取失败：temporary read failure')
    expect(modeTrigger().textContent).toContain('会话 REPL')
    expect(saveDisabled(fixture)).toBe(true)
    expect(hasButton(fixture, '重新读取设置')).toBe(false)

    failReads = false
    await clickButton('载入最新内容')
    await expect.poll(() => fixture.container.textContent).not.toContain('已保存版本发生变化，当前修改已保留。')
    expect(modeTrigger().textContent).toContain('脚本语句')
    expect(fixture.container.querySelector('#ptc-persistence')?.getAttribute('aria-checked')).toBe('true')
    expect(modeTrigger().disabled).toBe(false)
    expect(saveDisabled(fixture)).toBe(true)
  } finally {
    await fixture.dispose()
  }
})

test('PTC rebase after a failed conflict reload waits for fresh state before enabling save', async () => {
  const settings = settingsFor()
  const writes: number[] = []
  let failReads = false
  let nextConflict: BuiltinSettingResults['ptc'] | null = { revision: 2, value: { executionMode: 'vm-script', scriptPersistence: true } }
  const bridge: BuiltinPluginBridge = {
    readSetting: async (key) => {
      if (failReads) throw new Error('temporary read failure')
      return settings[key]
    },
    writeSetting: async (key, revision, value) => {
      writes.push(revision)
      if (nextConflict) {
        settings.ptc = nextConflict
        nextConflict = null
        failReads = true
        throw new Error("Error invoking remote method 'plugins:write-builtin-setting': Error: 插件设置已变化，请刷新后重新确认。")
      }
      if (key === 'ptc') settings.ptc = { revision: revision + 1, value: value as BuiltinSettingResults['ptc']['value'] }
      return settings[key]
    },
    readResource: async () => [],
  }
  const fixture = mountBrowserTest()
  try {
    await renderPtc(fixture, bridge)
    await choosePtcMode('会话 REPL')
    await clickButton('保存')
    await expect.poll(() => fixture.container.textContent).toContain('已保存版本发生变化，当前修改已保留。')
    expect(fixture.container.textContent).toContain('Node 程序设置读取失败：temporary read failure')
    await clearBrowserToasts()
    await clickButton('保留修改并采用最新版本')
    await expect.poll(() => fixture.container.textContent).toContain('Node 程序设置读取失败：temporary read failure')
    expect(fixture.container.textContent).toContain('已保存版本发生变化，当前修改已保留。')
    expect(saveDisabled(fixture)).toBe(true)
    expect(fixture.container.querySelector('#ptc-mode')?.textContent).toContain('会话 REPL')

    failReads = false
    await clickButton('保留修改并采用最新版本')
    await expect.poll(() => fixture.container.textContent).not.toContain('已保存版本发生变化，当前修改已保留。')
    expect(fixture.container.querySelector('#ptc-mode')?.textContent).toContain('会话 REPL')
    expect(saveDisabled(fixture)).toBe(false)
    await clickButton('保存')
    expect(writes).toEqual([1, 2])
    expect(settings.ptc.value.executionMode).toBe('persistent-in-memory')
    expect(settings.ptc.revision).toBe(3)
  } finally {
    await fixture.dispose()
  }
})

test('PTC mode uses a select, has no explanatory copy, and only Script exposes JSON persistence', async () => {
  const writes: unknown[] = []
  const settings = settingsFor()
  const bridge: BuiltinPluginBridge = {
    readSetting: async (key) => settings[key],
    writeSetting: async (key, _revision, value) => {
      writes.push(value)
      if (key === 'ptc') settings.ptc = { revision: settings.ptc.revision + 1, value: value as BuiltinSettingResults['ptc']['value'] }
      return settings[key]
    },
    readResource: async () => [],
  }
  const fixture = mountBrowserTest()
  try {
    await renderPtc(fixture, bridge)
    await expect.element(page.getByRole('combobox', { name: '调用模式', exact: true })).toHaveTextContent('单次函数')
    expect(fixture.container.querySelector('#ptc-persistence')).toBeNull()
    expect(fixture.container.querySelector('[role="radio"]')).toBeNull()
    expect(fixture.container.textContent).not.toContain('async 函数体')
    expect(fixture.container.textContent).not.toContain('当前模式')
    expect(fixture.container.textContent).not.toContain('部署统一配置')
    expect(fixture.container.textContent).not.toContain('状态仅属于当前代理')
    expect(saveDisabled(fixture)).toBe(true)
    await choosePtcMode('会话 REPL')
    expect(saveDisabled(fixture)).toBe(false)
    expect(fixture.container.querySelector('#ptc-persistence')).toBeNull()
    await choosePtcMode('脚本语句')
    await act(async () => {
      await page.getByRole('switch', { name: '保留 Script JSON 状态', exact: true }).click()
    })
    expect(fixture.container.querySelector('#ptc-persistence')?.getAttribute('aria-checked')).toBe('true')
    await choosePtcMode('会话 REPL')
    expect(fixture.container.querySelector('#ptc-persistence')).toBeNull()
    await choosePtcMode('脚本语句')
    expect(fixture.container.querySelector('#ptc-persistence')?.getAttribute('aria-checked')).toBe('false')
    await act(async () => {
      await page.getByRole('switch', { name: '保留 Script JSON 状态', exact: true }).click()
    })
    await clickButton('保存')
    expect(writes[0]).toEqual({ executionMode: 'vm-script', scriptPersistence: true })
    expect(fixture.container.textContent).toContain('已保存')
    expect(hasButton(fixture, '保存')).toBe(true)
    expect(saveDisabled(fixture)).toBe(true)
    expect(hasButton(fixture, '重新读取设置')).toBe(false)
  } finally {
    await fixture.dispose()
  }
})

test('PTC validation errors stay associated with the mode select', async () => {
  const settings = settingsFor({ executionMode: 'per-call', scriptPersistence: true })
  const unavailable = async (): Promise<never> => {
    throw new Error('not used')
  }
  const bridge: BuiltinPluginBridge = { readSetting: async (key) => settings[key], readResource: async () => [], writeSetting: unavailable }
  const fixture = mountBrowserTest()
  try {
    await renderPtc(fixture, bridge)
    const modeSelect = fixture.container.querySelector('#ptc-mode')!
    expect(modeSelect.getAttribute('aria-describedby')).toBe('ptc-mode-error')
    expect(modeSelect.getAttribute('aria-invalid')).toBe('true')
    expect(fixture.container.querySelector('#ptc-mode-error')?.textContent).toContain('保留 Script 变量')
    expect(fixture.container.querySelector('[role="radiogroup"]')).toBeNull()
    expect(saveDisabled(fixture)).toBe(true)
    await choosePtcMode('脚本语句')
    expect(fixture.container.querySelector('#ptc-mode-error')).toBeNull()
    expect(saveDisabled(fixture)).toBe(false)
  } finally {
    await fixture.dispose()
  }
})

test('MCP polling clears recovered read errors while retaining independent operation failures', async () => {
  let reads = 0
  const fixture = mountBrowserTest({
    getMcpSettings: async () => {
      if (++reads === 1) throw new Error('Offline')
      return mcpView()
    },
    saveMcpSettings: async () => {
      throw new Error('Save failed')
    },
  })
  try {
    await renderMcp(fixture)
    expect(fixture.container.textContent).toContain('MCP 设置读取失败')
    expect(fixture.container.textContent).toContain('尚未配置 MCP 服务。')
    await pause(1100)
    expect(reads).toBeGreaterThan(1)
    expect(fixture.container.textContent).not.toContain('MCP 设置读取失败')
    await clickButton('添加服务')
    await expect.element(page.getByRole('dialog', { name: '添加 MCP 服务', exact: true })).toBeVisible()
    await fill('服务名称', 'test')
    await fill('启动命令', 'test')
    await clickButton('保存服务')
    expect(fixture.container.textContent).toContain('Save failed')
    await pause(1100)
    expect(fixture.container.textContent).toContain('Save failed')
  } finally {
    toast.dismiss()
    await fixture.dispose()
  }
})

test('MCP list rows show status, tools and errors and toggle servers directly without opening a dialog', async () => {
  const recorder = createMcpRecorder(
    mcpView({
      servers: [
        { serverName: 'alpha', enabled: true, transport: 'stdio', command: 'alpha', args: [], env: {} },
        { serverName: 'beta', enabled: false, transport: 'stdio', command: 'beta', args: [], env: {} },
        { serverName: 'gamma', enabled: true, transport: 'streamable-http', url: 'https://gamma.example/mcp', headers: {} },
      ],
      connections: [
        { serverName: 'alpha', phase: 'connected', attempt: 0, retryAt: null, diagnostic: null, tools: [{ name: 'mcp__alpha__run', wireName: 'run' }] },
        { serverName: 'beta', phase: 'disabled', attempt: 0, retryAt: null, diagnostic: null, tools: [] },
        { serverName: 'gamma', phase: 'failed', attempt: 2, retryAt: null, diagnostic: '连接被拒绝', tools: [] },
      ],
    }),
  )
  const fixture = mountBrowserTest({ getMcpSettings: async () => recorder.get(), saveMcpSettings: recorder.saveMcpSettings })
  try {
    await renderMcp(fixture)
    const text = fixture.container.textContent ?? ''
    expect(text).toContain('alpha')
    expect(text).toContain('已连接 · 1 个工具')
    expect(text).toContain('已停用')
    expect(text).toContain('连接失败 · 0 个工具')
    expect(text).toContain('连接被拒绝')
    expect(text).toContain('重连 2/10')
    expect(dialog()).toBeNull()
    await act(async () => {
      await page.getByRole('switch', { name: '启用 alpha', exact: true }).click()
    })
    await settleBrowserTest()
    expect(recorder.saves).toHaveLength(1)
    expect(recorder.saves[0]?.servers.find((server) => server.serverName === 'alpha')?.enabled).toBe(false)
    expect(recorder.saves[0]?.persistence).toBe('protected')
    expect(dialog()).toBeNull()
    expect(fixture.container.textContent).toContain('已停用 alpha。')
    expect(fixture.container.querySelector('[role="switch"][aria-label="启用 alpha"]')?.getAttribute('aria-checked')).toBe('false')
    await act(async () => {
      await page.getByRole('switch', { name: '启用 beta', exact: true }).click()
    })
    await settleBrowserTest()
    expect(recorder.saves).toHaveLength(2)
    expect(recorder.saves[1]?.servers.find((server) => server.serverName === 'beta')?.enabled).toBe(true)
    expect(fixture.container.textContent).toContain('连接中 · 0 个工具')
  } finally {
    toast.dismiss()
    await fixture.dispose()
  }
})

test('MCP add stdio dialog defaults enabled, suggests a name, builds env secret refs and returns focus', async () => {
  const recorder = createMcpRecorder(mcpView())
  const fixture = mountBrowserTest({
    getMcpSettings: async () => recorder.get(),
    saveMcpSettings: recorder.saveMcpSettings,
  })
  const toaster = mountBrowserTest()
  try {
    await settleBrowserTest(() => fixture.root.render(<McpSettingsPanel {...scope} />))
    await settleBrowserTest(() => toaster.root.render(<AppToaster />))
    expect(fixture.container.textContent).toContain('尚未配置 MCP 服务。')
    const addButton = page.getByRole('button', { name: '添加服务', exact: true })
    await clickButton('添加服务')
    await expect.element(page.getByRole('dialog', { name: '添加 MCP 服务', exact: true })).toBeVisible()
    expect(fixture.container.getAttribute('aria-hidden')).toBe('true')
    expect(document.querySelector('#mcp-name')).not.toBeNull()
    expect(document.querySelector<HTMLInputElement>('#mcp-name')!.value).toBe('')
    expect(document.querySelector('[role="switch"][aria-label="启用服务"]')?.getAttribute('aria-checked')).toBe('true')
    expect(document.querySelector('#mcp-transport')?.textContent).toContain('stdio 本地进程')
    await fill('启动命令', 'npx')
    await fill('启动参数', '-y\n@modelcontextprotocol/server-filesystem\n/tmp')
    expect(document.querySelector<HTMLInputElement>('#mcp-name')!.value).toBe('server-filesystem')
    await fill('工作目录', '/tmp')
    await clickButton('添加环境变量')
    await fill('环境变量名称 1', 'PLAIN')
    await fill('环境变量值 1', 'plain-value')
    await clickButton('添加环境变量')
    await fill('环境变量名称 2', 'API_TOKEN')
    expect(document.querySelector<HTMLInputElement>('[aria-label="环境变量值 2"]')!.type).toBe('password')
    await fill('环境变量值 2', 'secret-value')
    await clickButton('保存服务')
    await settleBrowserTest()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(recorder.saves).toHaveLength(1)
    const input = recorder.saves[0]!
    expect(input.persistence).toBe('protected')
    expect(input.expectedRevision).toBe(1)
    const server = input.servers[0]!
    expect(server).toMatchObject({
      serverName: 'server-filesystem',
      enabled: true,
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp'],
      cwd: '/tmp',
    })
    if (server.transport !== 'stdio') throw new Error('expected stdio server')
    expect(server.env.PLAIN).toEqual({ value: 'plain-value' })
    const tokenBinding = server.env.API_TOKEN
    expect(tokenBinding && 'secretRef' in tokenBinding).toBe(true)
    const ref = tokenBinding && 'secretRef' in tokenBinding ? tokenBinding.secretRef : ''
    expect(ref).toMatch(/^mcp_env_/)
    expect(ref).toMatch(/^[A-Za-z][A-Za-z0-9_-]{0,79}$/)
    expect(input.secrets[ref]).toBe('secret-value')
    expect(JSON.stringify(recorder.get())).not.toContain('secret-value')
    expect(fixture.container.textContent).toContain('server-filesystem')
    expect(fixture.container.textContent).toContain('连接中 · 0 个工具')
    await expect.poll(() => document.body.textContent).toContain('MCP 设置已保存。')
    await expect.element(addButton).toHaveFocus()
  } finally {
    toast.dismiss()
    await fixture.dispose()
    await toaster.dispose()
  }
})

test('model provider dialog is modal and Escape clears the draft before reopening', async () => {
  const local = localSnapshot({ scopeId: 'audit', generation: 'one' })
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
    await expect.element(page.getByRole('dialog', { name: '连接 自定义兼容接口', exact: true })).toBeVisible()
    expect(fixture.container.getAttribute('aria-hidden')).toBe('true')
    await act(async () => {
      await page.getByRole('textbox', { name: '接口名称', exact: true }).fill('Unsaved provider')
    })
    expect(document.querySelector<HTMLInputElement>('#provider-name')!.value).toBe('Unsaved provider')
    await act(async () => {
      await userEvent.keyboard('{Escape}')
    })
    await settleBrowserTest()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(fixture.container.getAttribute('aria-hidden')).toBeNull()
    await act(async () => {
      await page.getByRole('button', { name: /^自定义/u }).click()
    })
    await settleBrowserTest()
    await expect.element(page.getByRole('dialog', { name: '连接 自定义兼容接口', exact: true })).toBeVisible()
    expect(document.querySelector<HTMLInputElement>('#provider-name')!.value).toBe('自定义兼容接口')
    expect(document.querySelector<HTMLInputElement>('#provider-url')!.value).toBe('')
    expect(document.querySelector<HTMLInputElement>('#provider-key')!.value).toBe('')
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
    expect(fixture.container.textContent).toContain('Node 程序设置读取失败：temporary IPC failure')
    const buttons = [...fixture.container.querySelectorAll('button')]
    expect(buttons.some((button) => /重试|重新读取/.test(button.textContent ?? ''))).toBe(true)
    await act(async () => {
      await page.getByRole('button', { name: /重新读取/ }).click()
    })
    expect(calls).toBe(2)
    expect(saveDisabled(fixture)).toBe(true)
  } finally {
    await fixture.dispose()
  }
})

const dialog = (): HTMLElement | null => document.querySelector<HTMLElement>('[role="dialog"]')
const renderMcp = async (fixture: ReturnType<typeof mountBrowserTest>): Promise<void> => {
  toast.dismiss()
  await settleBrowserTest(() =>
    fixture.root.render(
      <>
        <McpSettingsPanel {...scope} />
        <AppToaster />
      </>,
    ),
  )
}
const openMcpRow = async (pattern: RegExp): Promise<void> => {
  await clearBrowserToasts()
  await act(async () => {
    await page.getByRole('button', { name: pattern }).click()
  })
  await settleBrowserTest()
}

test('MCP cancel, Escape, add cleanup and dialog focus return discard drafts without leaks', async () => {
  const recorder = createMcpRecorder(mcpView({ servers: [{ serverName: 'First', transport: 'stdio', command: 'example', args: [], env: {}, enabled: false }] }))
  const fixture = mountBrowserTest({ getMcpSettings: async () => recorder.get(), saveMcpSettings: recorder.saveMcpSettings })
  try {
    await renderMcp(fixture)
    await openMcpRow(/^First/u)
    await expect.element(page.getByRole('dialog', { name: '编辑 First', exact: true })).toBeVisible()
    expect(document.querySelector('#mcp-transport')?.hasAttribute('data-disabled')).toBe(true)
    await fill('服务名称', 'Renamed')
    await clickButton('取消')
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    await expect.element(page.getByRole('button', { name: /^First/u })).toHaveFocus()
    await openMcpRow(/^First/u)
    expect(document.querySelector<HTMLInputElement>('#mcp-name')!.value).toBe('First')
    await fill('服务名称', 'Escaped')
    await act(async () => {
      await userEvent.keyboard('{Escape}')
    })
    await settleBrowserTest()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    await openMcpRow(/^First/u)
    expect(document.querySelector<HTMLInputElement>('#mcp-name')!.value).toBe('First')
    await clickButton('取消')

    await clickButton('添加服务')
    await fill('服务名称', 'Draft')
    await clickButton('取消')
    await clickButton('添加服务')
    expect(document.querySelector<HTMLInputElement>('#mcp-name')!.value).toBe('')
    expect(document.querySelector('#mcp-command')).not.toBeNull()
    await clickButton('取消')
    expect(fixture.container.textContent).not.toContain('仅本次会话')
    expect(fixture.container.textContent).not.toContain('秘密引用名称')
    expect(fixture.container.textContent).not.toContain('高级选项')
  } finally {
    await fixture.dispose()
  }
})

test('MCP remote dialog saves no-auth, Bearer secret mapping and custom header secret refs', async () => {
  const recorder = createMcpRecorder(mcpView())
  const fixture = mountBrowserTest({ getMcpSettings: async () => recorder.get(), saveMcpSettings: recorder.saveMcpSettings })
  try {
    await renderMcp(fixture)
    await clickButton('添加服务')
    await chooseOption('连接方式', 'Streamable HTTP')
    await fill('服务 URL', 'https://mcp.example.com/mcp')
    expect(document.querySelector<HTMLInputElement>('#mcp-name')!.value).toBe('mcp-example-com')
    expect(document.querySelector('#mcp-auth-mode')?.textContent).toContain('无认证')
    await clickButton('保存服务')
    expect(recorder.saves).toHaveLength(1)
    const noAuth = recorder.saves[0]!.servers[0]!
    expect(noAuth).toMatchObject({ serverName: 'mcp-example-com', enabled: true, transport: 'streamable-http', url: 'https://mcp.example.com/mcp', headers: {} })
    expect('oauth' in noAuth).toBe(false)

    await clickButton('添加服务')
    await chooseOption('连接方式', 'Streamable HTTP')
    await fill('服务 URL', 'https://bearer.example.com/mcp')
    await chooseOption('认证方式', 'Bearer Token')
    await fill('Bearer Token', 'tok-123')
    await clickButton('保存服务')
    expect(recorder.saves).toHaveLength(2)
    const bearerInput = recorder.saves[1]!
    const bearer = bearerInput.servers.find((server) => server.serverName === 'bearer-example-com')!
    if (bearer.transport !== 'streamable-http') throw new Error('expected http server')
    const authBinding = bearer.headers.Authorization
    expect(authBinding && 'secretRef' in authBinding).toBe(true)
    const bearerRef = authBinding && 'secretRef' in authBinding ? authBinding.secretRef : ''
    expect(bearerRef).toMatch(/^mcp_token_/)
    expect(bearerInput.secrets[bearerRef]).toBe('Bearer tok-123')

    await openMcpRow(/^bearer-example-com/u)
    expect(document.querySelector<HTMLInputElement>('#mcp-bearer-token')!.value).toBe('')
    expect(document.querySelector<HTMLInputElement>('#mcp-bearer-token')!.placeholder).toBe('留空保留已保存的 Token')
    await clickButton('保存服务')
    const keepInput = recorder.saves[2]!
    const kept = keepInput.servers.find((server) => server.serverName === 'bearer-example-com')!
    if (kept.transport !== 'streamable-http') throw new Error('expected http server')
    expect(kept.headers.Authorization).toEqual({ secretRef: bearerRef })
    expect(keepInput.secrets).toEqual({})

    await openMcpRow(/^bearer-example-com/u)
    await fill('Bearer Token', 'tok-456')
    await clickButton('保存服务')
    const replaceInput = recorder.saves[3]!
    const replaced = replaceInput.servers.find((server) => server.serverName === 'bearer-example-com')!
    if (replaced.transport !== 'streamable-http') throw new Error('expected http server')
    expect(replaced.headers.Authorization).toEqual({ secretRef: bearerRef })
    expect(replaceInput.secrets[bearerRef]).toBe('Bearer tok-456')

    await openMcpRow(/^bearer-example-com/u)
    await clickButton('清除 Token')
    await clickButton('保存服务')
    const clearInput = recorder.saves[4]!
    const cleared = clearInput.servers.find((server) => server.serverName === 'bearer-example-com')!
    if (cleared.transport !== 'streamable-http') throw new Error('expected http server')
    expect(cleared.headers).toEqual({})
    expect(clearInput.secrets).toEqual({ [bearerRef]: null })

    await clickButton('添加服务')
    await chooseOption('连接方式', 'Streamable HTTP')
    await fill('服务 URL', 'https://headers.example.com/mcp')
    await chooseOption('认证方式', '自定义 Headers')
    await clickButton('添加请求头')
    await fill('请求头名称 1', 'X-Trace')
    await fill('请求头值 1', 'trace-value')
    await clickButton('添加请求头')
    await fill('请求头名称 2', 'X-Api-Key')
    expect(document.querySelector<HTMLInputElement>('[aria-label="请求头值 2"]')!.type).toBe('password')
    await fill('请求头值 2', 'header-secret')
    await clickButton('保存服务')
    const headersInput = recorder.saves[5]!
    const headersServer = headersInput.servers.find((server) => server.serverName === 'headers-example-com')!
    if (headersServer.transport !== 'streamable-http') throw new Error('expected http server')
    expect(headersServer.headers['X-Trace']).toEqual({ value: 'trace-value' })
    const headerBinding = headersServer.headers['X-Api-Key']
    expect(headerBinding && 'secretRef' in headerBinding).toBe(true)
    const headerRef = headerBinding && 'secretRef' in headerBinding ? headerBinding.secretRef : ''
    expect(headerRef).toMatch(/^mcp_header_/)
    expect(headersInput.secrets[headerRef]).toBe('header-secret')
    expect(fixture.container.textContent).not.toContain('secretRef')
  } finally {
    await fixture.dispose()
  }
})

test('MCP legacy config keeps old secret refs and headers editable, shows status/tools and confirms removal', async () => {
  const legacyServer = {
    serverName: 'legacy',
    enabled: true,
    transport: 'streamable-http' as const,
    url: 'https://legacy.example.com/mcp',
    headers: { 'X-Trace': { value: 'trace-old' }, Authorization: { secretRef: 'legacy_ref' }, 'X-Api-Key': { secretRef: 'legacy_api' } },
  }
  const recorder = createMcpRecorder(
    mcpView({
      servers: [legacyServer],
      secretRefs: ['legacy_ref', 'legacy_api'],
      connections: [
        {
          serverName: 'legacy',
          phase: 'connected',
          attempt: 0,
          retryAt: null,
          diagnostic: null,
          tools: [{ name: 'mcp__legacy__lookup', wireName: 'lookup' }],
        },
      ],
    }),
  )
  const fixture = mountBrowserTest({ getMcpSettings: async () => recorder.get(), saveMcpSettings: recorder.saveMcpSettings })
  try {
    await renderMcp(fixture)
    await openMcpRow(/^legacy/u)
    expect(dialog()?.textContent).toContain('已连接 · 1 个工具')
    await act(async () => {
      await page.getByText('已发现工具（1）', { exact: true }).click()
    })
    expect(dialog()?.textContent).toContain('mcp__legacy__lookup')
    expect(document.querySelector<HTMLInputElement>('[aria-label="请求头值 2"]')!.placeholder).toBe('已保存，留空保留')
    expect(document.querySelector<HTMLInputElement>('[aria-label="请求头值 2"]')!.type).toBe('password')
    await fill('请求头值 1', 'trace-new')
    await act(async () => {
      await page.getByRole('switch', { name: '启用服务', exact: true }).click()
    })
    await clickButton('保存服务')
    const input = recorder.saves[0]!
    const saved = input.servers[0]!
    if (saved.transport !== 'streamable-http') throw new Error('expected http server')
    expect(saved.enabled).toBe(false)
    expect(saved.headers).toEqual({
      'X-Trace': { value: 'trace-new' },
      Authorization: { secretRef: 'legacy_ref' },
      'X-Api-Key': { secretRef: 'legacy_api' },
    })
    expect(input.secrets).toEqual({})

    await openMcpRow(/^legacy/u)
    expect(document.querySelector<HTMLInputElement>('#mcp-url')!.value).toBe('https://legacy.example.com/mcp')
    await clickButton('移除服务…')
    await expect.element(page.getByRole('dialog', { name: '移除 MCP 服务“legacy”？', exact: true })).toBeVisible()
    await clickButton('移除服务')
    await settleBrowserTest()
    expect(recorder.saves).toHaveLength(2)
    expect(recorder.saves[1]?.servers).toEqual([])
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(fixture.container.textContent).toContain('尚未配置 MCP 服务。')
  } finally {
    await fixture.dispose()
  }
})

test('MCP legacy stdio env secret ref stays editable and is reused on replace', async () => {
  const recorder = createMcpRecorder(
    mcpView({
      servers: [
        {
          serverName: 'local',
          enabled: true,
          transport: 'stdio',
          command: 'node',
          args: ['server.js'],
          env: { TOKEN: { secretRef: 'legacy_env' }, MODE: { value: 'strict' } },
        },
      ],
      secretRefs: ['legacy_env'],
    }),
  )
  const fixture = mountBrowserTest({ getMcpSettings: async () => recorder.get(), saveMcpSettings: recorder.saveMcpSettings })
  try {
    await renderMcp(fixture)
    await openMcpRow(/^local/u)
    expect(document.querySelector<HTMLInputElement>('[aria-label="环境变量值 1"]')!.placeholder).toBe('已保存，留空保留')
    expect(document.querySelector<HTMLInputElement>('[aria-label="环境变量值 1"]')!.type).toBe('password')
    await fill('环境变量值 1', 'rotated-secret')
    await clickButton('保存服务')
    const input = recorder.saves[0]!
    const server = input.servers[0]!
    expect(server).toMatchObject({ transport: 'stdio', args: ['server.js'] })
    if (server.transport !== 'stdio') throw new Error('expected stdio server')
    expect(server.env).toEqual({ TOKEN: { secretRef: 'legacy_env' }, MODE: { value: 'strict' } })
    expect(input.secrets).toEqual({ legacy_env: 'rotated-secret' })
  } finally {
    await fixture.dispose()
  }
})

test('MCP draft conflict supports reload and rebase against the latest saved revision', async () => {
  const recorder = createMcpRecorder(mcpView({ servers: [{ serverName: 'First', transport: 'stdio', command: 'example', args: [], env: {}, enabled: false }] }))
  const fixture = mountBrowserTest({ getMcpSettings: async () => recorder.get(), saveMcpSettings: recorder.saveMcpSettings })
  try {
    await renderMcp(fixture)
    await openMcpRow(/^First/u)
    await fill('服务名称', 'Local edit')
    recorder.set({ ...recorder.get(), revision: 2 })
    await pause(1100)
    expect(dialog()?.textContent).toContain('已保存版本发生变化')
    expect(document.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true)
    await clickButton('保留修改并采用最新版本')
    expect(dialog()?.textContent).not.toContain('已保存版本发生变化')
    expect(document.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(false)
    await clickButton('取消')

    await openMcpRow(/^First/u)
    await fill('服务名称', 'Reload me')
    recorder.set({ ...recorder.get(), revision: 3 })
    await pause(1100)
    await clickButton('载入最新内容')
    expect(document.querySelector<HTMLInputElement>('#mcp-name')!.value).toBe('First')
    expect(dialog()?.textContent).not.toContain('已保存版本发生变化')
    await clickButton('取消')
  } finally {
    await fixture.dispose()
  }
})

test('MCP pending save locks fields, hides close and ignores Escape until completion', async () => {
  const recorder = createMcpRecorder(mcpView())
  const pending = Promise.withResolvers<McpSettings>()
  const fixture = mountBrowserTest({
    getMcpSettings: async () => recorder.get(),
    saveMcpSettings: () => pending.promise,
  })
  try {
    await renderMcp(fixture)
    await clickButton('添加服务')
    await fill('服务名称', 'Pending')
    await fill('启动命令', 'pending')
    await act(async () => {
      await document.querySelector<HTMLButtonElement>('button[type="submit"]')!.click()
    })
    await settleBrowserTest()
    const pendingDialog = document.querySelector('[role="dialog"]')!
    expect(pendingDialog.querySelector('#mcp-name')!.hasAttribute('disabled')).toBe(true)
    expect(pendingDialog.querySelector('#mcp-command')!.hasAttribute('disabled')).toBe(true)
    expect([...pendingDialog.querySelectorAll('button')].some((button) => button.textContent === '正在保存并关闭旧连接…' && button.hasAttribute('disabled'))).toBe(true)
    expect(pendingDialog.querySelector('[data-slot="dialog-close"]')).toBeNull()
    await act(async () => {
      await userEvent.keyboard('{Escape}')
    })
    await settleBrowserTest()
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
    await act(async () => {
      pending.resolve(recorder.get())
    })
    await settleBrowserTest()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('MCP OAuth dialog saves config, reports authorization, clears and retries connection', async () => {
  const oauthServer = {
    serverName: 'oauth',
    enabled: true,
    transport: 'streamable-http' as const,
    url: 'https://oauth.example.com/mcp',
    headers: {},
    oauth: { type: 'oauth' as const, discovery: true, client: { mode: 'dcr' as const } },
  }
  const recorder = createMcpRecorder(
    mcpView({
      servers: [oauthServer],
      connections: [{ serverName: 'oauth', phase: 'failed', attempt: 0, retryAt: null, diagnostic: 'OAuth 授权不存在，请重新授权。', tools: [] }],
    }),
  )
  const calls: { method: string; payload: unknown }[] = []
  let authorized = false
  let connections: McpSettings['connections'] = recorder.get().connections
  const fixture = mountBrowserTest({
    getMcpSettings: async () => ({ ...recorder.get(), connections }),
    saveMcpSettings: recorder.saveMcpSettings,
    getMcpOAuthStatus: async (input) => {
      calls.push({ method: 'status', payload: input })
      return { authorized }
    },
    authorizeMcpOAuth: async (input) => {
      calls.push({ method: 'authorize', payload: input })
      authorized = true
      connections = [{ serverName: 'oauth', phase: 'connected', attempt: 0, retryAt: null, diagnostic: null, tools: [{ name: 'mcp__oauth__run', wireName: 'run' }] }]
      return { ...recorder.get(), connections }
    },
    clearMcpOAuth: async (input) => {
      calls.push({ method: 'clear', payload: input })
      authorized = false
      connections = [{ serverName: 'oauth', phase: 'failed', attempt: 0, retryAt: null, diagnostic: 'OAuth 授权不存在，请重新授权。', tools: [] }]
      return { ...recorder.get(), connections }
    },
    reconnectMcp: async (input) => {
      calls.push({ method: 'reconnect', payload: input })
      connections = [{ serverName: 'oauth', phase: 'connected', attempt: 0, retryAt: null, diagnostic: null, tools: [{ name: 'mcp__oauth__run', wireName: 'run' }] }]
      return { ...recorder.get(), connections }
    },
  })
  try {
    await renderMcp(fixture)
    await openMcpRow(/^oauth/u)
    expect(dialog()?.textContent).toContain('OAuth 授权不存在，请重新授权。')
    expect(document.querySelector('#mcp-auth-mode')?.textContent).toContain('OAuth')
    await expect.element(page.getByText('未授权', { exact: true })).toBeVisible()
    await clickButton('登录授权')
    await settleBrowserTest()
    expect(calls.some((call) => call.method === 'authorize')).toBe(true)
    expect(dialog()?.textContent).toContain('已授权')
    expect(dialog()?.textContent).toContain('已连接 · 1 个工具')
    await clickButton('清除授权')
    await settleBrowserTest()
    expect(calls.some((call) => call.method === 'clear')).toBe(true)
    expect(dialog()?.textContent).toContain('未授权')
    await clickButton('重连')
    await settleBrowserTest()
    expect(calls.some((call) => call.method === 'reconnect')).toBe(true)
    expect(dialog()?.textContent).toContain('已连接 · 1 个工具')
    await act(async () => {
      await page.getByText('OAuth 配置', { exact: true }).click()
    })
    await chooseOption('客户端注册方式', '预置客户端 ID')
    await fill('客户端 ID', 'client-x')
    expect(dialog()?.textContent).toContain('保存当前配置后再登录授权。')
    expect([...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((button) => button.textContent === '登录授权')!.disabled).toBe(true)
    await clickButton('取消')
    await clickButton('添加服务')
    await chooseOption('连接方式', 'Streamable HTTP')
    await fill('服务 URL', 'https://new-oauth.example.com/mcp')
    await chooseOption('认证方式', 'OAuth')
    expect(dialog()?.textContent).toContain('保存配置后可登录授权。')
    await clickButton('保存服务')
    const saved = recorder.saves[0]!.servers.find((server) => server.serverName === 'new-oauth-example-com')!
    if (saved.transport !== 'streamable-http') throw new Error('expected http server')
    expect(saved.oauth).toEqual({ type: 'oauth', discovery: true, client: { mode: 'dcr' } })
    expect(recorder.saves[0]!.persistence).toBe('protected')
  } finally {
    await fixture.dispose()
  }
})

test('MCP auto secret refs stay distinct when different keys sanitize to the same reference', async () => {
  const recorder = createMcpRecorder(mcpView())
  const fixture = mountBrowserTest({ getMcpSettings: async () => recorder.get(), saveMcpSettings: recorder.saveMcpSettings })
  try {
    await renderMcp(fixture)
    await clickButton('添加服务')
    await fill('服务名称', 'collide')
    await fill('启动命令', 'node')
    await clickButton('添加环境变量')
    await fill('环境变量名称 1', 'API_TOKEN')
    await fill('环境变量值 1', 'first-secret')
    await clickButton('添加环境变量')
    await fill('环境变量名称 2', 'api-token')
    await fill('环境变量值 2', 'second-secret')
    await clickButton('保存服务')
    const input = recorder.saves[0]!
    const server = input.servers[0]!
    if (server.transport !== 'stdio') throw new Error('expected stdio server')
    const first = server.env.API_TOKEN
    const second = server.env['api-token']
    expect(first && 'secretRef' in first).toBe(true)
    expect(second && 'secretRef' in second).toBe(true)
    const firstRef = first && 'secretRef' in first ? first.secretRef : ''
    const secondRef = second && 'secretRef' in second ? second.secretRef : ''
    expect(firstRef).toMatch(/^mcp_env_/)
    expect(secondRef).toMatch(/^mcp_env_/)
    expect(secondRef).not.toBe(firstRef)
    expect(input.secrets[firstRef]).toBe('first-secret')
    expect(input.secrets[secondRef]).toBe('second-secret')
  } finally {
    await fixture.dispose()
  }
})

test('MCP explicit OAuth endpoints disable discovery in the UI and omit discovery from saved config', async () => {
  const recorder = createMcpRecorder(mcpView())
  const fixture = mountBrowserTest({ getMcpSettings: async () => recorder.get(), saveMcpSettings: recorder.saveMcpSettings })
  try {
    await renderMcp(fixture)
    await clickButton('添加服务')
    await chooseOption('连接方式', 'Streamable HTTP')
    await fill('服务 URL', 'https://explicit.example.com/mcp')
    await chooseOption('认证方式', 'OAuth')
    await act(async () => {
      await page.getByText('OAuth 配置', { exact: true }).click()
    })
    await fill('授权端点 URL', 'https://auth.example.com/authorize')
    await fill('令牌端点 URL', 'https://auth.example.com/token')
    const discovery = document.querySelector<HTMLButtonElement>('#mcp-oauth-discovery')!
    expect(discovery.getAttribute('aria-checked')).toBe('false')
    expect(discovery.hasAttribute('disabled')).toBe(true)
    await clickButton('保存服务')
    const input = recorder.saves[0]!
    const server = input.servers.find((row) => row.serverName === 'explicit-example-com')!
    if (server.transport !== 'streamable-http') throw new Error('expected http server')
    expect(server.oauth).toEqual({
      type: 'oauth',
      authorizationUrl: 'https://auth.example.com/authorize',
      tokenUrl: 'https://auth.example.com/token',
      client: { mode: 'dcr' },
    })
    expect(server.oauth && 'discovery' in server.oauth).toBe(false)
  } finally {
    await fixture.dispose()
  }
})

test('MCP OAuth display resets after switching away from OAuth and after deleting and recreating the same server name', async () => {
  const oauthServer = {
    serverName: 'oauth',
    enabled: true,
    transport: 'streamable-http' as const,
    url: 'https://oauth.example.com/mcp',
    headers: {},
    oauth: { type: 'oauth' as const, discovery: true, client: { mode: 'dcr' as const } },
  }
  const recorder = createMcpRecorder(mcpView({ servers: [oauthServer] }))
  const authorized = new Set(['oauth'])
  const fixture = mountBrowserTest({
    getMcpSettings: async () => recorder.get(),
    saveMcpSettings: async (input) => {
      const previous = recorder.get().servers
      const result = await recorder.saveMcpSettings(input)
      for (const server of previous) {
        const next = input.servers.find((row) => row.serverName === server.serverName)
        if (server.transport === 'streamable-http' && server.oauth && (!next || next.transport !== 'streamable-http' || !next.oauth)) authorized.delete(server.serverName)
      }
      return result
    },
    getMcpOAuthStatus: async ({ serverName }) => ({ authorized: authorized.has(serverName) }),
  })
  try {
    await renderMcp(fixture)
    await openMcpRow(/^oauth/u)
    await expect.element(page.getByText('已授权', { exact: true })).toBeVisible()
    await chooseOption('认证方式', 'Bearer Token')
    await fill('Bearer Token', 'bearer-token')
    await clickButton('保存服务')
    await openMcpRow(/^oauth/u)
    expect(document.querySelector('#mcp-auth-mode')?.textContent).toContain('Bearer Token')
    await chooseOption('认证方式', 'OAuth')
    expect(dialog()?.textContent).toContain('保存配置后可登录授权。')
    expect(dialog()?.textContent).not.toContain('已授权')
    expect([...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((button) => button.textContent === '登录授权')!.disabled).toBe(true)
    await clickButton('取消')

    await openMcpRow(/^oauth/u)
    await clickButton('移除服务…')
    await clickButton('移除服务')
    await clickButton('添加服务')
    await chooseOption('连接方式', 'Streamable HTTP')
    await fill('服务 URL', 'https://oauth.example.com/mcp')
    await fill('服务名称', 'oauth')
    await chooseOption('认证方式', 'OAuth')
    await clickButton('保存服务')
    await openMcpRow(/^oauth/u)
    await expect.element(page.getByText('未授权', { exact: true })).toBeVisible()
    expect(dialog()?.textContent).not.toContain('已授权')
  } finally {
    await fixture.dispose()
  }
})

test('MCP OAuth authorize and clear revisions sync the open draft without DraftConflict and preserve unsaved fields', async () => {
  const oauthServer = {
    serverName: 'oauth',
    enabled: true,
    transport: 'streamable-http' as const,
    url: 'https://oauth.example.com/mcp',
    headers: {},
    oauth: { type: 'oauth' as const, discovery: true, client: { mode: 'dcr' as const } },
  }
  const recorder = createMcpRecorder(mcpView({ servers: [oauthServer] }))
  let authorized = false
  const fixture = mountBrowserTest({
    getMcpSettings: async () => recorder.get(),
    saveMcpSettings: recorder.saveMcpSettings,
    getMcpOAuthStatus: async () => ({ authorized }),
    authorizeMcpOAuth: async () => {
      authorized = true
      return recorder.get()
    },
    clearMcpOAuth: async () => {
      authorized = false
      return recorder.get()
    },
  })
  try {
    await renderMcp(fixture)
    await openMcpRow(/^oauth/u)
    expect(dialog()?.textContent).toContain('未授权')
    await act(async () => {
      await page.getByText('共享资源', { exact: true }).click()
    })
    await fill('资源 URI', 'file:///unsaved-draft')
    expect(document.querySelector('#mcp-uri')!.getAttribute('value')).toBe('file:///unsaved-draft')
    await clickButton('登录授权')
    await settleBrowserTest()
    expect(dialog()?.textContent).toContain('已授权')
    expect(dialog()?.textContent).not.toContain('已保存版本发生变化')
    expect(fixture.container.textContent).toContain('OAuth 授权已完成。')
    expect(document.querySelector<HTMLInputElement>('#mcp-uri')!.value).toBe('file:///unsaved-draft')
    expect(document.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(false)

    await clickButton('清除授权')
    await settleBrowserTest()
    expect(dialog()?.textContent).toContain('未授权')
    expect(dialog()?.textContent).not.toContain('已保存版本发生变化')
    expect(fixture.container.textContent).toContain('OAuth 授权已清除。')
    expect(document.querySelector<HTMLInputElement>('#mcp-uri')!.value).toBe('file:///unsaved-draft')
    expect(document.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(false)

    await clickButton('保存服务')
    const saved = recorder.saves.at(-1)!
    expect(saved.expectedRevision).toBe(1)
    expect(saved.servers.find((server) => server.serverName === 'oauth')).toMatchObject({ enabled: true, transport: 'streamable-http' })
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('MCP clearing stored bearer then switching to headers does not resurrect Authorization', async () => {
  const server = {
    serverName: 'bearer',
    enabled: true,
    transport: 'streamable-http' as const,
    url: 'https://bearer.example.com/mcp',
    headers: { Authorization: { secretRef: 'token_ref' } },
  }
  const recorder = createMcpRecorder(mcpView({ servers: [server], secretRefs: ['token_ref'] }))
  const fixture = mountBrowserTest({ getMcpSettings: async () => recorder.get(), saveMcpSettings: recorder.saveMcpSettings })
  try {
    await renderMcp(fixture)
    await openMcpRow(/^bearer/u)
    await clickButton('清除 Token')
    await chooseOption('认证方式', '自定义 Headers')
    await clickButton('保存服务')
    const input = recorder.saves[0]!
    const saved = input.servers.find((row) => row.serverName === 'bearer')!
    if (saved.transport !== 'streamable-http') throw new Error('expected http server')
    expect(saved.headers).toEqual({})
    expect(input.secrets).toEqual({ token_ref: null })
  } finally {
    await fixture.dispose()
  }
})

test('MCP switching headers to Bearer migrates an unsaved Authorization secret row', async () => {
  const recorder = createMcpRecorder(mcpView())
  const fixture = mountBrowserTest({ getMcpSettings: async () => recorder.get(), saveMcpSettings: recorder.saveMcpSettings })
  try {
    await renderMcp(fixture)
    await clickButton('添加服务')
    await chooseOption('连接方式', 'Streamable HTTP')
    await fill('服务 URL', 'https://migrate.example.com/mcp')
    await chooseOption('认证方式', '自定义 Headers')
    await clickButton('添加请求头')
    await fill('请求头名称 1', 'Authorization')
    await fill('请求头值 1', 'raw-token')
    await chooseOption('认证方式', 'Bearer Token')
    expect(document.querySelector<HTMLInputElement>('#mcp-bearer-token')!.value).toBe('raw-token')
    await clickButton('保存服务')
    const input = recorder.saves[0]!
    const saved = input.servers.find((row) => row.serverName === 'migrate-example-com')!
    if (saved.transport !== 'streamable-http') throw new Error('expected http server')
    const binding = saved.headers.Authorization
    expect(binding && 'secretRef' in binding).toBe(true)
    const ref = binding && 'secretRef' in binding ? binding.secretRef : ''
    expect(ref).toMatch(/^mcp_token_/)
    expect(input.secrets[ref]).toBe('Bearer raw-token')
  } finally {
    await fixture.dispose()
  }
})

test('MCP switching to OAuth keeps custom headers and drops Authorization', async () => {
  const recorder = createMcpRecorder(mcpView())
  const fixture = mountBrowserTest({ getMcpSettings: async () => recorder.get(), saveMcpSettings: recorder.saveMcpSettings })
  try {
    await renderMcp(fixture)
    await clickButton('添加服务')
    await chooseOption('连接方式', 'Streamable HTTP')
    await fill('服务 URL', 'https://oauth-headers.example.com/mcp')
    await chooseOption('认证方式', '自定义 Headers')
    await clickButton('添加请求头')
    await fill('请求头名称 1', 'Authorization')
    await fill('请求头值 1', 'legacy-token')
    await clickButton('添加请求头')
    await fill('请求头名称 2', 'X-Trace')
    await fill('请求头值 2', 'trace-value')
    await chooseOption('认证方式', 'OAuth')
    await clickButton('保存服务')
    const input = recorder.saves[0]!
    const saved = input.servers.find((row) => row.serverName === 'oauth-headers-example-com')!
    if (saved.transport !== 'streamable-http') throw new Error('expected http server')
    expect(saved.headers).toEqual({ 'X-Trace': { value: 'trace-value' } })
    expect(saved.oauth).toMatchObject({ client: { mode: 'dcr' } })
  } finally {
    await fixture.dispose()
  }
})

test('MCP resource reads cancel and clear on URI change and hide user cancellation errors', async () => {
  const server = {
    serverName: 'remote',
    enabled: true,
    transport: 'streamable-http' as const,
    url: 'https://remote.example.com/mcp',
    headers: {},
  }
  const recorder = createMcpRecorder(mcpView({ servers: [server] }))
  const reads: { id: string; response: ReturnType<typeof Promise.withResolvers<Awaited<ReturnType<DesktopBridge['requestMcpResource']>>>> }[] = []
  const cancelled: string[] = []
  const fixture = mountBrowserTest({
    getMcpSettings: async () => recorder.get(),
    saveMcpSettings: recorder.saveMcpSettings,
    requestMcpResource: ({ requestId }) => {
      const response = Promise.withResolvers<Awaited<ReturnType<DesktopBridge['requestMcpResource']>>>()
      reads.push({ id: requestId, response })
      return response.promise
    },
    cancelMcpResource: async ({ requestId }) => {
      cancelled.push(requestId)
      return true
    },
  })
  try {
    await renderMcp(fixture)
    await openMcpRow(/^remote/u)
    await act(async () => {
      await page.getByText('共享资源', { exact: true }).click()
    })
    await fill('资源 URI', 'file:///first')
    await clickButton('读取资源')
    expect(reads).toHaveLength(1)
    await fill('资源 URI', 'file:///second')
    await settleBrowserTest()
    expect(cancelled).toContain(reads[0]!.id)
    await settleBrowserTest(() => reads[0]!.response.resolve({ result: 'stale-result' }))
    expect(dialog()?.textContent).not.toContain('stale-result')

    await clickButton('读取资源')
    expect(reads).toHaveLength(2)
    await settleBrowserTest(() => reads[1]!.response.resolve({ result: 'second-result' }))
    expect(dialog()?.textContent).toContain('second-result')

    await clickButton('读取资源')
    expect(reads).toHaveLength(3)
    await clickButton('取消读取')
    expect(cancelled).toContain(reads[2]!.id)
    await settleBrowserTest(() => reads[2]!.response.reject(new Error("Error invoking remote method 'mcp:resources': Error: 操作已取消。")))
    expect(dialog()?.textContent).not.toContain('资源读取失败')
    expect(dialog()?.textContent).not.toContain('操作已取消')
    expect([...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((button) => button.textContent === '发现资源')!.disabled).toBe(false)
  } finally {
    await fixture.dispose()
  }
})
