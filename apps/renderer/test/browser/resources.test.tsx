import { type DesktopBridge, type ResourceContent } from '@workspace/shared'
import { expect, test } from 'vitest'
import '../../src/styles/globals.css'
import { HistoryRequestContext } from '../../src/workbench/conversation/conversation-history-context.ts'
import { MarkdownImage } from '../../src/workbench/markdown/markdown-navigation.tsx'
import { ResourcePreview } from '../../src/workbench/resources/resource-preview.tsx'
import { clearWorkbench, useWorkbench } from '../../src/workbench/workbench-state.ts'
import { clickButton, mountBrowserTest, settleBrowserTest, workbenchSnapshot } from './fixture.tsx'

const scope = { scopeId: 'observation-scope', generation: 'generation-a', projectId: 'project-a', conversationId: 'conversation-a', taskId: 'task-a' }

const deferredReads = () => {
  const reads: { id: string; response: PromiseWithResolvers<ResourceContent> }[] = []
  const released: string[] = []
  const bridge = {
    readResource: ({ requestId }) => {
      if (!requestId) throw new Error('Expected a cancellable resource read')
      const response = Promise.withResolvers<ResourceContent>()
      reads.push({ id: requestId, response })
      return response.promise
    },
    cancelResourceRead: async ({ requestId, ...owner }) => {
      expect(owner).toEqual(scope)
      released.push(requestId)
      return { cancelled: true }
    },
  } satisfies Partial<DesktopBridge>
  return { bridge, reads, released }
}

test('file preview cancellation, reload, authorization invalidation and late-response cleanup', async (): Promise<void> => {
  const { bridge, reads, released } = deferredReads()
  const snapshot = workbenchSnapshot(scope, 1)
  const { root, container, dispose } = mountBrowserTest(bridge)
  try {
    await settleBrowserTest(() => useWorkbench.setState({ snapshot }))
    const preview = (text: string): ResourceContent => ({ kind: 'file', name: 'note.txt', text, offset: 0, total: text.length, next: null })
    const resource = { kind: 'file' as const, id: 'preview-regression', version: 1 }
    await settleBrowserTest(() => root.render(<ResourcePreview scope={scope} resource={resource} visible />))
    await clickButton('取消预览')
    expect(released).toEqual([reads[0]!.id])
    await settleBrowserTest(() => reads[0]!.response.resolve(preview('Cancelled preview body')))
    expect(!container.textContent!.includes('Cancelled preview body'), 'A cancelled file reply cannot restore preview content').toBe(true)
    await clickButton('重新加载')
    await settleBrowserTest(() => reads[1]!.response.resolve(preview('Authorized preview body')))
    expect(container.textContent!.includes('Authorized preview body'), 'The file preview layer must render the authorized response').toBe(true)
    await settleBrowserTest(() => useWorkbench.setState({ snapshot: { ...snapshot, projectAccess: { [scope.projectId]: 'c'.repeat(64) } } }))
    expect(!container.textContent!.includes('Authorized preview body'), 'A changed file grant must immediately hide retained preview content').toBe(true)
    await settleBrowserTest(() => root.render(null))
    await settleBrowserTest(() => reads.at(-1)!.response.resolve(preview('Retired preview body')))
  } finally {
    await dispose()
    clearWorkbench()
  }
})

