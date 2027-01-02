import { act, type ReactElement } from 'react'
import { MemoryRouter } from 'react-router'
import { expect, test } from 'vitest'
import { toast } from 'sonner'
import { page, userEvent } from 'vitest/browser'
import type { ModelReasoningCapability, ModelSelection } from '@workspace/shared/capabilities'
import { defaultPreferences, type DesktopBridge, type LocalSnapshot } from '@workspace/shared/shell'
import type { TaskViewRow } from '@workspace/shared/tasks'
import { AppToaster } from '../../src/app/app-toaster.tsx'
import { useLocalView } from '../../src/app/local-state.ts'
import { ModelPicker } from '../../src/settings/model-picker.tsx'
import { useModelPicker } from '../../src/settings/model-picker-hook.tsx'
import { ModelSettings } from '../../src/settings/model-settings.tsx'
import { useWorkbench } from '../../src/workbench/workbench-state.ts'
import { mountBrowserTest, settleBrowserTest, workbenchSnapshot } from './fixture.tsx'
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
  executionSettings: { revision: 1, settings: {} },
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
const PickerHarness = ({ enabled }: { enabled: boolean }): ReactElement | null => {
  const picker = useModelPicker(undefined, enabled)
  return picker ? (
    <div className="model-picker">
      {picker.controls}
      {picker.notices}
    </div>
  ) : null
}

type SelectTaskModelRequest = Parameters<DesktopBridge['selectTaskModel']>[0]

const singleModelSnapshot = ({
  scopeId,
  selection,
  reasoning,
  capability,
}: {
  scopeId: string
  selection: ModelSelection | null
  reasoning?: boolean
  capability?: ModelReasoningCapability
}): LocalSnapshot => ({
  ...pickerSnapshot,
  scopeId,
  models: {
    selection,
    providers: [
      {
        id: 'local',
        name: 'Local',
        baseURL: 'https://local.invalid/v1',
        api: 'openai-completions',
        hasKey: true,
        models: [],
        catalog: {
          revision: 1,
          status: 'ready',
          updatedAt: 1,
          error: null,
          models: [
            {
              id: 'limited',
              name: 'Limited',
              contextWindow: 128000,
              maxTokens: 8192,
              input: ['text'],
              reasoning: reasoning ?? true,
              ...(capability ? { reasoningCapability: capability } : {}),
            },
          ],
        },
      },
    ],
  },
})

const stableCatalogBridge = (snapshot: () => LocalSnapshot): Pick<DesktopBridge, 'getModelCatalog' | 'getLocalSnapshot' | 'checkLocalSequence' | 'loadUiPreferences'> => ({
  getModelCatalog: async (input) => {
    const current = snapshot()
    const provider = current.models.providers.find((entry) => entry.id === input.providerId) ?? null
    return { scopeId: input.scopeId, generation: input.generation, providerId: input.providerId, revision: provider?.catalog.revision ?? 0, provider }
  },
  getLocalSnapshot: async () => snapshot(),
  checkLocalSequence: async () => {
    const current = snapshot()
    return { scopeId: current.scopeId, generation: current.generation, version: 1, sequence: current.sequence, resyncRequired: false }
  },
  loadUiPreferences: async () => ({ ...snapshot(), preferences: defaultPreferences() }),
})
const renderView = (fixture: ReturnType<typeof mountBrowserTest>, snapshot: LocalSnapshot, view: (snapshot: LocalSnapshot) => ReactElement): Promise<void> => {
  toast.dismiss()
  return settleBrowserTest(() => {
    useLocalView.setState({ snapshot })
    fixture.root.render(
      <>
        <MemoryRouter>{view(snapshot)}</MemoryRouter>
        <AppToaster />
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

const topDialog = (): HTMLElement => {
  const node = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].at(-1)
  if (!node) throw new Error('对话框尚未打开')
  return node
}
const confirmDialog = (): HTMLElement => topDialog()

const chooseOption = async (name: string, option: RegExp | string): Promise<void> => {
  await act(async () => {
    await page.getByRole('combobox', { name, exact: true }).click()
  })
  await act(async () => {
    await page.getByRole('option', { name: option }).click()
  })
  await expect.poll(() => document.querySelectorAll('[data-slot="select-content"]').length, { timeout: 2000 }).toBe(0)
  await settleBrowserTest()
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
    const headingLeft = fixture.container.querySelector('.settings-page-title')!.getBoundingClientRect().left
    const serviceNameLefts = [...fixture.container.querySelectorAll('.settings-service-row .settings-service-name, .model-provider-row .settings-row-name')].map(
      (node) => node.getBoundingClientRect().left,
    )
    expect(serviceNameLefts.length).toBeGreaterThan(0)
    for (const left of serviceNameLefts) expect(Math.abs(left - headingLeft)).toBeLessThan(1)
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
    expect(current.querySelector('.settings-danger-zone')).toBeNull()
    expect(current.textContent).not.toContain('移除服务')
    expect(current.textContent).not.toContain('高级选项')
    expect(current.querySelector('h3')).toBeNull()
    const actions = current.querySelector('.settings-form-actions')!
    expect(actions.classList.contains('is-end')).toBe(true)
    expect([...actions.querySelectorAll('button')].map((button) => button.textContent?.trim())).toEqual(['取消', '保存'])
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
    await clickIn(dialog(), '保存')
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
    expect(current.querySelector('#provider-id')).toBeNull()
    expect(current.querySelectorAll('#provider-url')).toHaveLength(1)
    expect(current.querySelector<HTMLInputElement>('#provider-name')!.value).toBe('自定义兼容接口')
    const labels = [...current.querySelectorAll('[data-slot="field-label"]')].map((label) => label.textContent)
    expect(labels).toEqual(expect.arrayContaining(['接口名称', 'Base URL', 'API Key', 'API 协议']))
    expect(extra.querySelector('#provider-url')).toBeNull()
    expect(extra.querySelector('#provider-name')).toBeNull()
    expect(extra.querySelector('.model-manual-models')).toBeNull()
    expect(discovered).toHaveLength(0)

    await act(async () => {
      await page.getByLabelText('Base URL', { exact: true }).fill('https://draft.example.test/v1')
      await page.getByLabelText('API Key', { exact: true }).fill('draft-key')
    })
    await expect.element(page.getByText('已发现 2 个模型，保存后可直接使用，无需手动配置。', { exact: true })).toBeVisible()
    expect(discovered).toHaveLength(1)
    expect(discovered[0]).toMatchObject({
      provider: { id: 'custom', name: 'draft.example.test', api: 'openai-completions', baseURL: 'https://draft.example.test/v1' },
      key: 'draft-key',
    })
    const discoveredList = page.getByRole('list', { name: '已发现模型', exact: true }).element()
    expect(discoveredList.textContent).toContain('model-a')
    expect(discoveredList.textContent).toContain('model-b')
    expect(extra.querySelector('.model-manual-models')).toBeNull()
    await act(async () => {
      await page.getByRole('button', { name: '手动添加模型', exact: true }).click()
    })
    await expect.element(page.getByRole('dialog', { name: '添加手动模型', exact: true })).toBeVisible()
    await act(async () => {
      await page.getByRole('textbox', { name: '模型 ID', exact: true }).fill('draft-model')
      await userEvent.keyboard('{Escape}')
    })
    await settleBrowserTest()
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1)
    expect(dialog().querySelector('.model-manual-models')).toBeNull()
    await act(async () => {
      await page.getByLabelText('接口名称', { exact: true }).fill('草稿接口')
      await page.getByLabelText('Base URL', { exact: true }).fill('https://renamed.example.test/v1')
    })
    expect(dialog().querySelector<HTMLInputElement>('#provider-name')!.value).toBe('草稿接口')
    await clickIn(dialog(), '取消')
    expect(document.querySelector('[role="dialog"]')).toBeNull()

    await openRow(/^自定义兼容接口/u)
    await expect.element(page.getByRole('dialog', { name: '连接 自定义兼容接口', exact: true })).toBeVisible()
    const reopened = dialog()
    expect(reopened.querySelector<HTMLInputElement>('#provider-url')!.value).toBe('')
    expect(reopened.querySelector<HTMLInputElement>('#provider-key')!.value).toBe('')
    expect(reopened.querySelector<HTMLInputElement>('#provider-name')!.value).toBe('自定义兼容接口')
    await clickIn(reopened, '取消')
  } finally {
    await fixture.dispose()
  }
})

test('custom interface names follow the endpoint hostname until edited and blank names normalize on save', async (): Promise<void> => {
  const emptyLocal: LocalSnapshot = {
    ...local,
    scopeId: 'model-settings-name-derivation',
    models: { providers: [], selection: null },
  }
  const writes: Parameters<DesktopBridge['saveModelProvider']>[0][] = []
  const fixture = mountBrowserTest({
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
    discoverModels: async () => ['model-a'],
    saveModelProvider: async (input) => {
      writes.push(input)
      return emptyLocal.models
    },
  })
  try {
    await renderView(fixture, emptyLocal, settingsView)
    await openRow(/^自定义兼容接口/u)
    const nameInput = (): HTMLInputElement => dialog().querySelector<HTMLInputElement>('#provider-name')!
    await act(async () => {
      await page.getByLabelText('Base URL', { exact: true }).fill('https://first.example.test/v1')
    })
    expect(nameInput().value).toBe('first.example.test')
    await act(async () => {
      await page.getByLabelText('Base URL', { exact: true }).fill('https://second.example.test/v1')
    })
    expect(nameInput().value).toBe('second.example.test')
    await act(async () => {
      await page.getByLabelText('接口名称', { exact: true }).fill('手动网关')
      await page.getByLabelText('Base URL', { exact: true }).fill('https://third.example.test/v1')
      await page.getByLabelText('API Key', { exact: true }).fill('name-key')
    })
    expect(nameInput().value).toBe('手动网关')
    await expect.element(page.getByText('已发现 1 个模型，保存后可直接使用，无需手动配置。', { exact: true })).toBeVisible()
    await act(async () => {
      await page.getByLabelText('接口名称', { exact: true }).fill('')
    })
    await clickIn(dialog(), '连接')
    expect(writes).toHaveLength(1)
    expect(writes[0]?.provider.name).toBe('third.example.test')
  } finally {
    await fixture.dispose()
  }
})

