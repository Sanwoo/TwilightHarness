import { MemoryRouter, Route, Routes } from 'react-router'
import { expect, test } from 'vitest'
import type { LocalSnapshot } from '@workspace/shared/shell'
import { useLocalView } from '../../src/app/local-state.ts'
import { AppLayout } from '../../src/app/layout.tsx'
import { usePreferenceView } from '../../src/settings/preferences.ts'
import { mountBrowserTest, settleBrowserTest } from './fixture.tsx'
import '../../src/styles/globals.css'

const local: LocalSnapshot = {
  scopeId: 'layout-scope',
  generation: 'one',
  version: 1,
  revision: 1,
  sequence: 0,
  projects: [],
  protectedStorage: false,
  models: { providers: [], selection: null },
  executionSettings: { revision: 1, settings: { maxActiveSubagents: 8, maxDepth: 1 } },
}

test('app shell publishes the stable interactive marker only after local state and preferences are ready', async () => {
  const fixture = mountBrowserTest()
  try {
    await settleBrowserTest(() =>
      fixture.root.render(
        <MemoryRouter>
          <Routes>
            <Route element={<AppLayout />}>
              <Route index element={<div>工作台内容</div>} />
            </Route>
          </Routes>
        </MemoryRouter>,
      ),
    )
    expect(fixture.container.querySelector('[data-app-ready="false"]')).not.toBeNull()
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      usePreferenceView.setState({ ready: true })
    })
    await expect.element(fixture.container.querySelector<HTMLElement>('[data-app-ready="true"]')).toBeVisible()
  } finally {
    await fixture.dispose()
    usePreferenceView.setState({ ready: false })
  }
})
