import { act } from 'react'
import { MemoryRouter } from 'react-router'
import { expect, test } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import type { ModelSelection } from '@workspace/shared/capabilities'
import type { LocalSnapshot } from '@workspace/shared/shell'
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
        persistence: 'protected',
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
}

test('model settings opens a provider from the list and presets prefill a new service', async (): Promise<void> => {
  const fixture = mountBrowserTest(notUsedBridge)
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      fixture.root.render(
        <MemoryRouter>
          <ModelSettings snapshot={local} busy={false} />
        </MemoryRouter>,
      )
    })
    await expect.element(page.getByRole('heading', { name: '模型服务', exact: true })).toBeVisible()
    await expect.element(page.getByRole('heading', { name: '默认模型', exact: true })).toBeVisible()
    expect(fixture.container.querySelector('#provider-id')).toBeNull()

    await act(async () => {
      await page.getByRole('button', { name: /^Anthropic /u }).click()
    })
    await settleBrowserTest()
    await expect.element(page.getByRole('heading', { name: 'Anthropic', exact: true })).toBeVisible()
    expect(document.activeElement).toBe(fixture.container.querySelector('.settings-view-head h2'))
    expect(fixture.container.querySelector<HTMLInputElement>('#provider-id')!.readOnly).toBe(true)
    expect(fixture.container.querySelector<HTMLElement>('.model-entry-details')!.getAttribute('data-state')).toBe('closed')
    expect([...fixture.container.querySelectorAll('button')].some((button) => button.textContent?.trim() === '获取模型列表')).toBe(false)
    await expect.element(page.getByRole('button', { name: '刷新 Anthropic 模型目录', exact: true })).toBeVisible()
    expect(fixture.container.querySelector('#provider-memory')?.getAttribute('aria-describedby')).toBe('provider-memory-description')
    expect(fixture.container.querySelector('button[aria-label="移除模型 Claude"]')?.classList.contains('is-danger')).toBe(true)

    await act(async () => {
      await page.getByRole('button', { name: '模型服务', exact: true }).click()
    })
    await settleBrowserTest()
    await expect.element(page.getByRole('heading', { name: '模型服务', exact: true })).toBeVisible()
    expect(document.activeElement).toBe(fixture.container.querySelector('#model-services-title'))
    await act(async () => {
      await page.getByRole('button', { name: '添加服务', exact: true }).click()
    })
    await settleBrowserTest()
    await expect.element(page.getByRole('heading', { name: '连接模型服务', exact: true })).toBeVisible()
    expect(document.activeElement).toBe(fixture.container.querySelector('#model-choose-title'))
    await act(async () => {
      await page.getByRole('button', { name: /^OpenAI/u }).click()
    })
    await settleBrowserTest()
    await expect.element(page.getByRole('heading', { name: 'OpenAI', exact: true })).toBeVisible()
    expect(fixture.container.querySelector('.settings-section [for="provider-url"]')).toBeNull()
    expect(fixture.container.querySelector<HTMLInputElement>('#provider-id')!.value).toBe('openai')
    expect(fixture.container.querySelector<HTMLInputElement>('#provider-name')!.value).toBe('OpenAI')
    expect(fixture.container.querySelector<HTMLInputElement>('#provider-url')!.value).toBe('https://api.openai.com/v1')
    await expect.element(page.getByRole('button', { name: '获取模型列表', exact: true })).toBeEnabled()
    await act(async () => {
      await page.getByText('高级选项', { exact: true }).click()
    })
    await expect.element(page.getByRole('combobox', { name: 'API 协议', exact: true })).toHaveTextContent('OpenAI Responses')

    await act(async () => {
      await page.getByLabelText('API Key', { exact: true }).fill('openai-session-key')
      await page.getByRole('button', { name: '模型服务', exact: true }).click()
    })
    await settleBrowserTest()
    await act(async () => {
      await page.getByRole('button', { name: '添加服务', exact: true }).click()
    })
    await settleBrowserTest()
    await act(async () => {
      await page.getByRole('button', { name: /^Anthropic/u }).click()
    })
    await settleBrowserTest()
    await expect.element(page.getByRole('heading', { name: 'Anthropic', exact: true })).toBeVisible()
    expect(fixture.container.querySelector<HTMLInputElement>('#provider-key')!.value).toBe('')
    expect(fixture.container.querySelector('.model-entry-details')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('choosing another service starts from a clean connection draft', async (): Promise<void> => {
  const emptyLocal: LocalSnapshot = {
    ...local,
    scopeId: 'model-settings-clean-draft',
    models: { providers: [], selection: null },
  }
  const fixture = mountBrowserTest(notUsedBridge)
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: emptyLocal })
      fixture.root.render(
        <MemoryRouter>
          <ModelSettings snapshot={emptyLocal} busy={false} />
        </MemoryRouter>,
      )
    })
    await expect.element(page.getByRole('heading', { name: '连接模型服务', exact: true })).toBeVisible()
    await act(async () => {
      await page.getByRole('button', { name: /^OpenAI/u }).click()
    })
    await settleBrowserTest()
    await act(async () => {
      await page.getByLabelText('API Key', { exact: true }).fill('provider-a-key')
      await page.getByRole('button', { name: '添加模型', exact: true }).click()
    })
    await act(async () => {
      await page.getByRole('button', { name: '选择服务', exact: true }).click()
    })
    await settleBrowserTest()
    await act(async () => {
      await page.getByRole('button', { name: /^Anthropic/u }).click()
    })
    await settleBrowserTest()
    await expect.element(page.getByRole('heading', { name: 'Anthropic', exact: true })).toBeVisible()
    expect(fixture.container.querySelector<HTMLInputElement>('#provider-key')!.value).toBe('')
    expect(fixture.container.querySelector('.model-entry-details')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('default model row stays reachable with no selection or a stale selection', async (): Promise<void> => {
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
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: noSelection })
      fixture.root.render(
        <MemoryRouter>
          <ModelSettings snapshot={noSelection} busy={false} />
        </MemoryRouter>,
      )
    })
    await expect.element(page.getByRole('heading', { name: '默认模型', exact: true })).toBeVisible()
    await expect.element(page.getByRole('button', { name: '选择模型', exact: true })).toBeEnabled()

    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: staleSelection })
      fixture.root.render(
        <MemoryRouter>
          <ModelSettings snapshot={staleSelection} busy={false} />
        </MemoryRouter>,
      )
    })
    await expect.element(page.getByRole('heading', { name: '默认模型', exact: true })).toBeVisible()
    await expect.element(page.getByRole('button', { name: '选择模型', exact: true })).toBeEnabled()
    expect(fixture.container.textContent).toContain('不可用')
  } finally {
    await fixture.dispose()
  }
})

