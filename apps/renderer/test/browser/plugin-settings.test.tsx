import { act } from 'react'
import { expect, test } from 'vitest'
import { page } from 'vitest/browser'
import type { DesktopBridge } from '@workspace/shared/shell'
import { defaultPtcUserSettings, type PluginManagerView, type PluginReceipt, type PluginRecord } from '@workspace/shared/capabilities'
import { useLocalView } from '../../src/app/local-state.ts'
import { PluginProvider, PluginSettings } from '../../src/plugins/plugin-runtime.tsx'
import { PluginManagerPanel } from '../../src/plugins/plugin-manager.tsx'
import { SettingsBreadcrumbProvider } from '../../src/settings/settings-detail-breadcrumb.tsx'
import { SkillSettingsPanel } from '../../src/settings/skill-settings.tsx'
import type { BuiltinPluginBridge, BuiltinSettingResults } from '../../src/plugins/builtin-plugin-types.ts'
import { clickButton, mountBrowserTest, settleBrowserTest, localSnapshot } from './fixture.tsx'
import '../../src/styles/globals.css'

const local = localSnapshot({ scopeId: 'improvements', generation: 'one' })

const fill = async (name: string, value: string): Promise<void> => {
  await act(async () => {
    await page.getByLabelText(name, { exact: true }).fill(value)
  })
}

test('declarative plugin settings recover first reads and resolve revisions without losing edits or auto-writing', async () => {
  let reads = 0
  let revision = 1
  const writes: Parameters<DesktopBridge['writePluginSetting']>[0][] = []
  const fixture = mountBrowserTest({
    getPlugins: async () => [{ id: 'sample', version: '1', settings: ['config'], resources: [], settingSchemas: [{ id: 'config', schema: {} }] }],
    onPluginsChanged: () => () => {},
    readPluginSlot: async () => {
      if (++reads === 1) throw new Error('首次读取失败')
      return { revision, value: { text: `server-${revision}` } }
    },
    writePluginSetting: async (input) => {
      writes.push(input)
      if (revision === 1) {
        revision = 2
        throw new Error('版本冲突')
      }
      return { revision: ++revision, value: input.value }
    },
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      fixture.root.render(
        <PluginProvider>
          <PluginSettings />
        </PluginProvider>,
      )
    })
    await expect.poll(() => fixture.container.querySelector('[role="alert"]')?.textContent).toContain('首次读取失败')
    await clickButton('重新读取 config')
    await fill('sample config', '{"text":"edited"}')
    await clickButton('保存 config')
    await expect.element(page.getByRole('button', { name: '保存 config', exact: true })).toBeDisabled()
    expect(fixture.container.querySelector('textarea')!.value).toBe('{"text":"edited"}')
    expect(writes).toHaveLength(1)
    await clickButton('保留修改并采用最新版本')
    await clickButton('保存 config')
    expect(writes[1]).toMatchObject({ expectedRevision: 2, value: { text: 'edited' } })
    await fill('sample config', '{"text":"second edit"}')
    revision = 4
    await clickButton('重新读取 config')
    await clickButton('载入最新内容')
    expect(fixture.container.querySelector('textarea')!.value).toContain('server-4')
    expect(writes).toHaveLength(2)
  } finally {
    await fixture.dispose()
  }
})

