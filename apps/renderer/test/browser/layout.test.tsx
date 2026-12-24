import { MemoryRouter, Route, Routes } from 'react-router'
import { expect, test } from 'vitest'
import { useLocalView } from '../../src/app/local-state.ts'
import { AppLayout } from '../../src/app/layout.tsx'
import { usePreferenceView } from '../../src/settings/preferences.ts'
import { mountBrowserTest, settleBrowserTest, localSnapshot } from './fixture.tsx'
import '../../src/styles/globals.css'

const local = localSnapshot({ scopeId: 'layout-scope', generation: 'one' })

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
