import { expect, test } from 'vitest'
import { page } from 'vitest/browser'
import { SidebarProvider, SidebarTrigger } from '@workspace/ui/components/sidebar'
import { AccessibleSidebar } from '@workspace/ui/composites/sidebar'
import '../../src/styles/globals.css'
import { mountBrowserTest, settleBrowserTest } from './fixture.tsx'

test('collapsed offcanvas sidebars are inert while icon sidebars remain interactive', async () => {
  const fixture = mountBrowserTest()
  try {
    await page.viewport(1280, 900)
    await settleBrowserTest(() =>
      fixture.root.render(
        <SidebarProvider defaultOpen={false}>
          <AccessibleSidebar>
            <button id="audit-hidden-control">Hidden sidebar action</button>
          </AccessibleSidebar>
        </SidebarProvider>,
      ),
    )
    const control = document.getElementById('audit-hidden-control')!
    control.focus()
    expect(document.activeElement).not.toBe(control)
    expect(control.closest('[data-collapsible]')?.getAttribute('data-collapsible')).toBe('offcanvas')
    expect(control.closest('[inert]')).not.toBeNull()
    await settleBrowserTest(() =>
      fixture.root.render(
        <SidebarProvider key="expanded">
          <SidebarTrigger />
          <AccessibleSidebar>
            <button id="focus-return">Action</button>
          </AccessibleSidebar>
        </SidebarProvider>,
      ),
    )
    document.getElementById('focus-return')!.focus()
    await settleBrowserTest(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, bubbles: true })))
    expect(document.activeElement?.getAttribute('data-sidebar')).toBe('trigger')
    await settleBrowserTest(() =>
      fixture.root.render(
        <SidebarProvider defaultOpen={false}>
          <AccessibleSidebar collapsible="icon">
            <button id="icon-action">Action</button>
          </AccessibleSidebar>
        </SidebarProvider>,
      ),
    )
    document.getElementById('icon-action')!.focus()
    expect(document.activeElement?.id).toBe('icon-action')
  } finally {
    await fixture.dispose()
  }
})
