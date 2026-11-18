import { act, type ReactElement } from 'react'
import { expect, test } from 'vitest'
import { page } from 'vitest/browser'
import type { LocalSnapshot, ProcessOutput, ResourceContent } from '@workspace/shared'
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

test('HTML retains its iframe across equal reads and hidden panels, but releases changed or revoked previews', async () => {
  let version = 'a'.repeat(64)
  let reads = 0
  const prepared: string[] = []
  const cancelled: string[] = []
  const late = Promise.withResolvers<ResourceContent>()
  const latePreview = Promise.withResolvers<{ url: string }>()
  let revoked = false
  const fixture = mountBrowserTest({
    readResource: async () => {
      reads++
      return revoked ? late.promise : { kind: 'html', name: 'index.html', path: 'index.html', source: '<p>preview</p>', version }
    },
    prepareHtmlPreview: async ({ requestId }) => {
      prepared.push(requestId)
      if (prepared.length === 3) return latePreview.promise
      return { url: `about:blank#preview-${prepared.length}` }
    },
    cancelResourceRead: async ({ requestId }) => {
      cancelled.push(requestId)
      return { cancelled: true }
    },
  })
  const render = (visible: boolean): void => fixture.root.render(<ResourcePreview scope={{ ...scope }} resource={{ kind: 'workspace-file', id: 'html-preview' }} visible={visible} />)
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot: workbenchSnapshot(scope, 1) })
      render(true)
    })
    const iframe = fixture.container.querySelector('iframe')
    expect(iframe).not.toBeNull()
    await settleBrowserTest(() => render(true))
    await settleBrowserTest(() => render(false))
    await settleBrowserTest(() => render(true))
    expect(reads).toBe(3)
    expect(prepared).toHaveLength(1)
    expect(fixture.container.querySelector('iframe')).toBe(iframe)
    expect(cancelled).not.toContain(prepared[0])
    version = 'b'.repeat(64)
    await settleBrowserTest(() => render(true))
    expect(prepared).toHaveLength(2)
    expect(cancelled).toContain(prepared[0])
    await clickButton('重新加载')
    expect(prepared).toHaveLength(3)
    expect(cancelled).toContain(prepared[1])
    await clickButton('取消预览')
    expect(fixture.container.querySelector('iframe')).toBeNull()
    await clickButton('重新加载')
    const replacement = fixture.container.querySelector('iframe')
    expect(replacement?.src).toBe('about:blank#preview-4')
    await settleBrowserTest(() => latePreview.resolve({ url: 'about:blank#cancelled-preview' }))
    expect(fixture.container.querySelector('iframe')).toBe(replacement)
    expect(cancelled.filter((id) => id === prepared[2])).toHaveLength(2)
    expect(cancelled).not.toContain(prepared[3])
    revoked = true
    await settleBrowserTest(() => useWorkbench.setState({ snapshot: { ...workbenchSnapshot(scope, 2), projectAccess: {} } }))
    expect(fixture.container.querySelector('iframe')).toBeNull()
    expect(cancelled).toContain(prepared[3])
    await settleBrowserTest(() => fixture.root.render(null))
    await settleBrowserTest(() => late.resolve({ kind: 'html', name: 'late.html', path: 'late.html', source: '', version }))
    expect(prepared).toHaveLength(4)
  } finally {
    await fixture.dispose()
    clearResources()
    clearWorkbench()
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
