import axe from 'axe-core'
import { act, type ReactElement } from 'react'
import { matchRoutes, MemoryRouter, Route, Routes, useLocation, useNavigationType } from 'react-router'
import { expect, test } from 'vitest'
import { toast } from 'sonner'
import { page } from 'vitest/browser'
import type { BuiltinCatalog, PluginAction, PluginCatalog, PluginInspection, PluginManagerView, PluginReceipt, PluginRecord } from '@workspace/shared/capabilities'
import { defaultPreferences } from '@workspace/shared/shell'
import { SidebarProvider } from '@workspace/ui/components/sidebar'
import { AppToaster } from '../../src/app/app-toaster.tsx'
import { useLocalView } from '../../src/app/local-state.ts'
import { PluginProvider } from '../../src/plugins/plugin-runtime.tsx'
import { appRoutes } from '../../src/app/routes.tsx'
import { PluginManagerDetail } from '../../src/plugins/plugin-manager-detail.tsx'
import { PluginManagerPanel } from '../../src/plugins/plugin-manager.tsx'
import { PluginsPage } from '../../src/plugins/plugin-page.tsx'
import { SettingsBreadcrumbProvider } from '../../src/settings/settings-detail-breadcrumb.tsx'
import { SettingsPage } from '../../src/settings/settings-page.tsx'
import { clickButton, mountBrowserTest, settleBrowserTest, localSnapshot } from './fixture.tsx'
import '../../src/styles/globals.css'

const local = localSnapshot({ scopeId: 'plugin-workspace', generation: 'one' })

const record = (id: string, options: { version?: string; enabled?: boolean; skills?: string[]; source?: string } = {}): PluginRecord => ({
  id: `${id}@local`,
  marketplace: 'local',
  packageName: `@acme/${id}`,
  source: options.source ?? `/plugins/${id}`,
  enabled: options.enabled ?? true,
  compatible: true,
  reason: null,
  manifest: {
    id,
    name: id,
    version: options.version ?? '1.0.0',
    manifestVersion: 2,
    format: 'portable',
    skills: options.skills ?? [],
  },
})

const activeEntry = (id: string, version = '1.0.0'): PluginCatalog[number] => ({ id, version })

const builtinCatalog = (): BuiltinCatalog => [
  {
    id: 'general',
    version: '1',
    clientEntry: 'general/client.js',
    settings: ['browser', 'skills', 'ptc'],
    resources: ['skills'],
    settingSchemas: ['browser', 'skills', 'ptc'].map((slot) => ({ id: slot, schema: {} })),
  },
]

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
  ...overrides,
})

