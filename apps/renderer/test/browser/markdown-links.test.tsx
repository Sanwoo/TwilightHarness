import { act, type ReactElement } from 'react'
import { expect, test } from 'vitest'
import { page } from 'vitest/browser'
import { emptyResourceLayout } from '@workspace/shared/resources'
import { HistoryRequestContext } from '../../src/workbench/conversation/conversation-history-context.ts'
import { SafeMarkdown } from '../../src/workbench/markdown/safe-markdown.tsx'
import { MarkdownLink } from '../../src/workbench/markdown/markdown-navigation.tsx'
import { ResourcePreview } from '../../src/workbench/resources/resource-preview.tsx'
import { clearResources, resourceSessionKey, useResourceState } from '../../src/workbench/resources/resource-state.ts'
import { clickButton, mountBrowserTest, settleBrowserTest } from './fixture.tsx'
import '../../src/styles/globals.css'

const scope = { scopeId: 'improvements', generation: 'one', projectId: 'project', conversationId: 'session', taskId: 'task' }

test('web Markdown links expose href while routing clicks through the host policy', async () => {
  const opened: string[] = []
  const fixture = mountBrowserTest({
    openWebLink: async ({ url }) => {
      opened.push(url)
      return { opened: true }
    },
  })
  try {
    await settleBrowserTest(() =>
      fixture.root.render(
        <HistoryRequestContext value={{ ...scope, taskVersion: 1 }}>
          <SafeMarkdown text="[Documentation](https://example.com/docs)" />
        </HistoryRequestContext>,
      ),
    )
    await expect.element(page.getByRole('link', { name: 'Documentation' })).toHaveAttribute('href', 'https://example.com/docs')
    await act(async () => {
      await page.getByRole('link', { name: 'Documentation' }).click()
    })
    expect(opened).toEqual(['https://example.com/docs'])
  } finally {
    await fixture.dispose()
  }
})

test('a Markdown file link delegates its only content read to the opened resource panel', async () => {
  let reads = 0
  const resource = { kind: 'file' as const, id: 'note', version: 1 }
  const fixture = mountBrowserTest({
    listResources: async () => [{ resource, title: 'note.txt' }],
    loadResourceLayout: async () => ({ layout: emptyResourceLayout(), repaired: false }),
    saveResourceLayout: async ({ layout }) => ({ layout, repaired: false }),
    readResource: async () => {
      reads++
      return { kind: 'file', name: 'note.txt', text: 'Only once', offset: 0, total: 9, next: null }
    },
    cancelResourceRead: async () => ({ cancelled: true }),
  })
  const LinkedPanel = (): ReactElement => {
    const selected = useResourceState((state) => state.sessions[resourceSessionKey(scope)]?.layout.tabs[0])
    return (
      <>
        <HistoryRequestContext value={{ ...scope, taskVersion: 1 }}>
          <MarkdownLink href="note.txt">打开文件</MarkdownLink>
        </HistoryRequestContext>
        {selected ? <ResourcePreview scope={scope} resource={selected} visible /> : null}
      </>
    )
  }
  try {
    await settleBrowserTest(() => {
      clearResources()
      fixture.root.render(<LinkedPanel />)
    })
    await clickButton('打开文件')
    expect(fixture.container.textContent).toContain('Only once')
    expect(reads).toBe(1)
  } finally {
    await fixture.dispose()
    clearResources()
  }
})
