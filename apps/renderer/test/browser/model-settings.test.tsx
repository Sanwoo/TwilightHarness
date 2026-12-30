import { act, type ReactElement } from 'react'
import { MemoryRouter } from 'react-router'
import { expect, test } from 'vitest'
import { toast } from 'sonner'
import { page, userEvent } from 'vitest/browser'
import type { ModelSelection } from '@workspace/shared/capabilities'
import { defaultPreferences, type DesktopBridge, type LocalSnapshot } from '@workspace/shared/shell'
import { Toaster } from '@workspace/ui/components/sonner'
import { useLocalView } from '../../src/app/local-state.ts'
import { ModelPicker } from '../../src/settings/model-picker.tsx'
import { ModelSettings } from '../../src/settings/model-settings.tsx'
import { mountBrowserTest, settleBrowserTest } from './fixture.tsx'
import '../../src/styles/globals.css'

const local: LocalSnapshot = {
  scopeId: 'model-settings-test',
  generation: 'one',
  version: 1,
  revision: 1,
  sequence: 0,
  projects: [],
  protectedStorage: false,
  models: {
    selection: { provider: 'anthropic', model: 'claude' },
    providers: [
      {
        id: 'anthropic',
        name: 'Anthropic',
        baseURL: 'https://api.anthropic.com/v1',
        api: 'anthropic-messages',
        hasKey: true,
        models: [
          {
            id: 'claude',
            name: 'Claude',
            contextWindow: 200000,
            maxTokens: 8192,
            input: ['text', 'image'],
            reasoning: true,
          },
        ],
        catalog: {
          revision: 1,
          status: 'ready',
          updatedAt: 1,
          error: null,
          models: [{ id: 'claude', name: 'Claude', contextWindow: 200000, maxTokens: 8192, input: ['text', 'image'], reasoning: true }],
        },
      },
    ],
  },
  executionSettings: { revision: 1, settings: { maxActiveSubagents: 8, maxDepth: 1 } },
}

const notUsedBridge = {
  getModelCatalog: async (): Promise<never> => {
    throw new Error('not used')
  },
  discoverModels: async (): Promise<string[]> => [],
}

const pickerSnapshot: LocalSnapshot = {
  ...local,
  models: {
    selection: { provider: 'openai', model: 'gpt' },
    providers: [
      {
        id: 'openai',
        name: 'OpenAI',
        baseURL: 'https://api.openai.com/v1',
        api: 'openai-responses',
        hasKey: true,
        models: [],
        catalog: {
          revision: 1,
          status: 'ready',
          updatedAt: 1,
          error: null,
          models: [
            { id: 'gpt', name: 'GPT', contextWindow: 128000, maxTokens: 8192, input: ['text'], reasoning: false },
            { id: 'o3', name: 'o3', contextWindow: 128000, maxTokens: 8192, input: ['text'], reasoning: true },
          ],
        },
      },
      {
        id: 'anthropic',
        name: 'Anthropic',
        baseURL: 'https://api.anthropic.com/v1',
        api: 'anthropic-messages',
        hasKey: true,
        models: [],
        catalog: {
          revision: 1,
          status: 'ready',
          updatedAt: 1,
          error: null,
          models: [{ id: 'claude', name: 'Claude', contextWindow: 200000, maxTokens: 8192, input: ['text'], reasoning: true }],
        },
      },
    ],
  },
}

const customModels: LocalSnapshot = {
  ...local,
  scopeId: 'model-settings-custom-models',
  models: {
    selection: null,
    providers: [
      {
        ...local.models.providers[0]!,
        id: 'local-compatible',
        name: '本地兼容',
        baseURL: 'https://local.example.test/v1',
        api: 'openai-completions',
      },
    ],
  },
}

const settingsView = (snapshot: LocalSnapshot): ReactElement => <ModelSettings snapshot={snapshot} busy={false} />
const pickerView = (): ReactElement => <ModelPicker />
const renderView = (fixture: ReturnType<typeof mountBrowserTest>, snapshot: LocalSnapshot, view: (snapshot: LocalSnapshot) => ReactElement): Promise<void> => {
  toast.dismiss()
  return settleBrowserTest(() => {
    useLocalView.setState({ snapshot })
    fixture.root.render(
      <>
        <MemoryRouter>{view(snapshot)}</MemoryRouter>
        <Toaster />
      </>,
    )
  })
}

const dialog = (): HTMLElement => {
  const node = document.querySelector<HTMLElement>('[role="dialog"]')
  if (!node) throw new Error('模型设置对话框尚未打开')
  return node
}

const toastText = (fixture: ReturnType<typeof mountBrowserTest>): string =>
  [...fixture.container.ownerDocument.querySelectorAll<HTMLElement>('[data-sonner-toast]')].map((node) => node.textContent ?? '').join('\n')

const confirmDialog = (): HTMLElement => {
  const node = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].at(-1)
  if (!node) throw new Error('删除确认对话框尚未打开')
  return node
}

const clickIn = async (root: ParentNode, name: string): Promise<void> => {
  const button = [...root.querySelectorAll<HTMLButtonElement>('button')].find((node) => node.textContent?.trim() === name)
  if (!button) throw new Error(`按钮不存在：${name}`)
  await act(async () => {
    button.click()
  })
  await settleBrowserTest()
}

const openRow = async (pattern: RegExp): Promise<Element> => {
  const row = page.getByRole('button', { name: pattern })
  const element = row.element()
  await act(async () => {
    await row.click()
  })
  await settleBrowserTest()
  return element
}

test('model settings lists common services without a default model row and keeps official provider dialogs key-only', async (): Promise<void> => {
  const fixture = mountBrowserTest(notUsedBridge)
  try {
    await renderView(fixture, local, settingsView)
    await expect.element(page.getByRole('heading', { name: '模型', exact: true })).toBeVisible()
    expect(fixture.container.textContent).not.toContain('默认模型')
    expect(fixture.container.querySelector('.model-default-row')).toBeNull()
    expect(fixture.container.querySelector('.model-picker')).toBeNull()
    expect([...fixture.container.querySelectorAll('button')].some((button) => button.getAttribute('aria-label') === '选择模型')).toBe(false)
    for (const name of ['OpenAI', 'Anthropic', 'DeepSeek', 'OpenRouter']) {
      await expect.element(page.getByRole('button', { name: new RegExp(`^${name} `, 'u') })).toBeVisible()
    }
    await expect.element(page.getByRole('button', { name: /^自定义兼容接口/u })).toBeVisible()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.querySelector('#provider-id')).toBeNull()
    const anthropicRow = page.getByRole('button', { name: /^Anthropic/u })
    expect(anthropicRow.element().textContent).toContain('已连接 · 1 个模型')
    expect([...document.querySelectorAll('button')].some((button) => button.textContent?.trim() === '获取模型列表')).toBe(false)

    const opener = await openRow(/^Anthropic/u)
    await expect.element(page.getByRole('dialog', { name: '编辑 Anthropic', exact: true })).toBeVisible()
    const current = dialog()
    expect(current.contains(document.activeElement)).toBe(true)
    expect(current.querySelector<HTMLInputElement>('#provider-key')!.value).toBe('')
    expect(current.querySelector<HTMLInputElement>('#provider-key')!.placeholder).toBe('留空保留已保存的 Key')
    expect(current.textContent).not.toContain('API Key 会以明文保存在本机配置文件中。')
    expect(current.querySelector('#provider-url')).toBeNull()
    expect(current.querySelector('#provider-api')).toBeNull()
    expect(current.querySelector('.model-provider-extra')).toBeNull()
    expect(current.querySelector('.model-entry-details')).toBeNull()
    expect(current.textContent).not.toContain('高级选项')
    expect(current.querySelector('h3')).toBeNull()
    const actions = current.querySelector('.settings-form-actions')!
    expect(actions.classList.contains('is-end')).toBe(true)
    expect([...actions.querySelectorAll('button')].map((button) => button.textContent?.trim())).toEqual(['取消', '连接'])
    expect([...current.querySelectorAll('button')].some((button) => button.textContent?.trim() === '添加模型')).toBe(false)
    await expect.element(page.getByRole('button', { name: '刷新 Anthropic 模型目录', exact: true })).toBeVisible()
    expect(current.querySelector('#provider-memory')).toBeNull()
    expect([...current.querySelectorAll('button')].some((button) => button.textContent?.trim() === '获取模型列表')).toBe(false)

    await clickIn(current, '取消')
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.activeElement).toBe(opener)

    await openRow(/^OpenAI/u)
    await expect.element(page.getByRole('dialog', { name: '连接 OpenAI', exact: true })).toBeVisible()
    const openai = dialog()
    expect(openai.querySelector<HTMLInputElement>('#provider-key')!.placeholder).toBe('输入 API Key')
    expect(openai.querySelector('#provider-url')).toBeNull()
    expect(openai.querySelector('#provider-api')).toBeNull()
    expect(openai.querySelector('#provider-id')).toBeNull()
    expect(openai.querySelector('#provider-name')).toBeNull()
    expect(openai.querySelector('.model-provider-extra')).toBeNull()
    expect(openai.textContent).not.toContain('高级选项')
    await clickIn(openai, '取消')
  } finally {
    await fixture.dispose()
  }
})

