import { MemoryRouter, Route, Routes } from 'react-router'
import { expect, test } from 'vitest'
import { page } from 'vitest/browser'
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

test('conversation layout always uses compact spacing without a density attribute', async (): Promise<void> => {
  const fixture = mountBrowserTest()
  try {
    await page.viewport(1280, 900)
    await settleBrowserTest(() =>
      fixture.root.render(
        <div className="workspace">
          <section className="conversation-thread">
            <section className="conversation-turn" />
          </section>
        </div>,
      ),
    )
    const thread = fixture.container.querySelector<HTMLElement>('.conversation-thread')!
    const turn = fixture.container.querySelector<HTMLElement>('.conversation-turn')!
    expect(fixture.container.querySelector('[data-density]')).toBeNull()
    expect(getComputedStyle(thread).paddingTop).toBe('24px')
    expect(getComputedStyle(thread).paddingBottom).toBe('16px')
    expect(getComputedStyle(turn).gap).toBe('16px')
    expect(getComputedStyle(turn).marginBottom).toBe('24px')
    await page.viewport(500, 900)
    await settleBrowserTest()
    expect(getComputedStyle(thread).paddingTop).toBe('24px')
    expect(getComputedStyle(thread).paddingBottom).toBe('16px')
    expect(getComputedStyle(thread).paddingLeft).toBe('16px')
  } finally {
    await fixture.dispose()
  }
})
