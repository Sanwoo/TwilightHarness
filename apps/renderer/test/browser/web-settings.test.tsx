import { act } from 'react'
import { expect, test } from 'vitest'
import { toast } from 'sonner'
import { page } from 'vitest/browser'
import { AppToaster } from '../../src/app/app-toaster.tsx'
import type { WebSearchConfig, WebSettings } from '@workspace/shared/capabilities'
import type { DesktopBridge } from '@workspace/shared/shell'
import { useLocalView } from '../../src/app/local-state.ts'
import { localQueries, localQueryKey } from '../../src/app/query-client.ts'
import { WebSettingsPanel } from '../../src/settings/web-settings.tsx'
import { settleBrowserTest, mountBrowserTest } from './fixture.tsx'
import '../../src/styles/globals.css'

const scope = { scopeId: 'web-settings-scope', generation: 'one' }

const view = (config: WebSearchConfig, revision = 1, hasKey = false, overrides: Partial<WebSettings> = {}): WebSettings => ({
  revision,
  config,
  hasKey,
  ready: true,
  activeMode: config.kind === 'keyless' ? 'keyless' : 'own',
  reason: null,
  ...overrides,
})

const renderSettings = (fixture: ReturnType<typeof mountBrowserTest>): Promise<void> =>
  settleBrowserTest(() => {
    useLocalView.setState({ snapshot: null })
    fixture.root.render(
      <>
        <WebSettingsPanel {...scope} />
        <AppToaster />
      </>,
    )
  })

const chooseService = async (name: string): Promise<void> => {
  await act(async () => {
    await page.getByRole('combobox', { name: '搜索服务', exact: true }).click()
  })
  await act(async () => {
    await page.getByRole('option', { name, exact: true }).click()
  })
  await settleBrowserTest()
  await expect.poll(() => document.querySelector('[data-slot="select-content"]')).toBeNull()
}

const expectNoSessionOrReferenceControls = (container: HTMLElement): void => {
  expect(container.querySelector('#web-memory')).toBeNull()
  expect(container.querySelector('#web-key-ref')).toBeNull()
  expect(container.textContent).not.toContain('仅本次会话')
  expect(container.textContent).not.toContain('API Key 引用')
  expect(container.textContent).not.toContain('系统安全存储')
  expect(container.textContent).not.toContain('API Key 只保存在本机')
}

