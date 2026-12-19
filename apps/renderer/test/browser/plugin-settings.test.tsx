import { act } from 'react'
import { expect, test } from 'vitest'
import { page } from 'vitest/browser'
import type { DesktopBridge, LocalSnapshot } from '@workspace/shared/shell'
import { defaultPtcSettings } from '@workspace/shared/capabilities'
import { useLocalView } from '../../src/app/local-state.ts'
import { PluginProvider, PluginSettings } from '../../src/plugins/plugin-runtime.tsx'
import { PluginManagerPanel } from '../../src/plugins/plugin-manager.tsx'
import { SkillSettingsPanel } from '../../src/settings/skill-settings.tsx'
import type { BuiltinPluginBridge, BuiltinSettingResults } from '../../src/plugins/builtin-plugin-types.ts'
import { clickButton, mountBrowserTest, settleBrowserTest } from './fixture.tsx'
import '../../src/styles/globals.css'

const local: LocalSnapshot = {
  scopeId: 'improvements',
  generation: 'one',
  version: 1,
  revision: 1,
  sequence: 0,
  projects: [],
  protectedStorage: false,
  models: { providers: [], selection: null },
  executionSettings: { revision: 1, settings: { maxActiveSubagents: 8, maxDepth: 1 } },
}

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

test('plugin manager and Skills retry after their first read fails', async () => {
  let pluginReads = 0
  let skillReads = 0
  const settings: BuiltinSettingResults = {
    browser: { revision: 1, value: false },
    parallel: { revision: 1, value: 1 },
    ptc: { revision: 1, value: defaultPtcSettings() },
    skills: { revision: 1, roots: [] },
  }
  const unused = async (): Promise<never> => {
    throw new Error('Not used')
  }
  const bridge: BuiltinPluginBridge = { readSetting: async (id) => settings[id], readResource: unused, writeSetting: unused }
  const fixture = mountBrowserTest({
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
