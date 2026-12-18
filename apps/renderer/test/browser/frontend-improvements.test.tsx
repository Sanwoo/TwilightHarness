import { act, useState, type ReactElement } from 'react'
import { expect, test } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { chatDocument, chatText } from '@workspace/shared/sessions'
import { ChatInput } from '../../src/workbench/conversation/editor/chat-input.tsx'
import { MemoryRouter } from 'react-router'
import type { ConversationView, LocalSnapshot, NativeSelection, NativeStatus, DesktopBridge, TeamView } from '@workspace/shared'
import { useLocalView } from '../../src/app/local-state.ts'
import { ConversationQueue } from '../../src/workbench/conversation/conversation-queue.tsx'
import { NewTask } from '../../src/workbench/conversation/new-task.tsx'
import { useWorkspaceShell } from '../../src/workbench/workspace-shell.ts'
import { AgentTeam } from '../../src/workbench/execution/agent-team.tsx'
import { PluginProvider, PluginSettings } from '../../src/plugins/plugin-runtime.tsx'
import { NativeSettings } from '../../src/settings/native-settings.tsx'
import { ChatFilePreview } from '../../src/workbench/conversation/editor/chat-attachments.tsx'
import { HistoryRequestContext } from '../../src/workbench/conversation/conversation-history-context.ts'
import { SafeMarkdown } from '../../src/workbench/markdown/safe-markdown.tsx'
import { PluginManagerPanel } from '../../src/plugins/plugin-manager.tsx'
import { SkillSettingsPanel } from '../../src/settings/skill-settings.tsx'
import { defaultPtcSettings } from '@workspace/shared/capabilities'
import type { BuiltinPluginBridge, BuiltinSettingResults } from '../../src/plugins/builtin-plugin-types.ts'
import { SchedulesContent } from '../../src/automation/schedules-dialog.tsx'
import { createDailyScheduleRecord } from '@workspace/shared/schedules'
import { useWorkbench } from '../../src/workbench/workbench-state.ts'
import { workbenchSnapshot } from './fixture.tsx'
import { clickButton, mountBrowserTest, settleBrowserTest } from './fixture.tsx'
import '../../src/styles/globals.css'