test('web search page defaults to a service select and expands fields for the selected service', async (): Promise<void> => {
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
    await renderSettings(fixture)
    await expect.element(page.getByRole('combobox', { name: '搜索服务', exact: true })).toHaveTextContent('免费搜索（默认）')
    expect(fixture.container.querySelector('[role="dialog"]')).toBeNull()
    expect(fixture.container.querySelector('.settings-list')).toBeNull()
    const saveButton = fixture.container.querySelector<HTMLButtonElement>('button[type="submit"]')!
    expect(saveButton.textContent?.trim()).toBe('保存')
    expect(saveButton.matches(':disabled')).toBe(true)
    expect([...fixture.container.querySelectorAll('.settings-form-actions button')].map((button) => button.textContent?.trim())).toEqual(['保存'])
    expect([...fixture.container.querySelectorAll('button')].map((button) => button.textContent?.trim())).not.toContain('取消')
    expect(fixture.container.querySelector('input')).toBeNull()
    expect(fixture.container.querySelector('.settings-details')).toBeNull()
    expect(fixture.container.querySelector('.settings-item-row .settings-row-name')?.textContent).toBe('搜索服务')
    expect(fixture.container.querySelector('.settings-item-row #web-service')).not.toBeNull()
    expect(fixture.container.textContent).not.toContain('免费默认可用')
    expect(fixture.container.textContent).not.toContain('默认搜索，无需 API Key')
    expectNoSessionOrReferenceControls(fixture.container)

    await act(async () => {
      await page.getByRole('combobox', { name: '搜索服务', exact: true }).click()
    })
    await expect.element(page.getByText('默认', { exact: true })).toBeVisible()
    await expect.element(page.getByText('官方模型搜索', { exact: true })).toBeVisible()
    await expect.element(page.getByText('自备搜索接口', { exact: true })).toBeVisible()
    await expect.element(page.getByText('第三方搜索 API', { exact: true })).toBeVisible()
    await act(async () => {
      await page.getByRole('option', { name: 'Anthropic 官方搜索', exact: true }).click()
    })
    await settleBrowserTest()
    await expect.poll(() => document.querySelector('[data-slot="select-content"]')).toBeNull()
    await expect.element(page.getByLabelText('搜索模型', { exact: true })).toBeVisible()
    await expect.element(page.getByLabelText('API Key', { exact: true })).toBeVisible()
    await expect.element(page.getByText('需使用支持 hosted web_search 的模型。', { exact: true })).toBeVisible()
    expect(fixture.container.querySelector('#web-url')).toBeNull()
    expect(fixture.container.querySelector<HTMLInputElement>('#web-model')?.value).toBe('claude-haiku-4-5')
    expect(fixture.container.querySelector<HTMLButtonElement>('button[type="submit"]')!.matches(':disabled')).toBe(false)
    expectNoSessionOrReferenceControls(fixture.container)
    expect(fixture.container.querySelector('.settings-details')).toBeNull()
    expect(fixture.container.textContent).not.toContain('高级选项')
    expect(fixture.container.querySelector('#web-tokens')).toBeNull()
    expect(fixture.container.querySelector('#web-uses')).toBeNull()
    expect(fixture.container.querySelector('#web-key-ref')).toBeNull()
    await act(async () => {
      await page.getByLabelText('搜索模型', { exact: true }).fill('claude-search-test')
      await page.getByLabelText('API Key', { exact: true }).fill('own-key')
    })
    await act(async () => {
      fixture.container.querySelector('form')!.requestSubmit()
    })
    await settleBrowserTest()
    expect(saves).toHaveLength(1)
    expect(saves[0]?.config).toMatchObject({ kind: 'anthropic-messages', baseURL: 'https://api.anthropic.com/v1', model: 'claude-search-test' })
    expect(saves[0]?.key).toBe('own-key')
    expect('persistence' in saves[0]!).toBe(false)
    await expect.element(page.getByRole('combobox', { name: '搜索服务', exact: true })).toHaveTextContent('Anthropic 官方搜索')
    expect(fixture.container.textContent).toContain('网页检索配置已保存。')
  } finally {
    await fixture.dispose()
  }
})

test('web search page reports automatic fallback to free search and keeps the saved reason', async (): Promise<void> => {
  const saved = view({ kind: 'exa', credentialRef: 'EXA_API_KEY' }, 1, false, {
    activeMode: 'keyless',
    reason: '自备搜索不可用，当前使用免费搜索：未配置可用搜索凭据。',
  })
  const fixture = mountBrowserTest({ getWebSettings: async () => saved })
  try {
    await renderSettings(fixture)
    await expect.element(page.getByRole('combobox', { name: '搜索服务', exact: true })).toHaveTextContent('Exa API')
    expect(fixture.container.textContent).toContain('自备搜索不可用，当前使用免费搜索：未配置可用搜索凭据。')
    expect(fixture.container.textContent).not.toContain('免费默认可用')
    expect([...fixture.container.querySelectorAll('.settings-form-actions button')].map((button) => button.textContent?.trim())).toEqual(['保存'])
    await expect.element(page.getByLabelText('API Key', { exact: true })).toBeVisible()
    expect(fixture.container.querySelector('#web-url')).toBeNull()
    expect(fixture.container.querySelector('.settings-details')).toBeNull()
    expectNoSessionOrReferenceControls(fixture.container)
  } finally {
    await fixture.dispose()
  }
})