test('schema-driven declarative settings validate supported fields and submit typed values', async () => {
  let revision = 1
  const writes: Parameters<DesktopBridge['writePluginSetting']>[0][] = []
  const schema = {
    type: 'object',
    properties: {
      enabled: { type: 'boolean' },
      name: { type: 'string', minLength: 1 },
      limit: { type: 'integer', minimum: 1, maximum: 5 },
      mode: {
        anyOf: [
          { type: 'string', const: 'a' },
          { type: 'string', const: 'b' },
        ],
      },
      optionalFlag: { type: 'boolean' },
    },
    required: ['enabled', 'name', 'limit', 'mode'],
  }
  const fixture = mountBrowserTest({
    getPlugins: async () => [{ id: 'shape', version: '1', settings: ['config'], resources: [], settingSchemas: [{ id: 'config', schema }] }],
    onPluginsChanged: () => () => {},
    readPluginSlot: async () => ({ revision, value: { enabled: false, name: 'start', limit: 2, mode: 'b' } }),
    writePluginSetting: async (input) => {
      writes.push(input)
      revision++
      return { revision, value: input.value }
    },
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      fixture.root.render(
        <PluginProvider>
          <PluginSettings />
        </PluginProvider>,
      )
    })
    await expect.poll(() => fixture.container.querySelector<HTMLInputElement>('#shape-config-name')?.value).toBe('start')
    expect(fixture.container.querySelector('textarea')).toBeNull()
    await act(async () => {
      await page.getByRole('checkbox', { name: 'enabled', exact: true }).click()
      await page.getByLabelText('name', { exact: true }).fill('')
    })
    await expect.element(page.getByRole('button', { name: '保存 config', exact: true })).toBeDisabled()
    expect(fixture.container.querySelector('#shape-config-name')!.getAttribute('aria-invalid')).toBe('true')
    await act(async () => {
      await page.getByLabelText('name', { exact: true }).fill('edited')
      await page.getByLabelText('limit', { exact: true }).fill('6')
    })
    await expect.element(page.getByRole('button', { name: '保存 config', exact: true })).toBeDisabled()
    await act(async () => {
      await page.getByLabelText('limit', { exact: true }).fill('4')
      await page.getByRole('combobox', { name: 'mode', exact: true }).click()
    })
    await act(async () => {
      await page.getByRole('option', { name: 'a', exact: true }).click()
    })
    await settleBrowserTest()
    await expect.poll(() => document.querySelector('[data-slot="select-content"]')).toBeNull()
    await clickButton('保存 config')
    expect(writes).toHaveLength(1)
    expect(writes[0]?.value).toEqual({ enabled: true, name: 'edited', limit: 4, mode: 'a' })
  } finally {
    await fixture.dispose()
  }
})

test('unsupported plugin schemas fall back to raw JSON and reject malformed input', async () => {
  let revision = 1
  const writes: Parameters<DesktopBridge['writePluginSetting']>[0][] = []
  const fixture = mountBrowserTest({
    getPlugins: async () => [{ id: 'list', version: '1', settings: ['config'], resources: [], settingSchemas: [{ id: 'config', schema: { type: 'array', items: { type: 'string' } } }] }],
    onPluginsChanged: () => () => {},
    readPluginSlot: async () => ({ revision, value: ['a'] }),
    writePluginSetting: async (input) => {
      writes.push(input)
      revision++
      return { revision, value: input.value }
    },
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      fixture.root.render(
        <PluginProvider>
          <PluginSettings />
        </PluginProvider>,
      )
    })
    await expect.poll(() => fixture.container.querySelector('textarea')?.value).toContain('"a"')
    await fill('list config', 'not-json')
    await clickButton('保存 config')
    expect(fixture.container.querySelector('[role="status"]')?.textContent).toContain('请输入合法的 JSON 设置。')
    expect(writes).toHaveLength(0)
    await fill('list config', '["b"]')
    await clickButton('保存 config')
    expect(writes).toHaveLength(1)
    expect(writes[0]?.value).toEqual(['b'])
  } finally {
    await fixture.dispose()
  }
})

test('plugin manager and Skills retry after their first read fails', async () => {
  let pluginReads = 0
  let skillReads = 0
  const settings: BuiltinSettingResults = {
    browser: { revision: 1, value: false },
    ptc: { revision: 1, value: defaultPtcUserSettings() },
    skills: { revision: 1, roots: [] },
  }
  const unused = async (): Promise<never> => {
    throw new Error('Not used')
  }
  const bridge: BuiltinPluginBridge = { readSetting: async (id) => settings[id], readResource: unused, writeSetting: unused }
  const fixture = mountBrowserTest({
    getPlugins: async () => [],
    getPluginManager: async () => {
      if (++pluginReads === 1) throw new Error('插件读取失败')
      return { revision: 1, plugins: [], operations: [], active: [], protectedIds: [], restartRequired: [] }
    },
    onPluginManagerChanged: () => () => {},
    onPluginsChanged: () => () => {},
    getSkillCatalog: async () => {
      if (++skillReads === 1) throw new Error('Skills unavailable')
      return { skills: [], diagnostics: [], complete: true }
    },
    onSkillsChanged: () => () => {},
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      fixture.root.render(
        <>
          <PluginManagerPanel />
          <SkillSettingsPanel bridge={bridge} />
        </>,
      )
    })
    expect(fixture.container.textContent).toContain('插件读取失败')
    expect(fixture.container.textContent).toContain('Skills 读取失败')
    await clickButton('刷新插件')
    await clickButton('刷新 Skills')
    expect(pluginReads).toBe(2)
    expect(skillReads).toBe(2)
    expect(fixture.container.textContent).not.toContain('读取失败')
  } finally {
    await fixture.dispose()
  }
})

