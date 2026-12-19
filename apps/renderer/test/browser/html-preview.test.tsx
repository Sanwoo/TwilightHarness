import { act } from 'react'
import { expect, test } from 'vitest'
import { page } from 'vitest/browser'
import { HtmlPreview } from '../../src/workbench/resources/html-preview.tsx'
import { ResourcePreview } from '../../src/workbench/resources/resource-preview.tsx'
import { clearResources } from '../../src/workbench/resources/resource-state.ts'
import { clearWorkbench, useWorkbench } from '../../src/workbench/workbench-state.ts'
import { clickButton, mountBrowserTest, settleBrowserTest, workbenchSnapshot } from './fixture.tsx'
import '../../src/styles/globals.css'

const scope = { scopeId: 'optimizations', generation: 'one', projectId: 'project', conversationId: 'session', taskId: 'task' }
const previewUrl = (index: number): string => `twilight-preview://00000000-0000-4000-8000-${String(index).padStart(12, '0')}/document.html`

test('HTML never mounts a preview iframe in the workbench and opens only through a main-managed preview window', async () => {
  const version = 'a'.repeat(64)
  let reads = 0
  let revoked = false
  const revokedRead = Promise.withResolvers<never>()
  const prepared: string[] = []
  const opened: string[] = []
  const cancelled: string[] = []
  const fixture = mountBrowserTest({
    readResource: async () => {
      reads++
      if (revoked) return revokedRead.promise
      return { kind: 'html', name: 'index.html', path: 'index.html', source: '<p>preview</p><script src="app.js"></script>', version }
    },
    cancelResourceRead: async ({ requestId }) => {
      cancelled.push(requestId)
      return { cancelled: true }
    },
    prepareHtmlPreview: async ({ requestId, interactive, assets }) => {
      prepared.push(requestId)
      expect(interactive).toBe(false)
      expect(assets).toEqual([])
      return { url: previewUrl(prepared.length) }
    },
    openPreviewWindow: async ({ url }) => {
      opened.push(url)
      return { opened: true }
    },
  })
  const render = (visible: boolean): void => fixture.root.render(<ResourcePreview scope={{ ...scope }} resource={{ kind: 'workspace-file', id: 'html-preview' }} visible={visible} />)
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot: workbenchSnapshot(scope, 1) })
      render(true)
    })
    expect(fixture.container.querySelector('iframe')).toBeNull()
    expect(fixture.container.textContent).toContain('在安全预览窗口打开')
    expect(prepared).toHaveLength(0)
    await clickButton('在安全预览窗口打开')
    expect(prepared).toHaveLength(1)
    expect(opened).toEqual([previewUrl(1)])
    expect(fixture.container.querySelector('iframe')).toBeNull()
    await clickButton('在安全预览窗口打开')
    expect(prepared).toHaveLength(1)
    expect(opened).toEqual([previewUrl(1), previewUrl(1)])
    expect(cancelled.filter((id) => prepared.includes(id))).toEqual([])
    expect(fixture.container.textContent).toContain('已在主进程管理的独立无桥沙箱预览窗口打开。')
    await act(async () => {
      await page.getByRole('checkbox', { name: 'Coding Tools：允许交互预览' }).click()
    })
    await settleBrowserTest()
    expect(cancelled.filter((id) => prepared.includes(id))).toEqual(prepared)
    expect(fixture.container.textContent).not.toContain('已在主进程管理的独立无桥沙箱预览窗口打开。')
    await act(async () => {
      await page.getByRole('checkbox', { name: 'Coding Tools：允许交互预览' }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.textContent).not.toContain('已在主进程管理的独立无桥沙箱预览窗口打开。')
    revoked = true
    await settleBrowserTest(() => useWorkbench.setState({ snapshot: { ...workbenchSnapshot(scope, 2), projectAccess: {} } }))
    expect(fixture.container.textContent).not.toContain('在安全预览窗口打开')
    expect(reads).toBeGreaterThan(0)
    expect(cancelled.filter((id) => prepared.includes(id))).toEqual(prepared)
    await settleBrowserTest(() => fixture.root.render(null))
    expect(cancelled.filter((id) => prepared.includes(id))).toEqual(prepared)
  } finally {
    await fixture.dispose()
    clearResources()
    clearWorkbench()
  }
})