test('a PDF is released when hidden and stays unmounted until a fresh read succeeds', async () => {
  const { bridge, reads, released } = deferredReads()
  const fixture = mountBrowserTest(bridge)
  const resource = { kind: 'workspace-file' as const, id: 'pdf-preview' }
  const render = (visible: boolean): void => fixture.root.render(<ResourcePreview scope={scope} resource={resource} visible={visible} />)
  const pdf: ResourceContent = { kind: 'pdf', name: 'notes.pdf', path: 'notes.pdf', version: '1', url: 'about:blank#first', missingFonts: [] }
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot: workbenchSnapshot(scope, 1) })
      render(true)
    })
    await settleBrowserTest(() => reads[0]!.response.resolve(pdf))
    expect(fixture.container.querySelector('iframe')?.src).toBe(pdf.url)
    expect(released).toEqual([])
    await settleBrowserTest(() => render(false))
    expect(released).toEqual([reads[0]!.id])
    expect(fixture.container.querySelector('iframe')).toBeNull()
    await settleBrowserTest(() => render(true))
    expect(fixture.container.querySelector('iframe')).toBeNull()
    await settleBrowserTest(() => reads[1]!.response.resolve({ ...pdf, url: 'about:blank#second' }))
    expect(fixture.container.querySelector('iframe')?.src).toBe('about:blank#second')
    await settleBrowserTest(() => useWorkbench.setState({ snapshot: { ...workbenchSnapshot(scope, 2), projectAccess: {} } }))
    expect(fixture.container.querySelector('iframe')).toBeNull()
    expect(released).toEqual([reads[0]!.id, reads[1]!.id])
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
  expect(released).toEqual(reads.map((read) => read.id))
})

test('late PDF replies release their own documents and late failures leave the current preview usable', async () => {
  const { bridge, reads, released } = deferredReads()
  const fixture = mountBrowserTest(bridge)
  const pdf: ResourceContent = { kind: 'pdf', name: 'notes.pdf', path: 'notes.pdf', version: '1', url: 'about:blank#current', missingFonts: [] }
  try {
    await settleBrowserTest(() => fixture.root.render(<ResourcePreview scope={scope} resource={{ kind: 'workspace-file', id: 'pdf-preview' }} visible />))
    await clickButton('取消预览')
    await clickButton('重新加载')
    await clickButton('重新加载')
    const [cancelled, superseded, current] = reads
    await settleBrowserTest(() => current!.response.resolve(pdf))
    expect(released).toEqual([cancelled!.id, superseded!.id])
    await settleBrowserTest(() => cancelled!.response.resolve({ ...pdf, url: 'about:blank#late' }))
    await settleBrowserTest(() => superseded!.response.reject(new Error('Late read failure')))
    expect(released).toEqual([cancelled!.id, superseded!.id, cancelled!.id])
    expect(fixture.container.querySelector('iframe')?.src).toBe(pdf.url)
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('Markdown images release their read on completion and discard bytes arriving after revocation', async () => {
  const { bridge, reads, released } = deferredReads()
  const fixture = mountBrowserTest({ ...bridge, listResources: async () => [{ title: 'dot.gif', resource: { kind: 'file', id: 'dot', version: 1 } }] })
  const image: ResourceContent = { kind: 'image', name: 'dot.gif', mediaType: 'image/gif', data: 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==' }
  const snapshot = workbenchSnapshot(scope, 1)
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot })
      fixture.root.render(
        <HistoryRequestContext value={{ ...scope, taskVersion: 1 }}>
          <MarkdownImage src="dot.gif" alt="dot" />
        </HistoryRequestContext>,
      )
    })
    expect(reads).toHaveLength(0)
    await clickButton('加载图片：dot')
    await settleBrowserTest(() => reads[0]!.response.resolve(image))
    expect(fixture.container.querySelector('img')?.src).toBe(`data:image/gif;base64,${image.data}`)
    expect(released).toEqual([reads[0]!.id])
    await settleBrowserTest(() => useWorkbench.setState({ snapshot: { ...snapshot, projectAccess: { [scope.projectId]: 'b'.repeat(64) } } }))
    expect(fixture.container.querySelector('img')).toBeNull()
    await clickButton('加载图片：dot')
    await settleBrowserTest(() => useWorkbench.setState({ snapshot: { ...snapshot, projectAccess: {} } }))
    expect(released).toEqual([reads[0]!.id, reads[1]!.id])
    await settleBrowserTest(() => reads[1]!.response.resolve(image))
    expect(fixture.container.querySelector('img')).toBeNull()
    expect(released).toEqual([reads[0]!.id, reads[1]!.id, reads[1]!.id])
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})
