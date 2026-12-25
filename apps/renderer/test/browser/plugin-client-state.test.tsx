import { act } from 'react'
import { expect, test } from 'vitest'
import { page } from 'vitest/browser'
import type { PluginCatalog, PluginRecord } from '@workspace/shared/capabilities'
import { useLocalView } from '../../src/app/local-state.ts'
import { PluginProvider } from '../../src/plugins/plugin-runtime.tsx'
import { loadPluginClient } from '../../src/plugins/plugin-client-module.ts'
import { PluginManagerPanel } from '../../src/plugins/plugin-manager.tsx'
import { SettingsBreadcrumbProvider } from '../../src/settings/settings-detail-breadcrumb.tsx'
import { clickButton, mountBrowserTest, settleBrowserTest, localSnapshot } from './fixture.tsx'
import '../../src/styles/globals.css'

const local = localSnapshot({ scopeId: 'plugin-clients', generation: 'one' })
const record = (id: string): PluginRecord => ({
  packageName: id,
  source: `/plugins/${id}`,
  enabled: true,
  compatible: true,
  reason: null,
  pendingBuilds: [],
  manifest: { id, version: '1', manifestVersion: 1, abiVersion: 1, platforms: ['darwin'], hostEntry: 'host.js', tools: [], skills: [], settings: ['config'], resources: ['resource'] },
})

test('plugin catalog and activation failures are visible, retryable, and leave unchanged clients mounted', async () => {
  let catalogReads = 0
  let managerReads = 0
  let failActivation = true
  let resourceReads = 0
  const settingReads: string[] = []
  const stable = { id: 'stable', version: '1', settings: ['config'], resources: [], settingSchemas: [{ id: 'config', schema: {} }] }
  const retry = { id: 'retry', version: '1', settings: [], resources: ['resource'] }
  const fixture = mountBrowserTest({
    getPlugins: async () => {
      if (++catalogReads === 1) throw new Error('Catalog unavailable')
      return [stable, { ...retry, ...(failActivation ? { clientEntry: 'unapproved/client.js' } : {}) }]
    },
    onPluginsChanged: () => () => {},
    getPluginManager: async () => {
      managerReads++
      return { revision: 1, plugins: [record('stable'), record('retry')], operations: [], active: [stable, retry], protectedIds: [], restartRequired: [] }
    },
    onPluginManagerChanged: () => () => {},
    readPluginSlot: async ({ pluginId, slot }) => {
      if (slot === 'settings') {
        settingReads.push(pluginId)
        return { revision: 1, value: { saved: true } }
      }
      if (++resourceReads === 1) throw new Error('资源读取失败')
      return { content: 'Recovered' }
    },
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
    expect(fixture.container.querySelector('[role="alert"]')?.textContent).toContain('插件目录读取失败')
    await clickButton('刷新插件')
    expect(catalogReads).toBe(2)
    expect(managerReads).toBe(2)
    await expect.poll(() => fixture.container.textContent).not.toContain('插件目录读取失败')
    const issues = fixture.container.querySelector('section[aria-label="需要处理"]')
    expect(issues?.textContent).toContain('retry')
    expect(issues?.querySelector('.plugin-count-chip')?.textContent).toBe('1')

    await act(async () => {
      await page.getByRole('button', { name: /^stable/u }).click()
    })
    await settleBrowserTest()
    const editor = fixture.container.querySelector('textarea')
    expect(editor).not.toBeNull()
    expect(settingReads).toEqual(['stable'])
    await clickButton('插件')
    const retryRow = [...fixture.container.querySelectorAll<HTMLButtonElement>('section[aria-label="已安装"] .plugin-row')].find(
      (node) => node.querySelector('.plugin-row-title')?.textContent === 'retry',
    )
    expect(retryRow).toBeDefined()
    await act(async () => {
      retryRow!.click()
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('[aria-label="插件 retry"] [role="alert"]')?.textContent).toContain('客户端加载失败')
    expect(fixture.container.querySelector('[aria-label="插件 retry"] section[aria-label="插件设置"]')).toBeNull()
    failActivation = false
    await clickButton('重试插件 retry')
    await expect
      .poll(async () => {
        await settleBrowserTest()
        return fixture.container.textContent
      })
      .not.toContain('客户端加载失败')
    expect(settingReads).toEqual(['stable'])
    await act(async () => {
      await page.getByText('插件资源（1）', { exact: true }).click()
    })
    await clickButton('查看资源 resource')
    expect(fixture.container.textContent).toContain('资源读取失败')
    await clickButton('查看资源 resource')
    expect(resourceReads).toBe(2)
    expect(fixture.container.textContent).not.toContain('资源读取失败')
  } finally {
    await fixture.dispose()
  }
})

test('plugin catalog errors appear once and scope changes cannot publish the previous catalog', async () => {
  const pending = Promise.withResolvers<PluginCatalog>()
  const fixture = mountBrowserTest({
    getPlugins: ({ generation }) => (generation === 'one' ? pending.promise : Promise.reject(new Error('Current catalog unavailable'))),
    onPluginsChanged: () => () => {},
    getPluginManager: async () => ({ revision: 1, plugins: [], operations: [], active: [], protectedIds: [], restartRequired: [] }),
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
    await settleBrowserTest(() => useLocalView.setState({ snapshot: { ...local, generation: 'two' } }))
    await settleBrowserTest(() => pending.resolve([{ id: 'old', version: '1', settings: ['old'], resources: [], settingSchemas: [{ id: 'old', schema: {} }] }]))
    expect(fixture.container.querySelectorAll('[role="alert"]')).toHaveLength(1)
    expect(fixture.container.textContent).toContain('插件目录读取失败')
    expect(fixture.container.textContent).not.toContain('old')
  } finally {
    await fixture.dispose()
  }
})

test('plugin client loader permits only the precompiled built-in general client', async () => {
  const base = { id: 'evil', version: '1', settings: [], resources: [] }
  await expect(loadPluginClient({ ...base, clientEntry: 'twilight-plugin://evil/client.js' })).rejects.toThrow('External plugin client modules cannot run in the privileged workbench renderer')
  await expect(loadPluginClient({ ...base, clientEntry: 'evil/client.js' })).rejects.toThrow('External plugin client modules cannot run in the privileged workbench renderer')
  const builtin = await loadPluginClient({ id: 'general', version: '1', clientEntry: 'general/client.js', settings: [], resources: [] })
  expect(typeof builtin.activate).toBe('function')
  const empty = await loadPluginClient({ id: 'general', version: '1', settings: [], resources: [] })
  expect(typeof empty.activate).toBe('function')
})
