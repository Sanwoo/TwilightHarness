import { act } from 'react'
import { expect, test } from 'vitest'
import { page } from 'vitest/browser'
import type { WebSearchConfig, WebSettings } from '@workspace/shared/capabilities'
import type { DesktopBridge } from '@workspace/shared/shell'
import { useLocalView } from '../../src/app/local-state.ts'
import { WebSettingsPanel } from '../../src/settings/web-settings.tsx'
import { settleBrowserTest, mountBrowserTest } from './fixture.tsx'
import '../../src/styles/globals.css'

const scope = { scopeId: 'web-settings-scope', generation: 'one' }

const view = (config: WebSearchConfig, revision = 1, hasKey = false): WebSettings => ({
  revision,
  config,
  hasKey,
  ready: true,
  activeMode: config.kind === 'keyless' ? 'keyless' : 'own',
  reason: null,
  persistence: 'unavailable',
  protectedStorage: true,
})

test('web settings default to keyless search and allow saving a generic own search API with the fallback tooltip', async (): Promise<void> => {
  let saved = view({ kind: 'keyless' })
  const saves: Parameters<DesktopBridge['saveWebSettings']>[0][] = []
  const fixture = mountBrowserTest({
    getWebSettings: async () => saved,
    saveWebSettings: async (input) => {
      saves.push(input)
      saved = { ...view(input.config, saved.revision + 1), hasKey: Boolean(input.key) }
      return saved
    },
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: null })
      fixture.root.render(<WebSettingsPanel {...scope} />)
    })
    await expect.element(page.getByText(/当前使用免费搜索 · 自备服务不可用时自动降级/)).toBeVisible()
    await page.getByRole('button', { name: /^免费搜索（默认）/u }).click()
    await expect.element(page.getByText(/当前使用 OpenCode keyless 免费搜索 provider/)).toBeVisible()
    await page.getByRole('button', { name: '网页检索', exact: true }).click()
    await page.getByRole('button', { name: /^Anthropic Messages 兼容 API/u }).click()
    await settleBrowserTest()
    await act(async () => {
      await page.getByText('高级选项', { exact: true }).click()
    })
    await act(async () => {
      await page.getByLabelText('搜索 API Base URL', { exact: true }).fill('https://search.example/v1')
      await page.getByLabelText('API Key', { exact: true }).fill('own-key')
    })
    await act(async () => {
      fixture.container.querySelector('form')!.requestSubmit()
    })
    await settleBrowserTest()
    expect(saves).toHaveLength(1)
    expect(saves[0]?.config).toMatchObject({ kind: 'anthropic-messages', baseURL: 'https://search.example/v1' })
    expect(saves[0]?.key).toBe('own-key')
    expect(fixture.container.textContent).toContain('网页检索配置已保存。')
  } finally {
    await fixture.dispose()
  }
})

test('web settings show custom HTTP auth fields and allow switching back to keyless defaults', async (): Promise<void> => {
  let saved = view({ kind: 'custom-http', baseURL: 'https://old.example/search', credentialRef: 'CUSTOM_SEARCH_API_KEY', auth: 'bearer' })
  const saves: Parameters<DesktopBridge['saveWebSettings']>[0][] = []
  const fixture = mountBrowserTest({
    getWebSettings: async () => saved,
    saveWebSettings: async (input) => {
      saves.push(input)
      saved = { ...view(input.config, saved.revision + 1), hasKey: false }
      return saved
    },
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: null })
      fixture.root.render(<WebSettingsPanel {...scope} />)
    })
    await page.getByRole('button', { name: /^自定义 HTTP 搜索服务/u }).click()
    await settleBrowserTest()
    await expect.element(page.getByLabelText('搜索服务 URL', { exact: true })).toBeVisible()
    await expect.element(page.getByLabelText('认证方式', { exact: true })).toBeVisible()
    expect(fixture.container.querySelector('#web-memory')?.getAttribute('aria-describedby')).toBe('web-memory-description')
    await page.getByRole('button', { name: '网页检索', exact: true }).click()
    await page.getByRole('button', { name: /^免费搜索（默认）/u }).click()
    await settleBrowserTest()
    await expect.element(page.getByText(/免费额度由第三方搜索服务提供/)).toBeVisible()
    await act(async () => {
      fixture.container.querySelector('form')!.requestSubmit()
    })
    await settleBrowserTest()
    expect(saves.at(-1)?.config).toEqual({ kind: 'keyless' })
    expect(saves.at(-1)?.key).toBeUndefined()
  } finally {
    await fixture.dispose()
  }
})