const local: LocalSnapshot = {
  scopeId: 'improvements',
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

const typeText = async (name: string, value: string): Promise<void> => {
  await act(async () => {
    const input = page.getByLabelText(name, { exact: true })
    await userEvent.clear(input)
    await userEvent.type(input, value)
  })
}

test('complete commands submit and empty candidates preserve normal keyboard behavior', async () => {
  const sent: string[] = []
  const Editor = (): ReactElement => {
    const [document, change] = useState(chatDocument())
    return (
      <form
        onSubmit={(event): void => {
          event.preventDefault()
          sent.push(chatText(document))
        }}
      >
        <ChatInput label="后续要求" id="followup" document={document} onDocumentChange={change} commands={['plan', 'plan-off', 'compact']} />
        <button type="submit">发送测试输入</button>
      </form>
    )
  }
  const fixture = mountBrowserTest()
  try {
    await settleBrowserTest(() => fixture.root.render(<Editor />))
    await act(async () => {
      await page.getByRole('textbox', { name: '后续要求' }).fill('/compact')
      await userEvent.keyboard('{Enter}')
    })
    expect(sent).toEqual(['/compact'])
    await act(async () => {
      await page.getByRole('textbox', { name: '后续要求' }).fill('/unknown')
      await userEvent.keyboard('{Tab}')
    })
    expect(document.activeElement?.textContent).toBe('发送测试输入')
    await act(async () => {
      await page.getByRole('textbox', { name: '后续要求' }).fill('/unknown')
      await userEvent.keyboard('{Shift>}{Enter}{/Shift}')
    })
    expect(sent).toHaveLength(1)
    await fill('后续要求', '/pl')
    await act(async () => {
      await userEvent.keyboard('{Shift>}{Enter}{/Shift}')
    })
    expect(fixture.container.querySelector('[role="textbox"]')!.textContent).toBe('/pl')
    expect(fixture.container.querySelector('[role="textbox"] br')).not.toBeNull()
    expect(sent).toHaveLength(1)
    await typeText('后续要求', '/comp')
    await act(async () => {
      await userEvent.keyboard('{Enter}')
    })
    expect(sent).toHaveLength(1)
    expect(fixture.container.querySelector('[role="textbox"]')!.textContent).toBe('/compact ')
    await act(async () => {
      await userEvent.keyboard('{Enter}')
    })
    expect(sent.map((text) => text.trim())).toEqual(['/compact', '/compact'])
    await fill('后续要求', '/unknown')
    await act(async () => {
      await userEvent.keyboard('{Enter}')
    })
    expect(sent.at(-1)?.trim()).toBe('/unknown')
    await settleBrowserTest(() => fixture.container.querySelector('[role="textbox"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true })))
    expect(sent).toHaveLength(3)
  } finally {
    await fixture.dispose()
  }
})

test('worktree configuration survives leaving the new-task page and stays isolated by session', async () => {
  const fixture = mountBrowserTest({
    loadChatDraft: async () => ({ revision: 1, document: chatDocument(), issues: [] }),
    saveChatDraft: async ({ document }) => ({ revision: 2, document, issues: [] }),
    getSpeechStatus: async () => ({
      revision: 1,
      config: { source: 'huggingface', offlineDirectory: '', language: 'auto' },
      phase: 'unprepared',
      worker: 'idle',
      directory: '',
      cacheDirectory: '',
      platform: 'darwin-arm64',
      stage: '',
      completedBytes: 0,
      totalBytes: 0,
      error: null,
      assets: [],
    }),
    onSpeechChanged: () => () => {},
  })
  const View = (): ReactElement => {
    const sessionId = useWorkspaceShell((state) => state.sessionId)!
    return (
      <MemoryRouter>
        <NewTask key={sessionId} sessionId={sessionId} scope={scope} projectId={scope.projectId} onCreated={() => {}} />
      </MemoryRouter>
    )
  }
  const render = (): void => fixture.root.render(<View />)
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      useWorkspaceShell.setState({ sessionId: scope.conversationId })
      render()
    })
    await act(async () => {
      await page.getByRole('combobox', { name: '会话工作区' }).click()
    })
    await act(async () => {
      await page.getByRole('option', { name: '新 Git worktree' }).click()
    })
    await settleBrowserTest()
    await fill('已授权的 Git 仓库路径', '/workspace/repository')
    await fill('起点提交、分支或标签', 'feature/kept')
    await settleBrowserTest(() => fixture.root.render(null))
    await settleBrowserTest(render)
    expect(fixture.container.querySelector<HTMLInputElement>('#worktree-from')!.value).toBe('feature/kept')
    await settleBrowserTest(() => useWorkspaceShell.setState({ sessionId: 'another' }))
    expect(fixture.container.querySelector('#worktree-from')).toBeNull()
    await settleBrowserTest(() => useWorkspaceShell.setState({ sessionId: scope.conversationId }))
    expect(fixture.container.querySelector<HTMLInputElement>('#worktree-repository')!.value).toBe('/workspace/repository')
  } finally {
    await fixture.dispose()
  }
})