test('discovered model list shows every model id without truncation', async (): Promise<void> => {
  const emptyLocal: LocalSnapshot = {
    ...local,
    scopeId: 'model-settings-discovery-list',
    models: { providers: [], selection: null },
  }
  const models = Array.from({ length: 12 }, (_value, index) => `model-${String(index + 1).padStart(2, '0')}`)
  const fixture = mountBrowserTest({
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
    discoverModels: async () => models,
  })
  try {
    await renderView(fixture, emptyLocal, settingsView)
    await openRow(/^自定义兼容接口/u)
    await act(async () => {
      await page.getByLabelText('Base URL', { exact: true }).fill('https://catalog.example.test/v1')
      await page.getByLabelText('API Key', { exact: true }).fill('catalog-key')
    })
    await expect.element(page.getByText('已发现 12 个模型，保存后可直接使用，无需手动配置。', { exact: true })).toBeVisible()
    expect([...dialog().querySelectorAll('.model-discovery-chip')].map((node) => node.textContent)).toEqual(models)
    expect(dialog().querySelector('input[type="search"]')).toBeNull()
    expect([...dialog().querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim() === '连接')!.disabled).toBe(false)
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
      await page.getByLabelText('Base URL', { exact: true }).fill('https://fresh.example.test/v1?token=1')
    })
    await waitDiscoveryWindow()
    expect(discovered).toHaveLength(0)
    expect(dialog().querySelector<HTMLInputElement>('#provider-url')!.getAttribute('aria-invalid')).toBe('true')
    expect(dialog().textContent).toContain('请输入 http 或 https 的 Base URL，且不能包含账号、查询参数或锚点。')
    expect([...dialog().querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim() === '保存')!.disabled).toBe(true)
    await act(async () => {
      await page.getByLabelText('Base URL', { exact: true }).fill('https://changed.example.test/v1')
    })
    await waitDiscoveryWindow()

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
    await expect.element(page.getByText('已发现 1 个模型，保存后可直接使用，无需手动配置。', { exact: true })).toBeVisible()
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

test('custom discovery waits for both Base URL and API Key and trims keys', async (): Promise<void> => {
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
  const fetchButton = (): HTMLButtonElement | undefined => [...dialog().querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim() === '获取模型列表')
  const waitDiscoveryWindow = async (): Promise<void> => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 550))
    })
    await settleBrowserTest()
  }
  try {
    await renderView(fixture, emptyLocal, settingsView)
    await openRow(/^自定义兼容接口/u)
    await act(async () => {
      await page.getByLabelText('Base URL', { exact: true }).fill('https://manual.example.test/v1')
    })
    await waitDiscoveryWindow()
    expect(discovered).toHaveLength(0)
    expect(fetchButton()?.disabled).toBe(true)
    expect(dialog().textContent).not.toContain('也可点击“获取模型列表”')
    expect(dialog().textContent).not.toContain('暂无可用模型')
    expect(dialog().textContent).not.toContain('将自动获取模型列表')

    await act(async () => {
      await page.getByLabelText('API Key', { exact: true }).fill('   ')
    })
    await waitDiscoveryWindow()
    expect(discovered).toHaveLength(0)
    expect(fetchButton()?.disabled).toBe(true)

    await act(async () => {
      await page.getByLabelText('接口名称', { exact: true }).fill('手动重命名')
      await page.getByLabelText('API Key', { exact: true }).fill('  trimmed-key  ')
    })
    expect(dialog().textContent).not.toContain('即将自动获取模型列表')
    expect(dialog().textContent).not.toContain('正在获取模型列表')
    await expect.poll(() => discovered.length, { timeout: 3000, interval: 50 }).toBe(1)
    expect(discovered[0]).toMatchObject({ provider: { baseURL: 'https://manual.example.test/v1', name: '手动重命名' }, key: 'trimmed-key' })
    await expect.element(page.getByText('已发现 2 个模型，保存后可直接使用，无需手动配置。', { exact: true })).toBeVisible()
    await clickIn(dialog(), '取消')
  } finally {
    await fixture.dispose()
  }
})

test('custom discovery refresh during the debounce window cancels the stale timer and settles ready', async (): Promise<void> => {
  const emptyLocal: LocalSnapshot = {
    ...local,
    scopeId: 'model-settings-discovery-refresh-debounce',
    models: { providers: [], selection: null },
  }
  const discovered: Parameters<DesktopBridge['discoverModels']>[0][] = []
  const fixture = mountBrowserTest({
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
    discoverModels: async (input) => {
      discovered.push(input)
      return ['refresh-model']
    },
  })
  try {
    await renderView(fixture, emptyLocal, settingsView)
    await openRow(/^自定义兼容接口/u)
    await act(async () => {
      await page.getByLabelText('Base URL', { exact: true }).fill('https://refresh.example.test/v1')
      await page.getByLabelText('API Key', { exact: true }).fill('refresh-key')
    })
    const refresh = [...dialog().querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim() === '获取模型列表')
    expect(refresh?.disabled).toBe(false)
    await act(async () => {
      refresh!.click()
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 600))
    })
    await settleBrowserTest()
    expect(discovered).toHaveLength(1)
    expect(dialog().querySelector('.model-discovery-skeleton')).toBeNull()
    await expect.element(page.getByText('已发现 1 个模型，保存后可直接使用，无需手动配置。', { exact: true })).toBeVisible()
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
    await expect.element(page.getByText('接口不可用', { exact: true })).toBeVisible()
    expect(dialog().textContent).not.toContain('可点击“手动添加模型”继续配置')
    expect(dialog().textContent).not.toContain('暂无可用模型')
    expect(calls).toBe(1)
    expect(dialog().querySelector('.model-manual-models')).toBeNull()
    await expect.element(page.getByRole('button', { name: '手动添加模型', exact: true })).toBeVisible()
    expect([...dialog().querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim() === '连接')!.disabled).toBe(true)
    await clickIn(dialog(), '重试')
    await expect.poll(() => calls, { timeout: 2000 }).toBeGreaterThan(1)
    await expect.element(page.getByRole('button', { name: '手动添加模型', exact: true })).toBeVisible()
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
    discoverModels: async () => ['second-model'],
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
    await expect.element(page.getByText('已发现 1 个模型，保存后可直接使用，无需手动配置。', { exact: true })).toBeVisible()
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
    await clickIn(dialog(), '手动添加模型')
    await expect.element(page.getByRole('dialog', { name: '添加手动模型', exact: true })).toBeVisible()
    await act(async () => {
      await page.getByRole('textbox', { name: '模型 ID', exact: true }).fill('temporary-model')
    })
    await clickIn(confirmDialog(), '取消')
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1)
    expect(dialog().querySelector('.model-entry-row')).toBeNull()
    await clickIn(dialog(), '取消')

    await openRow(/^自定义兼容接口/u)
    await expect.element(page.getByRole('dialog', { name: '连接 自定义兼容接口', exact: true })).toBeVisible()
    expect(dialog().querySelector<HTMLInputElement>('#provider-key')!.value).toBe('')
    expect(dialog().querySelector('.model-entry-row')).toBeNull()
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

test('manual model rows switch the main dialog to an in-dialog edit view and back/cancel discard local edits', async (): Promise<void> => {
  const fixture = mountBrowserTest(notUsedBridge)
  try {
    await renderView(fixture, customModels, settingsView)
    await openRow(/^本地兼容/u)
    expect(dialog().querySelector('.model-provider-extra')).not.toBeNull()
    const row = page.getByRole('button', { name: /^Claude/u })
    expect(row.element().textContent).toContain('图片 · 推理')
    expect(dialog().querySelector('.model-entry-details')).toBeNull()
    expect([...dialog().querySelectorAll('button')].some((button) => button.textContent?.includes('移除模型'))).toBe(false)
    await act(async () => {
      await row.click()
    })
    await settleBrowserTest()
    await expect.element(page.getByRole('dialog', { name: '编辑模型 Claude', exact: true })).toBeVisible()
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1)
    expect(document.querySelectorAll('[data-slot="dialog-content"]')).toHaveLength(1)
    const current = dialog()
    expect(current.querySelector('#provider-name')).toBeNull()
    expect(current.querySelector('.model-entry-row')).toBeNull()
    expect(document.activeElement).toBe(current.querySelector('#model-entry-id'))
    expect(current.querySelector<HTMLInputElement>('#model-entry-id')!.value).toBe('claude')
    expect(current.querySelector<HTMLInputElement>('#model-entry-name')!.value).toBe('Claude')
    expect(current.querySelector<HTMLInputElement>('#model-entry-context')!.value).toBe('200000')
    expect(current.querySelector<HTMLInputElement>('#model-entry-output')!.value).toBe('8192')
    expect(current.querySelector<HTMLInputElement>('#model-entry-image')!.getAttribute('aria-checked')).toBe('true')
    expect(current.querySelector<HTMLInputElement>('#model-entry-reasoning')!.getAttribute('aria-checked')).toBe('true')
    expect(current.querySelector<HTMLElement>('[role="combobox"]')?.textContent).toContain('使用默认策略（推荐）')
    expect(current.querySelector('#model-entry-compaction-thresholdRatio')).toBeNull()
    expect(current.querySelector('#model-entry-compaction-retainRatio')).toBeNull()
    await act(async () => {
      await page.getByRole('textbox', { name: '模型 ID', exact: true }).fill('claude-temp')
    })
    await act(async () => {
      await page.getByRole('button', { name: '返回手动模型', exact: true }).click()
    })
    await settleBrowserTest()
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1)
    await expect.element(page.getByRole('dialog', { name: '编辑 本地兼容', exact: true })).toBeVisible()
    expect(dialog().textContent).toContain('Claude')
    expect(dialog().textContent).not.toContain('claude-temp')
    expect(dialog().querySelector('.model-entry-row')).not.toBeNull()
    expect(document.activeElement).toBe(page.getByRole('button', { name: /^Claude/u }).element())

    await act(async () => {
      await page.getByRole('button', { name: /^Claude/u }).click()
    })
    await settleBrowserTest()
    await act(async () => {
      await page.getByRole('textbox', { name: '模型 ID', exact: true }).fill('claude-temp')
    })
    await clickIn(dialog(), '取消')
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1)
    await expect.element(page.getByRole('dialog', { name: '编辑 本地兼容', exact: true })).toBeVisible()
    expect(dialog().textContent).not.toContain('claude-temp')
    expect(document.activeElement).toBe(page.getByRole('button', { name: /^Claude/u }).element())

    await act(async () => {
      await page.getByRole('button', { name: /^Claude/u }).click()
    })
    await settleBrowserTest()
    await act(async () => {
      await page.getByRole('textbox', { name: '模型 ID', exact: true }).fill('claude-temp')
      await page.getByRole('textbox', { name: '显示名称', exact: true }).fill('Claude Temp')
    })
    await clickIn(dialog(), '保存')
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1)
    await expect.element(page.getByRole('dialog', { name: '编辑 本地兼容', exact: true })).toBeVisible()
    await expect.element(page.getByRole('button', { name: /^Claude Temp/u })).toBeVisible()
    expect(document.activeElement).toBe(page.getByRole('button', { name: /^Claude Temp/u }).element())
    await clickIn(dialog(), '取消')
    await openRow(/^本地兼容/u)
    await expect.element(page.getByRole('button', { name: /^Claude/u })).toBeVisible()
  } finally {
    await fixture.dispose()
  }
})