test('model entries collapse by default and expand to edit parameters', async (): Promise<void> => {
  const fixture = mountBrowserTest(notUsedBridge)
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      fixture.root.render(
        <MemoryRouter>
          <ModelSettings snapshot={local} busy={false} />
        </MemoryRouter>,
      )
    })
    await expect.element(page.getByRole('heading', { name: '模型服务', exact: true })).toBeVisible()
    await act(async () => {
      await page.getByRole('button', { name: /^Anthropic /u }).click()
    })
    await settleBrowserTest()
    const entry = fixture.container.querySelector<HTMLElement>('.model-entry-details')!
    expect(entry.getAttribute('data-state')).toBe('closed')
    expect(fixture.container.textContent).toContain('图片')
    expect(fixture.container.textContent).toContain('推理')
    await act(async () => {
      await page.getByText('Claude', { exact: true }).click()
    })
    await settleBrowserTest()
    expect(entry.getAttribute('data-state')).toBe('open')
    expect(entry.querySelector('[data-slot="collapsible-trigger"]')?.getAttribute('aria-expanded')).toBe('true')
    await expect.element(page.getByRole('textbox', { name: '模型 ID', exact: true })).toBeVisible()
    expect(fixture.container.querySelector<HTMLInputElement>('#model-id-0')!.value).toBe('claude')
  } finally {
    await fixture.dispose()
  }
})

test('collapsed model entries still participate in native validation and reopen on invalid submit', async (): Promise<void> => {
  const fixture = mountBrowserTest(notUsedBridge)
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      fixture.root.render(
        <MemoryRouter>
          <ModelSettings snapshot={local} busy={false} />
        </MemoryRouter>,
      )
    })
    await expect.element(page.getByRole('heading', { name: '模型服务', exact: true })).toBeVisible()
    await act(async () => {
      await page.getByRole('button', { name: /^Anthropic /u }).click()
    })
    await settleBrowserTest()
    const entry = fixture.container.querySelector<HTMLElement>('.model-entry-details')!
    const trigger = entry.querySelector<HTMLElement>('[data-slot="collapsible-trigger"]')!
    await act(async () => {
      trigger.click()
    })
    const modelId = fixture.container.querySelector<HTMLInputElement>('#model-id-0')!
    await act(async () => {
      await page.getByRole('textbox', { name: '模型 ID', exact: true }).fill('')
    })
    await act(async () => {
      trigger.click()
    })
    expect(entry.getAttribute('data-state')).toBe('closed')
    await act(async () => {
      await page.getByRole('button', { name: '保存更改', exact: true }).click()
    })
    await settleBrowserTest()
    expect(entry.getAttribute('data-state')).toBe('open')
    expect(modelId.getAttribute('aria-invalid')).toBe('true')
    expect(fixture.container.querySelector('[role="alert"]')?.textContent).toContain('模型 ID')
  } finally {
    await fixture.dispose()
  }
})