test('web settings only reuse saved key text for the same binding and hide credentials for no-auth custom HTTP', async (): Promise<void> => {
  let saved = view({ kind: 'custom-http', baseURL: 'https://old.example/search', credentialRef: 'CUSTOM_SEARCH_API_KEY', auth: 'bearer' }, 1, true)
  const saves: Parameters<DesktopBridge['saveWebSettings']>[0][] = []
  const fixture = mountBrowserTest({
    getWebSettings: async () => saved,
    saveWebSettings: async (input) => {
      saves.push(input)
      saved = { ...view(input.config, saved.revision + 1), hasKey: Boolean(input.key) }
      return saved
    },
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: null })
      fixture.root.render(<WebSettingsPanel {...scope} />)
    })
    await page.getByRole('button', { name: /^自定义 HTTP 搜索服务/u }).click()
    await settleBrowserTest()
    await expect.element(page.getByLabelText('API Key', { exact: true })).toBeVisible()
    expect(fixture.container.querySelector<HTMLInputElement>('#web-key')?.placeholder).toBe('已保存；留空保留同一服务的凭据')
    await act(async () => {
      await page.getByLabelText('搜索服务 URL', { exact: true }).fill('https://new.example/search')
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector<HTMLInputElement>('#web-key')?.placeholder).toBe('填写搜索服务 API Key')
    await act(async () => {
      await page.getByText('高级选项', { exact: true }).click()
    })
    await act(async () => {
      await page.getByLabelText('API Key 引用', { exact: true }).fill('1invalid')
    })

    await page.getByRole('combobox', { name: '认证方式' }).click()
    await page.getByRole('option', { name: '无认证', exact: true }).click()
    await settleBrowserTest()
    expect(fixture.container.querySelector('#web-key')).toBeNull()
    await act(async () => {
      fixture.container.querySelector('form')!.requestSubmit()
    })
    await settleBrowserTest()
    expect(saves.at(-1)?.config).toEqual({
      kind: 'custom-http',
      baseURL: 'https://new.example/search',
      credentialRef: 'CUSTOM_SEARCH_API_KEY',
      auth: 'none',
    })
    expect(saves.at(-1)?.key).toBeUndefined()
  } finally {
    await fixture.dispose()
  }
})

test('web settings clear credentials through the main confirmation without an extra renderer dialog', async (): Promise<void> => {
  let saved = view({ kind: 'custom-http', baseURL: 'https://search.example/query', credentialRef: 'CUSTOM_SEARCH_API_KEY', auth: 'bearer' }, 1, true)
  const saves: Parameters<DesktopBridge['saveWebSettings']>[0][] = []
  const fixture = mountBrowserTest({
    getWebSettings: async () => saved,
    saveWebSettings: async (input) => {
      saves.push(input)
      saved = view(saved.config, saved.revision + 1, false)
      return saved
    },
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: null })
      fixture.root.render(<WebSettingsPanel {...scope} />)
    })
    await act(async () => {
      await page.getByRole('button', { name: /^自定义 HTTP 搜索服务/u }).click()
    })
    await settleBrowserTest()
    await act(async () => {
      await page.getByRole('button', { name: '撤销搜索凭据…', exact: true }).click()
    })
    await settleBrowserTest()
    expect(saves).toHaveLength(1)
    expect(saves[0]).toMatchObject({ clearKey: true, config: { kind: 'custom-http' } })
    expect(fixture.container.textContent).toContain('搜索凭据已撤销。')
  } finally {
    await fixture.dispose()
  }
})