test('manual model view returns to the provider form on Escape, close and overlay and blocks while locked', async (): Promise<void> => {
  const fixture = mountBrowserTest(notUsedBridge)
  try {
    await renderView(fixture, customModels, settingsView)
    await openRow(/^本地兼容/u)
    const addButton = (): Element => page.getByRole('button', { name: '手动添加模型', exact: true }).element()
    await clickIn(dialog(), '手动添加模型')
    await expect.element(page.getByRole('dialog', { name: '添加手动模型', exact: true })).toBeVisible()
    await act(async () => {
      await page.getByRole('textbox', { name: '模型 ID', exact: true }).fill('escape-model')
      await userEvent.keyboard('{Escape}')
    })
    await settleBrowserTest()
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1)
    await expect.element(page.getByRole('dialog', { name: '编辑 本地兼容', exact: true })).toBeVisible()
    expect(dialog().querySelector('#provider-name')).not.toBeNull()
    expect(dialog().textContent).not.toContain('escape-model')
    expect(document.activeElement).toBe(addButton())

    await clickIn(dialog(), '手动添加模型')
    await expect.element(page.getByRole('dialog', { name: '添加手动模型', exact: true })).toBeVisible()
    await act(async () => {
      await page.getByRole('textbox', { name: '模型 ID', exact: true }).fill('close-model')
      dialog().querySelector<HTMLButtonElement>('[data-slot="dialog-close"]')!.click()
    })
    await settleBrowserTest()
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1)
    await expect.element(page.getByRole('dialog', { name: '编辑 本地兼容', exact: true })).toBeVisible()
    expect(dialog().querySelector('#provider-name')).not.toBeNull()
    expect(dialog().textContent).not.toContain('close-model')
    expect(document.activeElement).toBe(addButton())

    await clickIn(dialog(), '手动添加模型')
    await expect.element(page.getByRole('dialog', { name: '添加手动模型', exact: true })).toBeVisible()
    const overlay = document.querySelector<HTMLElement>('[data-slot="dialog-overlay"]')!
    await act(async () => {
      overlay.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
      overlay.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }))
      overlay.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }))
    })
    await settleBrowserTest()
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1)
    await expect.element(page.getByRole('dialog', { name: '编辑 本地兼容', exact: true })).toBeVisible()
    expect(document.activeElement).toBe(addButton())

    await clickIn(dialog(), '手动添加模型')
    await expect.element(page.getByRole('dialog', { name: '添加手动模型', exact: true })).toBeVisible()
    await act(async () => {
      await page.getByRole('textbox', { name: '模型 ID', exact: true }).fill('locked-model')
    })
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: customModels })
      fixture.root.render(
        <>
          <MemoryRouter>
            <ModelSettings snapshot={customModels} busy />
          </MemoryRouter>
          <AppToaster />
        </>,
      )
    })
    expect(dialog().querySelector('[data-slot="dialog-close"]')).toBeNull()
    expect(page.getByRole('button', { name: '返回手动模型', exact: true }).element().matches(':disabled')).toBe(true)
    await act(async () => {
      await userEvent.keyboard('{Escape}')
    })
    await settleBrowserTest()
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1)
    await expect.element(page.getByRole('dialog', { name: '添加手动模型', exact: true })).toBeVisible()
    expect(dialog().querySelector<HTMLInputElement>('#model-entry-id')!.value).toBe('locked-model')
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: customModels })
      fixture.root.render(
        <>
          <MemoryRouter>
            <ModelSettings snapshot={customModels} busy={false} />
          </MemoryRouter>
          <AppToaster />
        </>,
      )
    })
    await clickIn(dialog(), '手动模型')
    await expect.element(page.getByRole('dialog', { name: '编辑 本地兼容', exact: true })).toBeVisible()
    expect(document.activeElement).toBe(addButton())
  } finally {
    await fixture.dispose()
  }
})

test('manual model view resets dialog scroll and updates the dialog title and description in place', async (): Promise<void> => {
  const baseModel = customModels.models.providers[0]!.models[0]!
  const tallModels: LocalSnapshot = {
    ...customModels,
    scopeId: 'model-settings-drill-scroll',
    models: {
      selection: null,
      providers: [
        {
          ...customModels.models.providers[0]!,
          models: Array.from({ length: 7 }, (_value, index) => ({ ...baseModel, id: `claude-${index}`, name: `Claude ${index}` })),
        },
      ],
    },
  }
  const fixture = mountBrowserTest(notUsedBridge)
  try {
    await page.viewport(960, 420)
    await renderView(fixture, tallModels, settingsView)
    await openRow(/^本地兼容/u)
    const content = dialog()
    expect(content.scrollHeight).toBeGreaterThan(content.clientHeight)
    const savedScrollTop = Math.max(1, Math.floor((content.scrollHeight - content.clientHeight) / 2))
    content.scrollTop = savedScrollTop
    expect(content.scrollTop).toBe(savedScrollTop)
    await clickIn(dialog(), '手动添加模型')
    await expect.element(page.getByRole('dialog', { name: '添加手动模型', exact: true })).toBeVisible()
    await expect.poll(() => dialog().scrollTop).toBe(0)
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1)
    expect(document.querySelectorAll('[data-slot="dialog-content"]')).toHaveLength(1)
    expect(dialog().querySelector('[data-slot="dialog-description"]')?.textContent).toBe('配置手动模型参数与压缩覆盖')
    expect(dialog().querySelector('#provider-name')).toBeNull()
    await act(async () => {
      await page.getByRole('button', { name: '返回手动模型', exact: true }).click()
    })
    await settleBrowserTest()
    await expect.element(page.getByRole('dialog', { name: '编辑 本地兼容', exact: true })).toBeVisible()
    await expect.poll(() => dialog().scrollTop).toBe(savedScrollTop)
    expect(dialog().querySelector('[data-slot="dialog-description"]')?.textContent).toBe('配置模型服务连接')
    expect(dialog().querySelector('#provider-name')).not.toBeNull()
  } finally {
    await page.viewport(1280, 900)
    await fixture.dispose()
  }
})

test('existing compaction opens in custom mode and switching back to default clears fields', async (): Promise<void> => {
  const writes: Parameters<DesktopBridge['saveModelProvider']>[0][] = []
  const customProvider = {
    ...customModels.models.providers[0]!,
    models: [
      {
        ...customModels.models.providers[0]!.models[0]!,
        compaction: {
          thresholdRatio: 0.7,
          retainRatio: 0.2,
          maxTokens: 4096,
          headroomTokens: 32768,
          compactionRetries: 2,
          maxOverflowRetries: 0,
          summaryTarget: { provider: 'anthropic', model: 'claude' },
        },
      },
    ],
  }
  const snapshot: LocalSnapshot = {
    ...local,
    scopeId: 'model-settings-compaction-edit',
    models: { selection: null, providers: [local.models.providers[0]!, customProvider] },
  }
  const fixture = mountBrowserTest({
    saveModelProvider: async (input) => {
      writes.push(input)
      return snapshot.models
    },
  })
  try {
    await renderView(fixture, snapshot, settingsView)
    await openRow(/^本地兼容/u)
    await act(async () => {
      await page.getByRole('button', { name: /^Claude/u }).click()
    })
    await settleBrowserTest()
    const child = dialog()
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1)
    expect(child.querySelectorAll('[data-slot="collapsible-trigger"]')).toHaveLength(0)
    expect(child.textContent).not.toContain('更多选项')
    expect(child.textContent).not.toContain('高级选项')
    expect(page.getByRole('combobox', { name: '上下文压缩', exact: true }).element().textContent).toContain('自定义')
    expect(page.getByRole('spinbutton', { name: '触发阈值 %', exact: true }).element()).toHaveValue(70)
    expect(page.getByRole('combobox', { name: '保留最近上下文', exact: true }).element().textContent).toContain('比例')
    expect(page.getByRole('spinbutton', { name: '保留比例 %', exact: true }).element()).toHaveValue(20)
    expect(page.getByRole('spinbutton', { name: '摘要输出上限', exact: true }).element()).toHaveValue(4096)
    expect(page.getByRole('combobox', { name: '摘要模型', exact: true }).element().textContent).toContain('Anthropic · Claude')
    expect(page.getByRole('spinbutton', { name: '额外预留 headroom', exact: true }).element()).toHaveValue(32768)
    expect(page.getByRole('spinbutton', { name: '额外压缩次数', exact: true }).element()).toHaveValue(2)
    expect(page.getByRole('spinbutton', { name: '溢出恢复上限', exact: true }).element()).toHaveValue(0)
    expect(child.querySelectorAll('.model-compaction-group')).toHaveLength(3)
    await expect.element(page.getByRole('heading', { name: '触发与保留', exact: true })).toBeVisible()
    await expect.element(page.getByRole('heading', { name: '摘要模型', exact: true })).toBeVisible()
    expect(child.querySelector('label[for="model-entry-compaction-summary-model"]')?.textContent).toBe('摘要模型')
    expect(page.getByText('摘要模型', { exact: true }).elements()).toHaveLength(2)
    await expect.element(page.getByRole('heading', { name: '预算与重试', exact: true })).toBeVisible()

    await chooseOption('上下文压缩', '使用默认策略（推荐）')
    expect(child.querySelector('#model-entry-compaction-thresholdRatio')).toBeNull()
    expect(child.querySelector('#model-entry-compaction-summary-model')).toBeNull()
    expect(child.querySelector('#model-entry-compaction-headroomTokens')).toBeNull()
    await clickIn(dialog(), '保存')
    expect(page.getByRole('button', { name: /^Claude/u }).element().textContent).toContain('图片 · 推理')
    expect(page.getByRole('button', { name: /^Claude/u }).element().textContent).not.toContain('自定义压缩')
    await clickIn(dialog(), '保存')
    expect(writes).toHaveLength(1)
    expect(writes[0]?.provider.models[0]?.compaction).toBeUndefined()
    expect('compaction' in (writes[0]?.provider.models[0] ?? {})).toBe(false)
  } finally {
    await fixture.dispose()
  }
})