test('editing a saved provider leaves the stored key untouched when the key field stays blank and save closes the dialog', async (): Promise<void> => {
  let current = local
  const writes: Parameters<DesktopBridge['saveModelProvider']>[0][] = []
  const fixture = mountBrowserTest({
    saveModelProvider: async (input) => {
      writes.push(input)
      current = {
        ...current,
        revision: current.revision + 1,
        models: {
          ...current.models,
          providers: current.models.providers.map((provider) =>
            provider.id === input.provider.id ? { ...provider, ...input.provider, hasKey: provider.hasKey || !!input.key, catalog: provider.catalog } : provider,
          ),
        },
      }
      return current.models
    },
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
    getLocalSnapshot: async () => current,
    checkLocalSequence: async () => ({ scopeId: current.scopeId, generation: current.generation, version: 1, sequence: current.sequence, resyncRequired: false }),
    loadUiPreferences: async () => ({ ...current, preferences: defaultPreferences() }),
  })
  try {
    await renderView(fixture, current, settingsView)
    await openRow(/^Anthropic/u)
    await expect.element(page.getByRole('dialog', { name: '编辑 Anthropic', exact: true })).toBeVisible()
    await clickIn(dialog(), '连接')
    expect(writes).toHaveLength(1)
    expect(writes[0]?.provider.id).toBe('anthropic')
    expect(writes[0]?.provider.models).toEqual(local.models.providers[0]!.models)
    expect(writes[0]?.provider.name).toBe('Anthropic')
    expect(writes[0]?.provider.baseURL).toBe('https://api.anthropic.com/v1')
    expect(writes[0]?.provider.api).toBe('anthropic-messages')
    expect('key' in writes[0]!).toBe(false)
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    await expect.element(page.getByRole('heading', { name: '模型', exact: true })).toBeVisible()
    await expect.element(page.getByRole('button', { name: /^Anthropic/u })).toBeVisible()
  } finally {
    await fixture.dispose()
  }
})

test('custom compatible dialog auto-fetches the model listing and hides manual model entry until needed', async (): Promise<void> => {
  const emptyLocal: LocalSnapshot = {
    ...local,
    scopeId: 'model-settings-custom-dialog',
    models: { providers: [], selection: null },
  }
  const discovered: Parameters<DesktopBridge['discoverModels']>[0][] = []
  const fixture = mountBrowserTest({
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
    discoverModels: async (input) => {
      discovered.push(input)
      return ['model-a', 'model-b']
    },
  })
  try {
    await renderView(fixture, emptyLocal, settingsView)
    await openRow(/^自定义兼容接口/u)
    await expect.element(page.getByRole('dialog', { name: '连接 自定义兼容接口', exact: true })).toBeVisible()
    const current = dialog()
    await expect.element(page.getByLabelText('Base URL', { exact: true })).toBeVisible()
    await expect.element(page.getByLabelText('API Key', { exact: true })).toBeVisible()
    expect(current.textContent).not.toContain('API Key 会以明文保存在本机配置文件中。')
    expect(current.querySelectorAll('#provider-url')).toHaveLength(1)
    expect(current.querySelector('#provider-id')).toBeNull()
    const extra = current.querySelector<HTMLElement>('.model-provider-extra')!
    expect(extra).not.toBeNull()
    expect(current.querySelector('.model-advanced')).toBeNull()
    expect(current.textContent).not.toContain('高级选项')
    await expect.element(page.getByRole('combobox', { name: 'API 协议', exact: true })).toHaveTextContent('OpenAI 兼容')
    expect(extra.querySelector('#provider-id')).toBeNull()
    expect(extra.querySelector('#provider-url')).toBeNull()
    expect([...extra.querySelectorAll('[data-slot="field-label"]')].map((label) => label.textContent)).toEqual(['API 协议', '接口名称'])
    expect(extra.querySelector<HTMLInputElement>('#provider-name')!.value).toBe('自定义兼容接口')
    expect(extra.querySelector('.model-manual-models')).toBeNull()
    expect(discovered).toHaveLength(0)

    await act(async () => {
      await page.getByLabelText('Base URL', { exact: true }).fill('https://draft.example.test/v1')
      await page.getByLabelText('API Key', { exact: true }).fill('draft-key')
    })
    await expect.element(page.getByText('已获取 2 个模型：model-a、model-b', { exact: true })).toBeVisible()
    expect(discovered).toHaveLength(1)
    expect(discovered[0]).toMatchObject({
      provider: { id: 'custom', name: '自定义兼容接口', api: 'openai-completions', baseURL: 'https://draft.example.test/v1' },
      key: 'draft-key',
    })
    expect(extra.querySelector('.model-manual-models')).toBeNull()
    await act(async () => {
      await page.getByRole('button', { name: '手动配置模型', exact: true }).click()
    })
    expect(extra.querySelector('.model-manual-models')).not.toBeNull()
    await act(async () => {
      await page.getByLabelText('接口名称', { exact: true }).fill('草稿接口')
      await userEvent.keyboard('{Escape}')
    })
    await settleBrowserTest()
    expect(document.querySelector('[role="dialog"]')).toBeNull()

    await openRow(/^自定义兼容接口/u)
    await expect.element(page.getByRole('dialog', { name: '连接 自定义兼容接口', exact: true })).toBeVisible()
    const reopened = dialog()
    expect(reopened.querySelector<HTMLInputElement>('#provider-url')!.value).toBe('')
    expect(reopened.querySelector<HTMLInputElement>('#provider-key')!.value).toBe('')
    await clickIn(reopened, '取消')
  } finally {
    await fixture.dispose()
  }
})

