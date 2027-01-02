import { act, type ReactElement } from 'react'
import { expect, test } from 'vitest'
import { page } from 'vitest/browser'
import { toast } from 'sonner'
import type { BuiltinCatalog } from '@workspace/shared/capabilities'
import type { DesktopBridge } from '@workspace/shared/shell'
import { AppToaster } from '../../src/app/app-toaster.tsx'
import { useLocalView } from '../../src/app/local-state.ts'
import { PluginProvider } from '../../src/plugins/plugin-runtime.tsx'
import { PluginCatalogStatus } from '../../src/plugins/plugin-runtime-components.tsx'
import { DeclarativeSetting } from '../../src/plugins/declarative-setting.tsx'
import { parseDeclarativeSchemaForm } from '../../src/plugins/declarative-schema.ts'
import { clearBrowserToasts, clickButton, mountBrowserTest, settleBrowserTest, localSnapshot } from './fixture.tsx'

const local = localSnapshot({ scopeId: 'runtime-regressions', generation: 'one' })

const render = (fixture: ReturnType<typeof mountBrowserTest>, children: ReactElement): Promise<void> =>
  settleBrowserTest(() => {
    useLocalView.setState({ snapshot: local })
    fixture.root.render(<PluginProvider>{children}</PluginProvider>)
  })

test('builtin catalog read failures are retryable and stale scope resolutions are ignored', async () => {
  let mode: 'fail' | 'ok' = 'fail'
  let reads = 0
  const fixture = mountBrowserTest({
    getBuiltinCatalog: async () => {
      reads++
      if (mode === 'fail') throw new Error('catalog unavailable')
      return []
    },
    onBuiltinChanged: () => () => {},
  })
  try {
    await render(fixture, <PluginCatalogStatus />)
    await expect.poll(() => fixture.container.querySelector('[role="alert"]')?.textContent).toContain('插件目录读取失败')
    mode = 'ok'
    await clickButton('重试插件目录')
    await expect.poll(() => fixture.container.querySelector('[role="alert"]')).toBeNull()
    expect(reads).toBe(2)

    const stale = Promise.withResolvers<BuiltinCatalog>()
    let currentReads = 0
    const second = mountBrowserTest({
      getBuiltinCatalog: async (input: { generation: string }) => {
        currentReads++
        if (input.generation === 'one') return stale.promise
        return []
      },
      onBuiltinChanged: () => () => {},
    })
    try {
      await render(second, <PluginCatalogStatus />)
      await act(async () => {
        useLocalView.setState({ snapshot: { ...local, generation: 'two' } })
      })
      await settleBrowserTest()
      expect(currentReads).toBeGreaterThanOrEqual(2)
      stale.reject(new Error('stale failure'))
      await settleBrowserTest()
      expect(second.container.querySelector('[role="alert"]')).toBeNull()
    } finally {
      await second.dispose()
    }
  } finally {
    await fixture.dispose()
  }
})

test('declarative settings recover first reads, submit typed schema values, cache schema parsing, show toasts and fall back to JSON editing', async () => {
  let reads = 0
  let failWrite = false
  const writes: Parameters<DesktopBridge['writeBuiltinSetting']>[0][] = []
  const schema = {
    type: 'object',
    properties: {
      enabled: { type: 'boolean', title: 'Enabled' },
      name: { type: 'string', title: 'Name', minLength: 1 },
      limit: { type: 'integer', title: 'Limit', minimum: 1, maximum: 5 },
    },
    required: ['enabled', 'name', 'limit'],
  }
  const parsedSchema = parseDeclarativeSchemaForm(schema)
  expect(parsedSchema).not.toBeNull()
  expect(parseDeclarativeSchemaForm(schema)).toBe(parsedSchema)
  const fixture = mountBrowserTest({
    readBuiltinSetting: async ({ id }: { id: string }) => {
      if (id === 'browser') {
        if (++reads === 1) throw new Error('首次读取失败')
        return { revision: 1, value: { enabled: false, name: 'start', limit: 2 } }
      }
      return { revision: 1, value: { nested: { keep: true } } }
    },
    writeBuiltinSetting: async (input) => {
      writes.push(input)
      if (failWrite) throw new Error("Error invoking remote method 'plugins:write-builtin-setting': Error: 设置保存失败")
      return { revision: 2, value: input.value }
    },
  })
  try {
    toast.dismiss()
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      fixture.root.render(
        <>
          <DeclarativeSetting pluginId="general" id="browser" scope={{ scopeId: local.scopeId, generation: local.generation }} schema={schema} />
          <AppToaster />
        </>,
      )
    })
    await expect.poll(() => fixture.container.querySelector('[role="alert"]')?.textContent).toContain('首次读取失败')
    await clickButton('重新读取 browser')
    await expect.poll(() => fixture.container.querySelector('#general-browser-name')).not.toBeNull()
    await act(async () => {
      await page.getByRole('textbox', { name: 'Name', exact: true }).fill('edited')
    })
    await act(async () => {
      await page.getByRole('checkbox', { name: 'Enabled', exact: true }).click()
    })
    await clickButton('保存 browser')
    expect(writes.at(-1)).toMatchObject({ id: 'browser', expectedRevision: 1, value: { enabled: true, name: 'edited', limit: 2 } })
    await expect.poll(() => fixture.container.textContent).toContain('已保存')
    await clearBrowserToasts()

    await settleBrowserTest(() => {
      fixture.root.render(
        <>
          <DeclarativeSetting pluginId="general" id="ptc" scope={{ scopeId: local.scopeId, generation: local.generation }} schema={{ type: 'object', properties: { nested: { type: 'object' } } }} />
          <AppToaster />
        </>,
      )
    })
    await expect.poll(() => fixture.container.querySelector('textarea')?.value).toContain('"keep": true')
    await act(async () => {
      await page.getByRole('textbox', { name: 'general ptc', exact: true }).fill('{"nested":')
    })
    await clickButton('保存 ptc')
    await expect.poll(() => fixture.container.textContent).toContain('请输入合法的 JSON 设置。')
    expect(writes).toHaveLength(1)
    await clearBrowserToasts()
    await act(async () => {
      await page.getByRole('textbox', { name: 'general ptc', exact: true }).fill('{"nested":{"keep":false}}')
    })
    failWrite = true
    await clickButton('保存 ptc')
    await expect.poll(() => fixture.container.textContent).toContain('设置保存失败')
    expect(writes).toHaveLength(2)
    await clearBrowserToasts()
    failWrite = false
    await clickButton('保存 ptc')
    await expect.poll(() => writes.at(-1)?.id).toBe('ptc')
    expect(writes.at(-1)).toMatchObject({ id: 'ptc', value: { nested: { keep: false } } })
    await expect.poll(() => fixture.container.textContent).toContain('已保存')
  } finally {
    toast.dismiss()
    await fixture.dispose()
  }
})
