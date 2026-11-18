import { expect, test, vi } from 'vitest'
import { loadPluginClient, type ClientModule } from '../../src/plugins/plugin-client-module.ts'
import { PluginProvider, PluginSettings } from '../../src/plugins/plugin-runtime.tsx'
import { useLocalView } from '../../src/app/local-state.ts'
import { mountBrowserTest, settleBrowserTest } from './fixture.tsx'

vi.mock('../../src/plugins/plugin-client-module.ts', async (original) => {
  const module = await original<typeof import('../../src/plugins/plugin-client-module.ts')>()
  return { ...module, loadPluginClient: vi.fn(module.loadPluginClient) }
})

test('plugin imports start together, activate in catalog order and isolate a rejected load', async () => {
  const slow = Promise.withResolvers<ClientModule>()
  const started: string[] = []
  const activated: string[] = []
  const disposed: string[] = []
  const client = (id: string): ClientModule => ({
    activate: ({ registerSettings }) => {
      activated.push(id)
      registerSettings('config', () => <p>{id}</p>)
      return {
        dispose: () => {
          disposed.push(id)
        },
      }
    },
  })
  vi.mocked(loadPluginClient).mockImplementation((module) => {
    started.push(module.id)
    return module.id === 'first' ? slow.promise : module.id === 'broken' ? Promise.reject(new Error('failed module')) : Promise.resolve(client(module.id))
  })
  const fixture = mountBrowserTest({
    getPlugins: async () => ['first', 'broken', 'last'].map((id) => ({ id, version: '1', settings: ['config'], resources: [] })),
    onPluginsChanged: () => () => {},
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({
        snapshot: {
          scopeId: 'plugins',
          generation: 'one',
          version: 1,
          revision: 1,
          sequence: 0,
          projects: [],
          protectedStorage: false,
          models: { providers: [], selection: null },
          executionSettings: { revision: 1, settings: { maxActiveSubagents: 8, maxDepth: 1 } },
        },
      })
      fixture.root.render(
        <PluginProvider>
          <PluginSettings pluginId="first" />
          <PluginSettings pluginId="last" />
        </PluginProvider>,
      )
    })
    expect(started).toEqual(['first', 'broken', 'last'])
    expect(activated).toEqual([])
    await settleBrowserTest(() => slow.resolve(client('first')))
    expect(activated).toEqual(['first', 'last'])
    expect(fixture.container.textContent).toContain('last')
  } finally {
    slow.resolve(client('first'))
    await fixture.dispose()
    vi.mocked(loadPluginClient).mockRestore()
  }
  expect(disposed).toEqual(['first', 'last'])
})