test('switching the search service presents matching fields and resets draft values', async (): Promise<void> => {
  const fixture = mountBrowserTest({ getWebSettings: async () => view({ kind: 'keyless' }) })
  try {
    await renderSettings(fixture)
    await chooseService('自定义 HTTP 搜索服务')
    await expect.element(page.getByLabelText('搜索服务 URL', { exact: true })).toBeVisible()
    await expect.element(page.getByLabelText('认证方式', { exact: true })).toBeVisible()
    await expect.element(page.getByLabelText('API Key', { exact: true })).toBeVisible()
    expect(fixture.container.querySelector('.settings-details')).toBeNull()
    expectNoSessionOrReferenceControls(fixture.container)
    expect(fixture.container.querySelector<HTMLInputElement>('#web-endpoint')?.value).toBe('')
    expect(fixture.container.querySelector<HTMLInputElement>('#web-endpoint')?.placeholder).toBe('https://your-search.example.com/search')
    expect(fixture.container.querySelector<HTMLInputElement>('#web-endpoint')?.required).toBe(true)
    await act(async () => {
      await page.getByLabelText('搜索服务 URL', { exact: true }).fill('https://draft.example/search')
      await page.getByLabelText('API Key', { exact: true }).fill('draft-key')
    })

    await chooseService('Exa API')
    expect(fixture.container.querySelector('#web-endpoint')).toBeNull()
    expect(fixture.container.querySelector('#web-auth')).toBeNull()
    expect(fixture.container.querySelector('.settings-details')).toBeNull()
    expect(fixture.container.querySelector<HTMLInputElement>('#web-key')?.value).toBe('')
    expectNoSessionOrReferenceControls(fixture.container)

    await chooseService('Anthropic 官方搜索')
    expect(fixture.container.querySelector('#web-url')).toBeNull()
    expect(fixture.container.querySelector<HTMLInputElement>('#web-model')?.value).toBe('claude-haiku-4-5')
    expect(fixture.container.querySelector<HTMLInputElement>('#web-key')?.value).toBe('')
    expect(fixture.container.querySelector('.settings-details')).toBeNull()
    expect(fixture.container.querySelector('#web-uses')).toBeNull()
    expectNoSessionOrReferenceControls(fixture.container)

    await chooseService('OpenAI 官方搜索')
    expect(fixture.container.querySelector('#web-url')).toBeNull()
    expect(fixture.container.querySelector<HTMLInputElement>('#web-model')?.value).toBe('gpt-6-luna')
    expect(fixture.container.querySelector('.settings-details')).toBeNull()
    expect(fixture.container.querySelector('#web-tokens')).toBeNull()
    expect(fixture.container.querySelector('#web-uses')).toBeNull()
    expectNoSessionOrReferenceControls(fixture.container)

    await chooseService('免费搜索（默认）')
    expect(fixture.container.querySelector('input')).toBeNull()
    expect(fixture.container.querySelector('.settings-details')).toBeNull()
    expect(fixture.container.textContent).not.toContain('默认搜索，无需 API Key')
    expect(fixture.container.querySelector<HTMLButtonElement>('button[type="submit"]')!.matches(':disabled')).toBe(true)
    expectNoSessionOrReferenceControls(fixture.container)
  } finally {
    await fixture.dispose()
  }
})

test('switching away and back to the saved service restores the saved configuration', async (): Promise<void> => {
  const saved = view(
    {
      kind: 'anthropic-messages',
      baseURL: 'https://saved.example/v1',
      credentialRef: 'ANTHROPIC_API_KEY',
      model: 'saved-model',
      maxTokens: 2048,
      maxUses: 7,
    },
    3,
    true,
  )
  const fixture = mountBrowserTest({ getWebSettings: async () => saved })
  try {
    await renderSettings(fixture)
    const saveButton = (): HTMLButtonElement => fixture.container.querySelector<HTMLButtonElement>('button[type="submit"]')!
    expect(saveButton().matches(':disabled')).toBe(true)
    await chooseService('Exa API')
    expect(fixture.container.querySelector('#web-url')).toBeNull()
    expect(fixture.container.querySelector<HTMLInputElement>('#web-key')?.value).toBe('')
    await act(async () => {
      await page.getByLabelText('API Key', { exact: true }).fill('draft-key')
    })
    expect(saveButton().matches(':disabled')).toBe(false)

    await chooseService('Anthropic 官方搜索')
    expect(fixture.container.querySelector('#web-url')).toBeNull()
    expect(fixture.container.querySelector<HTMLInputElement>('#web-model')?.value).toBe('saved-model')
    expect(fixture.container.querySelector('.settings-details')).toBeNull()
    expect(fixture.container.querySelector('#web-tokens')).toBeNull()
    expect(fixture.container.querySelector('#web-uses')).toBeNull()
    expect(fixture.container.querySelector<HTMLInputElement>('#web-key')?.value).toBe('')
    expect(fixture.container.querySelector<HTMLInputElement>('#web-key')?.placeholder).toBe('留空保留已保存的 Key')
    expect(saveButton().matches(':disabled')).toBe(true)
  } finally {
    await fixture.dispose()
  }
})