test('HTML preview releases a cached document when resource identity changes', async () => {
  const prepared: string[] = []
  const cancelled: string[] = []
  const opened: string[] = []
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
      opened.push(url)
      return { opened: true }
    },
  })
  const content = { kind: 'html' as const, name: 'page.html', path: 'page.html', source: '<p>preview</p>', version: 'v1' }
  const render = (id: string): void => fixture.root.render(<HtmlPreview scope={{ ...scope }} resource={{ kind: 'workspace-file', id }} content={content} onSource={(): void => {}} />)
  try {
    await settleBrowserTest(() => render('first'))
    await clickButton('在安全预览窗口打开')
    expect(prepared).toHaveLength(1)
    expect(opened).toEqual([previewUrl(1)])
    expect(fixture.container.textContent).toContain('已在主进程管理的独立无桥沙箱预览窗口打开。')
    await settleBrowserTest(() => render('second'))
    expect(cancelled).toEqual([prepared[0]])
    expect(fixture.container.textContent).not.toContain('已在主进程管理的独立无桥沙箱预览窗口打开。')
    await settleBrowserTest(() => render('first'))
    expect(fixture.container.textContent).not.toContain('已在主进程管理的独立无桥沙箱预览窗口打开。')
    await clickButton('在安全预览窗口打开')
    expect(prepared).toHaveLength(2)
    expect(opened).toEqual([previewUrl(1), previewUrl(2)])
  } finally {
    await fixture.dispose()
  }
})

test('HTML preview keeps its window document alive across reload and source view', async () => {
  const version = 'c'.repeat(64)
  const prepared: string[] = []
  const cancelled: string[] = []
  const opened: string[] = []
  const fixture = mountBrowserTest({
    readResource: async () => ({ kind: 'html', name: 'page.html', path: 'page.html', source: '<p>preview</p>', version }),
    cancelResourceRead: async ({ requestId }) => {
      cancelled.push(requestId)
      return { cancelled: true }
    },
    prepareHtmlPreview: async ({ requestId }) => {
      prepared.push(requestId)
      return { url: previewUrl(prepared.length) }
    },
    openPreviewWindow: async ({ url }) => {
      opened.push(url)
      return { opened: true }
    },
  })
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot: workbenchSnapshot(scope, 1) })
      fixture.root.render(<ResourcePreview scope={{ ...scope }} resource={{ kind: 'workspace-file', id: 'html-retain' }} visible />)
    })
    await clickButton('在安全预览窗口打开')
    expect(prepared).toHaveLength(1)
    expect(opened).toEqual([previewUrl(1)])
    await clickButton('重新加载')
    await settleBrowserTest()
    expect(cancelled).not.toContain(prepared[0])
    expect(opened).toEqual([previewUrl(1)])
    await clickButton('查看源码')
    await settleBrowserTest()
    expect(cancelled).not.toContain(prepared[0])
    expect(opened).toEqual([previewUrl(1)])
  } finally {
    await fixture.dispose()
    clearResources()
    clearWorkbench()
  }
})