test('manual model view saves direct capacity, exclusive retain budget, summary target and directly grouped compaction options', async (): Promise<void> => {
  const emptyLocal: LocalSnapshot = {
    ...local,
    scopeId: 'model-settings-manual-model-create',
    models: { selection: null, providers: [] },
  }
  const writes: Parameters<DesktopBridge['saveModelProvider']>[0][] = []
  const fixture = mountBrowserTest({
    discoverModels: async (): Promise<string[]> => [],
    saveModelProvider: async (input) => {
      writes.push(input)
      return { selection: null, providers: [] }
    },
  })
  try {
    await renderView(fixture, { ...emptyLocal, models: { selection: null, providers: local.models.providers } }, settingsView)
    await openRow(/^自定义兼容接口/u)
    await act(async () => {
      await page.getByLabelText('Base URL', { exact: true }).fill('https://manual.example.test/v1')
      await page.getByLabelText('API Key', { exact: true }).fill('manual-key')
    })
    await expect.element(page.getByText('接口未返回可用模型，请手动添加。', { exact: true })).toBeVisible()
    expect([...dialog().querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim() === '连接')!.disabled).toBe(true)
    await clickIn(dialog(), '手动添加模型')
    await expect.element(page.getByRole('dialog', { name: '添加手动模型', exact: true })).toBeVisible()
    const child = dialog()
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1)
    expect(child.querySelector<HTMLInputElement>('#model-entry-context')!.value).toBe('128000')
    expect(child.querySelector<HTMLInputElement>('#model-entry-output')!.value).toBe('8192')
    expect(child.querySelector('[data-slot="field-description"]')).toBeNull()
    expect(child.querySelector('#model-entry-compaction-thresholdRatio')).toBeNull()
    expect(child.querySelectorAll('[data-slot="collapsible-trigger"]')).toHaveLength(0)
    expect(child.textContent).not.toContain('更多选项')
    expect(child.textContent).not.toContain('高级选项')
    await act(async () => {
      await page.getByRole('textbox', { name: '模型 ID', exact: true }).fill('manual-model')
    })
    expect(child.querySelector<HTMLInputElement>('#model-entry-name')!.value).toBe('manual-model')
    await chooseOption('上下文压缩', '自定义')
    expect(child.querySelectorAll('[data-slot="collapsible-trigger"]')).toHaveLength(0)
    expect(child.querySelector('#model-entry-compaction-headroomTokens')).not.toBeNull()
    expect(child.querySelector('#model-entry-compaction-compactionRetries')).not.toBeNull()
    expect(child.querySelector('#model-entry-compaction-maxOverflowRetries')).not.toBeNull()
    expect([...child.querySelectorAll('button')].some((button) => /更多选项|高级选项/u.test(button.textContent ?? ''))).toBe(false)
    const threshold = page.getByRole('spinbutton', { name: '触发阈值 %', exact: true }).element()
    expect(threshold).toHaveValue(null)
    expect(threshold.getAttribute('placeholder')).toBe('80')
    expect(child.querySelector('#model-entry-compaction-retainRatio')).not.toBeNull()
    expect(child.querySelector('#model-entry-compaction-retainTokens')).toBeNull()
    await act(async () => {
      await page.getByRole('spinbutton', { name: '保留比例 %', exact: true }).fill('25')
    })

    await chooseOption('保留最近上下文', '固定 tokens')
    expect(child.querySelector('#model-entry-compaction-retainRatio')).toBeNull()
    expect(child.querySelector<HTMLInputElement>('#model-entry-compaction-retainTokens')!.value).toBe('19169')
    await act(async () => {
      await page.getByRole('spinbutton', { name: '保留 tokens', exact: true }).fill('12000')
    })
    await chooseOption('保留最近上下文', '比例')
    expect(child.querySelector('#model-entry-compaction-retainTokens')).toBeNull()
    expect(child.querySelector<HTMLInputElement>('#model-entry-compaction-retainRatio')!.value).toBe('25')
    await chooseOption('保留最近上下文', '固定 tokens')
    expect(child.querySelector('#model-entry-compaction-retainRatio')).toBeNull()
    expect(child.querySelector<HTMLInputElement>('#model-entry-compaction-retainTokens')!.value).toBe('12000')
    await act(async () => {
      await page.getByRole('spinbutton', { name: '触发阈值 %', exact: true }).fill('75')
      await page.getByRole('spinbutton', { name: '摘要输出上限', exact: true }).fill('3000')
    })
    await chooseOption('摘要模型', /Anthropic · Claude/u)
    await act(async () => {
      await page.getByRole('checkbox', { name: '支持图片', exact: true }).click()
      await page.getByRole('checkbox', { name: '推理模型', exact: true }).click()
      await page.getByRole('spinbutton', { name: '额外预留 headroom', exact: true }).fill('2000')
      await page.getByRole('spinbutton', { name: '额外压缩次数', exact: true }).fill('2')
      await page.getByRole('spinbutton', { name: '溢出恢复上限', exact: true }).fill('0')
    })
    await clickIn(dialog(), '保存')
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1)
    await expect.element(page.getByRole('dialog', { name: '连接 manual.example.test', exact: true })).toBeVisible()
    expect(page.getByRole('button', { name: /^manual-model/u }).element().textContent).toContain('图片 · 推理 · 自定义压缩')
    expect(document.activeElement).toBe(page.getByRole('button', { name: '手动添加模型', exact: true }).element())
    await clickIn(dialog(), '连接')
    expect(writes).toHaveLength(1)
    expect(writes[0]?.provider.models[0]).toEqual({
      id: 'manual-model',
      name: 'manual-model',
      contextWindow: 128000,
      maxTokens: 8192,
      input: ['text', 'image'],
      reasoning: true,
      compaction: {
        thresholdRatio: 0.75,
        retainTokens: 12000,
        maxTokens: 3000,
        summaryTarget: { provider: 'anthropic', model: 'claude' },
        headroomTokens: 2000,
        compactionRetries: 2,
        maxOverflowRetries: 0,
      },
    })
    expect('retainRatio' in (writes[0]?.provider.models[0]?.compaction ?? {})).toBe(false)
  } finally {
    await fixture.dispose()
  }
})

test('clearing retain tokens returns to ratio mode and keeps saved and reopened state consistent', async (): Promise<void> => {
  const writes: Parameters<DesktopBridge['saveModelProvider']>[0][] = []
  const fixture = mountBrowserTest({
    discoverModels: async (): Promise<string[]> => [],
    saveModelProvider: async (input) => {
      writes.push(input)
      return customModels.models
    },
  })
  try {
    await renderView(fixture, customModels, settingsView)
    await openRow(/^本地兼容/u)
    await act(async () => {
      await page.getByRole('button', { name: /^Claude/u }).click()
    })
    await settleBrowserTest()
    const child = dialog()
    await chooseOption('上下文压缩', '自定义')
    await chooseOption('保留最近上下文', '固定 tokens')
    await act(async () => {
      await page.getByRole('spinbutton', { name: '保留 tokens', exact: true }).fill('12000')
      await page.getByRole('spinbutton', { name: '保留 tokens', exact: true }).fill('')
    })
    expect(page.getByRole('combobox', { name: '保留最近上下文', exact: true }).element().textContent).toContain('比例')
    expect(child.querySelector('#model-entry-compaction-retainTokens')).toBeNull()
    expect(child.querySelector<HTMLInputElement>('#model-entry-compaction-retainRatio')!.value).toBe('')
    await clickIn(child, '保存')
    await expect.element(page.getByRole('dialog', { name: '编辑 本地兼容', exact: true })).toBeVisible()
    await act(async () => {
      await page.getByRole('button', { name: /^Claude/u }).click()
    })
    await settleBrowserTest()
    expect(page.getByRole('combobox', { name: '保留最近上下文', exact: true }).element().textContent).toContain('比例')
    expect(dialog().querySelector('#model-entry-compaction-retainTokens')).toBeNull()
    expect(dialog().querySelector('#model-entry-compaction-retainRatio')).not.toBeNull()
    await clickIn(dialog(), '保存')
    await clickIn(dialog(), '保存')
    expect(writes).toHaveLength(1)
    expect(writes[0]?.provider.models[0]?.compaction).toEqual({})
  } finally {
    await fixture.dispose()
  }
})

test('manual model view rejects whitespace and duplicate model IDs with inline feedback', async (): Promise<void> => {
  const fixture = mountBrowserTest(notUsedBridge)
  try {
    await renderView(fixture, customModels, settingsView)
    await openRow(/^本地兼容/u)
    await clickIn(dialog(), '手动添加模型')
    await expect.element(page.getByRole('dialog', { name: '添加手动模型', exact: true })).toBeVisible()
    const current = dialog()
    const modelId = current.querySelector<HTMLInputElement>('#model-entry-id')!
    await act(async () => {
      await page.getByRole('textbox', { name: '模型 ID', exact: true }).fill('   ')
    })
    await clickIn(current, '保存')
    await expect.element(page.getByRole('dialog', { name: '添加手动模型', exact: true })).toBeVisible()
    expect(modelId.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(modelId)
    expect(current.textContent).toContain('请输入模型 ID。')
    await act(async () => {
      await page.getByRole('textbox', { name: '模型 ID', exact: true }).fill('claude')
    })
    await clickIn(current, '保存')
    await expect.element(page.getByRole('dialog', { name: '添加手动模型', exact: true })).toBeVisible()
    expect(modelId.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(modelId)
    expect(current.textContent).toContain('模型 ID“claude”已存在。')
    await act(async () => {
      await page.getByRole('textbox', { name: '模型 ID', exact: true }).fill('new-model')
    })
    await clickIn(current, '保存')
    await expect.element(page.getByRole('dialog', { name: '编辑 本地兼容', exact: true })).toBeVisible()
    await expect.element(page.getByRole('button', { name: /^new-model/u })).toBeVisible()
  } finally {
    await fixture.dispose()
  }
})

test('summary model inherits the current model when switched back and clears summaryTarget only', async (): Promise<void> => {
  const writes: Parameters<DesktopBridge['saveModelProvider']>[0][] = []
  const customProvider = {
    ...customModels.models.providers[0]!,
    models: [
      {
        ...customModels.models.providers[0]!.models[0]!,
        compaction: { thresholdRatio: 0.7, summaryTarget: { provider: 'anthropic', model: 'claude' } },
      },
    ],
  }
  const snapshot: LocalSnapshot = {
    ...local,
    scopeId: 'model-settings-summary-current',
    models: { selection: null, providers: [local.models.providers[0]!, customProvider] },
  }
  const fixture = mountBrowserTest({
    saveModelProvider: async (input) => {
      writes.push(input)
      return snapshot.models
    },
  })
  try {
    await renderView(fixture, snapshot, settingsView)
    await openRow(/^本地兼容/u)
    await act(async () => {
      await page.getByRole('button', { name: /^Claude/u }).click()
    })
    await settleBrowserTest()
    expect(page.getByRole('combobox', { name: '摘要模型', exact: true }).element().textContent).toContain('Anthropic · Claude')
    await chooseOption('摘要模型', '沿用当前模型')
    await clickIn(dialog(), '保存')
    await clickIn(dialog(), '保存')
    expect(writes).toHaveLength(1)
    expect(writes[0]?.provider.models[0]?.compaction).toEqual({ thresholdRatio: 0.7 })
  } finally {
    await fixture.dispose()
  }
})

test('summary model options include configured models while catalogs load and discovered draft models', async (): Promise<void> => {
  const snapshot: LocalSnapshot = {
    ...customModels,
    scopeId: 'model-settings-summary-options',
    models: {
      selection: null,
      providers: [
        {
          ...customModels.models.providers[0]!,
          models: [],
          catalog: {
            revision: 1,
            status: 'loading',
            updatedAt: 1,
            error: null,
            models: [{ id: 'catalog-model', name: 'Catalog Model', contextWindow: 128000, maxTokens: 8192, input: ['text'], reasoning: false }],
          },
        },
      ],
    },
  }
  const fixture = mountBrowserTest({
    discoverModels: async () => ['discovered-model'],
  })
  try {
    await renderView(fixture, snapshot, settingsView)
    await openRow(/^本地兼容/u)
    await expect.poll(() => dialog().textContent, { timeout: 3000 }).toContain('已发现 1 个模型')
    await clickIn(dialog(), '手动添加模型')
    await expect.element(page.getByRole('dialog', { name: '添加手动模型', exact: true })).toBeVisible()
    await chooseOption('上下文压缩', '自定义')
    await act(async () => {
      await page.getByRole('combobox', { name: '摘要模型', exact: true }).click()
    })
    await expect.element(page.getByRole('option', { name: /本地兼容 · Catalog Model（catalog-model）/u })).toBeVisible()
    await expect.element(page.getByRole('option', { name: /本地兼容 · discovered-model/u })).toBeVisible()
  } finally {
    toast.dismiss()
    await fixture.dispose()
  }
})

test('manual model view preserves an unavailable saved summary target and removes models from its footer', async (): Promise<void> => {
  const writes: Parameters<DesktopBridge['saveModelProvider']>[0][] = []
  const customProvider = {
    ...customModels.models.providers[0]!,
    models: [
      {
        ...customModels.models.providers[0]!.models[0]!,
        compaction: { summaryTarget: { provider: 'missing-provider', model: 'missing-model' } },
      },
    ],
  }
  const snapshot: LocalSnapshot = {
    ...local,
    scopeId: 'model-settings-summary-preserve',
    models: { selection: null, providers: [customProvider] },
  }
  const fixture = mountBrowserTest({
    saveModelProvider: async (input) => {
      writes.push(input)
      return snapshot.models
    },
  })
  try {
    await renderView(fixture, snapshot, settingsView)
    await openRow(/^本地兼容/u)
    await act(async () => {
      await page.getByRole('button', { name: /^Claude/u }).click()
    })
    await settleBrowserTest()
    const current = dialog()
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1)
    expect(page.getByRole('combobox', { name: '摘要模型', exact: true }).element().textContent).toContain('missing-provider / missing-model（当前不可用）')
    await clickIn(current, '保存')
    await clickIn(dialog(), '保存')
    expect(writes).toHaveLength(1)
    expect(writes[0]?.provider.models[0]?.compaction?.summaryTarget).toEqual({ provider: 'missing-provider', model: 'missing-model' })

    await openRow(/^本地兼容/u)
    await act(async () => {
      await page.getByRole('button', { name: /^Claude/u }).click()
    })
    await settleBrowserTest()
    const removeButton = page.getByRole('button', { name: '移除模型 Claude', exact: true })
    await expect.element(removeButton).toBeVisible()
    expect(removeButton.element().className).toContain('is-danger')
    await clickIn(dialog(), '移除模型')
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1)
    await expect.element(page.getByRole('dialog', { name: '编辑 本地兼容', exact: true })).toBeVisible()
    expect(dialog().querySelector('.model-entry-row')).toBeNull()
    expect(document.activeElement).toBe(page.getByRole('button', { name: '手动添加模型', exact: true }).element())
    await clickIn(dialog(), '取消')
    expect(writes).toHaveLength(1)
  } finally {
    await fixture.dispose()
  }
})