test('custom discovery requires a new key after endpoint changes, ignores blank keys and trims keys', async (): Promise<void> => {
  const discovered: Parameters<DesktopBridge['discoverModels']>[0][] = []
  const fixture = mountBrowserTest({
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
    discoverModels: async (input) => {
      discovered.push(input)
      return ['fresh-model']
    },
  })
  const waitDiscoveryWindow = async (): Promise<void> => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 550))
    })
    await settleBrowserTest()
  }
  try {
    await renderView(fixture, customModels, settingsView)
    await openRow(/^本地兼容/u)
    await expect.element(page.getByRole('dialog', { name: '编辑 本地兼容', exact: true })).toBeVisible()
    await act(async () => {
      await page.getByLabelText('Base URL', { exact: true }).fill('https://changed.example.test/v1')
    })
    await waitDiscoveryWindow()
    expect(discovered).toHaveLength(0)
    expect(dialog().textContent).toContain('已修改 Base URL 或 API 协议，请输入 API Key 后获取模型列表。')

    await act(async () => {
      await page.getByLabelText('API Key', { exact: true }).fill('   ')
    })
    await waitDiscoveryWindow()
    expect(discovered).toHaveLength(0)

    await act(async () => {
      await page.getByLabelText('API Key', { exact: true }).fill('  fresh-key  ')
    })
    await expect.poll(() => discovered.length, { timeout: 1500 }).toBe(1)
    expect(discovered[0]).toMatchObject({
      provider: { id: 'local-compatible', api: 'openai-completions', baseURL: 'https://changed.example.test/v1' },
      key: 'fresh-key',
    })
    await expect.element(page.getByText('已获取 1 个模型：fresh-model', { exact: true })).toBeVisible()
    await clickIn(dialog(), '取消')

    await openRow(/^本地兼容/u)
    await expect.element(page.getByRole('dialog', { name: '编辑 本地兼容', exact: true })).toBeVisible()
    await waitDiscoveryWindow()
    expect(discovered).toHaveLength(2)
    expect('key' in discovered[1]!).toBe(false)
    await act(async () => {
      await page.getByRole('combobox', { name: 'API 协议', exact: true }).click()
    })
    await act(async () => {
      await page.getByRole('option', { name: 'Anthropic Messages', exact: true }).click()
    })
    await waitDiscoveryWindow()
    expect(discovered).toHaveLength(2)
    expect(dialog().textContent).toContain('已修改 Base URL 或 API 协议，请输入 API Key 后获取模型列表。')
    await clickIn(dialog(), '取消')
  } finally {
    await fixture.dispose()
  }
})

test('manual custom discovery without a key is not canceled by renaming and whitespace keys stay empty', async (): Promise<void> => {
  const emptyLocal: LocalSnapshot = {
    ...local,
    scopeId: 'model-settings-manual-discovery',
    models: { providers: [], selection: null },
  }
  const discovered: Parameters<DesktopBridge['discoverModels']>[0][] = []
  const fixture = mountBrowserTest({
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
    discoverModels: async (input) => {
      discovered.push(input)
      return ['manual-model', 'second-model']
    },
  })
  try {
    await renderView(fixture, emptyLocal, settingsView)
    await openRow(/^自定义兼容接口/u)
    await act(async () => {
      await page.getByLabelText('Base URL', { exact: true }).fill('https://manual.example.test/v1')
    })
    await clickIn(dialog(), '获取模型列表')
    await act(async () => {
      await page.getByLabelText('接口名称', { exact: true }).fill('手动重命名')
    })
    await expect.poll(() => discovered.length, { timeout: 1500 }).toBe(1)
    expect('key' in discovered[0]!).toBe(false)
    await expect.element(page.getByText('已获取 2 个模型：manual-model、second-model', { exact: true })).toBeVisible()
    await clickIn(dialog(), '取消')

    await openRow(/^自定义兼容接口/u)
    await act(async () => {
      await page.getByLabelText('Base URL', { exact: true }).fill('https://blank-key.example.test/v1')
      await page.getByLabelText('API Key', { exact: true }).fill('   ')
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 550))
    })
    await settleBrowserTest()
    expect(discovered).toHaveLength(1)
    expect(dialog().textContent).toContain('填写 API Key 后自动获取模型列表，也可点击“获取模型列表”。')
    await clickIn(dialog(), '获取模型列表')
    await expect.poll(() => discovered.length, { timeout: 1500 }).toBe(2)
    expect('key' in discovered[1]!).toBe(false)

    await act(async () => {
      await page.getByLabelText('API Key', { exact: true }).fill('  trimmed-key  ')
    })
    await expect.poll(() => discovered.length, { timeout: 1500 }).toBe(3)
    expect(discovered[2]).toMatchObject({ provider: { baseURL: 'https://blank-key.example.test/v1' }, key: 'trimmed-key' })
    await clickIn(dialog(), '取消')
  } finally {
    await fixture.dispose()
  }
})

test('custom model discovery failure shows an alert, exposes manual fallback and can retry', async (): Promise<void> => {
  const emptyLocal: LocalSnapshot = {
    ...local,
    scopeId: 'model-settings-custom-discovery-error',
    models: { providers: [], selection: null },
  }
  let calls = 0
  const fixture = mountBrowserTest({
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
    discoverModels: async (): Promise<never> => {
      calls++
      throw new Error('接口不可用')
    },
  })
  try {
    await renderView(fixture, emptyLocal, settingsView)
    await openRow(/^自定义兼容接口/u)
    expect(dialog().querySelector('.model-manual-models')).toBeNull()
    await act(async () => {
      await page.getByLabelText('Base URL', { exact: true }).fill('https://broken.example.test/v1')
      await page.getByLabelText('API Key', { exact: true }).fill('broken-key')
    })
    await expect.element(page.getByText(/获取模型列表失败：/)).toBeVisible()
    expect(calls).toBe(1)
    expect(dialog().querySelector('.model-manual-models')).not.toBeNull()
    await expect.element(page.getByRole('button', { name: '添加模型', exact: true })).toBeVisible()
    await clickIn(dialog(), '重试')
    await expect.poll(() => calls, { timeout: 2000 }).toBeGreaterThan(1)
    await expect.element(page.getByRole('button', { name: '添加模型', exact: true })).toBeVisible()
  } finally {
    await fixture.dispose()
  }
})

