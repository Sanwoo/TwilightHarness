import type { DesktopBridge } from '@workspace/shared/shell'
import type { ResourceContent } from '@workspace/shared/resources'
import { useState } from 'react'
import { expect, test } from 'vitest'
import '../../src/styles/globals.css'
import { HistoryRequestContext } from '../../src/workbench/conversation/conversation-history-context.ts'
import { MarkdownImage } from '../../src/workbench/markdown/markdown-navigation.tsx'
import { HtmlPreview } from '../../src/workbench/resources/html-preview.tsx'
import type { ActiveHtmlPreview } from '../../src/workbench/resources/preview-window.ts'
import { ResourcePreview } from '../../src/workbench/resources/resource-preview.tsx'
import { clearWorkbench, useWorkbench } from '../../src/workbench/workbench-state.ts'
import { clickButton, mountBrowserTest, settleBrowserTest, workbenchSnapshot } from './fixture.tsx'

const scope = { scopeId: 'observation-scope', generation: 'generation-a', projectId: 'project-a', conversationId: 'conversation-a', taskId: 'task-a' }
const pdfUrl = (index: number): string => `twilight-preview://00000000-0000-4000-8000-00000000000${index}/document.pdf`

const clickPreviewButton = async (container: HTMLElement, name: string): Promise<void> => {
  // Windows Chromium can detach the Vitest frame while Playwright clicks a button that unmounts itself.
  await settleBrowserTest(() => {
    const button = [...container.querySelectorAll<HTMLButtonElement>('button')].find((node) => node.textContent?.trim() === name)
    if (!button) throw new Error(`Preview button not found: ${name}`)
    button.click()
  })
}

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
    await clickPreviewButton(container, '取消预览')
    expect(released).toEqual([reads[0]!.id])
    await settleBrowserTest(() => reads[0]!.response.resolve(preview('Cancelled preview body')))
    expect(!container.textContent!.includes('Cancelled preview body'), 'A cancelled file reply cannot restore preview content').toBe(true)
    await clickPreviewButton(container, '重新加载')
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

test('a PDF preview survives tab visibility changes and releases only on access revocation', async () => {
  const { bridge, reads, released } = deferredReads()
  const opened: string[] = []
  const fixture = mountBrowserTest({
    ...bridge,
    openPreviewWindow: async ({ url }) => {
      opened.push(url)
      return { opened: true }
    },
  })
  const resource = { kind: 'workspace-file' as const, id: 'pdf-preview' }
  const render = (visible: boolean): void => fixture.root.render(<ResourcePreview scope={scope} resource={resource} visible={visible} />)
  const pdf: ResourceContent = { kind: 'pdf', name: 'notes.pdf', path: 'notes.pdf', version: '1', url: pdfUrl(1), missingFonts: [] }
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot: workbenchSnapshot(scope, 1) })
      render(true)
    })
    await settleBrowserTest(() => reads[0]!.response.resolve(pdf))
    expect(fixture.container.querySelector('iframe')).toBeNull()
    await clickButton('在安全预览窗口打开')
    expect(opened).toEqual([pdf.url])
    expect(released).toEqual([])
    await settleBrowserTest(() => render(false))
    expect(released, 'hiding a resource tab must not close its preview window').toEqual([])
    expect(fixture.container.textContent).not.toContain('在安全预览窗口打开')
    await settleBrowserTest(() => render(true))
    expect(reads).toHaveLength(1)
    await clickButton('在安全预览窗口打开')
    expect(opened).toEqual([pdf.url, pdf.url])
    expect(released).toEqual([])
    await settleBrowserTest(() => useWorkbench.setState({ snapshot: { ...workbenchSnapshot(scope, 2), projectAccess: {} } }))
    expect(fixture.container.textContent).not.toContain('在安全预览窗口打开')
    expect(released).toEqual([reads[0]!.id])
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
  expect(released).toEqual(reads.map((read) => read.id))
})