test('manual model view validates required fields and focuses invalid compaction fields without disclosures', async (): Promise<void> => {
  const fixture = mountBrowserTest(notUsedBridge)
  try {
    await renderView(fixture, customModels, settingsView)
    await openRow(/^本地兼容/u)
    await clickIn(dialog(), '手动添加模型')
    const current = dialog()
    await expect.element(page.getByRole('dialog', { name: '添加手动模型', exact: true })).toBeVisible()
    await clickIn(current, '保存')
    const modelId = current.querySelector<HTMLInputElement>('#model-entry-id')!
    expect(modelId.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(modelId)
    await act(async () => {
      await page.getByRole('textbox', { name: '模型 ID', exact: true }).fill('new-model')
    })
    const context = current.querySelector<HTMLInputElement>('#model-entry-context')!
    await act(async () => {
      await page.getByRole('spinbutton', { name: '上下文窗口', exact: true }).fill('0')
    })
    expect(context.value).toBe('0')
    await act(async () => {
      await page.getByRole('spinbutton', { name: '上下文窗口', exact: true }).fill('')
    })
    expect(context.value).toBe('')
    await act(async () => {
      await page.getByRole('spinbutton', { name: '上下文窗口', exact: true }).fill('1.5')
    })
    await act(async () => {
      current.querySelector('form')!.requestSubmit()
    })
    await settleBrowserTest()
    expect(context.validity.stepMismatch).toBe(true)
    expect(context.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(context)
    await act(async () => {
      await page.getByRole('spinbutton', { name: '上下文窗口', exact: true }).fill('8192')
    })
    await chooseOption('上下文压缩', '自定义')
    expect(current.querySelectorAll('[data-slot="collapsible-trigger"]')).toHaveLength(0)
    const headroom = current.querySelector<HTMLInputElement>('#model-entry-compaction-headroomTokens')!
    await act(async () => {
      await page.getByRole('spinbutton', { name: '额外预留 headroom', exact: true }).fill('-1')
    })
    await act(async () => {
      current.querySelector('form')!.requestSubmit()
    })
    await settleBrowserTest()
    expect(headroom.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(headroom)
    await expect.poll(() => fixture.container.textContent).toContain('额外预留 headroom')
    expect(current.querySelectorAll('[data-slot="collapsible-trigger"]')).toHaveLength(0)
    expect(current.textContent).not.toContain('更多选项')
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
    const groups = [...fixture.container.ownerDocument.querySelectorAll<HTMLElement>('[data-slot="command-group"]')]
    expect(groups.length).toBeGreaterThanOrEqual(2)
    expect(getComputedStyle(groups[1]!).borderTopStyle).toBe('solid')
    expect(getComputedStyle(groups[1]!).borderTopWidth).toBe('1px')
    const heading = groups[1]!.querySelector<HTMLElement>('[cmdk-group-heading]')!
    expect(getComputedStyle(heading).fontWeight).toBe('600')
    expect(getComputedStyle(heading).fontSize).toBe('12px')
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

test('task model picker explicit selection updates the task and keeps the original profile default behavior', async (): Promise<void> => {
  const selections: SelectTaskModelRequest[] = []
  let defaultCalls = 0
  let current = pickerSnapshot
  const fixture = mountBrowserTest({
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
    selectTaskModel: async (input) => {
      selections.push(input)
      if (input.preserveProfileDefault !== true) current = { ...current, revision: current.revision + 1, models: { ...current.models, selection: input.selection } }
      return current.models
    },
    setDefaultModel: async () => {
      defaultCalls++
      return pickerSnapshot.models
    },
    getLocalSnapshot: async () => current,
    checkLocalSequence: async () => ({ scopeId: current.scopeId, generation: current.generation, version: 1, sequence: current.sequence, resyncRequired: false }),
    loadUiPreferences: async () => ({ ...current, preferences: defaultPreferences() }),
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
    expect('preserveProfileDefault' in selections[0]!).toBe(false)
    expect(useLocalView.getState().snapshot?.models.selection).toEqual({ provider: 'openai', model: 'o3' })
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

test('canceling model provider confirmation leaves the dialog open without an error toast', async (): Promise<void> => {
  let saves = 0
  const fixture = mountBrowserTest({
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
    saveModelProvider: async (): Promise<never> => {
      saves++
      throw new Error("Error invoking remote method 'models:saveModelProvider': OperationCancelledError: 操作已取消。")
    },
  })
  try {
    await renderView(fixture, local, settingsView)
    await openRow(/^Anthropic/u)
    await clickIn(dialog(), '保存')
    expect(saves).toBe(1)
    await expect.poll(() => toastText(fixture)).not.toContain('操作已取消')
    expect(toastText(fixture)).not.toContain('获取模型列表出错')
    await expect.element(page.getByRole('dialog', { name: '编辑 Anthropic', exact: true })).toBeVisible()
  } finally {
    toast.dismiss()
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
    expect([...dialog().querySelectorAll('[role="alert"]')].some((alert) => alert.textContent?.includes('模型目录刷新失败：目录失败'))).toBe(true)
    await clickIn(dialog(), '取消')
    await openRow(/^OpenAI/u)
    await expect.element(page.getByRole('dialog', { name: '编辑 OpenAI', exact: true })).toBeVisible()
    expect(dialog().querySelector('[role="alert"]')).toBeNull()
    await clickIn(dialog(), '保存')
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
    expect([...dialog().querySelectorAll('[role="alert"]')].some((alert) => alert.textContent?.includes('模型目录刷新失败：目录失败'))).toBe(true)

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
    const commonSection = fixture.container.querySelector<HTMLElement>('section[aria-label="常用服务"]')!
    const customSection = fixture.container.querySelector<HTMLElement>('section[aria-label="自定义服务"]')!
    expect(commonSection.nextElementSibling).toBe(customSection)
    expect(commonSection.classList.contains('settings-section')).toBe(true)
    expect(customSection.classList.contains('settings-section')).toBe(true)
    expect(getComputedStyle(customSection).marginTop).toBe('20px')
    expect(getComputedStyle(customSection).borderTopWidth).toBe('1px')
    const customRow = page
      .getByRole('button', { name: /^Memory Provider/u })
      .element()
      .closest<HTMLElement>('.model-provider-row')!
    const removeCustom = customRow.querySelector<HTMLButtonElement>('button[aria-label="移除服务 Memory Provider"]')
    expect(removeCustom).not.toBeNull()
    expect(removeCustom!.className).toContain('model-provider-remove')
    expect(removeCustom!.querySelector('svg')).not.toBeNull()
    expect(customRow.lastElementChild?.contains(removeCustom!)).toBe(true)
    await openRow(/^Memory Provider/u)
    await expect.element(page.getByRole('dialog', { name: '编辑 Memory Provider', exact: true })).toBeVisible()
    expect(dialog().querySelector('.settings-danger-zone')).toBeNull()
    expect(dialog().textContent).not.toContain('移除服务')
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

test('saving a keyed provider immediately syncs its model catalog for use in new tasks', async (): Promise<void> => {
  const emptyLocal: LocalSnapshot = {
    ...local,
    scopeId: 'model-settings-save-catalog',
    models: { providers: [], selection: null },
  }
  const catalogModel = local.models.providers[0]!.catalog.models[0]!
  let current = emptyLocal
  const reads: Parameters<DesktopBridge['getModelCatalog']>[0][] = []
  const fixture = mountBrowserTest({
    discoverModels: async () => [catalogModel.id],
    saveModelProvider: async (input) => {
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
              catalog: { revision: 1, status: 'idle', updatedAt: null, error: null, models: [] },
            },
          ],
        },
      }
      return current.models
    },
    getModelCatalog: async (input) => {
      reads.push(input)
      const provider = current.models.providers.find((candidate) => candidate.id === input.providerId)!
      const ready = {
        ...provider,
        catalog: { revision: 2, status: 'ready' as const, updatedAt: 2, error: null, models: [catalogModel] },
      }
      current = { ...current, revision: current.revision + 1, models: { ...current.models, providers: [ready] } }
      return { scopeId: input.scopeId, generation: input.generation, providerId: input.providerId, revision: 2, provider: ready }
    },
    getLocalSnapshot: async () => current,
    checkLocalSequence: async () => ({ scopeId: current.scopeId, generation: current.generation, version: 1, sequence: current.sequence, resyncRequired: false }),
    loadUiPreferences: async () => ({ ...current, preferences: defaultPreferences() }),
  })
  try {
    await renderView(fixture, emptyLocal, settingsView)
    await openRow(/^自定义兼容接口/u)
    await expect.element(page.getByRole('dialog', { name: '连接 自定义兼容接口', exact: true })).toBeVisible()
    await act(async () => {
      await page.getByLabelText('Base URL', { exact: true }).fill('https://opendesign.example.test/v1')
      await page.getByLabelText('API Key', { exact: true }).fill('opendesign-key')
    })
    await expect.element(page.getByText('已发现 1 个模型，保存后可直接使用，无需手动配置。', { exact: true })).toBeVisible()
    await clickIn(dialog(), '连接')
    await expect.poll(() => reads.length).toBeGreaterThan(0)
    expect(reads[0]).toMatchObject({ providerId: 'custom', refresh: true })
    await expect.poll(() => useLocalView.getState().snapshot?.models.providers[0]?.catalog.models.map((model) => model.id)).toEqual([catalogModel.id])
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
          <AppToaster />
        </>,
      )
    })
    expect(page.getByRole('button', { name: /^OpenAI/u }).element().textContent).toContain('需要 API Key')

    await openRow(/^OpenAI/u)
    await expect.element(page.getByRole('dialog', { name: '编辑 OpenAI', exact: true })).toBeVisible()
    await act(async () => {
      await page.getByLabelText('API Key', { exact: true }).fill('  saved-key  ')
    })
    await clickIn(dialog(), '保存')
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
          <AppToaster />
        </>,
      )
    })
    expect(page.getByRole('button', { name: /^OpenAI/u }).element().textContent).toContain('已连接')
  } finally {
    await fixture.dispose()
  }
})

test('deleting a saved service uses the row trailing trash action and closes after confirmation', async (): Promise<void> => {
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
    const removeButton = page.getByRole('button', { name: '移除服务 Anthropic', exact: true })
    await act(async () => {
      await removeButton.click()
    })
    await settleBrowserTest()
    expect(confirmDialog().textContent).toContain('删除模型接口“Anthropic”？')
    await clickIn(confirmDialog(), '取消')
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(0)

    await act(async () => {
      await removeButton.click()
    })
    await settleBrowserTest()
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
    const removeButton = page.getByRole('button', { name: '移除服务 Anthropic', exact: true })
    await act(async () => {
      await removeButton.click()
    })
    await settleBrowserTest()
    await clickIn(confirmDialog(), '删除服务')
    expect(removeCount).toBe(1)
    expect(confirmDialog().textContent).toContain('删除模型接口“Anthropic”？')
    expect([...confirmDialog().querySelectorAll<HTMLButtonElement>('button')].some((button) => button.disabled)).toBe(false)
    await clickIn(confirmDialog(), '删除服务')
    expect(removeCount).toBe(2)
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1)
    await expect.element(page.getByText('正在删除…', { exact: true })).toBeVisible()
    expect([...confirmDialog().querySelectorAll<HTMLButtonElement>('button')].every((button) => button.disabled)).toBe(true)
    expect(confirmDialog().querySelector('[data-slot="dialog-close"]')).toBeNull()
    await act(async () => {
      await userEvent.keyboard('{Escape}')
    })
    await settleBrowserTest()
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1)

    await settleBrowserTest(() => pending.resolve(current.models))
    await expect.poll(() => document.querySelectorAll('[role="dialog"]').length).toBe(0)
    await expect.element(page.getByRole('button', { name: /^Anthropic/u })).toBeVisible()
  } finally {
    await fixture.dispose()
  }
})