test('switching back to free search saves keyless config and restores free status', async (): Promise<void> => {
  let saved = view({ kind: 'exa', credentialRef: 'EXA_API_KEY' }, 1, true)
  const saves: Parameters<DesktopBridge['saveWebSettings']>[0][] = []
  const fixture = mountBrowserTest({
    getWebSettings: async () => saved,
    saveWebSettings: async (input) => {
      saves.push(input)
      saved = view(input.config, saved.revision + 1, false)
      return saved
    },
  })
  try {
    await renderSettings(fixture)
    expect(fixture.container.querySelector<HTMLButtonElement>('button[type="submit"]')!.matches(':disabled')).toBe(true)
    await chooseService('免费搜索（默认）')
    expect(fixture.container.querySelector('input')).toBeNull()
    await act(async () => {
      fixture.container.querySelector('form')!.requestSubmit()
    })
    await settleBrowserTest()
    expect(saves).toHaveLength(1)
    expect(saves[0]?.config).toEqual({ kind: 'keyless' })
    expect(saves[0]?.key).toBeUndefined()
    expect('persistence' in saves[0]!).toBe(false)
    await expect.element(page.getByRole('combobox', { name: '搜索服务', exact: true })).toHaveTextContent('免费搜索（默认）')
    expect(fixture.container.textContent).not.toContain('免费默认可用')
    expect(fixture.container.textContent).toContain('网页检索配置已保存。')
  } finally {
    await fixture.dispose()
  }
})