test('a stale HTML preview failure cannot clear a newer preview entry', async (): Promise<void> => {
  const prepared: string[] = []
  const cancelled: string[] = []
  const opened: string[] = []
  const first = Promise.withResolvers<{ url: string }>()
  const previewUrl = (index: number): string => `twilight-preview://00000000-0000-4000-8000-00000000000${index}/document.html`
  const fixture = mountBrowserTest({
    cancelResourceRead: async ({ requestId }) => {
      cancelled.push(requestId)
      return { cancelled: true }
    },
    prepareHtmlPreview: async ({ requestId }) => {
      prepared.push(requestId)
      return prepared.length === 1 ? first.promise : { url: previewUrl(prepared.length) }
    },
    openPreviewWindow: async ({ url }) => {
      opened.push(url)
      return { opened: true }
    },
  })
  const content = (version: string) => ({ kind: 'html' as const, name: 'page.html', path: 'page.html', source: '<p>preview</p>', version })
  const Harness = ({ version }: { version: string }): ReturnType<typeof HtmlPreview> => {
    const [active, setActive] = useState<ActiveHtmlPreview | null>(null)
    return (
      <>
        <span data-active={active?.version ?? 'none'} />
        <HtmlPreview
          key={version}
          scope={{ ...scope }}
          resource={{ kind: 'workspace-file', id: 'html-race' }}
          content={content(version)}
          onSource={(): void => {}}
          retainedActive={active}
          onActiveChange={setActive}
        />
      </>
    )
  }
  const render = (version: string): void => fixture.root.render(<Harness version={version} />)
  try {
    await settleBrowserTest(() => render('v1'))
    await clickButton('在安全预览窗口打开')
    expect(prepared).toHaveLength(1)
    await settleBrowserTest(() => render('v2'))
    expect(cancelled).toContain(prepared[0])
    await clickButton('在安全预览窗口打开')
    await settleBrowserTest()
    expect(prepared).toHaveLength(2)
    expect(fixture.container.querySelector('[data-active]')?.getAttribute('data-active')).toBe('v2')
    await settleBrowserTest(() => first.reject(new Error('late prepare failure')))
    expect(cancelled).not.toContain(prepared[1])
    expect(fixture.container.querySelector('[data-active]')?.getAttribute('data-active')).toBe('v2')
    expect(opened).toEqual([previewUrl(2)])
  } finally {
    await fixture.dispose()
  }
})

test('a stale HTML preview prepare cancels its document after parent-managed unmount', async (): Promise<void> => {
  const prepared: string[] = []
  const cancelled: string[] = []
  const opened: string[] = []
  const pending = Promise.withResolvers<{ url: string }>()
  const previewUrl = (index: number): string => `twilight-preview://00000000-0000-4000-8000-00000000000${index}/document.html`
  const fixture = mountBrowserTest({
    cancelResourceRead: async ({ requestId }) => {
      cancelled.push(requestId)
      return { cancelled: true }
    },
    prepareHtmlPreview: async ({ requestId }) => {
      prepared.push(requestId)
      return pending.promise
    },
    openPreviewWindow: async ({ url }) => {
      opened.push(url)
      return { opened: true }
    },
  })
  const content = { kind: 'html' as const, name: 'page.html', path: 'page.html', source: '<p>preview</p>', version: 'v1' }
  const Harness = ({ show }: { show: boolean }): ReturnType<typeof HtmlPreview> | null => {
    const [active, setActive] = useState<ActiveHtmlPreview | null>(null)
    return show ? (
      <HtmlPreview
        scope={{ ...scope }}
        resource={{ kind: 'workspace-file', id: 'html-stale-prepare' }}
        content={content}
        onSource={(): void => {}}
        retainedActive={active}
        onActiveChange={setActive}
      />
    ) : null
  }
  const render = (show: boolean): void => fixture.root.render(<Harness show={show} />)
  try {
    await settleBrowserTest(() => render(true))
    await clickButton('在安全预览窗口打开')
    expect(prepared).toHaveLength(1)
    expect(cancelled).toEqual([])
    await settleBrowserTest(() => render(false))
    expect(cancelled).toEqual([])
    await settleBrowserTest(() => pending.resolve({ url: previewUrl(1) }))
    expect(cancelled).toEqual([prepared[0]])
    expect(opened).toEqual([])
  } finally {
    await fixture.dispose()
  }
})