test('model picker shows only the selected model Pi levels and distinguishes default from explicit off', async (): Promise<void> => {
  const capability: ModelReasoningCapability = {
    levels: ['off', 'low', 'high'],
    map: { off: 'none', minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: null },
    default: 'high',
  }
  const reasoningSnapshot: LocalSnapshot = {
    ...pickerSnapshot,
    scopeId: 'model-picker-reasoning-levels',
    models: {
      selection: { provider: 'local', model: 'limited', reasoningEffort: 'low' },
      providers: [
        {
          id: 'local',
          name: 'Local',
          baseURL: 'https://local.invalid/v1',
          api: 'openai-completions',
          hasKey: true,
          models: [],
          catalog: {
            revision: 1,
            status: 'ready',
            updatedAt: 1,
            error: null,
            models: [{ id: 'limited', name: 'Limited', contextWindow: 128000, maxTokens: 8192, input: ['text'], reasoning: true, reasoningCapability: capability }],
          },
        },
      ],
    },
  }
  const selections: ModelSelection[] = []
  let current = reasoningSnapshot
  const fixture = mountBrowserTest({
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
    getLocalSnapshot: async () => current,
    checkLocalSequence: async () => ({ scopeId: current.scopeId, generation: current.generation, version: 1, sequence: current.sequence, resyncRequired: false }),
    loadUiPreferences: async () => ({ ...current, preferences: defaultPreferences() }),
    setDefaultModel: async (input) => {
      selections.push(input.selection)
      current = { ...current, models: { ...current.models, selection: input.selection } }
      return current.models
    },
  })
  try {
    await renderView(fixture, reasoningSnapshot, pickerView)
    await act(async () => {
      await page.getByRole('combobox', { name: '推理强度', exact: true }).click()
    })
    const optionTexts = [...fixture.container.ownerDocument.querySelectorAll<HTMLElement>('[role="option"]')].map((option) => option.textContent ?? '')
    expect(optionTexts).toEqual(['默认（高）', '关闭', '低', '高'])
    expect(fixture.container.ownerDocument.querySelector('.model-picker-option-check')).toBeNull()
    await act(async () => {
      await page.getByRole('option', { name: '关闭', exact: true }).click()
    })
    await expect.poll(() => document.querySelectorAll('[data-slot="select-content"]').length, { timeout: 2000 }).toBe(0)
    await settleBrowserTest()
    expect(selections).toHaveLength(1)
    expect(selections[0]).toEqual({ provider: 'local', model: 'limited', reasoningEffort: 'off' })

    await act(async () => {
      await page.getByRole('combobox', { name: '推理强度', exact: true }).click()
    })
    await act(async () => {
      await page.getByRole('option', { name: '默认（高）', exact: true }).click()
    })
    await expect.poll(() => document.querySelectorAll('[data-slot="select-content"]').length, { timeout: 2000 }).toBe(0)
    await settleBrowserTest()
    expect(selections).toHaveLength(2)
    expect(selections[1]).toEqual({ provider: 'local', model: 'limited' })
  } finally {
    await fixture.dispose()
  }
})

test('model picker normalizes a stale Pi reasoning level after catalog capability refresh', async (): Promise<void> => {
  const capability: ModelReasoningCapability = {
    levels: ['low', 'high'],
    map: { off: null, minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: null },
  }
  const staleSnapshot: LocalSnapshot = {
    ...pickerSnapshot,
    scopeId: 'model-picker-reasoning-normalize',
    models: {
      selection: { provider: 'local', model: 'limited', reasoningEffort: 'max' },
      providers: [
        {
          id: 'local',
          name: 'Local',
          baseURL: 'https://local.invalid/v1',
          api: 'openai-completions',
          hasKey: true,
          models: [],
          catalog: {
            revision: 2,
            status: 'ready',
            updatedAt: 2,
            error: null,
            models: [{ id: 'limited', name: 'Limited', contextWindow: 128000, maxTokens: 8192, input: ['text'], reasoning: true, reasoningCapability: capability }],
          },
        },
      ],
    },
  }
  const selections: ModelSelection[] = []
  const fixture = mountBrowserTest({
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
    getLocalSnapshot: async () => staleSnapshot,
    checkLocalSequence: async () => ({ scopeId: staleSnapshot.scopeId, generation: staleSnapshot.generation, version: 1, sequence: staleSnapshot.sequence, resyncRequired: false }),
    setDefaultModel: async (input) => {
      selections.push(input.selection)
      return staleSnapshot.models
    },
  })
  try {
    await renderView(fixture, staleSnapshot, pickerView)
    await settleBrowserTest()
    expect(selections).toEqual([{ provider: 'local', model: 'limited' }])
    await expect.element(page.getByRole('combobox', { name: '推理强度', exact: true })).toHaveTextContent('默认')
  } finally {
    await fixture.dispose()
  }
})

test('task model picker normalizes a stale reasoning level without changing the profile default', async (): Promise<void> => {
  const taskModel: ModelSelection = { provider: 'local', model: 'limited', reasoningEffort: 'max' }
  const limitedCapability: ModelReasoningCapability = {
    levels: ['off', 'low', 'high'],
    map: { off: 'none', minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: null },
    default: 'high',
  }
  let current = singleModelSnapshot({
    scopeId: 'model-picker-task-normalize',
    selection: { provider: 'local', model: 'limited', reasoningEffort: 'low' },
    capability: limitedCapability,
  })
  const requests: SelectTaskModelRequest[] = []
  let defaultCalls = 0
  const fixture = mountBrowserTest({
    ...stableCatalogBridge(() => current),
    selectTaskModel: async (input) => {
      requests.push(input)
      if (input.preserveProfileDefault !== true) current = { ...current, revision: current.revision + 1, models: { ...current.models, selection: input.selection } }
      return current.models
    },
    setDefaultModel: async () => {
      defaultCalls++
      return current.models
    },
  })
  try {
    await renderView(fixture, current, () => <ModelPicker task={{ task_id: 'task-stale', model: taskModel }} />)
    await expect.poll(() => requests.length, { timeout: 2000 }).toBe(1)
    await settleBrowserTest()
    expect(requests[0]).toMatchObject({ taskId: 'task-stale', expectedModel: taskModel, selection: { provider: 'local', model: 'limited' }, preserveProfileDefault: true })
    expect(current.models.selection).toEqual({ provider: 'local', model: 'limited', reasoningEffort: 'low' })
    expect(useLocalView.getState().snapshot?.models.selection).toEqual({ provider: 'local', model: 'limited', reasoningEffort: 'low' })
    expect(defaultCalls).toBe(0)
  } finally {
    await fixture.dispose()
  }
})