test('queue edits remain recoverable after their turn completes and require explicit discard', async () => {
  const conversation: ConversationView = {
    id: scope.conversationId,
    rootTaskId: 'task',
    firstTurnId: 'turn',
    latestTaskId: 'task',
    revision: 1,
    held: false,
    turns: [
      {
        id: 'turn',
        requestId: 'request',
        source: { kind: 'user' },
        content: [{ kind: 'text', text: 'original' }],
        target: 'next-turn',
        wakeup: true,
        inputHash: 'a'.repeat(64),
        acceptedAt: 1,
        acceptedRevision: 1,
        queueOrder: 1,
        included: [],
        submittedTaskId: 'task',
        submittedTaskVersion: 1,
        previousTaskId: null,
        revision: 1,
        text: 'original',
        status: 'waiting',
        notice: '',
        createdAt: 1,
        projectVersion: 1,
      },
    ],
  }
  const restored: string[] = []
  const fixture = mountBrowserTest()
  const render = (turns = conversation.turns): void =>
    fixture.root.render(
      <ConversationQueue
        scope={scope}
        conversation={{ ...conversation, turns }}
        receipts={[]}
        disabled={false}
        projectVersion={1}
        running
        canResume
        send={async () => false}
        restore={(text) => restored.push(text)}
      />,
    )
  try {
    await settleBrowserTest(render)
    await clickButton('编辑要求')
    await fill('编辑排队要求', 'not saved yet')
    await settleBrowserTest(() => render([]))
    expect(fixture.container.querySelector('textarea')!.value).toBe('not saved yet')
    await expect.element(page.getByRole('button', { name: '保存排队要求' })).toBeDisabled()
    await settleBrowserTest(() => fixture.root.render(null))
    await settleBrowserTest(() => render([]))
    await clickButton('恢复到输入框')
    expect(restored).toEqual(['not saved yet'])
    await clickButton('放弃修改')
    expect(fixture.container.querySelector('[aria-label="发送队列"]')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('team creation, task and message forms retain rejected submissions and clear acknowledged drafts', async () => {
  const team: TeamView = {
    id: scope.conversationId,
    revision: 1,
    mutable: true,
    reason: null,
    tasks: [],
    members: [{ id: 'member', name: 'helper', role: 'teammate', phase: 'active', status: 'inactive', resident: true, reason: null, description: '', taskId: 'child', taskVersion: 1, attempt: 1 }],
  }
  let accepted = false
  const fixture = mountBrowserTest({
    getTeam: async () => team,
    onTeamChanged: () => () => {},
    actOnTeam: async () => {
      if (!accepted) throw new Error('写入失败')
      return { teamId: team.id, revision: 2, message: '已保存' }
    },
  })
  const render = (): void => fixture.root.render(<AgentTeam {...scope} />)
  const expand = (): void =>
    fixture.container.querySelectorAll('details').forEach((details) => {
      details.open = true
    })
  try {
    await settleBrowserTest(render)
    await settleBrowserTest(expand)
    for (const [label, value] of [
      ['队友名称', 'reviewer'],
      ['职责', 'Review'],
      ['初始任务', 'Read files'],
      ['任务标题', 'Review task'],
      ['任务说明', 'Review changes'],
      ['给 helper 的消息', 'Keep this message'],
    ])
      await fill(label!, value!)
    for (const name of ['创建队友', '创建任务', '发送消息']) await clickButton(name)
    expect(fixture.container.querySelector<HTMLInputElement>('#teammate-name')!.value).toBe('reviewer')
    expect(fixture.container.querySelector<HTMLInputElement>('#team-task-subject')!.value).toBe('Review task')
    await settleBrowserTest(() => fixture.root.render(null))
    await settleBrowserTest(render)
    await settleBrowserTest(expand)
    expect(fixture.container.querySelector<HTMLTextAreaElement>('#team-message-member')!.value).toBe('Keep this message')
    accepted = true
    for (const name of ['创建队友', '创建任务', '发送消息']) await clickButton(name)
    for (const id of ['teammate-name', 'team-task-subject', 'team-message-member']) expect(fixture.container.querySelector<HTMLInputElement>(`#${id}`)!.value).toBe('')
  } finally {
    await fixture.dispose()
  }
})

test('declarative plugin settings recover first reads and resolve revisions without losing edits or auto-writing', async () => {
  let reads = 0
  let revision = 1
  const writes: Parameters<DesktopBridge['writePluginSetting']>[0][] = []
  const fixture = mountBrowserTest({
    getPlugins: async () => [{ id: 'sample', version: '1', settings: ['config'], resources: [], settingSchemas: [{ id: 'config', schema: {} }] }],
    onPluginsChanged: () => () => {},
    readPluginSlot: async () => {
      if (++reads === 1) throw new Error('首次读取失败')
      return { revision, value: { text: `server-${revision}` } }
    },
    writePluginSetting: async (input) => {
      writes.push(input)
      if (revision === 1) {
        revision = 2
        throw new Error('版本冲突')
      }
      return { revision: ++revision, value: input.value }
    },
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      fixture.root.render(
        <PluginProvider>
          <PluginSettings />
        </PluginProvider>,
      )
    })
    await expect.poll(() => fixture.container.querySelector('[role="alert"]')?.textContent).toContain('首次读取失败')
    await clickButton('重新读取 config')
    await fill('sample config', '{"text":"edited"}')
    await clickButton('保存 config')
    await expect.element(page.getByRole('button', { name: '保存 config', exact: true })).toBeDisabled()
    expect(fixture.container.querySelector('textarea')!.value).toBe('{"text":"edited"}')
    expect(writes).toHaveLength(1)
    await clickButton('保留修改并采用最新版本')
    await clickButton('保存 config')
    expect(writes[1]).toMatchObject({ expectedRevision: 2, value: { text: 'edited' } })
    await fill('sample config', '{"text":"second edit"}')
    revision = 4
    await clickButton('重新读取 config')
    await clickButton('载入最新内容')
    expect(fixture.container.querySelector('textarea')!.value).toContain('server-4')
    expect(writes).toHaveLength(2)
  } finally {
    await fixture.dispose()
  }
})

test('native identity inspection locks selectors and background reads preserve operation errors', async () => {
  const status: NativeStatus = {
    phase: 'ready',
    platform: 'darwin',
    helper: '',
    signing: 'development-adhoc',
    message: 'Ready',
    os: { accessibility: false, screenRecording: false, details: null },
    applications: [],
  }
  const firstRead = Promise.withResolvers<NativeStatus>()
  const inspected = Promise.withResolvers<NativeSelection>()
  let reads = 0
  let changed = (): void => {}
  const fixture = mountBrowserTest({
    getNativeStatus: () => (++reads === 1 ? firstRead.promise : Promise.resolve(status)),
    onNativeChanged: (listener) => {
      changed = listener
      return () => {}
    },
    discoverNativeApps: async () => [{ id: 'sample', displayName: 'Sample', isRunning: false }],
    inspectNativeApp: () => inspected.promise,
    requestNativeConsent: async () => {
      throw new Error('授权保存失败')
    },
  })
  try {
    await settleBrowserTest(() => fixture.root.render(<NativeSettings />))
    expect(fixture.container.textContent).toContain('读取中')
    expect(fixture.container.textContent).not.toContain('未授予')
    await settleBrowserTest(() => firstRead.resolve(status))
    await fill('应用名称、Bundle ID 或绝对路径', 'sample')
    await clickButton('搜索已安装应用')
    await clickButton('核对应用身份')
    await expect.element(page.getByRole('textbox')).toBeDisabled()
    await expect.element(page.getByRole('button', { name: 'Sample · 已安装' })).toBeDisabled()
    await settleBrowserTest(() => inspected.resolve({ selectionId: 'selection', identity: { id: 'a'.repeat(64), name: 'Sample', persistable: true }, pid: null }))
    await clickButton('始终允许此应用')
    await settleBrowserTest(changed)
    await expect.element(page.getByRole('alert')).toHaveTextContent('授权保存失败')
    await clickButton('刷新权限')
    await expect.element(page.getByRole('alert')).toHaveTextContent('授权保存失败')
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

test('plugin manager and Skills retry after their first read fails', async () => {
  let pluginReads = 0
  let skillReads = 0
  const settings: BuiltinSettingResults = {
    browser: { revision: 1, value: false },
    parallel: { revision: 1, value: 1 },
    ptc: { revision: 1, value: defaultPtcSettings() },
    skills: { revision: 1, roots: [] },
  }
  const unused = async (): Promise<never> => {
    throw new Error('Not used')
  }
  const bridge: BuiltinPluginBridge = { readSetting: async (id) => settings[id], readResource: unused, writeSetting: unused }
  const fixture = mountBrowserTest({
    getPluginManager: async () => {
      if (++pluginReads === 1) throw new Error('插件读取失败')
      return { revision: 1, plugins: [], operations: [], active: [], protectedIds: [], restartRequired: [] }
    },
    onPluginManagerChanged: () => () => {},
    onPluginsChanged: () => () => {},
    getSkillCatalog: async () => {
      if (++skillReads === 1) throw new Error('Skills unavailable')
      return { skills: [], diagnostics: [], complete: true }
    },
    onSkillsChanged: () => () => {},
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      fixture.root.render(
        <>
          <PluginManagerPanel />
          <SkillSettingsPanel bridge={bridge} />
        </>,
      )
    })
    expect(fixture.container.textContent).toContain('插件读取失败')
    expect(fixture.container.textContent).toContain('Skills 读取失败')
    await clickButton('刷新插件')
    await clickButton('刷新 Skills')
    expect(pluginReads).toBe(2)
    expect(skillReads).toBe(2)
    expect(fixture.container.textContent).not.toContain('读取失败')
  } finally {
    await fixture.dispose()
  }
})

test('new schedules use the local IANA zone and existing schedules retain their zone with a shared-rule preview', async () => {
  const record = createDailyScheduleRecord('daily', 'Review', { time: '09:00:00', time_zone: 'Europe/London' }, Date.now(), 'Daily review')
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, tasks: [{ projectId: scope.projectId, sessionId: scope.conversationId, record, status: 'active', deliveries: [], earlierRecordsPruned: false }] }),
  })
  const session = {
    id: scope.conversationId,
    projectId: scope.projectId,
    rootTaskId: 'task',
    taskId: 'task',
    taskVersion: 1,
    title: 'Session',
    titleSource: 'manual' as const,
    pinned: false,
    archived: false,
    order: 1,
    updatedAt: 1,
    observed: '',
    seen: '',
    local: true,
    draft: false,
    blank: false,
    status: '',
    completion: '',
    unread: false,
    needsAttention: false,
  }
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot: { ...workbenchSnapshot(scope, 1), sessions: { revision: 1, sort: 'recent', entries: [session] } } })
      fixture.root.render(
        <MemoryRouter>
          <SchedulesContent scope={scope} sessionId={scope.conversationId} close={() => {}} />
        </MemoryRouter>,
      )
    })
    await clickButton('新建日程')
    await act(async () => {
      await page.getByRole('combobox', { name: '定时规则' }).click()
    })
    await act(async () => {
      await page.getByRole('option', { name: '每天', exact: true }).click()
    })
    await settleBrowserTest()
    expect(document.querySelector<HTMLInputElement>('#schedule-zone')!.value).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone)
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain('本机时间')
    await expect
      .poll(async () => {
        await settleBrowserTest()
        return getComputedStyle(document.querySelector('[role="dialog"]')!).pointerEvents
      })
      .toBe('auto')
    await act(async () => {
      await page.getByText('取消', { exact: true }).click()
    })
    await expect
      .poll(async () => {
        await settleBrowserTest()
        return document.querySelector('[role="dialog"]')
      })
      .toBeNull()
    await clickButton('编辑日程')
    expect(document.querySelector<HTMLInputElement>('#schedule-zone')!.value).toBe('Europe/London')
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain('日程时区 Europe/London')
  } finally {
    await fixture.dispose()
  }
})