test('saved custom services stay distinct from the add-custom entry and still allow a second custom service', async (): Promise<void> => {
  const customProvider = {
    id: 'custom',
    name: '自定义兼容接口',
    baseURL: 'https://first.example.test/v1',
    api: 'openai-completions' as const,
    hasKey: true,
    models: [],
    catalog: { revision: 1, status: 'ready' as const, updatedAt: 1, error: null, models: [] },
  }
  let current: LocalSnapshot = {
    ...local,
    scopeId: 'model-settings-custom-duplicates',
    models: { selection: null, providers: [customProvider] },
  }
  const writes: Parameters<DesktopBridge['saveModelProvider']>[0][] = []
  const fixture = mountBrowserTest({
    saveModelProvider: async (input) => {
      writes.push(input)
      current = {
        ...current,
        revision: current.revision + 1,
        sequence: current.sequence + 1,
        models: {
          selection: null,
          providers: [
            ...current.models.providers,
            {
              ...input.provider,
              hasKey: true,
              catalog: { revision: 1, status: 'disabled', updatedAt: null, error: null, models: [] },
            },
          ],
        },
      }
      return current.models
    },
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
    getLocalSnapshot: async () => current,
    checkLocalSequence: async () => ({ scopeId: current.scopeId, generation: current.generation, version: 1, sequence: current.sequence, resyncRequired: false }),
    loadUiPreferences: async () => ({ ...current, preferences: defaultPreferences() }),
  })
  try {
    await renderView(fixture, current, settingsView)
    const addCustom = page.getByRole('button', { name: /^添加自定义兼容接口/u })
    const savedCustom = page.getByRole('button', { name: /^自定义兼容接口/u })
    await expect.element(addCustom).toBeVisible()
    await expect.element(savedCustom).toBeVisible()
    expect(savedCustom.element().textContent).toContain('已连接')
    expect(addCustom.element().textContent).not.toContain('已连接')

    await openRow(/^自定义兼容接口/u)
    await expect.element(page.getByRole('dialog', { name: '编辑 自定义兼容接口', exact: true })).toBeVisible()
    expect(dialog().querySelector('#provider-id')).toBeNull()
    expect(dialog().querySelector('.model-provider-extra > .settings-details')).toBeNull()
    const savedName = dialog().querySelector<HTMLInputElement>('#provider-name')!
    expect(savedName.value).toBe('自定义兼容接口')
    expect(savedName.readOnly).toBe(false)
    await clickIn(dialog(), '取消')

    await openRow(/^添加自定义兼容接口/u)
    await expect.element(page.getByRole('dialog', { name: '连接 自定义兼容接口', exact: true })).toBeVisible()
    const currentDialog = dialog()
    expect(currentDialog.querySelector('#provider-id')).toBeNull()
    expect(currentDialog.querySelector('.model-provider-extra > .settings-details')).toBeNull()
    expect(currentDialog.querySelector<HTMLInputElement>('#provider-name')!.value).toBe('自定义兼容接口')
    await act(async () => {
      await page.getByLabelText('Base URL', { exact: true }).fill('https://second.example.test/v1')
      await page.getByLabelText('API Key', { exact: true }).fill('second-key')
      await page.getByLabelText('接口名称', { exact: true }).fill('第二个自定义')
    })
    await clickIn(currentDialog, '连接')
    expect(writes).toHaveLength(1)
    expect(writes[0]?.provider.id).toBe('custom-2')
    expect(writes[0]?.provider.name).toBe('第二个自定义')
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    await settleBrowserTest(() =>
      fixture.root.render(
        <MemoryRouter>
          <ModelSettings snapshot={current} busy={false} />
        </MemoryRouter>,
      ),
    )
    await expect.element(page.getByRole('button', { name: /^添加自定义兼容接口/u })).toBeVisible()
    await expect.element(page.getByRole('button', { name: /^第二个自定义/u })).toBeVisible()
  } finally {
    await fixture.dispose()
  }
})

test('canceling one service dialog discards its draft before opening another service', async (): Promise<void> => {
  const emptyLocal: LocalSnapshot = {
    ...local,
    scopeId: 'model-settings-clean-draft',
    models: { providers: [], selection: null },
  }
  const fixture = mountBrowserTest(notUsedBridge)
  try {
    await renderView(fixture, emptyLocal, settingsView)
    await openRow(/^OpenAI/u)
    await act(async () => {
      await page.getByLabelText('API Key', { exact: true }).fill('provider-a-key')
    })
    await clickIn(dialog(), '取消')
    expect(document.querySelector('[role="dialog"]')).toBeNull()

    await openRow(/^Anthropic/u)
    await expect.element(page.getByRole('dialog', { name: '连接 Anthropic', exact: true })).toBeVisible()
    expect(dialog().querySelector<HTMLInputElement>('#provider-key')!.value).toBe('')
    await clickIn(dialog(), '取消')

    await openRow(/^自定义兼容接口/u)
    await act(async () => {
      await page.getByLabelText('API Key', { exact: true }).fill('custom-a-key')
    })
    await clickIn(dialog(), '手动配置模型')
    await clickIn(dialog(), '添加模型')
    expect(dialog().querySelector('.model-entry-details')).not.toBeNull()
    await clickIn(dialog(), '取消')

    await openRow(/^自定义兼容接口/u)
    await expect.element(page.getByRole('dialog', { name: '连接 自定义兼容接口', exact: true })).toBeVisible()
    expect(dialog().querySelector<HTMLInputElement>('#provider-key')!.value).toBe('')
    expect(dialog().querySelector('.model-entry-details')).toBeNull()
    await clickIn(dialog(), '取消')
  } finally {
    await fixture.dispose()
  }
})

test('settings page omits the default model row with no providers, no selection or a stale selection', async (): Promise<void> => {
  const empty: LocalSnapshot = {
    ...local,
    scopeId: 'model-settings-no-providers',
    models: { selection: null, providers: [] },
  }
  const noSelection: LocalSnapshot = {
    ...local,
    scopeId: 'model-settings-no-selection',
    models: { selection: null, providers: local.models.providers },
  }
  const staleSelection: LocalSnapshot = {
    ...local,
    scopeId: 'model-settings-stale-selection',
    models: { selection: { provider: 'anthropic', model: 'removed-model' }, providers: local.models.providers },
  }
  const fixture = mountBrowserTest(notUsedBridge)
  try {
    for (const snapshot of [empty, noSelection, staleSelection]) {
      await renderView(fixture, snapshot, settingsView)
      await expect.element(page.getByRole('heading', { name: '模型', exact: true })).toBeVisible()
      expect(fixture.container.textContent).not.toContain('默认模型')
      expect(fixture.container.querySelector('.model-default-row')).toBeNull()
      expect(fixture.container.querySelector('.model-picker')).toBeNull()
      expect([...fixture.container.querySelectorAll('button')].some((button) => button.getAttribute('aria-label') === '选择模型')).toBe(false)
    }
  } finally {
    await fixture.dispose()
  }
})

test('custom model entries are visible in the custom dialog and expand to edit parameters', async (): Promise<void> => {
  const fixture = mountBrowserTest(notUsedBridge)
  try {
    await renderView(fixture, customModels, settingsView)
    await openRow(/^本地兼容/u)
    expect(dialog().querySelector('.model-provider-extra')).not.toBeNull()
    expect(dialog().querySelector('.model-provider-extra > .settings-details')).toBeNull()
    const entry = dialog().querySelector<HTMLElement>('.model-entry-details')!
    expect(entry).toBeVisible()
    expect(entry.getAttribute('data-state')).toBe('closed')
    expect(dialog().textContent).toContain('图片')
    expect(dialog().textContent).toContain('推理')
    await act(async () => {
      await page.getByText('Claude', { exact: true }).click()
    })
    await settleBrowserTest()
    expect(entry.getAttribute('data-state')).toBe('open')
    expect(entry.querySelector('[data-slot="collapsible-trigger"]')?.getAttribute('aria-expanded')).toBe('true')
    await expect.element(page.getByRole('textbox', { name: '模型 ID', exact: true })).toBeVisible()
    expect(dialog().querySelector<HTMLInputElement>('#model-id-0')!.value).toBe('claude')
  } finally {
    await fixture.dispose()
  }
})