test('model picker retries a failed stale reasoning normalization after a successful catalog refresh', async (): Promise<void> => {
  const capability: ModelReasoningCapability = {
    levels: ['off', 'low', 'high'],
    map: { off: 'none', minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: null },
    default: 'high',
  }
  const snapshot = singleModelSnapshot({ scopeId: 'model-picker-normalize-retry', selection: { provider: 'local', model: 'limited', reasoningEffort: 'max' }, capability })
  const selections: ModelSelection[] = []
  let attempts = 0
  const bridge = stableCatalogBridge(() => snapshot)
  let releaseCatalog!: () => void
  const catalogGate = new Promise<void>((resolve) => {
    releaseCatalog = resolve
  })
  const fixture = mountBrowserTest({
    ...bridge,
    getModelCatalog: async (input) => {
      await catalogGate
      return bridge.getModelCatalog(input)
    },
    setDefaultModel: async (input) => {
      selections.push(input.selection)
      attempts += 1
      if (attempts === 1) throw new Error('目录暂时不可用')
      return snapshot.models
    },
  })
  try {
    await renderView(fixture, snapshot, pickerView)
    await expect.poll(() => selections.length, { timeout: 2000 }).toBe(1)
    await expect.poll(() => fixture.container.querySelector('[role="alert"]')?.textContent ?? '', { timeout: 2000 }).toContain('目录暂时不可用')
    await act(async () => {
      releaseCatalog()
    })
    await expect.poll(() => selections.length, { timeout: 2000 }).toBe(2)
    await settleBrowserTest()
    expect(selections).toEqual([
      { provider: 'local', model: 'limited' },
      { provider: 'local', model: 'limited' },
    ])
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('model picker runs at most one automatic normalization retry when opening the menu refreshes catalogs', async (): Promise<void> => {
  const capability: ModelReasoningCapability = {
    levels: ['off', 'low', 'high'],
    map: { off: 'none', minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: null },
    default: 'high',
  }
  const snapshot = singleModelSnapshot({ scopeId: 'model-picker-normalize-menu-coalesce', selection: { provider: 'local', model: 'limited', reasoningEffort: 'max' }, capability })
  const bridge = stableCatalogBridge(() => snapshot)
  let gate: PromiseWithResolvers<void> | null = null
  let attempts = 0
  const fixture = mountBrowserTest({
    ...bridge,
    getModelCatalog: async (input) => {
      if (gate) await gate.promise
      return bridge.getModelCatalog(input)
    },
    setDefaultModel: async () => {
      attempts += 1
      throw new Error('档位调整失败')
    },
  })
  try {
    await renderView(fixture, snapshot, pickerView)
    await expect.poll(() => attempts, { timeout: 2000 }).toBeGreaterThanOrEqual(1)
    await expect.poll(() => fixture.container.querySelector('[role="alert"]')?.textContent ?? '', { timeout: 2000 }).toContain('档位调整失败')
    await settleBrowserTest()
    const attemptsBeforeOpen = attempts
    gate = Promise.withResolvers<void>()
    await act(async () => {
      await page.getByRole('button', { name: '模型：Local Limited', exact: true }).click()
    })
    await settleBrowserTest()
    expect(attempts).toBe(attemptsBeforeOpen + 1)
    await act(async () => {
      gate!.resolve()
      await Promise.resolve()
    })
    await settleBrowserTest()
    await settleBrowserTest()
    expect(attempts).toBe(attemptsBeforeOpen + 1)
    expect(fixture.container.querySelector('[role="alert"]')?.textContent ?? '').toContain('档位调整失败')
  } finally {
    await fixture.dispose()
  }
})

test('model picker recovers after repeated normalization failures by reopening the menu', async (): Promise<void> => {
  const capability: ModelReasoningCapability = {
    levels: ['off', 'low', 'high'],
    map: { off: 'none', minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: null },
    default: 'high',
  }
  const snapshot = singleModelSnapshot({ scopeId: 'model-picker-normalize-reopen', selection: { provider: 'local', model: 'limited', reasoningEffort: 'max' }, capability })
  const selections: ModelSelection[] = []
  let failNormalize = true
  let attempts = 0
  const fixture = mountBrowserTest({
    ...stableCatalogBridge(() => snapshot),
    setDefaultModel: async (input) => {
      selections.push(input.selection)
      attempts += 1
      if (failNormalize) throw new Error('模型目录暂时不可用')
      return snapshot.models
    },
  })
  const openMenu = async (): Promise<void> => {
    await act(async () => {
      await page.getByRole('button', { name: '模型：Local Limited', exact: true }).click()
    })
    await settleBrowserTest()
  }
  const closeMenu = async (): Promise<void> => {
    await act(async () => {
      fixture.container.ownerDocument.querySelector<HTMLInputElement>('[cmdk-input]')!.focus()
      await userEvent.keyboard('{Escape}')
    })
    await settleBrowserTest()
    await expect.poll(() => fixture.container.ownerDocument.querySelector('[cmdk-input]'), { timeout: 1500 }).toBeNull()
  }
  try {
    await renderView(fixture, snapshot, pickerView)
    await expect.poll(() => selections.length, { timeout: 2000 }).toBeGreaterThanOrEqual(1)
    await expect.poll(() => fixture.container.querySelector('[role="alert"]')?.textContent ?? '', { timeout: 2000 }).toContain('模型目录暂时不可用')
    await settleBrowserTest()
    const attemptsBeforeOpen = attempts
    await openMenu()
    await expect.poll(() => attempts, { timeout: 2000 }).toBe(attemptsBeforeOpen + 1)
    expect(fixture.container.querySelector('[role="alert"]')?.textContent ?? '').toContain('模型目录暂时不可用')
    await closeMenu()
    const attemptsBeforeRecovery = attempts
    failNormalize = false
    await openMenu()
    await expect.poll(() => fixture.container.querySelector('[role="alert"]'), { timeout: 2000 }).toBeNull()
    expect(attempts).toBe(attemptsBeforeRecovery + 1)
    expect(selections.at(-1)).toEqual({ provider: 'local', model: 'limited' })
  } finally {
    await fixture.dispose()
  }
})

test('task model picker refreshes a stale expectedModel after a failed normalization attempt', async (): Promise<void> => {
  const capability: ModelReasoningCapability = {
    levels: ['low', 'high'],
    map: { off: null, minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: null },
  }
  const snapshot = singleModelSnapshot({
    scopeId: 'model-picker-normalize-expected',
    selection: { provider: 'local', model: 'limited', reasoningEffort: 'low' },
    capability,
  })
  const scope = { scopeId: snapshot.scopeId, generation: snapshot.generation, projectId: 'project', conversationId: 'session', taskId: 'task-normalize-expected' }
  const initialTaskModel: ModelSelection = { provider: 'local', model: 'limited', reasoningEffort: 'max' }
  const staleBackendModel: ModelSelection = { provider: 'local', model: 'limited', reasoningEffort: 'xhigh' }
  let backendTaskModel = staleBackendModel
  let workbenchTaskModel = initialTaskModel
  const taskRow = (model: ModelSelection): TaskViewRow => ({
    task: {
      task_id: scope.taskId,
      project_id: scope.projectId,
      task_version: 1,
      revision: 1,
      attempt: 1,
      phase: 'ready',
      owner_device_id: 'owner',
      question_id: null,
      project_version: 1,
      model,
    },
    current_project_version: 1,
  })
  const workbenchFor = (model: ModelSelection) => ({ ...workbenchSnapshot(scope, 1), control: { tasks: [taskRow(model)], commands: [] } })
  const requests: SelectTaskModelRequest[] = []
  let workbenchReads = 0
  const fixture = mountBrowserTest({
    ...stableCatalogBridge(() => snapshot),
    selectTaskModel: async (input) => {
      requests.push(input)
      if (JSON.stringify(input.expectedModel ?? null) !== JSON.stringify(backendTaskModel)) {
        workbenchTaskModel = backendTaskModel
        throw new Error('模型选择已改变，请刷新。')
      }
      backendTaskModel = input.selection
      workbenchTaskModel = input.selection
      return snapshot.models
    },
    getWorkbenchSnapshot: async () => {
      workbenchReads += 1
      return workbenchFor(workbenchTaskModel)
    },
  })
  const TaskPickerHarness = (): ReactElement => {
    const workbench = useWorkbench((state) => state.snapshot)
    const task = workbench?.control?.tasks[0]?.task
    return <ModelPicker task={task ? { task_id: task.task_id, ...(task.model !== undefined ? { model: task.model } : {}) } : { task_id: scope.taskId }} />
  }
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot })
      useWorkbench.setState({ snapshot: workbenchFor(workbenchTaskModel), projectId: scope.projectId, taskId: scope.taskId })
      fixture.root.render(
        <MemoryRouter>
          <TaskPickerHarness />
        </MemoryRouter>,
      )
    })
    await expect.poll(() => requests.length, { timeout: 2000 }).toBe(2)
    await settleBrowserTest()
    expect(workbenchReads).toBeGreaterThan(0)
    expect(requests[0]).toMatchObject({ taskId: scope.taskId, expectedModel: initialTaskModel, selection: { provider: 'local', model: 'limited' }, preserveProfileDefault: true })
    expect(requests[1]).toMatchObject({ taskId: scope.taskId, expectedModel: staleBackendModel, selection: { provider: 'local', model: 'limited' }, preserveProfileDefault: true })
    expect(backendTaskModel).toEqual({ provider: 'local', model: 'limited' })
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('model picker clears a normalization error once normalization is no longer needed', async (): Promise<void> => {
  const capability: ModelReasoningCapability = {
    levels: ['off', 'low', 'high'],
    map: { off: 'none', minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: null },
    default: 'high',
  }
  const snapshot = singleModelSnapshot({ scopeId: 'model-picker-normalize-clear', selection: { provider: 'local', model: 'limited', reasoningEffort: 'max' }, capability })
  const fixture = mountBrowserTest({
    ...stableCatalogBridge(() => snapshot),
    setDefaultModel: async () => {
      throw new Error('档位调整失败')
    },
  })
  try {
    await renderView(fixture, snapshot, pickerView)
    await expect.poll(() => fixture.container.querySelector('[role="alert"]')?.textContent ?? '', { timeout: 2000 }).toContain('档位调整失败')
    const recovered = singleModelSnapshot({
      scopeId: snapshot.scopeId,
      selection: { provider: 'local', model: 'limited', reasoningEffort: 'max' },
      capability: {
        levels: ['off', 'low', 'high', 'max'],
        map: { off: 'none', minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: 'max' },
        default: 'high',
      },
    })
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: recovered })
    })
    await expect.poll(() => fixture.container.querySelector('[role="alert"]'), { timeout: 2000 }).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('model picker waits until enabled before normalizing a stale reasoning level', async (): Promise<void> => {
  const capability: ModelReasoningCapability = {
    levels: ['off', 'low', 'high'],
    map: { off: 'none', minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: null },
    default: 'high',
  }
  const snapshot = singleModelSnapshot({ scopeId: 'model-picker-normalize-disabled', selection: { provider: 'local', model: 'limited', reasoningEffort: 'max' }, capability })
  const selections: ModelSelection[] = []
  const fixture = mountBrowserTest({
    ...stableCatalogBridge(() => snapshot),
    setDefaultModel: async (input) => {
      selections.push(input.selection)
      return snapshot.models
    },
  })
  const renderEnabled = (enabled: boolean): Promise<void> =>
    settleBrowserTest(() => {
      useLocalView.setState({ snapshot })
      fixture.root.render(
        <MemoryRouter>
          <PickerHarness enabled={enabled} />
        </MemoryRouter>,
      )
    })
  try {
    await renderEnabled(false)
    await settleBrowserTest()
    expect(selections).toEqual([])
    await renderEnabled(true)
    await expect.poll(() => selections.length, { timeout: 2000 }).toBe(1)
    await settleBrowserTest()
    expect(selections[0]).toEqual({ provider: 'local', model: 'limited' })
  } finally {
    await fixture.dispose()
  }
})

test('model picker normalizes unsupported reasoning effort when the model has no resolved capability', async (): Promise<void> => {
  let current = singleModelSnapshot({ scopeId: 'model-picker-unresolved-reasoning', selection: { provider: 'local', model: 'limited', reasoningEffort: 'max' } })
  const selections: ModelSelection[] = []
  const fixture = mountBrowserTest({
    ...stableCatalogBridge(() => current),
    setDefaultModel: async (input) => {
      selections.push(input.selection)
      current = { ...current, models: { ...current.models, selection: input.selection } }
      return current.models
    },
  })
  try {
    await renderView(fixture, current, pickerView)
    await expect.poll(() => selections.length, { timeout: 2000 }).toBe(1)
    await settleBrowserTest()
    expect(selections).toEqual([{ provider: 'local', model: 'limited' }])
    const reasoning = page.getByRole('combobox', { name: '推理强度', exact: true })
    await expect.element(reasoning).toHaveTextContent('默认')
    await act(async () => {
      await reasoning.click()
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100))
    })
    expect([...fixture.container.ownerDocument.querySelectorAll<HTMLElement>('[role="option"]')].map((option) => option.textContent?.trim())).toEqual(['默认'])
    await act(async () => {
      await page.getByRole('option', { name: '默认', exact: true }).click()
    })
    await expect.poll(() => fixture.container.ownerDocument.querySelectorAll('[data-slot="select-content"]').length, { timeout: 2000 }).toBe(0)
    await settleBrowserTest()
    expect(selections).toHaveLength(1)
  } finally {
    await fixture.dispose()
  }
})