test('native settings strip Electron IPC wrappers from read and consent cancellation errors', async () => {
  const status: NativeStatus = {
    phase: 'ready',
    platform: 'darwin',
    helper: '',
    signing: 'development-adhoc',
    message: 'Ready',
    os: { accessibility: false, screenRecording: false, details: null },
    applications: [],
  }
  const selection: NativeSelection = {
    selectionId: 'selection',
    identity: { id: 'b'.repeat(64), name: 'Sample', persistable: true },
    pid: null,
  }
  let reads = 0
  const fixture = mountBrowserTest({
    getNativeStatus: async () => {
      reads++
      if (reads === 1) throw new Error("Error invoking remote method 'native:status': Error: 原生权限读取失败。")
      return status
    },
    onNativeChanged: () => () => {},
    discoverNativeApps: async () => [],
    inspectNativeApp: async () => selection,
    requestNativeConsent: async () => {
      throw new Error("Error invoking remote method 'native:consent': Error: 操作已取消。")
    },
  })
  try {
    await settleBrowserTest(() => fixture.root.render(<NativeSettings />))
    expect(fixture.container.querySelector('[role="alert"]')?.textContent).toBe('原生权限读取失败。')
    expect(fixture.container.textContent).not.toContain('Error invoking remote method')
    await clickButton('刷新权限')
    await fill('应用名称、Bundle ID 或绝对路径', 'sample')
    await clickButton('核对应用身份')
    await clickButton('始终允许此应用')
    expect(fixture.container.querySelector('[role="alert"]')?.textContent).toBe('操作已取消。')
    expect(fixture.container.textContent).not.toContain('Error invoking remote method')
    expect(fixture.container.textContent).not.toContain('OperationCancelledError')
  } finally {
    await fixture.dispose()
  }
})
