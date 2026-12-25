import axe from 'axe-core'
import { act, type ReactElement } from 'react'
import { matchRoutes, MemoryRouter, Route, Routes, useLocation, useNavigationType } from 'react-router'
import { expect, test } from 'vitest'
import { page } from 'vitest/browser'
import type { PluginAction, PluginCatalog, PluginInspection, PluginManagerView, PluginReceipt, PluginRecord } from '@workspace/shared/capabilities'
import { defaultPreferences } from '@workspace/shared/shell'
import { SidebarProvider } from '@workspace/ui/components/sidebar'
import { useLocalView } from '../../src/app/local-state.ts'
import { PluginProvider } from '../../src/plugins/plugin-runtime.tsx'
import { appRoutes } from '../../src/app/routes.tsx'
import { PluginManagerPanel } from '../../src/plugins/plugin-manager.tsx'
import { PluginsPage } from '../../src/plugins/plugin-page.tsx'
import { SettingsBreadcrumbProvider } from '../../src/settings/settings-detail-breadcrumb.tsx'
import { SettingsPage } from '../../src/settings/settings-page.tsx'
import { clickButton, mountBrowserTest, settleBrowserTest, localSnapshot } from './fixture.tsx'
import '../../src/styles/globals.css'

const local = localSnapshot({ scopeId: 'plugin-workspace', generation: 'one' })

const record = (
  id: string,
  options: { version?: string; enabled?: boolean; settings?: string[]; resources?: string[]; tools?: string[]; skills?: string[]; pendingBuilds?: string[]; source?: string } = {},
): PluginRecord => ({
  packageName: `@acme/${id}`,
  source: options.source ?? `/plugins/${id}`,
  enabled: options.enabled ?? true,
  compatible: true,
  reason: null,
  pendingBuilds: options.pendingBuilds ?? [],
  manifest: {
    id,
    version: options.version ?? '1.0.0',
    manifestVersion: 1,
    abiVersion: 1,
    platforms: ['darwin'],
    hostEntry: 'host.js',
    tools: options.tools ?? [],
    skills: options.skills ?? [],
    settings: options.settings ?? [],
    resources: options.resources ?? [],
  },
})

const activeEntry = (id: string, version = '1.0.0', settings: string[] = [], resources: string[] = []): PluginCatalog[number] => ({
  id,
  version,
  settings,
  resources,
  ...(settings.length ? { settingSchemas: settings.map((slot) => ({ id: slot, schema: {} })) } : {}),
})

const viewOf = (plugins: PluginRecord[], active: PluginCatalog = [], operations: PluginReceipt[] = [], restartRequired: string[] = []): PluginManagerView => ({
  revision: 1,
  plugins,
  active,
  operations,
  protectedIds: [],
  restartRequired,
})

const receipt = (operationId: string, request: PluginAction, overrides: Partial<PluginReceipt> = {}): PluginReceipt => ({
  operationId,
  request,
  phase: 'settled',
  startedAt: 10,
  finishedAt: 11,
  changed: false,
  application: 'applied',
  stage: 'list',
  error: null,
  packageResult: null,
  pendingBuilds: [],
  ...overrides,
})

const renderPanel = (fixture: ReturnType<typeof mountBrowserTest>): Promise<void> =>
  settleBrowserTest(() => {
    useLocalView.setState({ snapshot: local })
    fixture.root.render(
      <SettingsBreadcrumbProvider>
        <PluginProvider>
          <PluginManagerPanel />
        </PluginProvider>
      </SettingsBreadcrumbProvider>,
    )
  })

const sectionTitles = (container: HTMLElement): string[] => [...container.querySelectorAll('.plugin-directory-sections .plugin-section-title')].map((node) => node.textContent ?? '')

const sectionRows = (container: HTMLElement, label: string): string[] => [...container.querySelectorAll(`section[aria-label="${label}"] .plugin-row-title`)].map((node) => node.textContent ?? '')