test('model picker strips stale reasoning effort when the model does not reason', async (): Promise<void> => {
  const capability: ModelReasoningCapability = {
    levels: ['off', 'low', 'high'],
    map: { off: 'none', minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: null },
    default: 'high',
  }
  const snapshot = singleModelSnapshot({
    scopeId: 'model-picker-non-reasoning',
    selection: { provider: 'local', model: 'limited', reasoningEffort: 'high' },
    reasoning: false,
    capability,
  })
  const selections: ModelSelection[] = []
  const fixture = mountBrowserTest({
    ...stableCatalogBridge(() => snapshot),
    setDefaultModel: async (input) => {
      selections.push(input.selection)
      return snapshot.models
    },
  })
  try {
    await renderView(fixture, snapshot, pickerView)
    await expect.poll(() => selections.length, { timeout: 2000 }).toBe(1)
    await settleBrowserTest()
    expect(selections).toEqual([{ provider: 'local', model: 'limited' }])
    expect(fixture.container.querySelector('.model-picker-reasoning-chip')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('model picker clears a stale catalog error when enabled again before the new refresh settles', async (): Promise<void> => {
  const snapshot = singleModelSnapshot({ scopeId: 'model-picker-catalog-error-toggle', selection: { provider: 'local', model: 'limited' } })
  const bridge = stableCatalogBridge(() => snapshot)
  let fail = true
  let gate: PromiseWithResolvers<void> | null = null
  const fixture = mountBrowserTest({
    ...bridge,
    getModelCatalog: async (input) => {
      if (fail) throw new Error('目录暂时不可用')
      if (gate) await gate.promise
      return bridge.getModelCatalog(input)
    },
  })
  const renderEnabled = (enabled: boolean): Promise<void> =>
    settleBrowserTest(() => {
      useLocalView.setState({ snapshot })
      fixture.root.render(
        <MemoryRouter>
          <PickerHarness enabled={enabled} />
        </MemoryRouter>,
      )
    })
  try {
    await renderEnabled(true)
    await expect.poll(() => fixture.container.querySelector('[role="alert"]')?.textContent ?? '', { timeout: 2000 }).toBe('模型目录读取失败，请刷新重试。')
    await renderEnabled(false)
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
    fail = false
    gate = Promise.withResolvers<void>()
    await renderEnabled(true)
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
    await settleBrowserTest(() => gate!.resolve())
    await settleBrowserTest()
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('model picker hides a stale catalog error immediately when the provider set changes', async (): Promise<void> => {
  const onlyOpenAi: LocalSnapshot = {
    ...pickerSnapshot,
    scopeId: 'model-picker-catalog-error-providers',
    models: { ...pickerSnapshot.models, providers: [pickerSnapshot.models.providers[0]!] },
  }
  let current = pickerSnapshot
  const bridge = stableCatalogBridge(() => current)
  let fail = true
  let gate: PromiseWithResolvers<void> | null = null
  const fixture = mountBrowserTest({
    ...bridge,
    getModelCatalog: async (input) => {
      if (fail) throw new Error('目录暂时不可用')
      if (gate) await gate.promise
      return bridge.getModelCatalog(input)
    },
  })
  try {
    await renderView(fixture, current, pickerView)
    await expect.poll(() => fixture.container.querySelector('[role="alert"]')?.textContent ?? '', { timeout: 2000 }).toBe('模型目录读取失败，请刷新重试。')
    fail = false
    gate = Promise.withResolvers<void>()
    current = onlyOpenAi
    await renderView(fixture, current, pickerView)
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
    await settleBrowserTest(() => gate!.resolve())
    await settleBrowserTest()
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('catalog refresh start clears only the catalog error and keeps the selection error toast', async (): Promise<void> => {
  const bridge = stableCatalogBridge(() => pickerSnapshot)
  let fail = true
  let gate: PromiseWithResolvers<void> | null = null
  const fixture = mountBrowserTest({
    ...bridge,
    getModelCatalog: async (input) => {
      if (fail) throw new Error('目录暂时不可用')
      if (gate) await gate.promise
      return bridge.getModelCatalog(input)
    },
    setDefaultModel: async () => {
      throw new Error('模型选择被拒绝')
    },
  })
  try {
    await renderView(fixture, pickerSnapshot, pickerView)
    await expect.poll(() => fixture.container.querySelector('[role="alert"]')?.textContent ?? '', { timeout: 2000 }).toBe('模型目录读取失败，请刷新重试。')
    await act(async () => {
      await page.getByRole('button', { name: '模型：OpenAI GPT', exact: true }).click()
    })
    await settleBrowserTest()
    await act(async () => {
      await page.getByRole('option', { name: /o3/u }).click()
    })
    await settleBrowserTest()
    await expect.poll(() => toastText(fixture), { timeout: 2000 }).toContain('模型选择被拒绝')
    expect(fixture.container.querySelector('[role="alert"]')?.textContent).toBe('模型目录读取失败，请刷新重试。')
    fail = false
    gate = Promise.withResolvers<void>()
    await act(async () => {
      await page.getByRole('button', { name: '模型：OpenAI GPT', exact: true }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
    expect(toastText(fixture)).toContain('模型选择被拒绝')
    await settleBrowserTest(() => gate!.resolve())
    await settleBrowserTest()
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
    expect(toastText(fixture)).toContain('模型选择被拒绝')
  } finally {
    toast.dismiss()
    await fixture.dispose()
  }
})

test('model picker clears a catalog refresh error after a successful reopen refresh', async (): Promise<void> => {
  let fail = false
  const fixture = mountBrowserTest({
    getModelCatalog: async (input) => {
      if (fail) throw new Error('目录暂时不可用')
      const provider = local.models.providers.find((entry) => entry.id === input.providerId)!
      return { scopeId: input.scopeId, generation: input.generation, providerId: input.providerId, revision: provider.catalog.revision, provider }
    },
    setDefaultModel: async () => local.models,
  })
  try {
    await renderView(fixture, local, pickerView)
    await settleBrowserTest()
    fail = true
    await act(async () => {
      await page.getByRole('button', { name: '模型：Anthropic Claude', exact: true }).click()
    })
    await expect.poll(() => fixture.container.querySelector('[role="alert"]')?.textContent ?? '', { timeout: 2000 }).toBe('模型目录读取失败，请刷新重试。')
    await act(async () => {
      fixture.container.ownerDocument.querySelector<HTMLInputElement>('[cmdk-input]')!.focus()
      await userEvent.keyboard('{Escape}')
    })
    await settleBrowserTest()
    fail = false
    await act(async () => {
      await page.getByRole('button', { name: '模型：Anthropic Claude', exact: true }).click()
    })
    await expect.poll(() => fixture.container.querySelector('[role="alert"]'), { timeout: 2000 }).toBeNull()
    await expect.element(page.getByRole('option', { name: /Claude/u })).toBeVisible()
  } finally {
    await fixture.dispose()
  }
})

test('model picker ignores stale catalog refresh failures and successes across providers', async (): Promise<void> => {
  type CatalogCall = {
    input: Parameters<DesktopBridge['getModelCatalog']>[0]
    resolve: (provider: LocalSnapshot['models']['providers'][number] | null) => void
    reject: (error: Error) => void
  }
  let manual = false
  const pending: CatalogCall[] = []
  const providerFor = (providerId: string): LocalSnapshot['models']['providers'][number] | null => pickerSnapshot.models.providers.find((entry) => entry.id === providerId) ?? null
  const fixture = mountBrowserTest({
    getModelCatalog: (input) => {
      if (!manual) {
        const provider = providerFor(input.providerId)
        return Promise.resolve({ scopeId: input.scopeId, generation: input.generation, providerId: input.providerId, revision: provider?.catalog.revision ?? 0, provider })
      }
      return new Promise((resolve, reject) => {
        pending.push({
          input,
          resolve: (provider) => resolve({ scopeId: input.scopeId, generation: input.generation, providerId: input.providerId, revision: provider?.catalog.revision ?? 0, provider }),
          reject,
        })
      })
    },
  })
  const openMenu = async (): Promise<void> => {
    await act(async () => {
      await page.getByRole('button', { name: '模型：OpenAI GPT', exact: true }).click()
    })
    await settleBrowserTest()
  }
  const closeMenu = async (): Promise<void> => {
    await act(async () => {
      fixture.container.ownerDocument.querySelector<HTMLInputElement>('[cmdk-input]')!.focus()
      await userEvent.keyboard('{Escape}')
    })
    await settleBrowserTest()
    await expect.poll(() => fixture.container.ownerDocument.querySelector('[cmdk-input]'), { timeout: 1500 }).toBeNull()
  }
  let consumed = 0
  const takeRequest = async (): Promise<CatalogCall[]> => {
    await expect.poll(() => pending.length - consumed, { timeout: 2000 }).toBe(2)
    const calls = pending.slice(consumed)
    consumed = pending.length
    return calls
  }
  const settleCalls = async (calls: CatalogCall[], settle: (call: CatalogCall) => void): Promise<void> => {
    await act(async () => {
      calls.forEach(settle)
      await Promise.resolve()
    })
    await settleBrowserTest()
  }
  try {
    await renderView(fixture, pickerSnapshot, pickerView)
    await settleBrowserTest()
    manual = true
    await openMenu()
    await expect.poll(() => fixture.container.ownerDocument.querySelector('[cmdk-input]') !== null, { timeout: 1500 }).toBe(true)
    const older = await takeRequest()
    await closeMenu()
    await openMenu()
    const newer = await takeRequest()
    await settleCalls(newer, (call) => call.resolve(providerFor(call.input.providerId)))
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
    await settleCalls(older, (call) => call.reject(new Error('旧目录失败')))
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
    await closeMenu()
    await openMenu()
    const olderSuccess = await takeRequest()
    await closeMenu()
    await openMenu()
    const newerFailure = await takeRequest()
    await settleCalls(newerFailure, (call) => {
      if (call === newerFailure[0]) call.reject(new Error('新目录失败'))
      else call.resolve(providerFor(call.input.providerId))
    })
    await expect.poll(() => fixture.container.querySelector('[role="alert"]')?.textContent ?? '', { timeout: 2000 }).toContain('模型目录读取失败，请刷新重试。')
    await settleCalls(olderSuccess, (call) => call.resolve(providerFor(call.input.providerId)))
    expect(fixture.container.querySelector('[role="alert"]')?.textContent ?? '').toContain('模型目录读取失败，请刷新重试。')
    await closeMenu()
    await openMenu()
    const recovery = await takeRequest()
    await settleCalls(recovery, (call) => call.resolve(providerFor(call.input.providerId)))
    await expect.poll(() => fixture.container.querySelector('[role="alert"]'), { timeout: 2000 }).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('model picker keeps a selection error when a catalog refresh succeeds', async (): Promise<void> => {
  const fixture = mountBrowserTest({
    getModelCatalog: async (input) => {
      const provider = pickerSnapshot.models.providers.find((entry) => entry.id === input.providerId) ?? null
      return { scopeId: input.scopeId, generation: input.generation, providerId: input.providerId, revision: provider?.catalog.revision ?? 0, provider }
    },
    setDefaultModel: async () => {
      throw new Error('模型选择被拒绝')
    },
  })
  try {
    await renderView(fixture, pickerSnapshot, pickerView)
    await settleBrowserTest()
    await act(async () => {
      await page.getByRole('button', { name: '模型：OpenAI GPT', exact: true }).click()
    })
    await settleBrowserTest()
    await act(async () => {
      await page.getByRole('option', { name: /o3/u }).click()
    })
    await settleBrowserTest()
    await expect.poll(() => toastText(fixture), { timeout: 2000 }).toContain('模型选择被拒绝')
    expect(fixture.container.querySelector('.model-picker-notice[role="alert"]')).toBeNull()
    await act(async () => {
      await page.getByRole('button', { name: '模型：OpenAI GPT', exact: true }).click()
    })
    await settleBrowserTest()
    await expect.poll(() => toastText(fixture), { timeout: 2000 }).toContain('模型选择被拒绝')
    expect(fixture.container.querySelector('.model-picker-notice[role="alert"]')).toBeNull()
  } finally {
    toast.dismiss()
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