test('a stale HTML preview open does not cancel a retained entry reused after remount', async (): Promise<void> => {
  const prepared: string[] = []
  const cancelled: string[] = []
  const opened: string[] = []
  let openCalls = 0
  const firstOpen = Promise.withResolvers<{ opened: true }>()
  const previewUrl = (index: number): string => `twilight-preview://00000000-0000-4000-8000-00000000000${index}/document.html`
  const fixture = mountBrowserTest({
    cancelResourceRead: async ({ requestId }) => {
      cancelled.push(requestId)
      return { cancelled: true }
    },
    prepareHtmlPreview: async ({ requestId }) => {
      prepared.push(requestId)
      return { url: previewUrl(prepared.length) }
    },
    openPreviewWindow: async ({ url }) => {
      openCalls++
      opened.push(url)
      return openCalls === 1 ? firstOpen.promise : { opened: true }
    },
  })
  const content = { kind: 'html' as const, name: 'page.html', path: 'page.html', source: '<p>preview</p>', version: 'v1' }
  const Harness = ({ show }: { show: boolean }): ReturnType<typeof HtmlPreview> => {
    const [active, setActive] = useState<ActiveHtmlPreview | null>(null)
    return (
      <>
        <span data-active={active?.url ?? 'none'} />
        {show ? (
          <HtmlPreview scope={{ ...scope }} resource={{ kind: 'workspace-file', id: 'html-retained' }} content={content} onSource={(): void => {}} retainedActive={active} onActiveChange={setActive} />
        ) : null}
      </>
    )
  }
  const render = (show: boolean): void => fixture.root.render(<Harness show={show} />)
  try {
    await settleBrowserTest(() => render(true))
    await clickButton('在安全预览窗口打开')
    expect(prepared).toHaveLength(1)
    expect(opened).toEqual([previewUrl(1)])
    await settleBrowserTest(() => render(false))
    expect(cancelled).toEqual([])
    await settleBrowserTest(() => render(true))
    expect(fixture.container.querySelector('[data-active]')?.getAttribute('data-active')).toBe(previewUrl(1))
    await clickButton('在安全预览窗口打开')
    expect(opened).toEqual([previewUrl(1), previewUrl(1)])
    await settleBrowserTest(() => firstOpen.resolve({ opened: true }))
    expect(cancelled).toEqual([])
    expect(fixture.container.querySelector('[data-active]')?.getAttribute('data-active')).toBe(previewUrl(1))
  } finally {
    await fixture.dispose()
  }
})

test('late PDF replies release their own documents and late failures leave the current preview usable', async () => {
  const { bridge, reads, released } = deferredReads()
  const opened: string[] = []
  const fixture = mountBrowserTest({
    ...bridge,
    openPreviewWindow: async ({ url }) => {
      opened.push(url)
      return { opened: true }
    },
  })
  const pdf: ResourceContent = { kind: 'pdf', name: 'notes.pdf', path: 'notes.pdf', version: '1', url: pdfUrl(3), missingFonts: [] }
  try {
    await settleBrowserTest(() => fixture.root.render(<ResourcePreview scope={scope} resource={{ kind: 'workspace-file', id: 'pdf-preview' }} visible />))
    await clickPreviewButton(fixture.container, '取消预览')
    await clickPreviewButton(fixture.container, '重新加载')
    await clickPreviewButton(fixture.container, '重新加载')
    const [cancelled, superseded, current] = reads
    await settleBrowserTest(() => current!.response.resolve(pdf))
    expect(released).toEqual([cancelled!.id, superseded!.id])
    await settleBrowserTest(() => cancelled!.response.resolve({ ...pdf, url: pdfUrl(4) }))
    await settleBrowserTest(() => superseded!.response.reject(new Error('Late read failure')))
    expect(released).toEqual([cancelled!.id, superseded!.id, cancelled!.id])
    expect(fixture.container.querySelector('iframe')).toBeNull()
    await clickButton('在安全预览窗口打开')
    expect(opened).toEqual([pdf.url])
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