test('invalid nested compaction fields reopen every collapsed ancestor', async (): Promise<void> => {
  const fixture = mountBrowserTest(notUsedBridge)
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      fixture.root.render(
        <MemoryRouter>
          <ModelSettings snapshot={local} busy={false} />
        </MemoryRouter>,
      )
    })
    await expect.element(page.getByRole('heading', { name: '模型服务', exact: true })).toBeVisible()
    await act(async () => {
      await page.getByRole('button', { name: /^Anthropic /u }).click()
    })
    await settleBrowserTest()
    const entry = fixture.container.querySelector<HTMLElement>('.model-entry-details')!
    const advanced = entry.querySelector<HTMLElement>('.model-advanced')!
    const entryTrigger = entry.querySelector<HTMLElement>('[data-slot="collapsible-trigger"]')!
    const advancedTrigger = advanced.querySelector<HTMLElement>('[data-slot="collapsible-trigger"]')!
    const compaction = [...advanced.querySelectorAll<HTMLElement>('.settings-details')].find((node) => node.querySelector('[data-slot="collapsible-trigger"]')?.textContent?.startsWith('上下文压缩'))!
    const compactionTrigger = compaction.querySelector<HTMLElement>('[data-slot="collapsible-trigger"]')!
    await act(async () => {
      await page.getByText('Claude', { exact: true }).click()
      advancedTrigger.click()
      compactionTrigger.click()
    })
    await act(async () => {
      await page.getByRole('spinbutton', { name: '触发比例', exact: true }).fill('1.5')
    })
    await act(async () => {
      compactionTrigger.click()
      advancedTrigger.click()
      entryTrigger.click()
    })
    expect(entry.getAttribute('data-state')).toBe('closed')
    expect(advanced.getAttribute('data-state')).toBe('closed')
    expect(compaction.getAttribute('data-state')).toBe('closed')
    await act(async () => {
      await page.getByRole('button', { name: '保存更改', exact: true }).click()
    })
    await settleBrowserTest()
    expect(entry.getAttribute('data-state')).toBe('open')
    expect(advanced.getAttribute('data-state')).toBe('open')
    expect(compaction.getAttribute('data-state')).toBe('open')
    const threshold = fixture.container.querySelector<HTMLInputElement>('#model-compaction-0-thresholdRatio')!
    expect(threshold.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(threshold)
    expect(fixture.container.querySelector('[role="alert"]')?.textContent).toContain('触发比例')
  } finally {
    await fixture.dispose()
  }
})

test('model picker groups models by provider and filters them with search', async (): Promise<void> => {
  const snapshot: LocalSnapshot = {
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
          persistence: 'protected',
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
          persistence: 'protected',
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
  const fixture = mountBrowserTest(notUsedBridge)
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot })
      fixture.root.render(
        <MemoryRouter>
          <ModelPicker />
        </MemoryRouter>,
      )
    })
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