const renderPanel = (fixture: ReturnType<typeof mountBrowserTest>): Promise<void> => {
  toast.dismiss()
  return settleBrowserTest(() => {
    useLocalView.setState({ snapshot: local })
    fixture.root.render(
      <>
        <SettingsBreadcrumbProvider>
          <PluginProvider>
            <PluginManagerPanel />
          </PluginProvider>
        </SettingsBreadcrumbProvider>
        <AppToaster />
      </>,
    )
  })
}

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
  const plugins = [record('gamma'), record('alpha', { skills: ['guard'] }), record('beta'), record('delta', { enabled: false }), record('epsilon')]
  const operations = [
    receipt('op-install', { action: 'install', source: '/plugins/gamma' }, { stage: 'install', changed: true }),
    receipt('op-update', { action: 'update', pluginId: 'alpha', source: '/plugins/alpha' }, { stage: 'update', application: 'restart-required', changed: true }),
    receipt('op-failed', { action: 'install', source: 'bad-source' }, { stage: 'install', application: 'failed', error: { code: 'install-failed', message: '安装失败' } }),
    receipt('op-list', { action: 'list' }, { stage: 'list', application: 'unchanged' }),
  ]
  let currentView = viewOf(plugins, [activeEntry('gamma@local'), activeEntry('alpha@local'), activeEntry('beta@local'), activeEntry('epsilon@local')], operations)
  const fixture = mountBrowserTest({
    getBuiltinCatalog: async () => [],
    onBuiltinChanged: () => () => {},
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
    id: 'sample@local',
    marketplace: 'local',
    source: '/plugins/sample',
    kind: 'local',
    packageName: '@acme/sample',
    compatible: true,
    reason: null,
    manifest: {
      id: 'sample',
      name: 'sample',
      format: 'portable',
      version: '1.2.0',
      manifestVersion: 2,
      skills: ['guard'],
    },
  }
  const legacyInspection: PluginInspection = {
    ...inspection,
    id: 'legacy-sync@local',
    source: 'legacy-source',
    packageName: 'legacy-sync',
    compatible: false,
    reason: '仅支持 win32',
    manifest: { ...inspection.manifest, id: 'legacy-sync', name: 'legacy-sync', skills: [] },
  }
  const fixture = mountBrowserTest({
    getBuiltinCatalog: async () => [],
    onBuiltinChanged: () => () => {},
    getPluginManager: async () => currentView,
    onPluginManagerChanged: () => () => {},
    managePlugin: async (input) => {
      const request: PluginAction = {
        action: input.action,
        ...(input.source ? { source: input.source } : {}),
        ...(input.pluginId ? { pluginId: input.pluginId } : {}),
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
        const installed = record('sample', { version: '1.2.0', skills: ['guard'], source: input.source ?? '/plugins/sample' })
        const done = receipt(input.operationId, request, { stage: 'install', changed: true })
        currentView = viewOf([installed], [activeEntry('sample@local', '1.2.0')], [done])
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
    await expect.poll(() => fixture.container.querySelector('[role="alert"]')?.textContent ?? '').toContain('来源不可读')
    expect(fixture.container.querySelector('[data-sonner-toast][data-type="error"]')).toBeNull()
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
    expect(fixture.container.textContent).toContain('guard')
    expect(fixture.container.textContent).toContain('只包含 Skills、MCP servers 与元数据，不执行插件 JavaScript')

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
    expect(fixture.container.textContent).toContain('1 个技能')
    expect(requests.map((request) => request.action)).toEqual(['inspect', 'inspect', 'inspect', 'inspect', 'install', 'inspect', 'install'])
    expect(requests.at(-1)).toMatchObject({ action: 'install', source: '/plugins/sample' })
  } finally {
    await fixture.dispose()
  }
})

test('built-in capability detail hosts the general browser and skills setting slots', async () => {
  const generalCatalog = builtinCatalog()
  const writes: unknown[] = []
  const fixture = mountBrowserTest({
    getBuiltinCatalog: async () => generalCatalog,
    onBuiltinChanged: () => () => {},
    getPluginManager: async () => viewOf([], [], []),
    onPluginManagerChanged: () => () => {},
    readBuiltinSetting: async ({ id }: { id: string }) => (id === 'browser' ? { revision: 1, value: true } : { revision: 1, roots: [] }),
    readBuiltinResource: async () => [],
    writeBuiltinSetting: async (input) => {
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
    expect(writes[0]).toMatchObject({ id: 'browser', expectedRevision: 1, value: false })
    await expect.poll(() => fixture.container.querySelector('[data-sonner-toast][data-type="success"]')?.textContent ?? '').toContain('已关闭并清理本机浏览器')
    await act(async () => {
      toast.dismiss()
    })
    await settleBrowserTest()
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
    [activeEntry('stable@local')],
    [
      receipt('op-enable', { action: 'enable', pluginId: 'stable' }, { stage: 'enable' }),
      receipt(
        'op-failed',
        { action: 'install', source: 'bad-package', pluginId: 'bad-package' },
        {
          stage: 'install',
          application: 'failed',
          error: { code: 'install-failed', message: '安装失败' },
        },
      ),
      receipt('op-list', { action: 'list' }, { stage: 'list', application: 'unchanged' }),
    ],
  )
  const retries: PluginAction[] = []
  const fixture = mountBrowserTest({
    getBuiltinCatalog: (async () => {
      if (++catalogReads === 1) return [{ id: 'broken', version: '1', clientEntry: 'bad/client.js', settings: [], resources: [] }]
      return []
    }) as never,
    onBuiltinChanged: () => () => {},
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
    expect(fixture.container.querySelector('section[aria-label="保留凭据"]')).toBeNull()
    expect(fixture.container.querySelector('section[aria-label="Hook 诊断"]')).toBeNull()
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

test('diagnostics view surfaces retained credentials and hook diagnostics with a clear action', async () => {
  const actions: PluginAction[] = []
  const view: PluginManagerView = {
    ...viewOf([], [], []),
    retainedCredentials: [{ pluginId: 'old-plugin', secretRefCount: 2, oauthKeyCount: 1 }],
    hookDiagnostics: [{ pluginId: 'hooky', event: 'PreToolUse', count: 3, at: 1_700_000_000_000, message: 'hook stderr failed' }],
  }
  const fixture = mountBrowserTest({
    getBuiltinCatalog: async () => [],
    onBuiltinChanged: () => () => {},
    getPluginManager: async () => view,
    onPluginManagerChanged: () => () => {},
    managePlugin: async (input) => {
      const request: PluginAction = {
        action: input.action,
        ...(input.source ? { source: input.source } : {}),
        ...(input.pluginId ? { pluginId: input.pluginId } : {}),
      }
      actions.push(request)
      return receipt(input.operationId, request, { stage: 'remove', changed: true })
    },
  })
  try {
    await renderPanel(fixture)
    await act(async () => {
      await page.getByRole('button', { name: '添加插件', exact: true }).click()
    })
    await expect.element(page.getByRole('menuitem', { name: /^查看问题与诊断/u })).toBeVisible()
    await act(async () => {
      await page.getByRole('menuitem', { name: /^查看问题与诊断/u }).click()
    })
    await settleBrowserTest()
    const retained = fixture.container.querySelector('section[aria-label="保留凭据"]')?.textContent ?? ''
    expect(retained).toContain('old-plugin')
    expect(retained).toContain('MCP 秘密 2 项')
    expect(retained).toContain('OAuth 授权 1 项')
    const hooks = fixture.container.querySelector('section[aria-label="Hook 诊断"]')?.textContent ?? ''
    expect(hooks).toContain('hooky')
    expect(hooks).toContain('PreToolUse')
    expect(hooks).toContain('3 次')
    expect(hooks).toContain('hook stderr failed')
    await act(async () => {
      await page.getByRole('button', { name: '清除保留凭据…', exact: true }).click()
    })
    await settleBrowserTest()
    expect(actions).toContainEqual({ action: 'clear-retained-credentials', pluginId: 'old-plugin' })
  } finally {
    await fixture.dispose()
  }
})

test('plugin route renders the plugin workspace with scoped breadcrumbs and resets across scope and generation', async () => {
  const alpha = record('alpha')
  const fixture = mountBrowserTest({
    getBuiltinCatalog: async () => [],
    onBuiltinChanged: () => () => {},
    getPluginManager: async () => viewOf([alpha], [activeEntry('alpha@local')], []),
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
    getBuiltinCatalog: async () => [],
    onBuiltinChanged: () => () => {},
    getPluginManager: async () => viewOf([alpha], [activeEntry('alpha@local')], []),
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
    getBuiltinCatalog: async () => [],
    onBuiltinChanged: () => () => {},
    getPluginManager: async () => viewOf([alpha], [activeEntry('alpha@local')], []),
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
    getBuiltinCatalog: async () => [],
    onBuiltinChanged: () => () => {},
    getPluginManager: async () => viewOf([alpha], [activeEntry('alpha@local')], []),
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

test('plugin detail action failures use toast feedback without inline status errors', async () => {
  const alpha = record('alpha')
  const beta = record('beta')
  let currentView = viewOf([alpha, beta], [activeEntry('alpha@local'), activeEntry('beta@local')], [])
  const fixture = mountBrowserTest({
    getBuiltinCatalog: async () => [],
    onBuiltinChanged: () => () => {},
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
    await expect.poll(() => fixture.container.querySelector('[data-sonner-toast][data-type="error"]')?.textContent ?? '').toContain('更新插件失败：更新 alpha 失败')
    expect(fixture.container.querySelector('.plugin-status-region [role="alert"]')).toBeNull()
    await clickButton('插件')
    await clickSectionRow(fixture.container, '已安装', 'beta')
    await settleBrowserTest()
    expect(fixture.container.querySelector('[data-plugin-heading]')?.textContent).toBe('beta')
    expect(fixture.container.querySelector('.plugin-status-region')).toBeNull()
    expect(fixture.container.querySelectorAll('[data-sonner-toast][data-type="error"]')).toHaveLength(1)
    await clickButton('插件')
    await clickSectionRow(fixture.container, '已安装', 'alpha')
    await settleBrowserTest()
    expect(fixture.container.querySelector('.plugin-status-region')).toBeNull()
    expect(fixture.container.querySelectorAll('[data-sonner-toast][data-type="error"]')).toHaveLength(1)
  } finally {
    await fixture.dispose()
  }
})

test('install completion does not redirect when the user opened another plugin while waiting', async () => {
  const alpha = record('alpha')
  const slow = record('slow')
  let currentView = viewOf([alpha], [activeEntry('alpha@local')], [])
  const pendingInstall = Promise.withResolvers<PluginReceipt>()
  const fixture = mountBrowserTest({
    getBuiltinCatalog: async () => [],
    onBuiltinChanged: () => () => {},
    getPluginManager: async () => currentView,
    onPluginManagerChanged: () => () => {},
    managePlugin: async (input) => {
      const request: PluginAction = { action: input.action, ...(input.source ? { source: input.source } : {}) }
      if (input.action === 'inspect') {
        return receipt(input.operationId, request, {
          stage: 'inspect',
          inspection: {
            id: 'slow@local',
            marketplace: 'local',
            source: input.source ?? '/plugins/slow',
            kind: 'local',
            packageName: '@acme/slow',
            compatible: true,
            reason: null,
            manifest: { id: 'slow', name: 'slow', version: '1.0.0', manifestVersion: 2, format: 'portable', skills: [] },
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
    await expect.poll(() => fixture.container.textContent).toContain('正在安装插件')
    await clickButton('插件')
    await clickSectionRow(fixture.container, '已安装', 'alpha')
    await settleBrowserTest()
    expect(fixture.container.querySelector('[data-plugin-heading]')?.textContent).toBe('alpha')
    currentView = viewOf([alpha, slow], [activeEntry('alpha@local'), activeEntry('slow@local')], [])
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
  const plugin = record('alpha', { skills: ['guard'] })
  const fixture = mountBrowserTest({
    getBuiltinCatalog: async () => builtinCatalog(),
    onBuiltinChanged: () => () => {},
    getPluginManager: async () =>
      viewOf(
        [plugin, record('beta'), record('broken'), record('disabled', { enabled: false })],
        [activeEntry('alpha@local'), activeEntry('broken@local')],
        [receipt('op-failed', { action: 'install', source: 'bad-package' }, { stage: 'install', application: 'failed', error: { code: 'install-failed', message: '安装失败' } })],
      ),
    onPluginManagerChanged: () => () => {},
    readBuiltinSetting: async () => ({ revision: 1, value: {} }),
    readBuiltinResource: async () => [],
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

test('plugin detail exposes Hooks trust controls with Windows command and sends retainCredentials on removal', async () => {
  const hooked: PluginRecord = {
    ...record('hooked'),
    id: 'hooked@local',
    contentDigest: 'a'.repeat(64),
    manifest: {
      manifestVersion: 2,
      id: 'hooked',
      name: 'hooked',
      version: '1.0.0',
      format: 'portable',
      skills: [],
      hooks: {
        present: true,
        files: ['hooks.json'],
        events: ['PreToolUse'],
        configHash: 'b'.repeat(64),
        entries: [{ event: 'PreToolUse', type: 'command', command: 'node', args: ['hooks/check.js'], commandWindows: { command: 'node.exe', args: ['hooks/check.js'] } }],
      },
    },
  }
  const actions: PluginAction[] = []
  const fixture = mountBrowserTest({
    getBuiltinCatalog: async () => [],
    onBuiltinChanged: () => () => {},
    getPluginManager: async () => viewOf([hooked], [activeEntry('hooked@local')], []),
    onPluginManagerChanged: () => () => {},
    managePlugin: async (input) => {
      const request: PluginAction = {
        action: input.action,
        ...(input.pluginId ? { pluginId: input.pluginId } : {}),
        ...(input.retainCredentials !== undefined ? { retainCredentials: input.retainCredentials } : {}),
      }
      actions.push(request)
      return receipt(input.operationId, request)
    },
  })
  try {
    await renderPanel(fixture)
    await expect.poll(() => sectionRows(fixture.container, '已安装')).toEqual(['hooked'])
    await clickSectionRow(fixture.container, '已安装', 'hooked')
    await settleBrowserTest()
    await expect.poll(() => fixture.container.textContent).toContain('Windows: node.exe hooks/check.js')
    expect(fixture.container.textContent).toContain('未审核信任（不会执行）')
    const retain = fixture.container.querySelector<HTMLInputElement>('[id="plugin-retain-credentials-hooked@local"]')
    expect(retain).not.toBeNull()
    await act(async () => {
      retain!.click()
    })
    await act(async () => {
      await page.getByRole('button', { name: /移除插件/u }).click()
    })
    await expect.poll(() => actions.some((action) => action.action === 'remove' && action.pluginId === 'hooked@local' && action.retainCredentials === true)).toBe(true)
    await expect.poll(() => sectionRows(fixture.container, '已安装')).toEqual(['hooked'])
    await clickSectionRow(fixture.container, '已安装', 'hooked')
    await settleBrowserTest()
    await act(async () => {
      await page.getByRole('button', { name: '审核并信任 Hooks', exact: true }).click()
    })
    await expect.poll(() => actions.some((action) => action.action === 'trust-hooks' && action.pluginId === 'hooked@local')).toBe(true)
  } finally {
    await fixture.dispose()
  }
})

test('plugin MCP secret and OAuth write failures use toast while connection status stays inline', async () => {
  const base = record('mcp-demo')
  const mcpRecord: PluginRecord = {
    ...base,
    contentDigest: 'a'.repeat(64),
    mcpSecretKeys: ['tools.TOKEN'],
    manifest: {
      ...base.manifest,
      mcpServers: [
        { serverName: 'tools', transport: 'stdio', command: 'node', args: ['server.js'], env: { TOKEN: 'public-literal' } },
        { serverName: 'oauth', transport: 'streamable-http', url: 'https://oauth.example.com/mcp', oauth: { discovery: true, client: { mode: 'dcr' } } },
      ],
    },
  }
  const calls: string[] = []
  const fixture = mountBrowserTest({
    getMcpSettings: async () => ({
      revision: 1,
      servers: [],
      secretRefs: [],
      protectedStorage: true,
      connections: [],
      pluginConnections: [
        { serverName: 'tools', phase: 'connected', attempt: 0, retryAt: null, diagnostic: null, tools: [] },
        { serverName: 'oauth', phase: 'failed', attempt: 0, retryAt: null, diagnostic: 'OAuth 授权已过期', tools: [] },
      ],
    }),
    setPluginMcpSecret: async () => {
      calls.push('secret')
      throw new Error("Error invoking remote method 'plugins:secret': Error: 秘密写入失败。")
    },
    authorizePluginMcp: async () => {
      calls.push('authorize')
      throw new Error("Error invoking remote method 'plugins:oauth': Error: OAuth 授权未完成。")
    },
    clearPluginMcpAuth: async () => {
      calls.push('clear')
      throw new Error("Error invoking remote method 'plugins:oauth:clear': Error: OAuth 清除未完成。")
    },
  })
  try {
    toast.dismiss()
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      fixture.root.render(
        <>
          <PluginManagerDetail record={mcpRecord} active={undefined} restartRequired={false} disabled={false} onAction={async () => null} onUpdate={() => {}} onBack={() => {}} onRemoved={() => {}} />
          <AppToaster />
        </>,
      )
    })
    await expect.poll(() => fixture.container.textContent).toContain('OAuth 授权已过期')
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
    const passwordInputs = [...fixture.container.querySelectorAll<HTMLInputElement>('input[type="password"]')]
    expect(passwordInputs).toHaveLength(2)
    await act(async () => {
      await page.getByLabelText(/TOKEN/u).fill('rotated-secret')
    })
    await settleBrowserTest()
    await act(async () => {
      await page.getByRole('button', { name: '保存秘密', exact: true }).click()
    })
    await settleBrowserTest()
    await expect.poll(() => fixture.container.querySelector('[data-sonner-toast][data-type="error"]')?.textContent ?? '').toContain('秘密写入失败。')
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
    await act(async () => {
      await page.getByRole('button', { name: '授权连接', exact: true }).click()
    })
    await settleBrowserTest()
    await expect.poll(() => fixture.container.querySelector('[data-sonner-toast][data-type="error"]')?.textContent ?? '').toContain('OAuth 授权未完成。')
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
    await act(async () => {
      await page.getByRole('button', { name: '清除授权', exact: true }).click()
    })
    await settleBrowserTest()
    await expect.poll(() => fixture.container.querySelector('[data-sonner-toast][data-type="error"]')?.textContent ?? '').toContain('OAuth 清除未完成。')
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
    expect(calls).toEqual(['secret', 'authorize', 'clear'])
  } finally {
    toast.dismiss()
    await fixture.dispose()
  }
})