test('HTML preview discards a late prepare response after unmount and cancels the pending request', async () => {
  const prepared: string[] = []
  const cancelled: string[] = []
  const opened: string[] = []
  const deferred = Promise.withResolvers<{ url: string }>()
  const fixture = mountBrowserTest({
    cancelResourceRead: async ({ requestId }) => {
      cancelled.push(requestId)
      return { cancelled: true }
    },
    prepareHtmlPreview: async ({ requestId }) => {
      prepared.push(requestId)
      return deferred.promise
    },
    openPreviewWindow: async ({ url }) => {
      opened.push(url)
      return { opened: true }
    },
  })
  try {
    await settleBrowserTest(() =>
      fixture.root.render(
        <HtmlPreview
          scope={{ ...scope }}
          resource={{ kind: 'workspace-file', id: 'late-preview' }}
          content={{ kind: 'html', name: 'page.html', path: 'page.html', source: '<p>late</p>', version: 'v1' }}
          onSource={(): void => {}}
        />,
      ),
    )
    await clickButton('在安全预览窗口打开')
    expect(prepared).toHaveLength(1)
    await settleBrowserTest(() => fixture.root.render(null))
    expect(cancelled).toEqual(prepared)
    await settleBrowserTest(() => deferred.resolve({ url: previewUrl(1) }))
    expect(opened).toEqual([])
    expect(cancelled.length).toBeGreaterThanOrEqual(1)
    expect(cancelled.every((id) => id === prepared[0])).toBe(true)
  } finally {
    await fixture.dispose()
  }
})

test('HTML preview forwards interactive mode with discovered script and stylesheet assets', async () => {
  const calls: { interactive: boolean; assets: { kind: string; reference: string }[] }[] = []
  const opened: string[] = []
  const fixture = mountBrowserTest({
    cancelResourceRead: async () => ({ cancelled: true }),
    prepareHtmlPreview: async ({ interactive, assets }) => {
      calls.push({ interactive, assets: assets.map((asset) => ({ kind: asset.kind, reference: asset.reference })) })
      return { url: previewUrl(calls.length) }
    },
    openPreviewWindow: async ({ url }) => {
      opened.push(url)
      return { opened: true }
    },
  })
  const content = {
    kind: 'html' as const,
    name: 'page.html',
    path: 'page.html',
    source: '<p>preview</p><script src="app.js"></script><link rel="stylesheet" href="style.css">',
    version: 'v1',
  }
  try {
    await settleBrowserTest(() =>
      fixture.root.render(<HtmlPreview scope={{ ...scope }} resource={{ kind: 'workspace-file', id: 'interactive-preview' }} content={content} onSource={(): void => {}} />),
    )
    await act(async () => {
      await page.getByRole('checkbox', { name: 'Coding Tools：允许交互预览' }).click()
    })
    await settleBrowserTest()
    await clickButton('在安全预览窗口打开')
    expect(calls).toEqual([
      {
        interactive: true,
        assets: [
          { kind: 'script', reference: 'app.js' },
          { kind: 'stylesheet', reference: 'style.css' },
        ],
      },
    ])
    expect(opened).toEqual([previewUrl(1)])
    expect(fixture.container.textContent).toContain('已在主进程管理的独立无桥沙箱预览窗口打开。')
  } finally {
    await fixture.dispose()
  }
})

test('HTML preview shows sanitized prepare errors instead of a generic fallback message', async () => {
  const fixture = mountBrowserTest({
    cancelResourceRead: async () => ({ cancelled: true }),
    prepareHtmlPreview: async () => {
      throw new Error("Error invoking remote method 'resources:prepare-html': Error: 源文件已变化，请重新加载预览。")
    },
    openPreviewWindow: async () => ({ opened: true }),
  })
  const content = { kind: 'html' as const, name: 'page.html', path: 'page.html', source: '<p>preview</p>', version: 'v1' }
  try {
    await settleBrowserTest(() => fixture.root.render(<HtmlPreview scope={{ ...scope }} resource={{ kind: 'workspace-file', id: 'error-preview' }} content={content} onSource={(): void => {}} />))
    await clickButton('在安全预览窗口打开')
    expect(fixture.container.textContent).toContain('源文件已变化，请重新加载预览。')
    expect(fixture.container.textContent).not.toContain('Error invoking remote method')
    expect(fixture.container.textContent).not.toContain('预览未打开')
  } finally {
    await fixture.dispose()
  }
})