test('plugin operation diagnostics stay reachable for uninstalled failures without leaking into plugin detail', async () => {
  const installed: PluginRecord = {
    packageName: 'stable',
    source: '/plugins/stable',
    enabled: true,
    compatible: true,
    reason: null,
    pendingBuilds: [],
    manifest: { id: 'stable', version: '1', manifestVersion: 1, abiVersion: 1, platforms: ['darwin'], hostEntry: 'host.js', tools: [], skills: [], settings: [], resources: [] },
  }
  const baseReceipt = { startedAt: 1, finishedAt: 2, changed: false, error: null, packageResult: null, pendingBuilds: [], application: 'applied' as const, phase: 'settled' as const }
  const operations: PluginReceipt[] = [
    { ...baseReceipt, operationId: 'enable', request: { action: 'enable', pluginId: 'stable' }, stage: 'enable' },
    { ...baseReceipt, operationId: 'install', request: { action: 'install', source: 'bad-package' }, stage: 'install', application: 'failed', error: { code: 'install-failed', message: '安装失败' } },
    { ...baseReceipt, operationId: 'list', request: { action: 'list' }, stage: 'list', application: 'unchanged' },
  ]
  const view: PluginManagerView = {
    revision: 1,
    plugins: [installed],
    operations,
    active: [{ id: 'stable', version: '1', settings: [], resources: [] }],
    protectedIds: [],
    restartRequired: [],
  }
  const fixture = mountBrowserTest({
    getPlugins: async () => [],
    onPluginsChanged: () => () => {},
    getPluginManager: async () => view,
    onPluginManagerChanged: () => () => {},
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      fixture.root.render(
        <SettingsBreadcrumbProvider>
          <PluginProvider>
            <PluginManagerPanel />
          </PluginProvider>
        </SettingsBreadcrumbProvider>,
      )
    })
    expect(fixture.container.textContent).toContain('需要处理')
    expect(fixture.container.textContent).toContain('安装失败')
    await act(async () => {
      await page.getByRole('button', { name: '添加插件', exact: true }).click()
    })
    await act(async () => {
      await page.getByRole('menuitem', { name: /查看问题与诊断/u }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('[data-plugin-heading]')?.textContent).toBe('问题与诊断')
    expect(fixture.container.textContent).toContain('安装失败')
    expect(fixture.container.textContent).toContain('重试')
    const allRecords = page.getByRole('button', { name: /全部操作记录（3）/u })
    const recordsList = fixture.container.querySelector<HTMLElement>('.plugin-receipt-list')
    expect(recordsList).not.toBeNull()
    await expect.element(allRecords).toBeVisible()
    expect(recordsList?.checkVisibility()).toBe(false)
    await act(async () => {
      await allRecords.click()
    })
    await settleBrowserTest()
    await expect.element(allRecords).toHaveAttribute('aria-expanded', 'true')
    expect(recordsList?.checkVisibility()).toBe(true)
    expect(fixture.container.textContent).toContain('list · settled')
    expect(fixture.container.textContent).toContain('enable · settled')
    expect(fixture.container.querySelector('.plugin-receipt-detail')?.textContent).toContain('bad-package')
    expect(fixture.container.querySelector('.plugin-receipt-detail')?.textContent).toContain('安装失败')

    await clickButton('插件')
    await act(async () => {
      await page.getByRole('button', { name: /^stable/u }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.textContent).not.toContain('操作记录与日志')
    expect(fixture.container.textContent).not.toContain('安装失败')
    expect(fixture.container.textContent).not.toContain('list · settled')
    expect(fixture.container.querySelector('.plugin-receipt-list')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})