test('provider switch clears transient catalog and save errors', async (): Promise<void> => {
  const twoProviders: LocalSnapshot = {
    ...local,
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
          persistence: 'protected',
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
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: twoProviders })
      fixture.root.render(
        <MemoryRouter>
          <ModelSettings snapshot={twoProviders} busy={false} />
        </MemoryRouter>,
      )
    })
    await act(async () => {
      await page.getByRole('button', { name: /^Anthropic /u }).click()
    })
    await settleBrowserTest()
    await act(async () => {
      await page.getByRole('button', { name: '刷新 Anthropic 模型目录', exact: true }).click()
    })
    await settleBrowserTest()
    expect([...fixture.container.querySelectorAll('[role="alert"]')].some((alert) => alert.textContent?.includes('目录刷新未完成'))).toBe(true)
    await act(async () => {
      await page.getByRole('button', { name: '模型服务', exact: true }).click()
    })
    await settleBrowserTest()
    await act(async () => {
      await page.getByRole('button', { name: /^OpenAI /u }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
    await expect.element(page.getByRole('heading', { name: 'OpenAI', exact: true })).toBeVisible()
    await act(async () => {
      await page.getByRole('button', { name: '保存更改', exact: true }).click()
    })
    await settleBrowserTest()
    expect(saves).toBe(1)
    expect([...fixture.container.querySelectorAll('[role="alert"]')].some((alert) => alert.textContent?.includes('写入失败'))).toBe(true)
    await act(async () => {
      await page.getByRole('button', { name: '模型服务', exact: true }).click()
    })
    await settleBrowserTest()
    await act(async () => {
      await page.getByRole('button', { name: /^Anthropic /u }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
    await expect.element(page.getByRole('heading', { name: 'Anthropic', exact: true })).toBeVisible()
  } finally {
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
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      fixture.root.render(
        <MemoryRouter>
          <ModelSettings snapshot={local} busy={false} />
        </MemoryRouter>,
      )
    })
    await act(async () => {
      await page.getByRole('button', { name: /^Anthropic /u }).click()
    })
    await settleBrowserTest()
    await act(async () => {
      await page.getByRole('button', { name: '刷新 Anthropic 模型目录', exact: true }).click()
    })
    await settleBrowserTest()
    expect([...fixture.container.querySelectorAll('[role="alert"]')].some((alert) => alert.textContent?.includes('目录刷新未完成'))).toBe(true)

    const recovered: LocalSnapshot = {
      ...local,
      models: {
        ...local.models,
        providers: local.models.providers.map((provider) => ({ ...provider, catalog: { ...provider.catalog, revision: 2, status: 'ready' as const, updatedAt: 2 } })),
      },
    }
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: recovered })
      fixture.root.render(
        <MemoryRouter>
          <ModelSettings snapshot={recovered} busy={false} />
        </MemoryRouter>,
      )
    })
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
    expect(fixture.container.textContent).toContain('已同步 1 个模型')
  } finally {
    await fixture.dispose()
  }
})

test('saved persistence round-trips without legacy catalog interval controls', async (): Promise<void> => {
  const base = local.models.providers[0]!
  const snapshot: LocalSnapshot = {
    ...local,
    scopeId: 'model-settings-persistence',
    protectedStorage: true,
    models: {
      selection: { provider: 'memory-provider', model: 'claude' },
      providers: [
        { ...base, id: 'memory-provider', name: 'Memory Provider', persistence: 'memory', catalog: { ...base.catalog, revision: 1 } },
        { ...base, id: 'protected-provider', name: 'Protected Provider', persistence: 'protected', catalog: { ...base.catalog, revision: 1 } },
      ],
    },
  }
  const fixture = mountBrowserTest(notUsedBridge)
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot })
      fixture.root.render(
        <MemoryRouter>
          <ModelSettings snapshot={snapshot} busy={false} />
        </MemoryRouter>,
      )
    })
    await act(async () => {
      await page.getByRole('button', { name: /^Memory Provider /u }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('[role="switch"]#provider-memory')!.getAttribute('aria-checked')).toBe('true')
    expect(fixture.container.querySelector('#provider-listing')).toBeNull()
    expect(fixture.container.querySelector('#provider-id')).not.toBeVisible()

    await act(async () => {
      await page.getByRole('button', { name: '模型服务', exact: true }).click()
    })
    await settleBrowserTest()
    await act(async () => {
      await page.getByRole('button', { name: /^Protected Provider /u }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('[role="switch"]#provider-memory')!.getAttribute('aria-checked')).toBe('false')
  } finally {
    await fixture.dispose()
  }
})

test('model picker supports listbox keyboard navigation and selection', async (): Promise<void> => {
  const snapshot: LocalSnapshot = {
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
          persistence: 'protected',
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
          persistence: 'protected',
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
  const selections: ModelSelection[] = []
  const fixture = mountBrowserTest({
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
    setDefaultModel: async (input) => {
      selections.push(input.selection)
      return snapshot.models
    },
    getLocalSnapshot: async () => snapshot,
    checkLocalSequence: async () => ({ scopeId: snapshot.scopeId, generation: snapshot.generation, version: 1, sequence: snapshot.sequence, resyncRequired: false }),
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot })
      fixture.root.render(
        <MemoryRouter>
          <ModelPicker />
        </MemoryRouter>,
      )
    })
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
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      fixture.root.render(
        <MemoryRouter>
          <ModelPicker />
        </MemoryRouter>,
      )
    })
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