const sectionButton = (container: HTMLElement, label: string, name: string): HTMLButtonElement => {
  const section = container.querySelector(`section[aria-label="${label}"]`)
  const button = [...(section?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find((node) => (node.getAttribute('aria-label') ?? node.textContent ?? '').trim() === name)
  if (!button) throw new Error(`Missing ${name} button in ${label}`)
  return button
}

const clickSectionRow = async (container: HTMLElement, label: string, title: string): Promise<void> => {
  const row = [...container.querySelectorAll<HTMLButtonElement>(`section[aria-label="${label}"] .plugin-row`)].find((node) => node.querySelector('.plugin-row-title')?.textContent === title)
  if (!row) throw new Error(`Missing ${title} row in ${label}`)
  await act(async () => {
    row.click()
  })
}

const toolbarBreadcrumbs = (toolbar: HTMLElement): string[] => [...toolbar.querySelectorAll('[data-slot="breadcrumb-item"]')].map((node) => node.textContent ?? '')

const clickToolbarBreadcrumb = async (toolbar: HTMLElement): Promise<void> => {
  const link = toolbar.querySelector<HTMLButtonElement>('[data-slot="breadcrumb-link"]')
  if (!link) throw new Error('Missing toolbar breadcrumb link')
  await act(async () => {
    link.click()
  })
  await settleBrowserTest()
}

test('plugin directory filters, sorts, expands and searches across installed, built-in and issues', async () => {
  const plugins = [
    record('gamma', { resources: ['status'] }),
    record('alpha', { tools: ['check'], skills: ['skills/guard.js'] }),
    record('beta'),
    record('delta', { enabled: false }),
    record('epsilon'),
  ]
  const operations = [
    receipt('op-install', { action: 'install', source: '/plugins/gamma' }, { stage: 'install', changed: true }),
    receipt('op-update', { action: 'update', pluginId: 'alpha', source: '/plugins/alpha' }, { stage: 'update', application: 'restart-required', changed: true }),
    receipt('op-failed', { action: 'install', source: 'bad-source' }, { stage: 'install', application: 'failed', error: { code: 'install-failed', message: '安装失败' } }),
    receipt('op-list', { action: 'list' }, { stage: 'list', application: 'unchanged' }),
  ]
  let currentView = viewOf(plugins, [activeEntry('gamma', '1.0.0', [], ['status']), activeEntry('alpha', '1.0.0', ['config']), activeEntry('beta'), activeEntry('epsilon')], operations)
  const fixture = mountBrowserTest({
    getPlugins: async () => [],
    onPluginsChanged: () => () => {},
    getPluginManager: async () => currentView,
    onPluginManagerChanged: () => () => {},
  })
  try {
    await renderPanel(fixture)
    await expect.poll(() => fixture.container.querySelectorAll('.plugin-row').length).toBe(7)
    expect(sectionTitles(fixture.container)).toEqual(['已安装', '内置能力', '需要处理'])
    expect(sectionRows(fixture.container, '已安装')).toEqual(['gamma', 'alpha', 'beta', 'delta'])
    expect(sectionRows(fixture.container, '需要处理')).toEqual(['bad-source'])
    expect(fixture.container.querySelector('section[aria-label="需要处理"] .plugin-row-icon.is-danger')).not.toBeNull()
    expect(fixture.container.querySelector('section[aria-label="最近操作"]')).toBeNull()
    expect(sectionRows(fixture.container, '需要处理')[0]).toBe('bad-source')
    expect(fixture.container.querySelector('section[aria-label="已安装"] .plugin-count-chip')?.textContent).toBe('5')
    expect([...fixture.container.querySelectorAll('.plugin-seg-btn')].map((node) => node.textContent)).toEqual(['全部', '已安装', '内置'])

    await act(async () => {
      sectionButton(fixture.container, '已安装', '显示全部').click()
    })
    await settleBrowserTest()
    expect(sectionRows(fixture.container, '已安装')).toHaveLength(5)
    expect(sectionButton(fixture.container, '已安装', '收起').textContent).toContain('收起')

    await act(async () => {
      await page.getByRole('button', { name: '按名称排序', exact: true }).click()
    })
    await settleBrowserTest()
    expect(sectionRows(fixture.container, '已安装')[0]).toBe('alpha')
    expect(fixture.container.querySelector('[aria-label="按名称排序"]')?.getAttribute('aria-pressed')).toBe('true')
    await act(async () => {
      await page.getByRole('button', { name: '按名称排序', exact: true }).click()
    })
    await settleBrowserTest()
    expect(sectionRows(fixture.container, '已安装')[0]).toBe('gamma')

    await act(async () => {
      await page.getByRole('button', { name: '已安装', exact: true }).click()
    })
    await settleBrowserTest()
    expect(sectionTitles(fixture.container)).toEqual(['已安装'])
    await act(async () => {
      await page.getByRole('button', { name: '内置', exact: true }).click()
    })
    await settleBrowserTest()
    expect(sectionTitles(fixture.container)).toEqual(['内置能力'])
    await act(async () => {
      await page.getByRole('button', { name: '全部', exact: true }).click()
    })
    await settleBrowserTest()
    expect(sectionTitles(fixture.container)).toEqual(['已安装', '内置能力', '需要处理'])

    await act(async () => {
      await page.getByRole('searchbox', { name: '搜索插件、能力或问题', exact: true }).fill('beta')
    })
    await settleBrowserTest()
    expect(sectionTitles(fixture.container)).toEqual(['已安装'])
    expect(sectionRows(fixture.container, '已安装')).toEqual(['beta'])
    await act(async () => {
      await page.getByRole('searchbox', { name: '搜索插件、能力或问题', exact: true }).fill('zzz')
    })
    await settleBrowserTest()
    expect(fixture.container.textContent).toContain('没有匹配的插件')
    await act(async () => {
      await page.getByRole('button', { name: '从来源安装插件…', exact: true }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('[data-plugin-heading]')?.textContent).toBe('添加插件')
    await clickButton('插件')
    await act(async () => {
      await page.getByRole('searchbox', { name: '搜索插件、能力或问题', exact: true }).fill('')
    })
    await settleBrowserTest()

    currentView = viewOf([], [], [])
    await act(async () => {
      await page.getByRole('button', { name: '刷新插件', exact: true }).click()
    })
    await expect.poll(() => sectionTitles(fixture.container)).toEqual(['内置能力'])
    await act(async () => {
      await page.getByRole('button', { name: '已安装', exact: true }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.textContent).toContain('尚未安装外部插件')
    await act(async () => {
      await page.getByRole('searchbox', { name: '搜索插件、能力或问题', exact: true }).fill('nothing')
    })
    await settleBrowserTest()
    expect(fixture.container.textContent).toContain('没有匹配的插件')
  } finally {
    await fixture.dispose()
  }
})

test('add menu inspects sources, previews components and returns to the directory after install', async () => {
  let currentView = viewOf([], [], [])
  const requests: PluginAction[] = []
  const inspection: PluginInspection = {
    source: '/plugins/sample',
    kind: 'local',
    packageName: '@acme/sample',
    compatible: true,
    reason: null,
    manifest: {
      id: 'sample',
      version: '1.2.0',
      manifestVersion: 1,
      abiVersion: 1,
      platforms: ['darwin', 'win32'],
      hostEntry: 'host.js',
      clientEntry: 'client.js',
      tools: ['check'],
      skills: ['skills/guard.js'],
      settings: ['config'],
      resources: ['panel'],
    },
  }
  const legacyInspection: PluginInspection = {
    ...inspection,
    source: 'legacy-source',
    packageName: 'legacy-sync',
    compatible: false,
    reason: '仅支持 win32',
    manifest: { ...inspection.manifest, id: 'legacy-sync', tools: [], skills: [], settings: [], resources: [] },
  }
  const fixture = mountBrowserTest({
    getPlugins: async () => [],
    onPluginsChanged: () => () => {},
    getPluginManager: async () => currentView,
    onPluginManagerChanged: () => () => {},
    managePlugin: async (input) => {
      const request: PluginAction = {
        action: input.action,
        ...(input.source ? { source: input.source } : {}),
        ...(input.pluginId ? { pluginId: input.pluginId } : {}),
        ...(input.builds ? { builds: input.builds } : {}),
      }
      requests.push(request)
      if (input.action === 'inspect' && input.source === 'broken-source') {
        return receipt(input.operationId, request, { stage: 'inspect', application: 'failed', error: { code: 'inspect-failed', message: '来源不可读' } })
      }
      if (input.action === 'inspect') {
        const inspected = input.source?.includes('legacy') ? legacyInspection : { ...inspection, source: input.source ?? inspection.source }
        return receipt(input.operationId, request, { stage: 'inspect', inspection: inspected })
      }
      if (input.action === 'install' && input.source === '/plugins/fail') {
        return receipt(input.operationId, request, { stage: 'install', application: 'failed', error: { code: 'install-failed', message: '安装失败' } })
      }
      if (input.action === 'install') {
        const installed = record('sample', { version: '1.2.0', tools: ['check'], skills: ['skills/guard.js'], settings: ['config'], resources: ['panel'], source: input.source ?? '/plugins/sample' })
        const done = receipt(input.operationId, request, { stage: 'install', changed: true })
        currentView = viewOf([installed], [activeEntry('sample', '1.2.0', ['config'], ['panel'])], [done])
        return done
      }
      return receipt(input.operationId, request)
    },
  })
  try {
    await renderPanel(fixture)
    await act(async () => {
      await page.getByRole('button', { name: '添加插件', exact: true }).click()
    })
    await expect.element(page.getByRole('menuitem', { name: '从来源安装插件…', exact: true })).toBeVisible()
    await act(async () => {
      await page.getByRole('menuitem', { name: '从来源安装插件…', exact: true }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('[data-plugin-heading]')?.textContent).toBe('添加插件')
    const source = page.getByRole('textbox', { name: '插件安装来源', exact: true })
    await expect.element(page.getByRole('button', { name: '检查来源', exact: true })).toBeDisabled()
    await act(async () => {
      await source.fill('broken-source')
    })
    await act(async () => {
      await page.getByRole('button', { name: '检查来源', exact: true }).click()
    })
    await expect.poll(() => fixture.container.querySelector('[role="alert"]')?.textContent).toContain('来源不可读')
    await clickButton('插件')
    expect(fixture.container.textContent).not.toContain('来源不可读')
    await act(async () => {
      await page.getByRole('button', { name: '添加插件', exact: true }).click()
    })
    await expect.element(page.getByRole('menuitem', { name: '从来源安装插件…', exact: true })).toBeVisible()
    await act(async () => {
      await page.getByRole('menuitem', { name: '从来源安装插件…', exact: true }).click()
    })
    await settleBrowserTest()
    await expect.element(source).toHaveValue('broken-source')
    await act(async () => {
      await source.fill('/plugins/sample')
    })
    await settleBrowserTest()
    await act(async () => {
      await page.getByRole('button', { name: '检查来源', exact: true }).click()
    })
    await expect.poll(() => fixture.container.textContent).toContain('将安装')
    expect(fixture.container.textContent).toContain('sample')
    expect(fixture.container.textContent).toContain('兼容')
    expect(fixture.container.textContent).toContain('skills/guard.js')
    expect(fixture.container.textContent).toContain('宿主入口 host.js · 客户端入口 client.js')

    await act(async () => {
      await source.fill('legacy-source')
    })
    await settleBrowserTest()
    expect(fixture.container.textContent).toContain('检查来源后预览安装内容')
    await act(async () => {
      await page.getByRole('button', { name: '检查来源', exact: true }).click()
    })
    await expect.poll(() => fixture.container.textContent).toContain('无法安装此来源')
    expect(fixture.container.textContent).toContain('仅支持 win32')
    await expect.element(page.getByRole('button', { name: '安装插件', exact: true })).toBeDisabled()

    await act(async () => {
      await source.fill('/plugins/fail')
    })
    await act(async () => {
      await page.getByRole('button', { name: '检查来源', exact: true }).click()
    })
    await expect.element(page.getByRole('button', { name: '安装插件', exact: true })).toBeEnabled()
    await act(async () => {
      await page.getByRole('button', { name: '安装插件', exact: true }).click()
    })
    await expect.poll(() => fixture.container.textContent).toContain('安装失败')
    expect(fixture.container.querySelector('[data-plugin-heading]')?.textContent).toBe('添加插件')

    await act(async () => {
      await source.fill('/plugins/sample')
    })
    await act(async () => {
      await page.getByRole('button', { name: '检查来源', exact: true }).click()
    })
    await expect.element(page.getByRole('button', { name: '安装插件', exact: true })).toBeEnabled()
    await act(async () => {
      await page.getByRole('button', { name: '安装插件', exact: true }).click()
    })
    await expect.poll(() => fixture.container.querySelector('[data-plugin-heading]')?.textContent).toBe('插件')
    expect(sectionRows(fixture.container, '已安装')).toEqual(['sample'])
    expect(fixture.container.querySelector('section[aria-label="已安装"] .plugin-row.is-highlight')).not.toBeNull()
    expect(sectionRows(fixture.container, '已安装')).toHaveLength(1)
    expect(fixture.container.textContent).toContain('1 个工具 · 1 个技能 · 设置 · 1 个资源')
    expect(requests.map((request) => request.action)).toEqual(['inspect', 'inspect', 'inspect', 'inspect', 'install', 'inspect', 'install'])
    expect(requests.at(-1)).toMatchObject({ action: 'install', source: '/plugins/sample' })
  } finally {
    await fixture.dispose()
  }
})

test('plugin detail exposes settings, resources, pending builds, restart state and removal', async () => {
  const alpha = record('alpha', { settings: ['config'], resources: ['status'] })
  const beta = record('beta', { pendingBuilds: ['esbuild@0.25.1'] })
  const gamma = record('gamma', { version: '2.0.0' })
  const delta = record('delta', { enabled: false, settings: ['config'] })
  let currentView = viewOf(
    [alpha, beta, gamma, delta],
    [activeEntry('alpha', '1.0.0', ['config'], ['status']), activeEntry('gamma', '1.0.0')],
    [receipt('op-update', { action: 'update', pluginId: 'alpha', source: '/plugins/alpha' }, { stage: 'update' })],
    [],
  )
  const requests: PluginAction[] = []
  const fixture = mountBrowserTest({
    getPlugins: async () => [{ ...activeEntry('alpha', '1.0.0', ['config'], ['status']) }],
    onPluginsChanged: () => () => {},
    getPluginManager: async () => currentView,
    onPluginManagerChanged: () => () => {},
    readPluginSlot: async ({ pluginId, slot, id }) => (slot === 'settings' ? { revision: 1, value: { label: `${pluginId}-${id}` } } : { content: 'resource-ok' }),
    managePlugin: async (input) => {
      const request: PluginAction = {
        action: input.action,
        ...(input.source ? { source: input.source } : {}),
        ...(input.pluginId ? { pluginId: input.pluginId } : {}),
        ...(input.builds ? { builds: input.builds } : {}),
      }
      requests.push(request)
      if (input.action === 'disable' || input.action === 'enable') {
        const target = currentView.plugins.find((plugin) => plugin.manifest.id === input.pluginId)!
        const nextPlugins = currentView.plugins.map((plugin) => (plugin.manifest.id === target.manifest.id ? { ...plugin, enabled: input.action === 'enable' } : plugin))
        const nextActive = currentView.active.filter((entry) => entry.id !== target.manifest.id)
        if (input.action === 'enable') nextActive.push(activeEntry(target.manifest.id, target.manifest.version, target.manifest.settings, target.manifest.resources))
        currentView = { ...currentView, plugins: nextPlugins, active: nextActive }
        return receipt(input.operationId, request, { stage: input.action })
      }
      if (input.action === 'update') {
        const done = receipt(input.operationId, request, { stage: 'update', changed: true })
        currentView = { ...currentView, operations: [...currentView.operations, done] }
        return done
      }
      if (input.action === 'approve-builds') {
        const nextPlugins = currentView.plugins.map((plugin) => (plugin.manifest.id === 'beta' ? { ...plugin, pendingBuilds: [] } : plugin))
        const nextActive = [...currentView.active, activeEntry('beta', '1.0.0')]
        currentView = { ...currentView, plugins: nextPlugins, active: nextActive }
        return receipt(input.operationId, request, { stage: 'build' })
      }
      if (input.action === 'remove') {
        const done = receipt(input.operationId, request, { stage: 'remove', changed: true })
        currentView = { ...currentView, plugins: currentView.plugins.filter((plugin) => plugin.manifest.id !== input.pluginId), operations: [...currentView.operations, done] }
        return done
      }
      return receipt(input.operationId, request)
    },
  })
  try {
    await renderPanel(fixture)
    await expect.poll(() => sectionRows(fixture.container, '已安装')).toEqual(['alpha', 'beta', 'gamma', 'delta'])
    await act(async () => {
      await page.getByRole('button', { name: '添加插件', exact: true }).click()
    })
    await expect.element(page.getByRole('menuitem', { name: '从来源安装插件…', exact: true })).toBeVisible()
    await act(async () => {
      await page.getByRole('menuitem', { name: '从来源安装插件…', exact: true }).click()
    })
    await settleBrowserTest()
    await act(async () => {
      await page.getByRole('textbox', { name: '插件安装来源', exact: true }).fill('/plugins/other-source')
    })
    await clickButton('插件')
    await clickSectionRow(fixture.container, '已安装', 'alpha')
    await settleBrowserTest()
    await expect.poll(() => fixture.container.querySelector('textarea')).not.toBeNull()
    expect(fixture.container.querySelector('[data-plugin-heading]')?.textContent).toBe('alpha')
    expect(fixture.container.textContent).toContain('运行中')
    await act(async () => {
      await page.getByText('插件资源（1）', { exact: true }).click()
    })
    await clickButton('查看资源 status')
    expect(fixture.container.textContent).toContain('资源模块不可用')
    expect(fixture.container.textContent).not.toContain('操作记录与日志')
    expect(fixture.container.textContent).not.toContain('update · settled')

    await act(async () => {
      await page.getByRole('switch', { name: '启用插件 alpha', exact: true }).click()
    })
    await settleBrowserTest()
    expect(requests.at(-1)).toMatchObject({ action: 'disable', pluginId: 'alpha' })
    expect(fixture.container.querySelector('[data-plugin-heading]')?.closest('section')?.textContent).toContain('已停用')
    await expect.poll(() => fixture.container.textContent).toContain('插件未运行，无法加载设置')
    await act(async () => {
      await page.getByRole('switch', { name: '启用插件 alpha', exact: true }).click()
    })
    await settleBrowserTest()
    expect(requests.at(-1)).toMatchObject({ action: 'enable', pluginId: 'alpha' })
    await act(async () => {
      await page.getByRole('button', { name: '更新', exact: true }).click()
    })
    await settleBrowserTest()
    expect(requests.at(-1)).toMatchObject({ action: 'update', pluginId: 'alpha', source: '/plugins/alpha' })

    await clickButton('插件')
    await clickSectionRow(fixture.container, '已安装', 'beta')
    await settleBrowserTest()
    expect(fixture.container.textContent).toContain('已保存启用 · 未运行')
    expect(fixture.container.textContent).toContain('esbuild@0.25.1')
    await act(async () => {
      await page.getByRole('button', { name: '批准构建 esbuild@0.25.1', exact: true }).click()
    })
    await settleBrowserTest()
    expect(requests.at(-1)).toMatchObject({ action: 'approve-builds', pluginId: 'beta', builds: ['esbuild@0.25.1'] })
    await expect.poll(() => fixture.container.textContent).not.toContain('等待安装脚本许可')
    expect(fixture.container.textContent).toContain('运行中')

    await clickButton('插件')
    await clickSectionRow(fixture.container, '已安装', 'gamma')
    await settleBrowserTest()
    expect(fixture.container.textContent).toContain('需重启应用后生效')
    expect(fixture.container.textContent).toContain('当前运行 v1.0.0')

    await clickButton('插件')
    await clickSectionRow(fixture.container, '已安装', 'delta')
    await settleBrowserTest()
    expect(fixture.container.textContent).toContain('插件未运行，无法加载设置')
    await act(async () => {
      await page.getByRole('button', { name: '移除插件…', exact: true }).click()
    })
    await expect.poll(() => fixture.container.querySelector('[data-plugin-heading]')?.textContent).toBe('插件')
    expect(requests.at(-1)).toMatchObject({ action: 'remove', pluginId: 'delta' })
    expect(sectionRows(fixture.container, '已安装')).not.toContain('delta')
  } finally {
    await fixture.dispose()
  }
})

test('built-in capability detail hosts the general browser and skills setting slots', async () => {
  const generalCatalog: PluginCatalog = [{ id: 'general', version: '1', clientEntry: 'general/client.js', settings: ['browser', 'skills', 'ptc'], resources: ['skills'] }]
  const writes: unknown[] = []
  const fixture = mountBrowserTest({
    getPlugins: async () => generalCatalog,
    onPluginsChanged: () => () => {},
    getPluginManager: async () => viewOf([], [], []),
    onPluginManagerChanged: () => () => {},
    readPluginSlot: async ({ id }) => (id === 'browser' ? { revision: 1, value: true } : { revision: 1, roots: [] }),
    writePluginSetting: async (input) => {
      writes.push(input)
      return { revision: 2, value: input.value }
    },
    getLocalSnapshot: async () => local,
    checkLocalSequence: async () => ({ ...local, resyncRequired: false }),
    loadUiPreferences: async () => ({ ...local, preferences: defaultPreferences() }),
    getSkillCatalog: async () => ({ skills: [], diagnostics: [], complete: true }),
    onSkillsChanged: () => () => {},
  })
  try {
    await renderPanel(fixture)
    await expect.poll(() => fixture.container.querySelectorAll('.plugin-row').length).toBeGreaterThan(0)
    await act(async () => {
      await page.getByRole('button', { name: /^浏览器操作/u }).click()
    })
    await settleBrowserTest()
    await expect.poll(() => fixture.container.querySelector('[data-plugin-heading]')?.textContent).toBe('内置能力')
    await expect.poll(() => fixture.container.textContent).toContain('浏览器操作 · 由内置 general 插件提供')
    await expect.element(page.getByRole('switch', { name: '开启浏览器操作', exact: true })).toBeEnabled()
    const browserSwitch = fixture.container.querySelector<HTMLElement>('[role="switch"][aria-label="开启浏览器操作"]')
    expect(browserSwitch).not.toBeNull()
    await act(async () => {
      browserSwitch!.click()
    })
    await settleBrowserTest()
    await expect.poll(() => writes.length).toBe(1)
    expect(writes[0]).toMatchObject({ pluginId: 'general', id: 'browser', expectedRevision: 1, value: false })
    await expect.poll(() => fixture.container.textContent).toContain('已关闭并清理本机浏览器')

    await clickButton('插件')
    await act(async () => {
      await page.getByRole('button', { name: /^Skills/u }).click()
    })
    await settleBrowserTest()
    await expect.poll(() => fixture.container.querySelector('[data-plugin-heading]')?.textContent).toBe('内置能力')
    await expect.poll(() => fixture.container.textContent).toContain('Skill 根绝对路径')
    expect(fixture.container.textContent).toContain('刷新 Skills')
  } finally {
    await fixture.dispose()
  }
})

test('diagnostics view retries activation failures and retryable receipts, then clears actionable issues', async () => {
  const stable = record('stable')
  let catalogReads = 0
  let currentView = viewOf(
    [stable],
    [activeEntry('stable')],
    [
      receipt('op-enable', { action: 'enable', pluginId: 'stable' }, { stage: 'enable' }),
      receipt(
        'op-failed',
        { action: 'install', source: 'bad-package', pluginId: 'bad-package' },
        {
          stage: 'install',
          application: 'failed',
          error: { code: 'install-failed', message: '安装失败' },
          packageResult: { exitCode: 1, status: 'failed', output: 'pnpm install failed', truncated: true },
        },
      ),
      receipt('op-list', { action: 'list' }, { stage: 'list', application: 'unchanged' }),
    ],
  )
  const retries: PluginAction[] = []
  const fixture = mountBrowserTest({
    getPlugins: async () => {
      if (++catalogReads === 1) return [{ id: 'broken', version: '1', clientEntry: 'bad/client.js', settings: [], resources: [] }]
      return []
    },
    onPluginsChanged: () => () => {},
    getPluginManager: async () => currentView,
    onPluginManagerChanged: () => () => {},
    managePlugin: async (input) => {
      const request: PluginAction = { action: input.action, ...(input.source ? { source: input.source } : {}), ...(input.pluginId ? { pluginId: input.pluginId } : {}) }
      retries.push(request)
      const done = receipt(input.operationId, request, { stage: 'install', changed: true })
      currentView = { ...currentView, operations: [...currentView.operations, done] }
      return done
    },
  })
  try {
    await renderPanel(fixture)
    await expect.poll(() => sectionTitles(fixture.container)).toEqual(['已安装', '内置能力', '需要处理'])
    await act(async () => {
      await page.getByRole('button', { name: '添加插件', exact: true }).click()
    })
    await expect.element(page.getByRole('menuitem', { name: /查看问题与诊断/u })).toBeVisible()
    expect(page.getByRole('menuitem', { name: /查看问题与诊断/u }).element().textContent).toContain('2 项')
    await act(async () => {
      await page.getByRole('menuitem', { name: /查看问题与诊断/u }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('[data-plugin-heading]')?.textContent).toBe('问题与诊断')
    expect(fixture.container.querySelectorAll('.plugin-issue-card')).toHaveLength(2)
    expect(fixture.container.textContent).toContain('插件客户端加载失败')
    expect(fixture.container.textContent).toContain('install-failed: 安装失败')
    expect(fixture.container.textContent).toContain('bad-package')
    const allRecords = page.getByRole('button', { name: /全部操作记录（3）/u })
    const recordsList = fixture.container.querySelector<HTMLElement>('.plugin-receipt-list')
    expect(recordsList).not.toBeNull()
    await expect.element(allRecords).toBeVisible()
    await expect.element(allRecords).toHaveAttribute('aria-expanded', 'false')
    expect(recordsList?.checkVisibility()).toBe(false)
    await act(async () => {
      await allRecords.click()
    })
    await settleBrowserTest()
    await expect.element(allRecords).toHaveAttribute('aria-expanded', 'true')
    expect(recordsList?.checkVisibility()).toBe(true)
    expect(fixture.container.querySelector('.plugin-receipt-error')?.textContent).toContain('安装失败')
    expect(fixture.container.querySelector('.plugin-code-block')?.textContent).toContain('pnpm install failed')
    expect(fixture.container.querySelector('.plugin-code-block')?.textContent).toContain('日志已截断')

    const retryButton = [...fixture.container.querySelectorAll<HTMLButtonElement>('.plugin-issue-card button')].find((button) => button.textContent?.trim() === '重试')
    expect(retryButton).toBeDefined()
    await act(async () => {
      retryButton!.click()
    })
    await settleBrowserTest()
    expect(retries[0]).toMatchObject({ action: 'install', source: 'bad-package' })
    await expect.poll(() => fixture.container.querySelectorAll('.plugin-issue-card')).toHaveLength(1)
    expect(fixture.container.querySelector('.plugin-issue-list')?.textContent).not.toContain('install-failed')

    await act(async () => {
      await page.getByRole('button', { name: '重试插件 broken', exact: true }).click()
    })
    await settleBrowserTest()
    await expect.poll(() => fixture.container.querySelectorAll('.plugin-issue-card')).toHaveLength(0)
    expect(fixture.container.querySelector('.plugin-clean-state')?.textContent).toContain('没有需要处理的问题')
    expect(fixture.container.querySelector('.plugin-clean-state')?.textContent).toContain('操作诊断记录保留在下方')

    await clickButton('插件')
    await expect.poll(() => sectionTitles(fixture.container)).not.toContain('需要处理')
    expect(fixture.container.querySelector('section[aria-label="最近操作"]')).toBeNull()
    expect(sectionRows(fixture.container, '已安装')).toEqual(['stable'])
  } finally {
    await fixture.dispose()
  }
})

test('plugin route renders the plugin workspace with scoped breadcrumbs and resets across scope and generation', async () => {
  const alpha = record('alpha')
  const fixture = mountBrowserTest({
    getPlugins: async () => [],
    onPluginsChanged: () => () => {},
    getPluginManager: async () => viewOf([alpha], [activeEntry('alpha')], []),
    onPluginManagerChanged: () => () => {},
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      fixture.root.render(
        <MemoryRouter initialEntries={['/plugins']}>
          <SidebarProvider>
            <PluginProvider>
              <PluginsPage />
            </PluginProvider>
          </SidebarProvider>
        </MemoryRouter>,
      )
    })
    await expect.poll(() => fixture.container.querySelectorAll('.plugin-row').length).toBeGreaterThan(0)
    expect(fixture.container.querySelector('.settings-layout')).toBeNull()
    expect(fixture.container.querySelector('[data-slot="tabs-list"]')).toBeNull()
    const toolbar = fixture.container.querySelector<HTMLElement>('header.workspace-toolbar')!
    expect(toolbar.textContent).not.toContain('本机设置')
    expect(toolbar.querySelector('[data-slot="breadcrumb"]')?.textContent).toBe('插件')
    expect(toolbar.querySelector('[data-slot="breadcrumb-page"]')?.textContent).toBe('插件')
    await act(async () => {
      await page.getByRole('button', { name: /^alpha/u }).click()
    })
    await settleBrowserTest()
    expect(toolbar.querySelector('[data-slot="breadcrumb-page"]')?.textContent).toBe('alpha')
    const crumbLink = toolbar.querySelector<HTMLButtonElement>('[data-slot="breadcrumb-link"]')!
    expect(crumbLink.textContent).toBe('插件')
    expect(toolbar.textContent).not.toContain('本机设置')
    await act(async () => {
      crumbLink.click()
    })
    await settleBrowserTest()
    expect(toolbar.querySelector('[data-slot="breadcrumb"]')?.textContent).toBe('插件')
    expect(toolbar.querySelector('[data-slot="breadcrumb-link"]')).toBeNull()
    expect(fixture.container.querySelector('[data-plugin-heading]')?.textContent).toBe('插件')
    await clickSectionRow(fixture.container, '已安装', 'alpha')
    await settleBrowserTest()
    await settleBrowserTest(() => useLocalView.setState({ snapshot: { ...local, generation: 'two' } }))
    await expect.poll(() => fixture.container.querySelector('[data-plugin-heading]')?.textContent).toBe('插件')
    expect(fixture.container.querySelector('[aria-label="插件 alpha"]')).toBeNull()
    expect(fixture.container.querySelector<HTMLInputElement>('#plugin-directory-search')?.value).toBe('')
    await clickSectionRow(fixture.container, '已安装', 'alpha')
    await settleBrowserTest()
    expect(fixture.container.querySelector('[data-plugin-heading]')?.textContent).toBe('alpha')
    await settleBrowserTest(() => useLocalView.setState({ snapshot: { ...local, scopeId: 'plugin-workspace-scope-two', generation: 'three' } }))
    await expect.poll(() => fixture.container.querySelector('[data-plugin-heading]')?.textContent).toBe('插件')
    expect(fixture.container.querySelector('[aria-label="插件 alpha"]')).toBeNull()
    expect(fixture.container.querySelector<HTMLInputElement>('#plugin-directory-search')?.value).toBe('')
  } finally {
    await fixture.dispose()
  }
})

test('app router registers the lazy plugin route for matched path variants', async () => {
  for (const path of ['/plugins', '/plugins/', '/plugins//', '/PLUGINS']) expect(matchRoutes(appRoutes, path)?.at(-1)?.route.path).toBe('plugins')
  const RoutePage = matchRoutes(appRoutes, '/plugins')?.at(-1)?.route.Component
  if (!RoutePage) throw new Error('Missing plugins route component')
  const alpha = record('alpha')
  const fixture = mountBrowserTest({
    getPlugins: async () => [],
    onPluginsChanged: () => () => {},
    getPluginManager: async () => viewOf([alpha], [activeEntry('alpha')], []),
    onPluginManagerChanged: () => () => {},
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      fixture.root.render(
        <MemoryRouter initialEntries={['/plugins']}>
          <SidebarProvider>
            <PluginProvider>
              <RoutePage />
            </PluginProvider>
          </SidebarProvider>
        </MemoryRouter>,
      )
    })
    await expect.poll(() => sectionRows(fixture.container, '已安装')).toEqual(['alpha'])
    expect(fixture.container.querySelector('[data-plugin-heading]')?.textContent).toBe('插件')
  } finally {
    await fixture.dispose()
  }
})

test('plugin route toolbar breadcrumbs cover add, built-in and diagnostics views', async () => {
  const alpha = record('alpha')
  const fixture = mountBrowserTest({
    getPlugins: async () => [],
    onPluginsChanged: () => () => {},
    getPluginManager: async () => viewOf([alpha], [activeEntry('alpha')], []),
    onPluginManagerChanged: () => () => {},
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      fixture.root.render(
        <MemoryRouter initialEntries={['/plugins']}>
          <SidebarProvider>
            <PluginProvider>
              <PluginsPage />
            </PluginProvider>
          </SidebarProvider>
        </MemoryRouter>,
      )
    })
    await expect.poll(() => sectionRows(fixture.container, '已安装')).toEqual(['alpha'])
    const toolbar = fixture.container.querySelector<HTMLElement>('header.workspace-toolbar')!
    expect(toolbarBreadcrumbs(toolbar)).toEqual(['插件'])

    await act(async () => {
      await page.getByRole('button', { name: '添加插件', exact: true }).click()
    })
    await expect.element(page.getByRole('menuitem', { name: '从来源安装插件…', exact: true })).toBeVisible()
    await act(async () => {
      await page.getByRole('menuitem', { name: '从来源安装插件…', exact: true }).click()
    })
    await settleBrowserTest()
    await expect.poll(() => toolbarBreadcrumbs(toolbar)).toEqual(['插件', '添加插件'])
    await clickToolbarBreadcrumb(toolbar)
    await expect.poll(() => toolbarBreadcrumbs(toolbar)).toEqual(['插件'])

    await act(async () => {
      await page.getByRole('button', { name: /^浏览器操作/u }).click()
    })
    await settleBrowserTest()
    await expect.poll(() => toolbarBreadcrumbs(toolbar)).toEqual(['插件', '内置能力'])
    await clickToolbarBreadcrumb(toolbar)
    await expect.poll(() => toolbarBreadcrumbs(toolbar)).toEqual(['插件'])

    await act(async () => {
      await page.getByRole('button', { name: '添加插件', exact: true }).click()
    })
    await expect.element(page.getByRole('menuitem', { name: /^查看问题与诊断/u })).toBeVisible()
    await act(async () => {
      await page.getByRole('menuitem', { name: /^查看问题与诊断/u }).click()
    })
    await settleBrowserTest()
    await expect.poll(() => toolbarBreadcrumbs(toolbar)).toEqual(['插件', '问题与诊断'])
  } finally {
    await fixture.dispose()
  }
})

test('legacy plugin settings URLs redirect to the top-level plugin route while preserving query parameters', async () => {
  const alpha = record('alpha')
  const fixture = mountBrowserTest({
    getPlugins: async () => [],
    onPluginsChanged: () => () => {},
    getPluginManager: async () => viewOf([alpha], [activeEntry('alpha')], []),
    onPluginManagerChanged: () => () => {},
  })
  const Location = (): ReactElement => {
    const location = useLocation()
    const navigationType = useNavigationType()
    return (
      <span data-testid="location" data-navigation-type={navigationType}>
        {`${location.pathname}${location.search}`}
      </span>
    )
  }
  try {
    for (const [entry, expected] of [
      ['/settings?tab=plugins', '/plugins'],
      ['/settings?tab=plugins&from=bookmark', '/plugins?from=bookmark'],
    ] as const) {
      await settleBrowserTest(() => {
        useLocalView.setState({ snapshot: local })
        fixture.root.render(
          <MemoryRouter key={entry} initialEntries={[entry]}>
            <SidebarProvider>
              <PluginProvider>
                <Routes>
                  <Route path="/settings" element={<SettingsPage />} />
                  <Route path="/plugins" element={<PluginsPage />} />
                </Routes>
                <Location />
              </PluginProvider>
            </SidebarProvider>
          </MemoryRouter>,
        )
      })
      await expect.poll(() => fixture.container.querySelector('[data-plugin-heading]')?.textContent).toBe('插件')
      const probe = fixture.container.querySelector<HTMLElement>('[data-testid="location"]')
      expect(probe?.textContent).toBe(expected)
      expect(probe?.dataset.navigationType).toBe('REPLACE')
      expect(fixture.container.querySelector('.settings-layout')).toBeNull()
      const toolbar = fixture.container.querySelector<HTMLElement>('header.workspace-toolbar')!
      expect(toolbar.querySelector('[data-slot="breadcrumb"]')?.textContent).toBe('插件')
      expect(toolbar.textContent).not.toContain('本机设置')
    }
  } finally {
    await fixture.dispose()
  }
})

test('plugin detail action errors stay scoped to the plugin that raised them', async () => {
  const alpha = record('alpha')
  const beta = record('beta')
  let currentView = viewOf([alpha, beta], [activeEntry('alpha'), activeEntry('beta')], [])
  const fixture = mountBrowserTest({
    getPlugins: async () => [],
    onPluginsChanged: () => () => {},
    getPluginManager: async () => currentView,
    onPluginManagerChanged: () => () => {},
    managePlugin: async (input) => {
      const request: PluginAction = {
        action: input.action,
        ...(input.source ? { source: input.source } : {}),
        ...(input.pluginId ? { pluginId: input.pluginId } : {}),
      }
      if (input.action === 'update') {
        const failure = receipt(input.operationId, request, { stage: 'update', application: 'failed', error: { code: 'update-failed', message: '更新 alpha 失败' } })
        currentView = { ...currentView, operations: [...currentView.operations, failure] }
        return failure
      }
      return receipt(input.operationId, request)
    },
  })
  try {
    await renderPanel(fixture)
    await expect.poll(() => sectionRows(fixture.container, '已安装')).toEqual(['alpha', 'beta'])
    await clickSectionRow(fixture.container, '已安装', 'alpha')
    await settleBrowserTest()
    await act(async () => {
      await page.getByRole('button', { name: '更新', exact: true }).click()
    })
    await expect.poll(() => fixture.container.querySelector('[role="alert"]')?.textContent).toContain('更新 alpha 失败')
    await clickButton('插件')
    await clickSectionRow(fixture.container, '已安装', 'beta')
    await settleBrowserTest()
    expect(fixture.container.querySelector('[data-plugin-heading]')?.textContent).toBe('beta')
    expect(fixture.container.querySelector('.plugin-status-region')).toBeNull()
    expect(fixture.container.querySelector('[role="alert"]')?.textContent ?? '').not.toContain('更新 alpha 失败')
    await clickButton('插件')
    await clickSectionRow(fixture.container, '已安装', 'alpha')
    await settleBrowserTest()
    expect(fixture.container.querySelector('.plugin-status-region [role="alert"]')?.textContent).toContain('更新 alpha 失败')
  } finally {
    await fixture.dispose()
  }
})

test('install completion does not redirect when the user opened another plugin while waiting', async () => {
  const alpha = record('alpha')
  const slow = record('slow')
  let currentView = viewOf([alpha], [activeEntry('alpha')], [])
  const pendingInstall = Promise.withResolvers<PluginReceipt>()
  const fixture = mountBrowserTest({
    getPlugins: async () => [],
    onPluginsChanged: () => () => {},
    getPluginManager: async () => currentView,
    onPluginManagerChanged: () => () => {},
    managePlugin: async (input) => {
      const request: PluginAction = { action: input.action, ...(input.source ? { source: input.source } : {}) }
      if (input.action === 'inspect') {
        return receipt(input.operationId, request, {
          stage: 'inspect',
          inspection: {
            source: input.source ?? '/plugins/slow',
            kind: 'local',
            packageName: '@acme/slow',
            compatible: true,
            reason: null,
            manifest: { id: 'slow', version: '1.0.0', manifestVersion: 1, abiVersion: 1, platforms: ['darwin'], hostEntry: 'host.js', tools: [], skills: [], settings: [], resources: [] },
          },
        })
      }
      return pendingInstall.promise
    },
  })
  try {
    await renderPanel(fixture)
    await expect.poll(() => sectionRows(fixture.container, '已安装')).toEqual(['alpha'])
    await act(async () => {
      await page.getByRole('button', { name: '添加插件', exact: true }).click()
    })
    await expect.element(page.getByRole('menuitem', { name: '从来源安装插件…', exact: true })).toBeVisible()
    await act(async () => {
      await page.getByRole('menuitem', { name: '从来源安装插件…', exact: true }).click()
    })
    await settleBrowserTest()
    await act(async () => {
      await page.getByRole('textbox', { name: '插件安装来源', exact: true }).fill('/plugins/slow')
    })
    await act(async () => {
      await page.getByRole('button', { name: '检查来源', exact: true }).click()
    })
    await expect.element(page.getByRole('button', { name: '安装插件', exact: true })).toBeEnabled()
    await act(async () => {
      await page.getByRole('button', { name: '安装插件', exact: true }).click()
    })
    await expect.poll(() => fixture.container.textContent).toContain('正在处理插件操作')
    await clickButton('插件')
    await clickSectionRow(fixture.container, '已安装', 'alpha')
    await settleBrowserTest()
    expect(fixture.container.querySelector('[data-plugin-heading]')?.textContent).toBe('alpha')
    currentView = viewOf([alpha, slow], [activeEntry('alpha'), activeEntry('slow')], [])
    await act(async () => {
      pendingInstall.resolve(receipt('op-slow', { action: 'install', source: '/plugins/slow' }, { stage: 'install', changed: true }))
      await settleBrowserTest()
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('[data-plugin-heading]')?.textContent).toBe('alpha')
    expect(fixture.container.textContent).toContain('alpha')
  } finally {
    await fixture.dispose()
  }
})

test('plugin workspace directory passes automated WCAG A/AA checks', async () => {
  const plugin = record('alpha', { tools: ['check'], settings: ['config'], resources: ['status'] })
  const fixture = mountBrowserTest({
    getPlugins: async () => [activeEntry('alpha', '1.0.0', ['config'], ['status'])],
    onPluginsChanged: () => () => {},
    getPluginManager: async () =>
      viewOf(
        [plugin, record('beta', { pendingBuilds: ['esbuild@0.25.1'] }), record('broken'), record('disabled', { enabled: false })],
        [activeEntry('alpha', '1.0.0', ['config'], ['status']), activeEntry('broken')],
        [receipt('op-failed', { action: 'install', source: 'bad-package' }, { stage: 'install', application: 'failed', error: { code: 'install-failed', message: '安装失败' } })],
      ),
    onPluginManagerChanged: () => () => {},
    readPluginSlot: async () => ({ revision: 1, value: {} }),
    managePlugin: async (input) =>
      receipt(
        input.operationId,
        { action: input.action, ...(input.source ? { source: input.source } : {}), ...(input.pluginId ? { pluginId: input.pluginId } : {}) },
        {
          stage: input.action === 'install' ? 'install' : input.action === 'enable' || input.action === 'disable' ? input.action : 'inspect',
        },
      ),
  })
  const previousLang = document.documentElement.lang
  document.documentElement.lang = 'zh-CN'
  try {
    await renderPanel(fixture)
    await expect.poll(() => fixture.container.querySelectorAll('.plugin-row').length).toBeGreaterThan(6)
    const directory = await axe.run(fixture.container, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] } })
    expect(directory.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => String(node.target)).join(', ')}`)).toEqual([])
    await clickSectionRow(fixture.container, '已安装', 'beta')
    await settleBrowserTest()
    expect(fixture.container.textContent).toContain('esbuild@0.25.1')
    const detail = await axe.run(fixture.container, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] } })
    expect(detail.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => String(node.target)).join(', ')}`)).toEqual([])
    await clickButton('插件')
    await act(async () => {
      await page.getByRole('button', { name: '添加插件', exact: true }).click()
    })
    await expect.element(page.getByRole('menuitem', { name: /^查看问题与诊断/u })).toBeVisible()
    await act(async () => {
      await page.getByRole('menuitem', { name: /^查看问题与诊断/u }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('[data-plugin-heading]')?.textContent).toBe('问题与诊断')
    const diagnostics = await axe.run(fixture.container, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] } })
    expect(diagnostics.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => String(node.target)).join(', ')}`)).toEqual([])
  } finally {
    document.documentElement.lang = previousLang
    await fixture.dispose()
  }
})