test('collapsed model entries reopen on invalid submit', async (): Promise<void> => {
  const fixture = mountBrowserTest(notUsedBridge)
  try {
    await renderView(fixture, customModels, settingsView)
    await openRow(/^本地兼容/u)
    const entry = dialog().querySelector<HTMLElement>('.model-entry-details')!
    const trigger = entry.querySelector<HTMLElement>(':scope > [data-slot="collapsible-trigger"]')!
    await act(async () => {
      trigger.click()
    })
    const modelId = dialog().querySelector<HTMLInputElement>('#model-id-0')!
    await act(async () => {
      await page.getByRole('textbox', { name: '模型 ID', exact: true }).fill('')
    })
    await act(async () => {
      trigger.click()
    })
    expect(entry.getAttribute('data-state')).toBe('closed')
    await clickIn(dialog(), '连接')
    expect(entry.getAttribute('data-state')).toBe('open')
    expect(modelId.getAttribute('aria-invalid')).toBe('true')
    await expect.poll(() => fixture.container.textContent).toContain('模型 ID')
  } finally {
    toast.dismiss()
    await fixture.dispose()
  }
})

test('invalid nested compaction fields reopen every collapsed model ancestor', async (): Promise<void> => {
  const fixture = mountBrowserTest(notUsedBridge)
  try {
    await renderView(fixture, customModels, settingsView)
    await openRow(/^本地兼容/u)
    const entry = dialog().querySelector<HTMLElement>('.model-entry-details')!
    const entryTrigger = entry.querySelector<HTMLElement>(':scope > [data-slot="collapsible-trigger"]')!
    const innerAdvanced = entry.querySelector<HTMLElement>('.model-advanced')!
    const innerTrigger = innerAdvanced.querySelector<HTMLElement>(':scope > [data-slot="collapsible-trigger"]')!
    const compaction = [...innerAdvanced.querySelectorAll<HTMLElement>('.settings-details')].find((node) =>
      node.querySelector('[data-slot="collapsible-trigger"]')?.textContent?.startsWith('上下文压缩'),
    )!
    const compactionTrigger = compaction.querySelector<HTMLElement>(':scope > [data-slot="collapsible-trigger"]')!
    await act(async () => {
      await page.getByText('Claude', { exact: true }).click()
      innerTrigger.click()
      compactionTrigger.click()
    })
    await act(async () => {
      await page.getByRole('spinbutton', { name: '触发比例', exact: true }).fill('1.5')
    })
    await act(async () => {
      compactionTrigger.click()
      innerTrigger.click()
      entryTrigger.click()
    })
    expect(entry.getAttribute('data-state')).toBe('closed')
    expect(innerAdvanced.getAttribute('data-state')).toBe('closed')
    expect(compaction.getAttribute('data-state')).toBe('closed')
    await clickIn(dialog(), '连接')
    expect(entry.getAttribute('data-state')).toBe('open')
    expect(innerAdvanced.getAttribute('data-state')).toBe('open')
    expect(compaction.getAttribute('data-state')).toBe('open')
    const threshold = dialog().querySelector<HTMLInputElement>('#model-compaction-0-thresholdRatio')!
    expect(threshold.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(threshold)
    await expect.poll(() => fixture.container.textContent).toContain('触发比例')
  } finally {
    toast.dismiss()
    await fixture.dispose()
  }
})

test('model picker groups models by provider and filters them with search', async (): Promise<void> => {
  const fixture = mountBrowserTest(notUsedBridge)
  try {
    await renderView(fixture, pickerSnapshot, pickerView)
    await act(async () => {
      await page.getByRole('button', { name: '模型：OpenAI GPT', exact: true }).click()
    })
    await expect.element(page.getByRole('option', { name: /Claude/u })).toBeVisible()
    await expect.element(page.getByRole('option', { name: /o3/u })).toBeVisible()
    expect(fixture.container.ownerDocument.querySelector('[role="option"][aria-current="true"]')?.textContent).toContain('GPT')
    await act(async () => {
      await page.getByRole('combobox', { name: '搜索模型', exact: true }).fill('claude')
    })
    await settleBrowserTest()
    await expect.element(page.getByRole('option', { name: /Claude/u })).toBeVisible()
    expect([...fixture.container.ownerDocument.querySelectorAll('[role="option"]')].some((option) => option.textContent?.includes('GPT'))).toBe(false)
  } finally {
    await fixture.dispose()
  }
})

test('task model picker switches the task model without changing the profile selection', async (): Promise<void> => {
  const selections: Parameters<DesktopBridge['selectTaskModel']>[0][] = []
  let defaultCalls = 0
  const fixture = mountBrowserTest({
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
    selectTaskModel: async (input) => {
      selections.push(input)
      return pickerSnapshot.models
    },
    setDefaultModel: async () => {
      defaultCalls++
      return pickerSnapshot.models
    },
    getLocalSnapshot: async () => pickerSnapshot,
    checkLocalSequence: async () => ({ scopeId: pickerSnapshot.scopeId, generation: pickerSnapshot.generation, version: 1, sequence: pickerSnapshot.sequence, resyncRequired: false }),
    loadUiPreferences: async () => ({ ...pickerSnapshot, preferences: defaultPreferences() }),
  })
  try {
    await renderView(fixture, pickerSnapshot, () => <ModelPicker task={{ task_id: 'task-one', model: { provider: 'openai', model: 'gpt' } }} />)
    await act(async () => {
      await page.getByRole('button', { name: '模型：OpenAI GPT', exact: true }).click()
    })
    await act(async () => {
      await page.getByRole('option', { name: /o3/u }).click()
    })
    await settleBrowserTest()
    expect(selections).toHaveLength(1)
    expect(selections[0]).toMatchObject({ taskId: 'task-one', expectedModel: { provider: 'openai', model: 'gpt' }, selection: { provider: 'openai', model: 'o3' } })
    expect(defaultCalls).toBe(0)
  } finally {
    await fixture.dispose()
  }
})

test('model picker prompts to reselect a stale selection', async (): Promise<void> => {
  const stale: LocalSnapshot = {
    ...pickerSnapshot,
    scopeId: 'model-picker-stale-selection',
    models: { ...pickerSnapshot.models, selection: { provider: 'openai', model: 'removed' } },
  }
  const fixture = mountBrowserTest(notUsedBridge)
  try {
    await renderView(fixture, stale, pickerView)
    await expect.element(page.getByRole('button', { name: '选择模型', exact: true })).toBeVisible()
    expect(fixture.container.textContent).toContain('原模型 openai / removed 不可用，请重新选择。')
    await expect.element(page.getByRole('button', { name: '选择模型', exact: true })).toBeEnabled()
  } finally {
    await fixture.dispose()
  }
})

test('model picker excludes models from unkeyed or non-ready catalogs and prompts to reselect stale selections', async (): Promise<void> => {
  const staleModel: LocalSnapshot['models']['providers'][number]['catalog']['models'][number] = {
    id: 'stale-model',
    name: 'Stale Model',
    contextWindow: 4096,
    maxTokens: 256,
    input: ['text'],
    reasoning: false,
  }
  const staleProvider = (overrides: Partial<LocalSnapshot['models']['providers'][number]>): LocalSnapshot['models']['providers'][number] => ({
    id: 'stale',
    name: 'Stale',
    baseURL: 'https://stale.invalid/v1',
    api: 'openai-completions',
    hasKey: true,
    models: [],
    catalog: { revision: 2, status: 'ready', updatedAt: 1, error: null, models: [staleModel] },
    ...overrides,
  })
  const cases: [string, LocalSnapshot['models']['providers'][number]][] = [
    ['missing-key', staleProvider({ hasKey: false })],
    ['catalog-error', staleProvider({ catalog: { revision: 2, status: 'error', updatedAt: 1, error: '失败', models: [staleModel] } })],
    ['catalog-loading', staleProvider({ catalog: { revision: 2, status: 'loading', updatedAt: 1, error: null, models: [staleModel] } })],
    ['catalog-idle', staleProvider({ catalog: { revision: 2, status: 'idle', updatedAt: 1, error: null, models: [staleModel] } })],
    ['catalog-disabled', staleProvider({ catalog: { revision: 2, status: 'disabled', updatedAt: 1, error: null, models: [staleModel] } })],
  ]
  const fixture = mountBrowserTest(notUsedBridge)
  try {
    for (const [name, stale] of cases) {
      const snapshot: LocalSnapshot = {
        ...pickerSnapshot,
        scopeId: `model-picker-${name}`,
        models: { selection: { provider: stale.id, model: staleModel.id }, providers: [stale, pickerSnapshot.models.providers[0]!] },
      }
      await renderView(fixture, snapshot, pickerView)
      await expect.element(page.getByRole('button', { name: '选择模型', exact: true })).toBeEnabled()
      expect(fixture.container.textContent).toContain('原模型 stale / stale-model 不可用，请重新选择。')
      await act(async () => {
        await page.getByRole('button', { name: '选择模型', exact: true }).click()
      })
      await expect.element(page.getByRole('option', { name: /GPT/u })).toBeVisible()
      const optionTexts = [...fixture.container.ownerDocument.querySelectorAll<HTMLElement>('[role="option"]')].map((option) => option.textContent ?? '')
      expect(optionTexts.some((text) => text.includes('Stale Model'))).toBe(false)
      await act(async () => {
        fixture.container.ownerDocument.querySelector<HTMLInputElement>('[cmdk-input]')!.focus()
        await userEvent.keyboard('{Escape}')
      })
      await settleBrowserTest()
      await expect.poll(() => fixture.container.ownerDocument.querySelector('[cmdk-input]'), { timeout: 1500 }).toBeNull()
    }
  } finally {
    await fixture.dispose()
  }
})

test('provider switch clears transient catalog and save errors', async (): Promise<void> => {
  const twoProviders: LocalSnapshot = {
    ...local,
    scopeId: 'model-settings-transient-errors',
    models: {
      selection: local.models.selection,
      providers: [
        ...local.models.providers,
        {
          id: 'openai',
          name: 'OpenAI',
          baseURL: 'https://api.openai.com/v1',
          api: 'openai-responses',
          hasKey: true,
          models: [],
          catalog: {
            revision: 1,
            status: 'ready',
            updatedAt: 1,
            error: null,
            models: [{ id: 'gpt', name: 'GPT', contextWindow: 128000, maxTokens: 8192, input: ['text'], reasoning: false }],
          },
        },
      ],
    },
  }
  let saves = 0
  const fixture = mountBrowserTest({
    getModelCatalog: async (): Promise<never> => {
      throw new Error('目录失败')
    },
    saveModelProvider: async (): Promise<never> => {
      saves++
      throw new Error('写入失败')
    },
  })
  try {
    await renderView(fixture, twoProviders, settingsView)
    await openRow(/^Anthropic/u)
    await clickIn(dialog(), '刷新')
    expect([...dialog().querySelectorAll('[role="alert"]')].some((alert) => alert.textContent?.includes('目录刷新未完成'))).toBe(true)
    await clickIn(dialog(), '取消')
    await openRow(/^OpenAI/u)
    await expect.element(page.getByRole('dialog', { name: '编辑 OpenAI', exact: true })).toBeVisible()
    expect(dialog().querySelector('[role="alert"]')).toBeNull()
    await clickIn(dialog(), '连接')
    expect(saves).toBe(1)
    expect(fixture.container.textContent).toContain('写入失败')
    await clickIn(dialog(), '取消')
    await expect.poll(() => fixture.container.textContent).not.toContain('写入失败')
    await openRow(/^Anthropic/u)
    await expect.element(page.getByRole('dialog', { name: '编辑 Anthropic', exact: true })).toBeVisible()
    expect(dialog().querySelector('[role="alert"]')).toBeNull()
  } finally {
    toast.dismiss()
    await fixture.dispose()
  }
})

test('catalog refresh error clears when the same provider recovers', async (): Promise<void> => {
  const fixture = mountBrowserTest({
    getModelCatalog: async (): Promise<never> => {
      throw new Error('目录失败')
    },
  })
  try {
    await renderView(fixture, local, settingsView)
    await openRow(/^Anthropic/u)
    await clickIn(dialog(), '刷新')
    expect([...dialog().querySelectorAll('[role="alert"]')].some((alert) => alert.textContent?.includes('目录刷新未完成'))).toBe(true)

    const recovered: LocalSnapshot = {
      ...local,
      models: {
        ...local.models,
        providers: local.models.providers.map((provider) => ({ ...provider, catalog: { ...provider.catalog, revision: 2, status: 'ready' as const, updatedAt: 2 } })),
      },
    }
    await renderView(fixture, recovered, settingsView)
    expect(dialog().querySelector('[role="alert"]')).toBeNull()
    expect(dialog().textContent).toContain('已同步 1 个模型')
  } finally {
    await fixture.dispose()
  }
})

test('saved custom services stay reachable and open the same edit dialog without legacy credential controls', async (): Promise<void> => {
  const base = local.models.providers[0]!
  const snapshot: LocalSnapshot = {
    ...local,
    scopeId: 'model-settings-persistence',
    models: {
      selection: { provider: 'memory-provider', model: 'claude' },
      providers: [
        { ...base, id: 'memory-provider', name: 'Memory Provider', catalog: { ...base.catalog, revision: 1 } },
        { ...base, id: 'protected-provider', name: 'Protected Provider', catalog: { ...base.catalog, revision: 1 } },
      ],
    },
  }
  const fixture = mountBrowserTest(notUsedBridge)
  try {
    await renderView(fixture, snapshot, settingsView)
    await expect.element(page.getByRole('heading', { name: '自定义服务', exact: true })).toBeVisible()
    await openRow(/^Memory Provider/u)
    await expect.element(page.getByRole('dialog', { name: '编辑 Memory Provider', exact: true })).toBeVisible()
    expect(dialog().querySelector('#provider-memory')).toBeNull()
    expect(dialog().textContent).not.toContain('API Key 会以明文保存在本机配置文件中。')
    expect(dialog().querySelector('#provider-listing')).toBeNull()
    expect(dialog().querySelector('#provider-id')).toBeNull()
    await clickIn(dialog(), '取消')

    await openRow(/^Protected Provider/u)
    await expect.element(page.getByRole('dialog', { name: '编辑 Protected Provider', exact: true })).toBeVisible()
    expect(dialog().querySelector('#provider-memory')).toBeNull()
    await clickIn(dialog(), '取消')
  } finally {
    await fixture.dispose()
  }
})

test('model provider keys save as plaintext without protected storage, close the dialog and refresh the row', async (): Promise<void> => {
  let current: LocalSnapshot = {
    ...local,
    scopeId: 'model-settings-plaintext-save',
    models: { providers: [], selection: null },
  }
  const writes: Parameters<DesktopBridge['saveModelProvider']>[0][] = []
  const fixture = mountBrowserTest({
    saveModelProvider: async (input) => {
      writes.push(input)
      current = {
        ...current,
        revision: current.revision + 1,
        sequence: current.sequence + 1,
        models: {
          selection: null,
          providers: [
            {
              ...input.provider,
              hasKey: true,
              catalog: { revision: 1, status: 'disabled', updatedAt: null, error: null, models: [] },
            },
          ],
        },
      }
      return current.models
    },
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
    getLocalSnapshot: async () => current,
    checkLocalSequence: async () => ({ scopeId: current.scopeId, generation: current.generation, version: 1, sequence: current.sequence, resyncRequired: false }),
    loadUiPreferences: async () => ({ ...current, preferences: defaultPreferences() }),
  })
  try {
    await renderView(fixture, current, settingsView)
    await openRow(/^OpenAI/u)
    await expect.element(page.getByRole('dialog', { name: '连接 OpenAI', exact: true })).toBeVisible()
    await act(async () => {
      await page.getByLabelText('API Key', { exact: true }).fill('protected-key')
    })
    await clickIn(dialog(), '连接')
    expect(writes).toHaveLength(1)
    expect('persistence' in writes[0]!).toBe(false)
    expect(writes[0]?.key).toBe('protected-key')
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    await expect.poll(() => toastText(fixture)).toContain('模型服务已连接。')
    const savedSnapshot = current
    await settleBrowserTest(() =>
      fixture.root.render(
        <MemoryRouter>
          <ModelSettings snapshot={savedSnapshot} busy={false} />
        </MemoryRouter>,
      ),
    )
    expect(page.getByRole('button', { name: /^OpenAI/u }).element().textContent).toContain('已连接')
  } finally {
    await fixture.dispose()
  }
})

test('saving a model provider disables dialog fields while the transaction is pending', async (): Promise<void> => {
  const pending = Promise.withResolvers<LocalSnapshot['models']>()
  let current: LocalSnapshot = {
    ...local,
    scopeId: 'model-settings-save-pending',
    models: { providers: [], selection: null },
  }
  const fixture = mountBrowserTest({
    saveModelProvider: async (input) => {
      current = {
        ...current,
        models: {
          selection: null,
          providers: [
            {
              ...input.provider,
              hasKey: true,
              catalog: { revision: 1, status: 'disabled', updatedAt: null, error: null, models: [] },
            },
          ],
        },
      }
      return pending.promise
    },
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
    getLocalSnapshot: async () => current,
    checkLocalSequence: async () => ({ scopeId: current.scopeId, generation: current.generation, version: 1, sequence: current.sequence, resyncRequired: false }),
    loadUiPreferences: async () => ({ ...current, preferences: defaultPreferences() }),
  })
  try {
    await renderView(fixture, current, settingsView)
    await openRow(/^OpenAI/u)
    await expect.element(page.getByRole('dialog', { name: '连接 OpenAI', exact: true })).toBeVisible()
    await act(async () => {
      await page.getByLabelText('API Key', { exact: true }).fill('pending-key')
    })
    const saveButton = [...dialog().querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim() === '连接')!
    await act(async () => {
      saveButton.click()
    })
    await settleBrowserTest()
    const fieldset = dialog().querySelector<HTMLFieldSetElement>('fieldset')!
    expect(fieldset.disabled).toBe(true)
    expect(dialog().querySelector<HTMLInputElement>('#provider-key')!.matches(':disabled')).toBe(true)
    expect(saveButton.matches(':disabled')).toBe(true)
    expect([...dialog().querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim() === '取消')!.matches(':disabled')).toBe(true)
    expect(dialog().querySelector('[data-slot="dialog-close"]')).toBeNull()
    await act(async () => {
      await userEvent.keyboard('{Escape}')
    })
    await settleBrowserTest()
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
    expect(dialog().querySelector<HTMLInputElement>('#provider-key')!.value).toBe('pending-key')
    await settleBrowserTest(() => pending.resolve(current.models))
    await settleBrowserTest()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('model key save treats whitespace as blank and trims a real key', async (): Promise<void> => {
  let current: LocalSnapshot = {
    ...local,
    scopeId: 'model-settings-key-trim',
    models: { providers: [], selection: null },
  }
  const writes: Parameters<DesktopBridge['saveModelProvider']>[0][] = []
  const fixture = mountBrowserTest({
    saveModelProvider: async (input) => {
      writes.push(input)
      const previous = current.models.providers.find((provider) => provider.id === input.provider.id)
      current = {
        ...current,
        revision: current.revision + 1,
        sequence: current.sequence + 1,
        models: {
          selection: null,
          providers: [
            {
              ...input.provider,
              hasKey: !!input.key || !!previous?.hasKey,
              catalog: { revision: 1, status: 'disabled', updatedAt: null, error: null, models: [] },
            },
          ],
        },
      }
      return current.models
    },
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
    getLocalSnapshot: async () => current,
    checkLocalSequence: async () => ({ scopeId: current.scopeId, generation: current.generation, version: 1, sequence: current.sequence, resyncRequired: false }),
    loadUiPreferences: async () => ({ ...current, preferences: defaultPreferences() }),
  })
  try {
    await renderView(fixture, current, settingsView)
    await openRow(/^OpenAI/u)
    await expect.element(page.getByRole('dialog', { name: '连接 OpenAI', exact: true })).toBeVisible()
    await act(async () => {
      await page.getByLabelText('API Key', { exact: true }).fill('   ')
    })
    await clickIn(dialog(), '连接')
    expect(writes).toHaveLength(1)
    expect('key' in writes[0]!).toBe(false)
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    await expect.poll(() => toastText(fixture)).toContain('模型服务已保存，仍需填写 API Key。')
    expect(toastText(fixture)).not.toContain('模型服务已连接。')
    await settleBrowserTest(() => {
      fixture.root.render(
        <>
          <MemoryRouter>
            <ModelSettings snapshot={current} busy={false} />
          </MemoryRouter>
          <Toaster />
        </>,
      )
    })
    expect(page.getByRole('button', { name: /^OpenAI/u }).element().textContent).toContain('需要 API Key')

    await openRow(/^OpenAI/u)
    await expect.element(page.getByRole('dialog', { name: '编辑 OpenAI', exact: true })).toBeVisible()
    await act(async () => {
      await page.getByLabelText('API Key', { exact: true }).fill('  saved-key  ')
    })
    await clickIn(dialog(), '连接')
    expect(writes).toHaveLength(2)
    expect(writes[1]?.key).toBe('saved-key')
    await expect.poll(() => toastText(fixture)).toContain('模型服务已保存。')
    expect(toastText(fixture)).not.toContain('仍需填写 API Key')
    await settleBrowserTest(() => {
      fixture.root.render(
        <>
          <MemoryRouter>
            <ModelSettings snapshot={current} busy={false} />
          </MemoryRouter>
          <Toaster />
        </>,
      )
    })
    expect(page.getByRole('button', { name: /^OpenAI/u }).element().textContent).toContain('已连接')
  } finally {
    await fixture.dispose()
  }
})

test('deleting a saved service stays in the edit dialog danger zone and closes after confirmation', async (): Promise<void> => {
  let current: LocalSnapshot = { ...local, scopeId: 'model-settings-delete' }
  const removed: Parameters<DesktopBridge['removeModelProvider']>[0][] = []
  const fixture = mountBrowserTest({
    removeModelProvider: async (input) => {
      removed.push(input)
      current = { ...current, models: { ...current.models, providers: current.models.providers.filter((provider) => provider.id !== input.providerId) } }
      return current.models
    },
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
    getLocalSnapshot: async () => current,
    checkLocalSequence: async () => ({ scopeId: current.scopeId, generation: current.generation, version: 1, sequence: current.sequence, resyncRequired: false }),
    loadUiPreferences: async () => ({ ...current, preferences: defaultPreferences() }),
  })
  try {
    await renderView(fixture, current, settingsView)
    await openRow(/^Anthropic/u)
    await expect.element(page.getByRole('dialog', { name: '编辑 Anthropic', exact: true })).toBeVisible()
    await clickIn(dialog(), '移除服务…')
    expect(confirmDialog().textContent).toContain('删除模型接口“Anthropic”？')
    await clickIn(confirmDialog(), '取消')
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1)

    await clickIn(dialog(), '移除服务…')
    await clickIn(confirmDialog(), '删除服务')
    expect(removed).toEqual([{ scopeId: current.scopeId, generation: current.generation, providerId: 'anthropic' }])
    await expect.poll(() => document.querySelectorAll('[role="dialog"]').length).toBe(0)
    await expect.element(page.getByRole('button', { name: /^Anthropic/u })).toBeVisible()
  } finally {
    await fixture.dispose()
  }
})

test('deleting a saved service keeps the confirmation locked while pending and remains retryable after failure', async (): Promise<void> => {
  let current: LocalSnapshot = { ...local, scopeId: 'model-settings-delete-pending' }
  let removeCount = 0
  const pending = Promise.withResolvers<LocalSnapshot['models']>()
  const fixture = mountBrowserTest({
    removeModelProvider: async (input) => {
      removeCount++
      if (removeCount === 1) throw new Error('删除失败')
      if (removeCount === 2) {
        await pending.promise
      }
      current = { ...current, models: { ...current.models, providers: current.models.providers.filter((provider) => provider.id !== input.providerId) } }
      return current.models
    },
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
    getLocalSnapshot: async () => current,
    checkLocalSequence: async () => ({ scopeId: current.scopeId, generation: current.generation, version: 1, sequence: current.sequence, resyncRequired: false }),
    loadUiPreferences: async () => ({ ...current, preferences: defaultPreferences() }),
  })
  try {
    await renderView(fixture, current, settingsView)
    await openRow(/^Anthropic/u)
    await expect.element(page.getByRole('dialog', { name: '编辑 Anthropic', exact: true })).toBeVisible()
    await clickIn(dialog(), '移除服务…')
    await clickIn(confirmDialog(), '删除服务')
    expect(removeCount).toBe(1)
    expect(confirmDialog().textContent).toContain('删除模型接口“Anthropic”？')
    expect([...confirmDialog().querySelectorAll<HTMLButtonElement>('button')].some((button) => button.disabled)).toBe(false)
    await clickIn(confirmDialog(), '删除服务')
    expect(removeCount).toBe(2)
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(2)
    await expect.element(page.getByText('正在删除…', { exact: true })).toBeVisible()
    expect([...confirmDialog().querySelectorAll<HTMLButtonElement>('button')].every((button) => button.disabled)).toBe(true)
    expect(confirmDialog().querySelector('[data-slot="dialog-close"]')).toBeNull()
    await act(async () => {
      await userEvent.keyboard('{Escape}')
    })
    await settleBrowserTest()
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(2)

    await settleBrowserTest(() => pending.resolve(current.models))
    await expect.poll(() => document.querySelectorAll('[role="dialog"]').length).toBe(0)
    await expect.element(page.getByRole('button', { name: /^Anthropic/u })).toBeVisible()
  } finally {
    await fixture.dispose()
  }
})

test('model picker supports listbox keyboard navigation and selection', async (): Promise<void> => {
  const selections: ModelSelection[] = []
  const fixture = mountBrowserTest({
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
    setDefaultModel: async (input) => {
      selections.push(input.selection)
      return pickerSnapshot.models
    },
    getLocalSnapshot: async () => pickerSnapshot,
    checkLocalSequence: async () => ({ scopeId: pickerSnapshot.scopeId, generation: pickerSnapshot.generation, version: 1, sequence: pickerSnapshot.sequence, resyncRequired: false }),
  })
  try {
    await renderView(fixture, pickerSnapshot, pickerView)
    await act(async () => {
      await page.getByRole('button', { name: '模型：OpenAI GPT', exact: true }).click()
    })
    const search = page.getByRole('combobox', { name: '搜索模型', exact: true })
    await expect.element(search).toBeVisible()
    const searchInput = fixture.container.ownerDocument.querySelector<HTMLInputElement>('[role="combobox"]')!
    await act(async () => {
      await userEvent.keyboard('{ArrowDown>}{/ArrowDown}')
    })
    const first = searchInput.getAttribute('aria-activedescendant')
    expect(first).toBeTruthy()
    await act(async () => {
      await userEvent.keyboard('{End>}{/End}')
    })
    const last = searchInput.getAttribute('aria-activedescendant')
    expect(last).toBeTruthy()
    expect(last).not.toBe(first)
    await act(async () => {
      await userEvent.keyboard('{Home>}{/Home}')
      await userEvent.keyboard('{ArrowDown>}{/ArrowDown}')
      await userEvent.keyboard('{Enter>}{/Enter}')
    })
    await settleBrowserTest()
    expect(selections).toHaveLength(1)
    expect(selections[0]).toEqual({ provider: 'openai', model: 'o3' })
  } finally {
    await fixture.dispose()
  }
})

test('model picker shows empty state, closes on Escape and refreshes catalogs on reopen', async (): Promise<void> => {
  let catalogReads = 0
  const fixture = mountBrowserTest({
    getModelCatalog: async (input) => {
      catalogReads++
      const provider = local.models.providers.find((row) => row.id === input.providerId)
      return { scopeId: input.scopeId, generation: input.generation, providerId: input.providerId, revision: 1, provider: provider ?? null }
    },
    setDefaultModel: async () => local.models,
  })
  try {
    await renderView(fixture, local, pickerView)
    await act(async () => {
      await page.getByRole('button', { name: '模型：Anthropic Claude', exact: true }).click()
    })
    const search = page.getByRole('combobox', { name: '搜索模型', exact: true })
    await expect.element(search).toBeVisible()
    await act(async () => {
      await search.fill('no-such-model')
    })
    await expect.element(page.getByText('没有匹配的模型', { exact: true })).toBeVisible()
    await act(async () => {
      fixture.container.ownerDocument.querySelector<HTMLInputElement>('[cmdk-input]')!.focus()
      await userEvent.keyboard('{Escape}')
    })
    await settleBrowserTest()
    await expect.poll(() => fixture.container.ownerDocument.querySelector('[cmdk-input]'), { timeout: 1500 }).toBeNull()
    const readsBefore = catalogReads
    await act(async () => {
      await page.getByRole('button', { name: '模型：Anthropic Claude', exact: true }).click()
    })
    await settleBrowserTest()
    expect(catalogReads).toBeGreaterThan(readsBefore)
    await expect.element(page.getByRole('option', { name: /Claude/u })).toBeVisible()
  } finally {
    await fixture.dispose()
  }
})
