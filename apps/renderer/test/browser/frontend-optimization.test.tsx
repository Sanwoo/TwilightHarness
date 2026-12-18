import { act, type ReactElement } from 'react'
import { expect, test } from 'vitest'
import { page } from 'vitest/browser'
import type { LocalSnapshot, ProcessOutput } from '@workspace/shared'
import { defaultPtcSettings } from '@workspace/shared/capabilities'
import { emptyResourceLayout } from '@workspace/shared/resources'
import { useLocalView } from '../../src/app/local-state.ts'
import { ReadingVisibility } from '../../src/hooks/reading-visibility.ts'
import type { BuiltinPluginBridge, BuiltinSettingResults } from '../../src/plugins/builtin-plugin-types.ts'
import { ParallelSetting } from '../../src/settings/tool-settings.tsx'
import { PtcSettingsPanel } from '../../src/settings/ptc-settings.tsx'
import { McpSettingsPanel } from '../../src/settings/mcp-settings.tsx'
import { HistoryRequestContext } from '../../src/workbench/conversation/conversation-history-context.ts'
import { MarkdownLink } from '../../src/workbench/markdown/markdown-navigation.tsx'
import { HtmlPreview } from '../../src/workbench/resources/html-preview.tsx'
import { ProcessOutputView } from '../../src/workbench/resources/process-output.tsx'
import { ResourcePreview } from '../../src/workbench/resources/resource-preview.tsx'
import { clearResources, resourceSessionKey, useResourceState } from '../../src/workbench/resources/resource-state.ts'
import { clearWorkbench, useWorkbench } from '../../src/workbench/workbench-state.ts'
import { clickButton, mountBrowserTest, settleBrowserTest, workbenchSnapshot } from './fixture.tsx'
import '../../src/styles/globals.css'

const local: LocalSnapshot = {
  scopeId: 'optimizations',
  generation: 'one',
  version: 1,
  revision: 1,
  sequence: 0,
  projects: [],
  protectedStorage: false,
  models: { providers: [], selection: null },
  executionSettings: { revision: 1, settings: { maxActiveSubagents: 8, maxDepth: 1 } },
}
const scope = { scopeId: local.scopeId, generation: local.generation, projectId: 'project', conversationId: 'session', taskId: 'task' }
const previewUrl = (index: number): string => `twilight-preview://00000000-0000-4000-8000-${String(index).padStart(12, '0')}/document.html`
const fill = async (name: string, value: string): Promise<void> => {
  await act(async () => {
    await page.getByLabelText(name, { exact: true }).fill(value)
  })
}
const pause = async (milliseconds: number): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, milliseconds))
  })
}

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

