import { expect, test } from 'vitest'
import { page } from 'vitest/browser'
import type { LocalSnapshot } from '@workspace/shared/shell'
import { useLocalView } from '../../src/app/local-state.ts'
import { ChatFilePreview } from '../../src/workbench/conversation/editor/chat-attachments.tsx'
import { clickButton, mountBrowserTest, settleBrowserTest } from './fixture.tsx'
import '../../src/styles/globals.css'

const scope = { scopeId: 'audit-fixes', generation: 'one', projectId: 'project', conversationId: 'session', taskId: 'task' }

test('file preview ignores unrelated snapshot revisions and retires changed authority', async () => {
  let reads = 0
  const local: LocalSnapshot = {
    ...scope,
    version: 1,
    revision: 1,
    sequence: 0,
    projects: [],
    protectedStorage: false,
    models: { providers: [], selection: null },
    executionSettings: { revision: 1, settings: { maxActiveSubagents: 8, maxDepth: 1 } },
  }
  const fixture = mountBrowserTest({
    readResource: async () => {
      reads++
      return { kind: 'file', name: 'note.txt', text: `content-${reads}`, offset: 0, total: 9, next: null }
    },
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local, projectAccess: { project: 'first' } })
      fixture.root.render(<ChatFilePreview scope={scope} reference={{ kind: 'file', id: 'file', version: 1, label: 'note.txt', hash: 'a'.repeat(64) }} onClose={() => {}} />)
    })
    expect(reads).toBe(1)
    await settleBrowserTest(() => useLocalView.setState({ snapshot: { ...local, revision: 2 } }))
    expect(reads).toBe(1)
    await settleBrowserTest(() => useLocalView.setState({ projectAccess: { project: 'second' } }))
    expect(reads).toBe(2)
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('content-1')
  } finally {
    await fixture.dispose()
  }
})

test('attachment preview traverses actual cursors in both directions and resets for another file', async () => {
  const reads: number[] = []
  const fixture = mountBrowserTest({
    readResource: async ({ offset = 0 }) => {
      reads.push(offset)
      return { kind: 'file', name: 'note.txt', text: `Page ${offset}`, offset, total: 100, next: offset === 0 ? 17 : offset === 17 ? 53 : null }
    },
  })
  const render = (id: string): void => fixture.root.render(<ChatFilePreview scope={scope} reference={{ kind: 'file', id, version: 1, hash: 'a'.repeat(64), label: 'note.txt' }} onClose={() => {}} />)
  try {
    await settleBrowserTest(() => render('one'))
    await clickButton('下一段')
    await clickButton('下一段')
    await clickButton('上一段')
    await clickButton('返回开头')
    await clickButton('下一段')
    await settleBrowserTest(() => render('two'))
    expect(reads).toEqual([0, 17, 53, 17, 0, 17, 0])
    await expect.element(page.getByRole('button', { name: '上一段' })).toBeDisabled()
  } finally {
    await fixture.dispose()
  }
})