test('draft conflicts stay visible on the page and reload returns to the latest saved config', async (): Promise<void> => {
  const saved = view({ kind: 'keyless' })
  const fixture = mountBrowserTest({ getWebSettings: async () => saved })
  try {
    await renderSettings(fixture)
    await chooseService('Exa API')
    await act(async () => {
      await page.getByLabelText('API Key', { exact: true }).fill('draft-key')
    })
    await settleBrowserTest(() => {
      localQueries.setQueryData(localQueryKey('web-settings', scope), view({ kind: 'exa', credentialRef: 'EXA_API_KEY' }, 2, true))
    })
    expect(fixture.container.textContent).toContain('已保存版本发生变化')
    await act(async () => {
      await page.getByRole('button', { name: '保留修改并采用最新版本', exact: true }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.textContent).not.toContain('已保存版本发生变化')
    expect(fixture.container.querySelector<HTMLInputElement>('#web-key')?.placeholder).toBe('留空保留已保存的 Key')
    expect(fixture.container.querySelector<HTMLButtonElement>('button[type="submit"]')!.matches(':disabled')).toBe(false)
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
    await renderSettings(fixture)
    await expect.element(page.getByLabelText('API Key', { exact: true })).toBeVisible()
    expect(fixture.container.querySelector<HTMLInputElement>('#web-key')?.placeholder).toBe('留空保留已保存的 Key')
    expect(fixture.container.querySelector('.settings-details')).toBeNull()
    expectNoSessionOrReferenceControls(fixture.container)
    await act(async () => {
      await page.getByLabelText('搜索服务 URL', { exact: true }).fill('https://new.example/search')
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector<HTMLInputElement>('#web-key')?.placeholder).toBe('输入 API Key')
    await act(async () => {
      await page.getByRole('combobox', { name: '认证方式' }).click()
    })
    await act(async () => {
      await page.getByRole('option', { name: '无认证', exact: true }).click()
    })
    await settleBrowserTest()
    await expect.poll(() => document.querySelector('[data-slot="select-content"]')).toBeNull()
    expect(fixture.container.querySelector('#web-key')).toBeNull()
    expect(fixture.container.querySelector('#web-memory')).toBeNull()
    expect(fixture.container.querySelector('.settings-details')).toBeNull()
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
    expect('persistence' in saves.at(-1)!).toBe(false)
  } finally {
    await fixture.dispose()
  }
})

test('save stays disabled until the selected service or configuration changes', async (): Promise<void> => {
  const fixture = mountBrowserTest({ getWebSettings: async () => view({ kind: 'keyless' }) })
  try {
    await renderSettings(fixture)
    const saveButton = (): HTMLButtonElement => fixture.container.querySelector<HTMLButtonElement>('button[type="submit"]')!
    expect(saveButton().matches(':disabled')).toBe(true)
    await chooseService('自定义 HTTP 搜索服务')
    expect(saveButton().matches(':disabled')).toBe(false)
    await chooseService('免费搜索（默认）')
    expect(saveButton().matches(':disabled')).toBe(true)
    await chooseService('Exa API')
    expect(saveButton().matches(':disabled')).toBe(false)
    await act(async () => {
      await page.getByLabelText('API Key', { exact: true }).fill('draft-key')
    })
    expect(saveButton().matches(':disabled')).toBe(false)
  } finally {
    await fixture.dispose()
  }
})

test('save failures and successful retries report through toasts while the form stays free of inline errors', async (): Promise<void> => {
  let saved = view({ kind: 'keyless' })
  let fail = true
  const fixture = mountBrowserTest({
    getWebSettings: async () => saved,
    saveWebSettings: async (input) => {
      if (fail) throw new Error('存储不可用')
      saved = { ...view(input.config, saved.revision + 1), hasKey: Boolean(input.key) }
      return saved
    },
  })
  try {
    await renderSettings(fixture)
    await chooseService('Exa API')
    await act(async () => {
      await page.getByLabelText('API Key', { exact: true }).fill('retry-key')
    })
    const form = fixture.container.querySelector('form')!
    await act(async () => {
      form.requestSubmit()
    })
    await settleBrowserTest()
    await expect.poll(() => document.querySelector('[data-sonner-toast][data-type="error"]')?.textContent ?? '').toContain('存储不可用')
    expect(form.textContent).not.toContain('存储不可用')
    expect(form.querySelector('[role="alert"]')).toBeNull()
    await expect.element(page.getByRole('combobox', { name: '搜索服务', exact: true })).toHaveTextContent('Exa API')
    expect(fixture.container.textContent).not.toContain('免费默认可用')

    fail = false
    await act(async () => {
      form.requestSubmit()
    })
    await settleBrowserTest()
    await expect.poll(() => document.querySelector('[data-sonner-toast][data-type="success"]')?.textContent ?? '').toContain('网页检索配置已保存。')
    await expect.poll(() => document.querySelector('[data-sonner-toast][data-type="error"]')).toBeNull()
    expect(form.textContent).not.toContain('存储不可用')
    expect(form.textContent).not.toContain('网页检索配置已保存。')
  } finally {
    toast.dismiss()
    await fixture.dispose()
  }
})

test('saving web settings disables inline controls while the transaction is pending', async (): Promise<void> => {
  const saved = view({ kind: 'anthropic-messages', baseURL: 'https://api.anthropic.com/v1', credentialRef: 'ANTHROPIC_API_KEY', model: 'claude-haiku-4-5', maxTokens: 4096, maxUses: 5 })
  const pending = Promise.withResolvers<WebSettings>()
  let pendingResult: WebSettings | null = null
  const fixture = mountBrowserTest({
    getWebSettings: async () => saved,
    saveWebSettings: async (input) => {
      pendingResult = { ...view(input.config, saved.revision + 1), hasKey: Boolean(input.key) }
      return pending.promise
    },
  })
  try {
    await renderSettings(fixture)
    await act(async () => {
      await page.getByLabelText('API Key', { exact: true }).fill('pending-key')
    })
    await act(async () => {
      fixture.container.querySelector('form')!.requestSubmit()
    })
    await settleBrowserTest()
    const saveButton = [...fixture.container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim() === '正在保存…')!
    expect(saveButton.matches(':disabled')).toBe(true)
    expect(fixture.container.querySelector<HTMLButtonElement>('#web-service')!.matches(':disabled')).toBe(true)
    expect(fixture.container.querySelector<HTMLInputElement>('#web-model')!.matches(':disabled')).toBe(true)
    expect(fixture.container.querySelector<HTMLInputElement>('#web-key')!.matches(':disabled')).toBe(true)
    await settleBrowserTest(() => pending.resolve(pendingResult!))
    await settleBrowserTest()
    expect(fixture.container.textContent).toContain('网页检索配置已保存。')
    expect(fixture.container.querySelector<HTMLButtonElement>('button[type="submit"]')!.matches(':disabled')).toBe(true)
  } finally {
    await fixture.dispose()
  }
})

test('official OpenAI search saves the default official endpoint, model and key', async (): Promise<void> => {
  let saved = view({ kind: 'keyless' })
  const saves: Parameters<DesktopBridge['saveWebSettings']>[0][] = []
  const fixture = mountBrowserTest({
    getWebSettings: async () => saved,
    saveWebSettings: async (input) => {
      saves.push(input)
      saved = view(input.config, saved.revision + 1, Boolean(input.key))
      return saved
    },
  })
  try {
    await renderSettings(fixture)
    await chooseService('OpenAI 官方搜索')
    expect(fixture.container.querySelector('#web-base-url')).toBeNull()
    expect(fixture.container.querySelector<HTMLInputElement>('#web-model')?.value).toBe('gpt-6-luna')
    await act(async () => {
      await page.getByLabelText('API Key', { exact: true }).fill('openai-key')
      fixture.container.querySelector('form')!.requestSubmit()
    })
    await settleBrowserTest()
    expect(saves).toHaveLength(1)
    expect(saves[0]?.config).toEqual({
      kind: 'openai-responses',
      baseURL: 'https://api.openai.com/v1',
      credentialRef: 'OPENAI_API_KEY',
      model: 'gpt-6-luna',
      maxTokens: 4096,
    })
    expect(saves[0]?.key).toBe('openai-key')
    expect(fixture.container.textContent).toContain('网页检索配置已保存。')
    expect(fixture.container.querySelector('button.settings-danger-link')).not.toBeNull()
  } finally {
    toast.dismiss()
    await fixture.dispose()
  }
})

test('third-party search saves its API key and shows the revoke action', async (): Promise<void> => {
  let saved = view({ kind: 'keyless' })
  const saves: Parameters<DesktopBridge['saveWebSettings']>[0][] = []
  const fixture = mountBrowserTest({
    getWebSettings: async () => saved,
    saveWebSettings: async (input) => {
      saves.push(input)
      saved = view(input.config, saved.revision + 1, Boolean(input.key))
      return saved
    },
  })
  try {
    await renderSettings(fixture)
    await chooseService('Exa API')
    await act(async () => {
      await page.getByLabelText('API Key', { exact: true }).fill('exa-key')
      fixture.container.querySelector('form')!.requestSubmit()
    })
    await settleBrowserTest()
    expect(saves).toHaveLength(1)
    expect(saves[0]?.config).toEqual({ kind: 'exa', credentialRef: 'EXA_API_KEY' })
    expect(saves[0]?.key).toBe('exa-key')
    expect(fixture.container.querySelector('button.settings-danger-link')).not.toBeNull()
  } finally {
    toast.dismiss()
    await fixture.dispose()
  }
})

test('legacy official search with a custom endpoint exposes Base URL and can restore the official endpoint', async (): Promise<void> => {
  let saved = view({ kind: 'openai-responses', baseURL: 'https://legacy.invalid/v1', credentialRef: 'OPENAI_API_KEY', model: 'legacy-model', maxTokens: 4096 }, 1, true)
  const saves: Parameters<DesktopBridge['saveWebSettings']>[0][] = []
  const fixture = mountBrowserTest({
    getWebSettings: async () => saved,
    saveWebSettings: async (input) => {
      saves.push(input)
      saved = view(input.config, saved.revision + 1, Boolean(input.key))
      return saved
    },
  })
  try {
    await renderSettings(fixture)
    expect(fixture.container.querySelector<HTMLInputElement>('#web-base-url')?.value).toBe('https://legacy.invalid/v1')
    await expect.element(page.getByRole('button', { name: '恢复官方端点', exact: true })).toBeVisible()
    expect(fixture.container.querySelector('#web-url')).toBeNull()
    await act(async () => {
      await page.getByLabelText('搜索模型', { exact: true }).fill('legacy-model-2')
      fixture.container.querySelector('form')!.requestSubmit()
    })
    await settleBrowserTest()
    expect(saves).toHaveLength(1)
    expect(saves[0]?.config).toMatchObject({ kind: 'openai-responses', baseURL: 'https://legacy.invalid/v1', model: 'legacy-model-2' })
    expect(fixture.container.querySelector<HTMLInputElement>('#web-base-url')?.value).toBe('https://legacy.invalid/v1')

    await act(async () => {
      await page.getByRole('button', { name: '恢复官方端点', exact: true }).click()
    })
    expect(fixture.container.querySelector('#web-base-url')).toBeNull()
    expect(fixture.container.querySelector<HTMLButtonElement>('button[type="submit"]')!.matches(':disabled')).toBe(false)
    await act(async () => {
      fixture.container.querySelector('form')!.requestSubmit()
    })
    await settleBrowserTest()
    expect(saves).toHaveLength(2)
    expect(saves[1]?.config).toMatchObject({ kind: 'openai-responses', baseURL: 'https://api.openai.com/v1', model: 'legacy-model-2' })
  } finally {
    toast.dismiss()
    await fixture.dispose()
  }
})

test('revoke action visibility follows saved credentials even when the draft switches to free search', async (): Promise<void> => {
  let saved = view({ kind: 'exa', credentialRef: 'EXA_API_KEY' }, 1, true)
  const saves: Parameters<DesktopBridge['saveWebSettings']>[0][] = []
  const fixture = mountBrowserTest({
    getWebSettings: async () => saved,
    saveWebSettings: async (input) => {
      saves.push(input)
      saved = view(input.config, saved.revision + 1, false)
      return saved
    },
  })
  try {
    await renderSettings(fixture)
    expect(fixture.container.querySelector('button.settings-danger-link')).not.toBeNull()
    await chooseService('免费搜索（默认）')
    const clearButton = fixture.container.querySelector<HTMLButtonElement>('button.settings-danger-link')
    expect(clearButton).not.toBeNull()
    await act(async () => {
      await clearButton!.click()
    })
    await settleBrowserTest()
    expect(saves).toHaveLength(1)
    expect(saves[0]).toMatchObject({ clearKey: true, config: { kind: 'exa', credentialRef: 'EXA_API_KEY' } })
    expect(fixture.container.querySelector('button.settings-danger-link')).toBeNull()
  } finally {
    toast.dismiss()
    await fixture.dispose()
  }
})

test('web settings clear credentials through the main confirmation without an extra renderer dialog or discarding drafts', async (): Promise<void> => {
  let saved = view({ kind: 'custom-http', baseURL: 'https://search.example/query', credentialRef: 'CUSTOM_SEARCH_API_KEY', auth: 'bearer' }, 1, true)
  const saves: Parameters<DesktopBridge['saveWebSettings']>[0][] = []
  const fixture = mountBrowserTest({
    getWebSettings: async () => saved,
    saveWebSettings: async (input) => {
      saves.push(input)
      saved = view(input.config, saved.revision + 1, Boolean(input.key))
      return saved
    },
  })
  try {
    await renderSettings(fixture)
    const actions = fixture.container.querySelector<HTMLElement>('.settings-form-actions')!
    const clearButton = actions.querySelector<HTMLButtonElement>('button.settings-danger-link')!
    expect(clearButton.textContent?.trim()).toBe('撤销搜索凭据…')
    expect(fixture.container.querySelector('.settings-danger-zone')).toBeNull()
    expect([...actions.querySelectorAll('button')].map((button) => button.textContent?.trim())).toEqual(['撤销搜索凭据…', '保存'])
    await act(async () => {
      await page.getByLabelText('搜索服务 URL', { exact: true }).fill('https://unsaved.example/search')
      await clearButton.click()
    })
    await settleBrowserTest()
    expect(saves).toHaveLength(1)
    expect(saves[0]).toMatchObject({ clearKey: true, config: { kind: 'custom-http', baseURL: 'https://search.example/query' } })
    expect('persistence' in saves[0]!).toBe(false)
    const panelText = fixture.container.querySelector('section[aria-label="网页检索设置"]')?.textContent ?? ''
    expect(panelText).not.toContain('搜索凭据已撤销。')
    await expect.poll(() => document.body.textContent).toContain('搜索凭据已撤销。')
    expect(fixture.container.querySelector('.settings-danger-link')).toBeNull()
    expect(fixture.container.textContent).not.toContain('已保存版本发生变化')
    expect(fixture.container.querySelector<HTMLInputElement>('#web-endpoint')?.value).toBe('https://unsaved.example/search')
    expect(fixture.container.querySelector<HTMLButtonElement>('button[type="submit"]')!.matches(':disabled')).toBe(false)

    await act(async () => {
      fixture.container.querySelector('form')!.requestSubmit()
    })
    await settleBrowserTest()
    expect(saves).toHaveLength(2)
    expect(saves[1]).toMatchObject({ expectedRevision: 2, config: { baseURL: 'https://unsaved.example/search' } })
  } finally {
    toast.dismiss()
    await fixture.dispose()
  }
})

test('draft conflicts disable both credential revocation and save and reject form submission', async (): Promise<void> => {
  const saved = view({ kind: 'exa', credentialRef: 'EXA_API_KEY' }, 1, true)
  const saves: Parameters<DesktopBridge['saveWebSettings']>[0][] = []
  const fixture = mountBrowserTest({
    getWebSettings: async () => saved,
    saveWebSettings: async (input) => {
      saves.push(input)
      return { ...view(input.config, saved.revision + 1), hasKey: Boolean(input.key) }
    },
  })
  try {
    await renderSettings(fixture)
    const clearButton = (): HTMLButtonElement | null => fixture.container.querySelector<HTMLButtonElement>('button.settings-danger-link')
    const saveButton = (): HTMLButtonElement => fixture.container.querySelector<HTMLButtonElement>('button[type="submit"]')!
    expect(clearButton()?.matches(':disabled')).toBe(false)
    await chooseService('免费搜索（默认）')
    expect(saveButton().matches(':disabled')).toBe(false)
    await settleBrowserTest(() => {
      localQueries.setQueryData(localQueryKey('web-settings', scope), view({ kind: 'exa', credentialRef: 'EXA_API_KEY' }, 2, true))
    })
    expect(fixture.container.textContent).toContain('已保存版本发生变化')
    expect(clearButton()?.matches(':disabled')).toBe(true)
    expect(saveButton().matches(':disabled')).toBe(true)
    await act(async () => {
      fixture.container.querySelector('form')!.requestSubmit()
    })
    await settleBrowserTest()
    expect(saves).toHaveLength(0)
    await act(async () => {
      await page.getByRole('button', { name: '保留修改并采用最新版本', exact: true }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.textContent).not.toContain('已保存版本发生变化')
    expect(clearButton()?.matches(':disabled')).toBe(false)
    expect(saveButton().matches(':disabled')).toBe(false)
  } finally {
    await fixture.dispose()
  }
})

test('initial web settings read failures can be retried in place', async (): Promise<void> => {
  let reads = 0
  const saved = view({ kind: 'keyless' })
  const fixture = mountBrowserTest({
    getWebSettings: async () => {
      if (++reads === 1) throw new Error('Offline')
      return saved
    },
  })
  try {
    await renderSettings(fixture)
    expect(fixture.container.textContent).toContain('网页检索配置读取失败：Offline')
    expect([...fixture.container.querySelectorAll('button')].map((button) => button.textContent?.trim())).toEqual(['重新读取'])
    await act(async () => {
      await page.getByRole('button', { name: '重新读取', exact: true }).click()
    })
    await settleBrowserTest()
    expect(reads).toBe(2)
    expect(fixture.container.textContent).not.toContain('网页检索配置读取失败')
    await expect.element(page.getByRole('combobox', { name: '搜索服务', exact: true })).toHaveTextContent('免费搜索（默认）')
  } finally {
    await fixture.dispose()
  }
})