test('PTC settings show sanitized IPC cancellation text', async () => {
  const fixture = mountBrowserTest({})
  const settings: BuiltinSettingResults = {
    browser: { revision: 1, value: false },
    parallel: { revision: 1, value: 1 },
    ptc: { revision: 1, value: defaultPtcSettings() },
    skills: { revision: 1, roots: [] },
  }
  const bridge: BuiltinPluginBridge = {
    readSetting: async (key) => settings[key],
    writeSetting: async () => {
      throw new Error("Error invoking remote method 'plugins:write': OperationCancelledError: 操作已取消。")
    },
    readResource: async () => [],
  }
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      fixture.root.render(<PtcSettingsPanel bridge={bridge} />)
    })
    await clickButton('保存 Node 程序设置')
    await settleBrowserTest()
    expect(fixture.container.textContent).toContain('操作已取消。')
    expect(fixture.container.textContent).not.toContain('Error invoking remote method')
    expect(fixture.container.textContent).not.toContain('OperationCancelledError')
  } finally {
    await fixture.dispose()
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

test('hidden process output discards late chunks and resumes from its last accepted cursor', async () => {
  const late = Promise.withResolvers<ProcessOutput>()
  const cursors: number[] = []
  const fixture = mountBrowserTest({
    getProcessOutput: async ({ cursor }) => {
      cursors.push(cursor)
      if (cursors.length === 2) return late.promise
      return { cursor: cursor + 1, truncated: false, chunks: [{ sequence: cursor + 1, stream: 'stdout', text: `${cursor + 1}\n` }] }
    },
  })
  const render = (visible: boolean): void =>
    fixture.root.render(
      <ReadingVisibility value={visible}>
        <ProcessOutputView input={{ ...scope, taskVersion: 1, toolId: 'shell' }} />
      </ReadingVisibility>,
    )
  try {
    await settleBrowserTest(() => render(true))
    await expect.poll(() => cursors.slice()).toEqual([0, 1])
    await settleBrowserTest(() => render(false))
    await settleBrowserTest(() => late.resolve({ cursor: 2, truncated: false, chunks: [{ sequence: 2, stream: 'stdout', text: 'stale' }] }))
    await pause(450)
    expect(cursors).toEqual([0, 1])
    expect(fixture.container.querySelector('pre')?.textContent).toBe('1\n')
    await settleBrowserTest(() => render(true))
    expect(cursors).toEqual([0, 1, 1])
    expect(fixture.container.querySelector('pre')?.textContent).toBe('1\n2\n')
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

test.each(['parallel', 'ptc'] as const)('%s settings show read failures after saving and preserve invalid drafts with field errors', async (id) => {
  let failRead = false
  let writes = 0
  const settings: BuiltinSettingResults = {
    browser: { revision: 1, value: false },
    parallel: { revision: 1, value: 1 },
    ptc: { revision: 1, value: defaultPtcSettings() },
    skills: { revision: 1, roots: [] },
  }
  const bridge: BuiltinPluginBridge = {
    readSetting: async (key) => {
      if (failRead) throw new Error('Read failed')
      return settings[key]
    },
    writeSetting: async (key) => {
      writes++
      return settings[key]
    },
    readResource: async () => [],
  }
  const fixture = mountBrowserTest({})
  const save = id === 'parallel' ? '保存工具设置' : '保存 Node 程序设置'
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      fixture.root.render(id === 'parallel' ? <ParallelSetting bridge={bridge} /> : <PtcSettingsPanel bridge={bridge} />)
    })
    await clickButton(save)
    expect(fixture.container.textContent).toContain('已保存')
    failRead = true
    await clickButton('重新读取设置')
    expect(fixture.container.querySelector('[role="alert"]')?.textContent).toContain('读取失败')
    expect(fixture.container.textContent).not.toContain('已保存')
    failRead = false
    await clickButton('重新读取设置')
    expect(fixture.container.textContent).not.toContain('读取失败')
    if (id === 'ptc')
      await settleBrowserTest(() => {
        fixture.container.querySelector('details')!.open = true
      })
    await fill(id === 'parallel' ? '工具并发上限' : '默认执行时限（毫秒）', id === 'parallel' ? '33' : '700000')
    const invalid = fixture.container.querySelector('input[aria-invalid="true"]')
    expect(invalid).not.toBeNull()
    expect(document.getElementById(invalid!.getAttribute('aria-describedby')!)?.textContent).toMatch(id === 'parallel' ? /1.*32/ : /最大执行时限/)
    await expect.element(page.getByRole('button', { name: save, exact: true })).toBeDisabled()
    if (id === 'ptc') {
      await settleBrowserTest(() => {
        fixture.container.querySelector('details')!.open = false
      })
      await expect.element(page.getByRole('alert')).toBeVisible()
    }
    expect(writes).toBe(1)
  } finally {
    await fixture.dispose()
  }
})

test('MCP polling clears recovered read errors while retaining independent operation failures', async () => {
  let reads = 0
  const fixture = mountBrowserTest({
    getMcpSettings: async () => {
      if (++reads === 1) throw new Error('Offline')
      return { revision: 1, servers: [], connections: [], secretRefs: [], protectedStorage: false }
    },
  })
  try {
    await settleBrowserTest(() => fixture.root.render(<McpSettingsPanel {...scope} />))
    expect(fixture.container.textContent).toContain('MCP 设置读取失败')
    await pause(1100)
    expect(reads).toBeGreaterThan(1)
    expect(fixture.container.textContent).not.toContain('MCP 设置读取失败')
    await clickButton('新增服务')
    await fill('服务名称', 'test')
    await fill('启动命令', 'test')
    await fill('Env（JSON）', 'invalid json')
    await clickButton('保存服务')
    const error = fixture.container.querySelector('[role="alert"]')?.textContent
    expect(error).toBeTruthy()
    await pause(1100)
    expect(fixture.container.querySelector('[role="alert"]')?.textContent).toBe(error)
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
