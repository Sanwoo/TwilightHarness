import axe from 'axe-core'
import { expect, test } from 'vitest'
import { Button } from '@workspace/ui/components/button'
import { Input } from '@workspace/ui/components/input'
import { Sidebar, SidebarContent, SidebarHeader, SidebarProvider } from '@workspace/ui/components/sidebar'
import '../../src/styles/globals.css'
import { mountBrowserTest, settleBrowserTest } from './fixture.tsx'

test('primary navigation shell passes automated WCAG A/AA checks', async () => {
  const fixture = mountBrowserTest()
  const previousLang = document.documentElement.lang
  document.documentElement.lang = 'zh-CN'
  try {
    await settleBrowserTest(() =>
      fixture.root.render(
        <SidebarProvider>
          <Sidebar>
            <SidebarHeader>
              <a href="#main">Twilight</a>
            </SidebarHeader>
            <SidebarContent>
              <nav aria-label="工作区导航">
                <a href="#main">工作台</a>
              </nav>
            </SidebarContent>
          </Sidebar>
          <main id="main" tabIndex={-1}>
            <h1>工作台</h1>
            <label htmlFor="accessibility-search">搜索</label>
            <Input id="accessibility-search" />
            <Button type="button">创建项目</Button>
          </main>
        </SidebarProvider>,
      ),
    )
    const results = await axe.run(fixture.container, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] },
    })
    expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`)).toEqual([])
  } finally {
    document.documentElement.lang = previousLang
    await fixture.dispose()
  }
})
