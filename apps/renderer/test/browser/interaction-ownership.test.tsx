import { act, useRef, type ReactElement } from 'react'
import { MemoryRouter } from 'react-router'
import { expect, test } from 'vitest'
import { toast } from 'sonner'
import { page, userEvent } from 'vitest/browser'
import { AppToaster } from '../../src/app/app-toaster.tsx'
import type { ConversationTurnDisplay, SubagentDirectory } from '@workspace/shared/resources'
import { type DesktopBridge, type LocalSnapshot, defaultPreferences } from '@workspace/shared/shell'
import type { ForgeView, McpSettings, NativeSessionView } from '@workspace/shared/capabilities'
import { type SessionEntry, chatDocument, chatText } from '@workspace/shared/sessions'
import { Dialog, DialogContent, DialogTitle } from '@workspace/ui/components/dialog'
import { SidebarProvider } from '@workspace/ui/components/sidebar'
import { mountBrowserTest, settleBrowserTest, workbenchSnapshot, localSnapshot } from './fixture.tsx'
import { refreshLocalView, useLocalView } from '../../src/app/local-state.ts'
import { useWorkbench } from '../../src/workbench/workbench-state.ts'
import { useWorkspaceShell, newConversation, openProjectFolder } from '../../src/workbench/workspace-shell.ts'
import { useQuitPreparation } from '../../src/app/quit-preparation.ts'
import { refreshProfile, useProfileView } from '../../src/app/profile-state.ts'
import { useSessionObserver } from '../../src/workbench/sessions/session-observer.ts'
import { HomePage } from '../../src/workbench/workbench-page.tsx'
import { ConversationComposer } from '../../src/workbench/conversation/conversation-composer.tsx'
import { useTaskSubmission } from '../../src/workbench/execution/use-task-submission.ts'
import type { TaskViewRow } from '@workspace/shared/tasks'
import { clearPreferences, hydratePreferences } from '../../src/settings/preferences.ts'
import { WorkspaceSidebar } from '../../src/workbench/workspace-sidebar.tsx'
import { ConversationReadMarker } from '../../src/workbench/conversation/conversation-read-marker.tsx'
import { ReadingVisibility } from '../../src/hooks/reading-visibility.ts'
import { NativeResource } from '../../src/workbench/resources/native-resource.tsx'
import { McpSettingsPanel } from '../../src/settings/mcp-settings.tsx'
import { ForgePanel } from '../../src/workbench/resources/forge-panel.tsx'
import { GoalControls } from '../../src/workbench/execution/goal-controls.tsx'
import { SchedulesButton } from '../../src/automation/schedules-button.tsx'
import { ForkSessionButton } from '../../src/workbench/sessions/session-fork.tsx'
import { ChatFilePreview } from '../../src/workbench/conversation/editor/chat-attachments.tsx'
import { useSubagentDirectory } from '../../src/workbench/sessions/use-subagent-directory.ts'
import { PresentedFiles } from '../../src/workbench/resources/presented-files.tsx'
import { TurnWorkspaceChanges } from '../../src/workbench/resources/turn-workspace-changes.tsx'
import { FileBatchesContext, HistoryRequestContext, presentedFileBatches } from '../../src/workbench/conversation/conversation-history-context.ts'
import '../../src/styles/globals.css'

const scope = { scopeId: 'ownership', generation: 'one', projectId: 'project', conversationId: 'session', taskId: 'task' }
const local = localSnapshot(scope, {
  projects: [
    {
      id: scope.projectId,
      name: '示例项目',
      folder: { grantId: 'grant', name: '示例项目', path: '/workspace/示例项目' },
      permissions: { fileAccess: true },
      networkAllowlist: [],
      files: [],
      grants: [{ id: 'grant', name: '示例项目', active: true }],
    },
  ],
})
const readyLocal: LocalSnapshot = {
  ...local,
  models: {
    selection: { provider: 'local', model: 'm1' },
    providers: [
      {
        id: 'local',
        name: 'Local',
        baseURL: 'https://local.invalid/v1',
        api: 'openai-completions',
        hasKey: true,
        models: [],
        catalog: {
          revision: 1,
          status: 'ready',
          updatedAt: 1,
          error: null,
          models: [{ id: 'm1', name: 'M1', contextWindow: 4096, maxTokens: 256, input: ['text'], reasoning: false }],
        },
      },
    ],
  },
}
const session: SessionEntry = {
  id: scope.conversationId,
  projectId: scope.projectId,
  rootTaskId: scope.taskId,
  taskId: scope.taskId,
  taskVersion: 1,
  title: '已完成的任务',
  titleSource: 'default',
  pinned: false,
  archived: false,
  order: 1,
  updatedAt: 1,
  observed: '',
  seen: '',
  local: true,
  draft: false,
  blank: false,
  status: 'completed',
  completion: 'task:1:1',
  unread: true,
  needsAttention: false,
}
const turn: ConversationTurnDisplay = { id: 'turn', taskId: scope.taskId, taskVersion: 1, attempt: 1, revision: 1, order: 0, phase: 'completed', elapsedMs: 0, toolCount: 0, completedTools: 0 }
const snapshot = () => ({ ...workbenchSnapshot(scope, 1), sessions: { revision: 1, sort: 'recent' as const, projectSorts: {}, entries: [session] } })
const flush = async (milliseconds = 350): Promise<void> => {
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, milliseconds))
  })
}
const click = async (name: string): Promise<void> => {
  await act(async () => {
    await page.getByRole('button', { name, exact: true }).click()
  })
  await flush()
}
const choose = async (label: string, value: string): Promise<void> => {
  await act(async () => {
    await page.getByRole('combobox', { name: label, exact: true }).click()
    await page.getByRole('option', { name: value, exact: true }).click()
  })
  await flush()
  await expect
    .poll(async () => {
      await settleBrowserTest()
      return document.querySelector('[data-slot="select-content"]')
    })
    .toBeNull()
}
const frames = async (): Promise<void> => {
  await act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  })
}

test('project disclosure on settings neither creates a session nor clears unread completion', async () => {
  let created = 0
  let seen = 0
  const fixture = mountBrowserTest({
    createSession: async () => {
      created++
      return session
    },
    manageSession: async () => {
      seen++
      return snapshot().sessions
    },
    searchSessions: async (input) => ({ ...input, results: [], hasMore: false, unavailable: 0 }),
  })
  try {
    await page.viewport(1280, 900)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      useWorkbench.setState({
        snapshot: {
          ...snapshot(),
          projects: [{ id: scope.projectId, name: '示例项目' }],
          control: {
            tasks: [
              {
                task: {
                  task_id: scope.taskId,
                  project_id: scope.projectId,
                  task_version: 1,
                  revision: 1,
                  attempt: 1,
                  phase: 'completed',
                  owner_device_id: 'owner',
                  question_id: null,
                  project_version: 1,
                },
                current_project_version: 1,
              },
            ],
            commands: [],
          },
        },
        projectId: scope.projectId,
        taskId: scope.taskId,
        details: { ...scope, conversation: { messages: [], truncated: false, unavailable: false }, pi: [] },
      })
      useWorkspaceShell.setState({ creating: false, sessionId: undefined })
      fixture.root.render(
        <MemoryRouter initialEntries={['/settings']}>
          <SidebarProvider>
            <WorkspaceSidebar />
          </SidebarProvider>
        </MemoryRouter>,
      )
    })
    const project = page.getByRole('button', { name: '示例项目', exact: true })
    await expect.element(project).toHaveAttribute('aria-expanded', 'true')
    await click('示例项目')
    await expect.element(project).toHaveAttribute('aria-expanded', 'false')
    expect(fixture.container.querySelector('[data-session-id]')).toBeNull()
    await click('示例项目')
    expect(fixture.container.querySelector('[data-session-id]')).not.toBeNull()
    await expect.element(page.getByRole('button', { name: '在 示例项目 中新建会话' })).toBeVisible()
    expect({ created, seen }).toEqual({ created: 0, seen: 0 })
  } finally {
    await fixture.dispose()
  }
})

test('completion requires visible tail and retries a failed seen request on directory refresh', async () => {
  let visible = false
  let notify: (visible: boolean) => void = () => {}
  const writes: Parameters<DesktopBridge['manageSession']>[0][] = []
  const fixture = mountBrowserTest({
    getWindowVisible: async () => visible,
    onWindowVisibility: (listener) => {
      notify = listener
      return () => {}
    },
    manageSession: async (input) => {
      writes.push(input)
      if (writes.length === 1) throw new Error('directory revision changed')
      return { ...snapshot().sessions, revision: 3, entries: [{ ...session, unread: false, seen: session.completion }] }
    },
    getWorkbenchSnapshot: async () => useWorkbench.getState().snapshot!,
  })
  const View = ({ reading }: { reading: boolean }): ReactElement => {
    const viewport = useRef<HTMLDivElement>(null)
    return (
      <ReadingVisibility value={reading}>
        <div ref={viewport} data-reading-test style={{ height: 100, overflow: 'auto' }}>
          <div style={{ height: 500 }}>历史记录</div>
          <ConversationReadMarker scope={scope} conversationId={scope.conversationId} turn={turn} viewport={viewport} />
        </div>
      </ReadingVisibility>
    )
  }
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      useWorkbench.setState({ snapshot: snapshot() })
      fixture.root.render(<View reading />)
    })
    const viewport = fixture.container.querySelector<HTMLElement>('[data-reading-test]')!
    await settleBrowserTest(() => {
      viewport.scrollTop = viewport.scrollHeight
    })
    await frames()
    expect(writes).toHaveLength(0)
    await settleBrowserTest(() => {
      fixture.root.render(<View reading={false} />)
      visible = true
      notify(true)
    })
    await frames()
    expect(writes).toHaveLength(0)
    await settleBrowserTest(() => {
      viewport.scrollTop = 0
      fixture.root.render(<View reading />)
    })
    await frames()
    expect(writes).toHaveLength(0)
    await settleBrowserTest(() => {
      viewport.scrollTop = viewport.scrollHeight
    })
    await frames()
    await settleBrowserTest()
    expect(writes).toHaveLength(1)
    expect(useWorkbench.getState().snapshot?.sessions.entries[0]?.unread).toBe(true)
    await settleBrowserTest(() => useWorkbench.setState({ snapshot: { ...snapshot(), sessions: { ...snapshot().sessions, revision: 2 } } }))
    await frames()
    await settleBrowserTest()
    expect(writes).toHaveLength(2)
    expect(writes[1]).toMatchObject({ scopeId: scope.scopeId, generation: scope.generation, revision: 2, action: { kind: 'seen', id: session.id, completion: session.completion } })
    await settleBrowserTest(() => {
      viewport.scrollTop = 0
    })
    await frames()
    await settleBrowserTest(() => {
      viewport.scrollTop = viewport.scrollHeight
    })
    await frames()
    expect(writes).toHaveLength(2)
  } finally {
    await fixture.dispose()
  }
})

test('remounting a visible completion shares its pending acknowledgement', async () => {
  const response = Promise.withResolvers<Awaited<ReturnType<DesktopBridge['manageSession']>>>()
  let writes = 0
  const fixture = mountBrowserTest({
    manageSession: () => {
      writes++
      return response.promise
    },
    getWorkbenchSnapshot: async () => useWorkbench.getState().snapshot!,
  })
  const View = (): ReactElement => {
    const viewport = useRef<HTMLDivElement>(null)
    return (
      <ReadingVisibility value>
        <div ref={viewport} style={{ height: 100, overflow: 'auto' }}>
          <ConversationReadMarker scope={scope} conversationId={scope.conversationId} turn={turn} viewport={viewport} />
        </div>
      </ReadingVisibility>
    )
  }
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      useWorkbench.setState({ snapshot: snapshot() })
      fixture.root.render(<View key="first" />)
    })
    await frames()
    expect(writes).toBe(1)
    await settleBrowserTest(() => fixture.root.render(<View key="second" />))
    await frames()
    expect(writes).toBe(1)
    await settleBrowserTest(() => response.resolve({ ...snapshot().sessions, revision: 2, entries: [{ ...session, unread: false, seen: session.completion }] }))
    expect(useWorkbench.getState().snapshot?.sessions.entries[0]?.unread).toBe(false)
  } finally {
    await fixture.dispose()
  }
})

test('native observations never pair new coordinates with an old or undecoded screenshot', async () => {
  const makeView = (id: string): NativeSessionView => ({
    selection: null,
    appHandle: 'app',
    error: null,
    observation: {
      appHandle: 'app',
      pid: 1,
      windowId: 1,
      focusedWindowId: 1,
      snapshotId: id,
      tree: `Observation ${id}`,
      elements: [],
      truncated: false,
      windows: [{ windowId: 1, pid: 1, appName: 'Example', title: 'Example', bounds: { x: 0, y: 0, width: 100, height: 100 }, isOnScreen: true, onCurrentSpace: true }],
    },
    lastResult: {
      method: 'screenshot',
      value: { screenshotId: id },
      screenshot: { kind: 'image', projectId: scope.projectId, fileId: id, version: 1, hash: 'a'.repeat(64), bytes: 68, mediaType: 'image/png', width: 1, height: 1 },
    },
  })
  let view = makeView('first')
  let changed = (): void => {}
  const images: ReturnType<typeof Promise.withResolvers<Awaited<ReturnType<DesktopBridge['getNativeImage']>>>>[] = []
  const fixture = mountBrowserTest({
    getNativeView: async () => view,
    onNativeChanged: (listener) => {
      changed = listener
      return () => {}
    },
    getNativeImage: () => {
      const result = Promise.withResolvers<Awaited<ReturnType<DesktopBridge['getNativeImage']>>>()
      images.push(result)
      return result.promise
    },
  })
  const pixel = { mediaType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jGZkAAAAASUVORK5CYII=' }
  try {
    await settleBrowserTest(() =>
      fixture.root.render(
        <MemoryRouter>
          <NativeResource scope={scope} visible />
        </MemoryRouter>,
      ),
    )
    await settleBrowserTest(() => images[0]!.resolve(pixel))
    await expect.poll(() => fixture.container.querySelector<HTMLImageElement>('img')?.naturalWidth).toBe(1)
    await choose('操作', '截图坐标点击')
    await expect.element(page.getByRole('button', { name: '派发操作' })).toBeEnabled()
    await settleBrowserTest(() => {
      view = makeView('second')
      changed()
    })
    expect(fixture.container.querySelector('img')).toBeNull()
    await expect.element(page.getByRole('button', { name: '派发操作' })).toBeDisabled()
    await settleBrowserTest(() => {
      view = makeView('third')
      changed()
    })
    await settleBrowserTest(() => images[1]!.resolve(pixel))
    expect(fixture.container.querySelector('img')).toBeNull()
    await settleBrowserTest(() => images[2]!.resolve(pixel))
    await expect.element(page.getByRole('button', { name: '派发操作' })).toBeEnabled()
  } finally {
    await fixture.dispose()
  }
})

test.each(['success', 'failure'])('MCP switching retires old %s without resetting the next request', async (outcome) => {
  const settings: McpSettings = {
    revision: 1,
    protectedStorage: false,
    secretRefs: [],
    connections: [],
    servers: ['First', 'Second'].map((serverName) => ({ serverName, transport: 'stdio', command: 'example', args: [], env: {}, enabled: false })),
  }
  const reads: { id: string; response: ReturnType<typeof Promise.withResolvers<Awaited<ReturnType<DesktopBridge['requestMcpResource']>>>> }[] = []
  const cancelled: string[] = []
  const fixture = mountBrowserTest({
    getMcpSettings: async () => settings,
    requestMcpResource: ({ requestId }) => {
      const response = Promise.withResolvers<Awaited<ReturnType<DesktopBridge['requestMcpResource']>>>()
      reads.push({ id: requestId, response })
      return response.promise
    },
    cancelMcpResource: async ({ requestId }) => {
      cancelled.push(requestId)
      return true
    },
  })
  const openServer = async (name: string): Promise<void> => {
    await act(async () => {
      await page.getByRole('button', { name: new RegExp(`^${name}`, 'u') }).click()
    })
    await flush()
  }
  try {
    await settleBrowserTest(() => fixture.root.render(<McpSettingsPanel {...scope} />))
    await openServer('First')
    await act(async () => {
      await page.getByText('共享资源', { exact: true }).click()
    })
    await click('发现资源')
    await click('取消')
    await openServer('Second')
    expect(cancelled).toContain(reads[0]!.id)
    await act(async () => {
      await page.getByText('共享资源', { exact: true }).click()
    })
    await click('发现资源')
    await settleBrowserTest(() => {
      if (outcome === 'success') reads[0]!.response.resolve({ result: 'old server' })
      else reads[0]!.response.reject(new Error('old server failure'))
    })
    expect(fixture.container.textContent).not.toContain('old server')
    await expect.element(page.getByRole('button', { name: '发现资源' })).toBeDisabled()
    await settleBrowserTest(() => reads[1]!.response.resolve({ result: 'new server' }))
    const resourceResult = document.querySelector<HTMLElement>('[aria-label="MCP 资源结果"]')
    expect(resourceResult?.textContent).toContain('new server')
    expect(resourceResult?.getAttribute('data-slot')).toBe('code-block-content')
    expect(resourceResult?.closest('[data-slot="code-block"]')).not.toBeNull()
    expect(resourceResult?.classList.contains('settings-code-block')).toBe(false)
    expect(fixture.container.querySelectorAll('.settings-code-block')).toHaveLength(0)
    await expect.element(page.getByRole('button', { name: '发现资源' })).toBeEnabled()
  } finally {
    await fixture.dispose()
  }
})

test('Forge file selection and commit identity retire old text and failures', async () => {
  const sha = 'a'.repeat(40),
    base = 'b'.repeat(40)
  let view: ForgeView = {
    repository: { host: 'github.com', owner: 'example', name: 'repo' },
    branch: 'main',
    binding: { id: 'binding', at: 1, ref: { host: 'github.com', owner: 'example', name: 'repo', number: 1 } },
    candidates: [],
    snapshot: {
      title: 'PR',
      body: '',
      state: 'OPEN',
      draft: false,
      url: 'https://github.com/example/repo/pull/1',
      headSha: sha,
      baseSha: base,
      headRepository: null,
      headBranch: 'feature',
      baseBranch: 'main',
      additions: 2,
      deletions: 0,
      changedFiles: 2,
      reviewDecision: '',
      mergeability: '',
      mergeState: '',
      canReady: false,
      mergeReady: false,
      methods: ['squash'],
      checks: [],
      checksTruncated: false,
      unresolvedThreads: 0,
      threadsTruncated: false,
    },
    updatedAt: 1,
    refreshing: false,
    error: null,
    action: null,
    operationError: null,
  }
  let changed = (): void => {}
  const files = ['first.ts', 'second.ts'].map((path) => ({ path, previousPath: null, status: 'modified', additions: 1, deletions: 0, patch: `+${path}`, patchLimited: false }))
  const reads: ReturnType<typeof Promise.withResolvers<Awaited<ReturnType<DesktopBridge['readForgeFile']>>>>[] = []
  const fixture = mountBrowserTest({
    watchForge: async () => view,
    onForgeChanged: (listener) => {
      changed = listener
      return () => {}
    },
    readForgeDiff: async () => ({ headSha: view.snapshot!.headSha, baseSha: base, files, limited: false, error: null }),
    readForgeFile: () => {
      const result = Promise.withResolvers<Awaited<ReturnType<DesktopBridge['readForgeFile']>>>()
      reads.push(result)
      return result.promise
    },
  })
  try {
    await settleBrowserTest(() => fixture.root.render(<ForgePanel scope={scope} visible />))
    await click('读取远端 Diff')
    await click('读取 Head 文件')
    await choose('PR 文件', 'second.ts · +1 −0')
    await choose('PR 文件', 'first.ts · +1 −0')
    await expect.element(page.getByRole('button', { name: '读取 Head 文件' })).toBeEnabled()
    await choose('PR 文件', 'second.ts · +1 −0')
    await click('读取 Head 文件')
    await settleBrowserTest(() => reads[0]!.resolve({ text: 'old first file', error: null }))
    expect(fixture.container.textContent).not.toContain('old first file')
    await expect.element(page.getByRole('button', { name: '读取 Head 文件' })).toBeDisabled()
    await settleBrowserTest(() => reads[1]!.resolve({ text: 'current second file', error: null }))
    expect(fixture.container.textContent).toContain('current second file')
    await click('读取 Base 文件')
    await settleBrowserTest(() => {
      view = { ...view, snapshot: { ...view.snapshot!, headSha: 'c'.repeat(40) } }
      changed()
    })
    await settleBrowserTest(() => reads[2]!.reject(new Error('retired commit error')))
    expect(fixture.container.textContent).not.toContain('current second file')
    expect(fixture.container.textContent).not.toContain('retired commit error')
  } finally {
    await fixture.dispose()
  }
})

test('goal and externally opened file dialogs restore the actual keyboard opener', async () => {
  const fixture = mountBrowserTest({ readResource: async () => ({ kind: 'file', name: 'note.txt', text: 'content', offset: 0, total: 7, next: null }) })
  try {
    await settleBrowserTest(() => fixture.root.render(<GoalControls scope={scope} sessionId={scope.conversationId} disabled={false} send={async () => false} />))
    const goal = fixture.container.querySelector('button')!
    goal.focus()
    await act(async () => {
      await userEvent.keyboard('{Enter}')
    })
    await flush()
    await expect.element(page.getByRole('dialog')).toBeVisible()
    await act(async () => {
      await userEvent.keyboard('{Escape}')
    })
    await flush()
    await expect.poll(() => document.activeElement).toBe(goal)
    const reference = { kind: 'file' as const, id: 'file', label: 'note.txt', version: 1, hash: 'a'.repeat(64) }
    const render = (open: boolean): void =>
      fixture.root.render(
        <>
          <button onClick={() => render(true)}>预览文件</button>
          <ChatFilePreview scope={scope} reference={open ? reference : null} onClose={() => render(false)} />
        </>,
      )
    await settleBrowserTest(() => render(false))
    const trigger = fixture.container.querySelector('button')!
    await click('预览文件')
    await act(async () => {
      await userEvent.keyboard('{Escape}')
    })
    await flush()
    await expect.poll(() => document.activeElement).toBe(trigger)
  } finally {
    await fixture.dispose()
  }
})

test('fork failures keep the dialog open and retry the same request identity through toast feedback', async () => {
  const requests: Parameters<DesktopBridge['forkSession']>[0][] = []
  const fixture = mountBrowserTest({
    forkSession: async (input) => {
      requests.push(input)
      throw new Error('分支未确认，请重试。')
    },
    getWorkbenchSnapshot: async () => snapshot(),
  })
  try {
    toast.dismiss()
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      fixture.root.render(
        <>
          <MemoryRouter>
            <ForkSessionButton scope={scope} projectId={scope.projectId} conversationId={scope.conversationId} turn={turn} />
          </MemoryRouter>
          <AppToaster />
        </>,
      )
    })
    await click('从此轮创建分支')
    await click('创建分支')
    await expect.poll(() => fixture.container.querySelector('[data-sonner-toast][data-type="error"]')?.textContent ?? '').toContain('分支未确认，请重试。')
    await expect.element(page.getByRole('dialog', { name: '从最近完成轮次创建分支', exact: true })).toBeVisible()
    expect(document.querySelector('[role="dialog"] [role="alert"]')).toBeNull()
    await click('创建分支')
    expect(requests).toHaveLength(2)
    expect(requests[1]!.requestId).toBe(requests[0]!.requestId)
  } finally {
    toast.dismiss()
    await fixture.dispose()
  }
})

test('nested schedule cancellation and Escape return focus through both dialog layers', async () => {
  const fixture = mountBrowserTest({ getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [] }) })
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot: snapshot() })
      fixture.root.render(
        <MemoryRouter>
          <SchedulesButton scope={scope} sessionId={scope.conversationId} />
          <ForkSessionButton scope={scope} projectId={scope.projectId} conversationId={scope.conversationId} turn={turn} />
        </MemoryRouter>,
      )
    })
    const opener = fixture.container.querySelector<HTMLButtonElement>('button')!
    opener.focus()
    await act(async () => {
      await userEvent.keyboard('{Enter}')
    })
    await flush()
    await expect.element(page.getByRole('button', { name: '新建日程' })).toBeVisible()
    const nestedOpener = document.querySelector<HTMLButtonElement>('[role="dialog"] button')!
    await click('新建日程')
    await expect.element(page.getByRole('textbox', { name: '日程名称' })).toBeVisible()
    await click('取消')
    await expect.poll(() => document.activeElement).toBe(nestedOpener)
    await click('新建日程')
    await act(async () => {
      await userEvent.keyboard('{Escape}')
    })
    await flush()
    await expect.poll(() => document.activeElement).toBe(nestedOpener)
    await act(async () => {
      await userEvent.keyboard('{Escape}')
    })
    await flush()
    await expect.poll(() => document.activeElement).toBe(opener)
    await click('从此轮创建分支')
    const branchOpener = fixture.container.querySelectorAll<HTMLButtonElement>('button')[1]!
    await click('取消')
    await expect.poll(() => document.activeElement).toBe(branchOpener)
  } finally {
    await fixture.dispose()
  }
})

test('hidden historical readers retain content, defer revisions and invalidate changed authority', async () => {
  const counts = { children: 0, files: 0, changes: 0 }
  const turnIds = Array.from({ length: 32 }, (_, n) => 'file-turn-' + n)
  const batches = presentedFileBatches(turnIds)
  const children: SubagentDirectory = [
    {
      id: 'child',
      attempt: 1,
      title: 'retained child',
      role: 'agent',
      phase: 'completed',
      dependencies: [],
      required: true,
      attempts: [1],
      elapsedMs: 0,
      usage: null,
      usageKind: 'fake-placeholder',
      capability: { history: true, continuable: false, reason: '', parentAttempt: 1, revision: 1 },
    },
  ]
  const fixture = mountBrowserTest({
    getSubagents: async () => {
      counts.children++
      return children
    },
    listPresentedTurns: async (input) => {
      expect(input.turnIds).toEqual(turnIds)
      counts.files++
      return []
    },
    readResource: async () => {
      counts.changes++
      return { kind: 'turn-changes-unavailable', reason: 'retained changes' }
    },
  })
  const Directory = (): ReactElement => {
    const directory = useSubagentDirectory({ ...scope, taskVersion: 1 })
    return <span>{directory.rows[0]?.title}</span>
  }
  const render = (visible: boolean): void =>
    fixture.root.render(
      <ReadingVisibility value={visible}>
        <HistoryRequestContext value={{ ...scope, taskVersion: 1 }}>
          <Directory />
          <FileBatchesContext value={batches}>
            {turnIds.map((turnId) => (
              <PresentedFiles key={turnId} scope={scope} projectId={scope.projectId} taskId={scope.taskId} turnId={turnId} />
            ))}
          </FileBatchesContext>
          <TurnWorkspaceChanges scope={scope} projectId={scope.projectId} taskId={scope.taskId} index={{ sessionId: scope.conversationId, turnId: turn.id }} />
        </HistoryRequestContext>
      </ReadingVisibility>,
    )
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      useWorkbench.setState({ snapshot: snapshot() })
      render(false)
    })
    expect(counts).toEqual({ children: 0, files: 0, changes: 0 })
    await settleBrowserTest(() => render(true))
    expect(counts).toEqual({ children: 1, files: 1, changes: 1 })
    await settleBrowserTest(() => render(false))
    await settleBrowserTest(() => useWorkbench.setState({ snapshot: { ...snapshot(), localTasks: workbenchSnapshot(scope, 2).localTasks }, catalogRevisions: { [scope.taskId]: 'updated' } }))
    expect(counts).toEqual({ children: 1, files: 1, changes: 1 })
    expect(fixture.container.textContent).toContain('retained child')
    expect(fixture.container.textContent).toContain('retained changes')
    await settleBrowserTest(() => render(true))
    expect(counts).toEqual({ children: 2, files: 2, changes: 2 })
    await settleBrowserTest(() => render(false))
    await settleBrowserTest(() => useWorkbench.setState({ snapshot: { ...snapshot(), projectAccess: { [scope.projectId]: 'revoked' } } }))
    expect(fixture.container.textContent).not.toContain('retained child')
    expect(fixture.container.textContent).not.toContain('retained changes')
    expect(counts).toEqual({ children: 2, files: 2, changes: 2 })
  } finally {
    await fixture.dispose()
  }
})

test('opening a folder creates one project and retries its session without creating another project', async () => {
  let creates = 0
  let opens = 0
  const project = {
    id: scope.projectId,
    name: '示例项目',
    folder: { grantId: 'grant', name: '示例项目', path: '/workspace/示例项目' },
    permissions: { fileAccess: true },
    networkAllowlist: [],
    files: [],
    grants: [{ id: 'grant', name: '示例项目', active: true }],
  }
  const fixture = mountBrowserTest({
    openProjectFolder: async () => {
      creates++
      return { outcome: 'created' as const, projectId: scope.projectId, snapshot: { ...local, revision: 2, projects: [project] } }
    },
    listSessions: async () => {
      if (++opens === 1) throw new Error('Offline')
      return snapshot().sessions
    },
    createSession: async () => ({ ...session, draft: true, blank: true }),
    loadUiPreferences: async () => ({ ...local, preferences: defaultPreferences() }),
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: { ...local, projects: [] } })
      useWorkspaceShell.setState({ creating: true, sessionId: undefined, draft: '' })
    })
    const result = await openProjectFolder()
    expect(result?.outcome).toBe('created')
    await newConversation()
    expect(creates).toBe(1)
    expect(opens).toBe(2)
    expect(useWorkspaceShell.getState().sessionId).toBe(session.id)
    expect(useLocalView.getState().snapshot?.projects.map((row) => row.id)).toEqual([scope.projectId])
  } finally {
    await fixture.dispose()
  }
})

test('empty workspace home keeps a single folder action with busy feedback and neutral errors', async () => {
  const pending = Promise.withResolvers<Awaited<ReturnType<DesktopBridge['openProjectFolder']>>>()
  let requests = 0
  let mode: 'pending' | 'cancelled' | 'error' = 'pending'
  const emptyLocal = { ...local, projects: [] }
  const fixture = mountBrowserTest({
    openProjectFolder: async () => {
      requests++
      if (mode === 'error') throw new Error('未能打开文件夹，请重试。')
      if (mode === 'pending') return pending.promise
      return { outcome: 'cancelled', snapshot: emptyLocal }
    },
    listSessions: async () => snapshot().sessions,
    createSession: async () => ({ ...session, draft: true, blank: true }),
    loadUiPreferences: async () => ({ ...local, preferences: defaultPreferences() }),
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: emptyLocal, busy: false, error: null })
      useWorkspaceShell.setState({ creating: true, sessionId: undefined, draft: '' })
      toast.dismiss()
      fixture.root.render(
        <>
          <MemoryRouter>
            <SidebarProvider>
              <HomePage />
            </SidebarProvider>
          </MemoryRouter>
          <AppToaster />
        </>,
      )
    })
    expect(fixture.container.querySelector('#project-name')).toBeNull()
    expect(fixture.container.querySelector('.project-folder-card')).toBeNull()
    expect(fixture.container.querySelector('.project-start h1')?.textContent).toBe('打开一个文件夹')
    expect(fixture.container.querySelector('.project-start')?.textContent).not.toContain('项目名称取自文件夹名')
    expect(fixture.container.querySelector('.project-start-mark-light')?.getAttribute('width')).toBe('72')
    expect(fixture.container.querySelector('.project-start-mark-dark')?.getAttribute('width')).toBe('72')
    const toolbar = fixture.container.querySelector<HTMLElement>('header.workspace-toolbar')!
    expect(toolbar.querySelector('.workspace-toolbar-title')?.textContent).toBe('Twilight Harness')
    expect(toolbar.querySelector('.workspace-breadcrumb')).toBeNull()
    expect(toolbar.querySelector('#results-trigger')).toBeNull()
    expect(toolbar.querySelector('#execution-details-trigger')).toBeNull()
    expect(toolbar.querySelector('[aria-label="刷新工作台"]')).not.toBeNull()
    const idleButton = page.getByRole('button', { name: '选择文件夹…', exact: true })
    await expect.element(idleButton).toBeVisible()
    await act(async () => {
      await idleButton.click()
    })
    await settleBrowserTest()
    expect(requests).toBe(1)
    const busyButton = page.getByRole('button', { name: '正在打开…', exact: true })
    await expect.element(busyButton).toBeDisabled()
    expect(busyButton.element().getAttribute('aria-busy')).toBe('true')
    expect(fixture.container.querySelector('.project-start-spinner')).not.toBeNull()
    await act(async () => {
      pending.resolve({ outcome: 'cancelled', snapshot: emptyLocal })
    })
    await settleBrowserTest()
    expect(requests).toBe(1)
    expect(useLocalView.getState().error).toBeNull()
    await expect.element(page.getByRole('button', { name: '选择文件夹…', exact: true })).toBeEnabled()
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
    mode = 'error'
    await act(async () => {
      await page.getByRole('button', { name: '选择文件夹…', exact: true }).click()
    })
    await settleBrowserTest()
    expect(requests).toBe(2)
    await expect.poll(() => fixture.container.querySelector('[role="alert"].app-toast')?.textContent ?? '').toContain('未能打开文件夹，请重试。')
    expect(fixture.container.querySelector('.project-start-notice')).toBeNull()
    expect(fixture.container.querySelectorAll('[role="alert"].app-toast')).toHaveLength(1)
    await expect.element(page.getByRole('button', { name: '选择文件夹…', exact: true })).toBeEnabled()
  } finally {
    toast.dismiss()
    await fixture.dispose()
  }
})

test('project workspace keeps the full toolbar with breadcrumb and resource actions', async () => {
  const fixture = mountBrowserTest({
    getWorkbenchSnapshot: async () => snapshot(),
    loadUiPreferences: async () => ({ ...local, preferences: defaultPreferences() }),
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      useWorkbench.setState({
        snapshot: { ...workbenchSnapshot(scope, 1), projects: [{ id: scope.projectId, name: '示例项目' }] },
        projectId: scope.projectId,
        taskId: '',
      })
      useWorkspaceShell.setState({ creating: false, sessionId: undefined, draft: '' })
      fixture.root.render(
        <MemoryRouter>
          <SidebarProvider>
            <HomePage />
          </SidebarProvider>
        </MemoryRouter>,
      )
    })
    const toolbar = fixture.container.querySelector<HTMLElement>('header.workspace-toolbar')!
    expect(toolbar.querySelector('.workspace-toolbar-title')).toBeNull()
    expect(toolbar.querySelector('.workspace-breadcrumb')?.textContent).toContain('示例项目')
    expect(toolbar.querySelector('.workspace-breadcrumb')?.textContent).toContain('新会话')
    expect(toolbar.querySelector('#results-trigger')).not.toBeNull()
    expect(toolbar.querySelector('[aria-label="刷新工作台"]')).not.toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('sidebar folder picker actions use the same folder picker', async () => {
  let requests = 0
  let creates = 0
  const result = {
    outcome: 'existing' as const,
    projectId: scope.projectId,
    snapshot: local,
  }
  const fixture = mountBrowserTest({
    openProjectFolder: async () => {
      requests++
      return result
    },
    listSessions: async () => snapshot().sessions,
    createSession: async () => {
      creates++
      return { ...session, draft: true, blank: true }
    },
    searchSessions: async (input) => ({ ...input, results: [], hasMore: false, unavailable: 0 }),
    loadUiPreferences: async () => ({ ...local, preferences: defaultPreferences() }),
  })
  try {
    await page.viewport(1280, 900)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      useWorkbench.setState({ snapshot: { ...snapshot(), projects: [{ id: scope.projectId, name: '示例项目' }] } })
      fixture.root.render(
        <MemoryRouter>
          <SidebarProvider>
            <WorkspaceSidebar />
          </SidebarProvider>
        </MemoryRouter>,
      )
    })
    await click('更多')
    await act(async () => {
      await page.getByRole('menuitem', { name: '打开项目文件夹', exact: true }).click()
    })
    await flush()
    await settleBrowserTest()
    expect(requests).toBe(1)
    expect(creates).toBe(0)
    expect(fixture.container.textContent ?? '').not.toContain('该文件夹已关联现有项目')
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: { ...local, projects: [] } })
      useWorkbench.setState({ snapshot: { ...snapshot(), projects: [] } })
      fixture.root.render(
        <MemoryRouter>
          <SidebarProvider>
            <WorkspaceSidebar />
          </SidebarProvider>
        </MemoryRouter>,
      )
    })
    expect(fixture.container.textContent ?? '').not.toContain('暂无项目')
    await click('打开文件夹')
    expect(requests).toBe(2)
    expect(creates).toBe(1)
    expect(fixture.container.textContent ?? '').not.toContain('该文件夹已关联现有项目')
  } finally {
    await fixture.dispose()
  }
})

test('initial profile failure leaves workspace hydration independent and profile retryable', async () => {
  let profiles = 0
  let snapshots = 0
  const fixture = mountBrowserTest({
    getProfile: async () => {
      if (++profiles === 1) throw new Error('Unavailable')
      return { id: 'test', hasApiKey: true }
    },
    getLocalSnapshot: async () => {
      snapshots++
      return local
    },
    checkLocalSequence: async () => ({ ...local, resyncRequired: false }),
    getWorkbenchSnapshot: async () => snapshot(),
    loadUiPreferences: async () => ({ ...local, preferences: defaultPreferences() }),
    onModelCatalogChange: () => () => {},
    onLocalChange: () => () => {},
  })
  const Observer = () => {
    useSessionObserver()
    return null
  }
  try {
    await settleBrowserTest(() => fixture.root.render(<Observer />))
    await expect.poll(() => useLocalView.getState().snapshot?.scopeId).toBe(scope.scopeId)
    expect(useProfileView.getState().error).toBeTruthy()
    await refreshProfile()
    expect(useProfileView.getState().profile?.id).toBe('test')
    expect(snapshots).toBe(1)
  } finally {
    await fixture.dispose()
  }
})

test('only the persisted session accepts edits and receives the project-start prompt', async () => {
  const opening = Promise.withResolvers<SessionEntry>()
  const loaded: string[] = []
  const fixture = mountBrowserTest({
    listSessions: async () => snapshot().sessions,
    createSession: () => opening.promise,
    getWorkbenchSnapshot: async () => snapshot(),
    getModelCatalog: async (): Promise<never> => {
      throw new Error('not used')
    },
    loadUiPreferences: async () => ({ ...local, preferences: defaultPreferences() }),
    loadChatDraft: async ({ conversationId }) => {
      loaded.push(conversationId)
      return { revision: 0, issues: [], document: chatDocument() }
    },
    saveChatDraft: async ({ document, expectedRevision }) => ({ revision: expectedRevision + 1, document, issues: [] }),
    getSpeechStatus: async () => {
      throw new Error('Speech unavailable')
    },
    onSpeechChanged: () => () => {},
  })
  try {
    await hydratePreferences(scope)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: readyLocal })
      useWorkspaceShell.setState({ creating: true, sessionId: undefined, draft: '项目首条要求' })
      fixture.root.render(
        <MemoryRouter>
          <SidebarProvider>
            <HomePage />
          </SidebarProvider>
        </MemoryRouter>,
      )
    })
    expect(fixture.container.querySelector('[contenteditable="true"]')).toBeNull()
    expect(fixture.container.querySelector('.welcome-brand-mark')).not.toBeNull()
    expect(fixture.container.querySelector('.welcome-brand h2')?.textContent).toBe('开始一项任务')
    await settleBrowserTest(() => opening.resolve({ ...session, draft: true, blank: true }))
    await expect.element(page.getByRole('textbox', { name: '任务要求' })).toHaveTextContent('项目首条要求')
    expect(loaded).toEqual([session.id])
  } finally {
    await fixture.dispose()
  }
})

test('workspace loading fallback shows the concrete read error with retry', async () => {
  const fixture = mountBrowserTest({ loadUiPreferences: async () => ({ ...local, preferences: defaultPreferences() }) })
  try {
    await hydratePreferences(scope)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: null, error: '本机存储无响应。', busy: false })
      fixture.root.render(
        <MemoryRouter>
          <SidebarProvider>
            <HomePage />
          </SidebarProvider>
        </MemoryRouter>,
      )
    })
    const alert = fixture.container.querySelector<HTMLElement>('[role="alert"]')
    expect(alert?.textContent).toContain('工作区读取失败：本机存储无响应。')
    await expect.element(page.getByRole('button', { name: '重试读取', exact: true })).toBeVisible()
  } finally {
    clearPreferences()
    useLocalView.setState({ snapshot: local, error: null, busy: false })
    await fixture.dispose()
  }
})

test('session opening failure shows the concrete error with retry', async () => {
  const fixture = mountBrowserTest({ loadUiPreferences: async () => ({ ...local, preferences: defaultPreferences() }) })
  try {
    await hydratePreferences(scope)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local, error: null, busy: false })
      useWorkbench.setState({
        snapshot: { ...workbenchSnapshot(scope, 1), sessions: { revision: 1, sort: 'recent', projectSorts: {}, entries: [] } },
        projectId: scope.projectId,
        taskId: '',
      })
      useWorkspaceShell.setState({
        creating: false,
        sessionId: undefined,
        draft: '',
        sessionError: '会话目录恢复未确认，请点击“新会话”重试。原选择和草稿已保留。',
      })
      fixture.root.render(
        <MemoryRouter>
          <SidebarProvider>
            <HomePage />
          </SidebarProvider>
        </MemoryRouter>,
      )
    })
    const alert = fixture.container.querySelector<HTMLElement>('[role="alert"]')
    expect(alert?.textContent).toContain('无法打开会话：会话目录恢复未确认，请点击“新会话”重试。原选择和草稿已保留。')
    await expect.element(page.getByRole('button', { name: '重试打开会话', exact: true })).toBeVisible()
  } finally {
    clearPreferences()
    useLocalView.setState({ snapshot: local, error: null, busy: false })
    await fixture.dispose()
  }
})

test('quit preparation makes a portalled form inert until cancellation', async () => {
  let request: Parameters<DesktopBridge['onQuitPreparation']>[0] = () => {}
  let replies = 0
  const fixture = mountBrowserTest({
    onQuitPreparation: (listener) => {
      request = listener
      return () => {}
    },
    completeQuitPreparation: async () => {
      replies++
    },
  })
  const View = () => {
    useQuitPreparation()
    return (
      <MemoryRouter>
        <Dialog open>
          <DialogContent>
            <DialogTitle>测试</DialogTitle>
          </DialogContent>
        </Dialog>
      </MemoryRouter>
    )
  }
  try {
    await settleBrowserTest(() => {
      fixture.root.render(<View />)
    })
    const dialog = document.querySelector('[role="dialog"]')!
    await settleBrowserTest(() => request({ phase: 'prepare', requestId: 'form' }))
    expect(dialog.closest('[inert]')).toBe(document.body)
    expect(replies).toBe(1)
    await settleBrowserTest(() => request({ phase: 'cancel', requestId: 'form' }))
    expect(dialog.closest('[inert]')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('a draft failure leaves stop available and cleanup retries never submit another command', async () => {
  const row: TaskViewRow = {
    task: { task_id: scope.taskId, project_id: scope.projectId, task_version: 1, revision: 1, attempt: 1, phase: 'running', owner_device_id: 'owner', question_id: null, project_version: 1 },
    current_project_version: 1,
  }
  let saved = chatDocument()
  let readable = false
  let failCleanup = true
  const actions: string[] = []
  const fixture = mountBrowserTest({
    getLocalSnapshot: async () => local,
    getWorkbenchSnapshot: async () => snapshot(),
    loadChatDraft: async () => {
      if (!readable) throw new Error('Read failed')
      return { document: saved, revision: 1, issues: [] }
    },
    saveChatDraft: async ({ document, expectedRevision }) => {
      if (!chatText(document) && failCleanup) throw new Error('Save failed')
      saved = document
      return { document, revision: expectedRevision + 1, issues: [] }
    },
    prepareChatInput: async ({ document, id }) => ({ id, text: chatText(document) }),
    sendTaskCommand: async ({ command }) => {
      actions.push(command.action.kind)
      return { command, result: { command_id: command.command_id, status: 'applied', reason: null, applied_at: 1, revision: 2, phase: 'running' } }
    },
    confirmTaskSubmission: async () => null,
    getSpeechStatus: async () => {
      throw new Error('Speech unavailable')
    },
    onSpeechChanged: () => () => {},
  })
  const View = (): ReactElement => {
    const submission = useTaskSubmission(scope, row)
    return (
      <>
        <p>{submission.message}</p>
        <ConversationComposer row={row} archived={false} disabled={submission.busy} readOnly={false} status="running" submission={submission} />
      </>
    )
  }
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      fixture.root.render(
        <MemoryRouter>
          <View />
        </MemoryRouter>,
      )
    })
    await click('停止当前执行')
    expect(actions).toEqual(['stop'])
    readable = true
    await click('重试草稿')
    await act(async () => {
      await page.getByRole('textbox', { name: '后续要求' }).fill('下一轮要求')
    })
    await click('发送后续要求')
    await expect.element(page.getByText('任务已接收，草稿清理尚未保存。', { exact: false })).toBeVisible()
    expect(actions).toEqual(['stop', 'submit_turn'])
    failCleanup = false
    await click('重试保存草稿')
    expect(chatText(saved)).toBe('')
    expect(actions).toEqual(['stop', 'submit_turn'])
  } finally {
    await fixture.dispose()
  }
})

test('session search follows the range for titles and sends the same range to the body reader', async () => {
  const ranges: string[] = []
  const reply = Promise.withResolvers<Awaited<ReturnType<DesktopBridge['searchSessions']>>>()
  const options = (): string[] => [...document.querySelectorAll<HTMLElement>('.search-palette-results [role="option"]')].map((node) => node.textContent ?? '')
  const fixture = mountBrowserTest({
    searchSessions: async (input) => {
      ranges.push(input.range!)
      if (input.query === '无匹配') return reply.promise
      return { ...input, results: [], hasMore: false, unavailable: 0 }
    },
  })
  try {
    await page.viewport(1280, 900)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      useWorkbench.setState({
        snapshot: { ...snapshot(), sessions: { ...snapshot().sessions, entries: [session, { ...session, id: 'archived', taskId: 'archived', title: '已完成的归档', archived: true }] } },
      })
      fixture.root.render(
        <MemoryRouter>
          <SidebarProvider>
            <WorkspaceSidebar />
          </SidebarProvider>
        </MemoryRouter>,
      )
    })
    await click('搜索')
    await click('会话')
    const search = page.getByRole('combobox', { name: '搜索会话', exact: true })
    await act(async () => {
      await search.fill('已完成')
    })
    await flush()
    await expect.poll(() => ranges.at(-1)).toBe('active')
    expect(options()).toEqual([expect.stringContaining('已完成的任务')])
    await act(async () => {
      await userEvent.keyboard('{Escape}')
    })
    await settleBrowserTest()
    await click('更多')
    await act(async () => {
      await page.getByRole('menuitemradio', { name: '全部', exact: true }).click()
    })
    await flush()
    await click('搜索')
    await click('会话')
    await act(async () => {
      await page.getByRole('combobox', { name: '搜索会话', exact: true }).fill('已完成')
    })
    await flush()
    await expect.poll(() => ranges.at(-1)).toBe('all')
    expect(options()).toEqual([expect.stringContaining('已完成的任务'), expect.stringContaining('已完成的归档')])
    await act(async () => {
      await userEvent.keyboard('{Escape}')
    })
    await settleBrowserTest()
    await click('更多')
    await act(async () => {
      await page.getByRole('menuitemradio', { name: '已归档', exact: true }).click()
    })
    await flush()
    await click('搜索')
    await click('会话')
    await act(async () => {
      await page.getByRole('combobox', { name: '搜索会话', exact: true }).fill('已完成')
    })
    await flush()
    await expect.poll(() => ranges.at(-1)).toBe('archived')
    expect(options()).toEqual([expect.stringContaining('已完成的归档')])
    await act(async () => {
      await page.getByRole('combobox', { name: '搜索会话', exact: true }).fill('无匹配')
    })
    await flush()
    expect(document.body.textContent).toContain('正在检索正文…')
    expect(document.body.textContent).not.toContain('没有找到匹配结果')
    await act(async () => {
      reply.resolve({ ...scope, query: '无匹配', results: [], hasMore: false, unavailable: 0 })
    })
    await settleBrowserTest()
    await expect.element(page.getByText('没有找到匹配结果', { exact: true })).toBeVisible()
  } finally {
    await fixture.dispose()
  }
})

test('local refresh rereads the snapshot when main advanced its sequence during the check', async () => {
  const first = { ...local, revision: 2, sequence: 1 }
  const second = { ...local, revision: 4, sequence: 3 }
  const third = { ...local, revision: 6, sequence: 5 }
  let snapshots = 0
  let current = first
  let next = second
  let resyncRequired = true
  const sequenceChecks: number[] = []
  const fixture = mountBrowserTest({
    getLocalSnapshot: async () => {
      snapshots++
      return snapshots % 2 === 1 ? current : next
    },
    checkLocalSequence: async ({ after }) => {
      sequenceChecks.push(after)
      return { scopeId: local.scopeId, generation: local.generation, version: 1, sequence: next.sequence, resyncRequired }
    },
    loadUiPreferences: async () => ({ ...local, preferences: defaultPreferences() }),
  })
  try {
    await settleBrowserTest(() => useLocalView.setState({ snapshot: first }))
    await act(async () => {
      await refreshLocalView()
    })
    expect(snapshots).toBe(2)
    expect(sequenceChecks).toEqual([1])
    expect(useLocalView.getState().snapshot?.sequence).toBe(3)
    expect(useLocalView.getState().snapshot?.revision).toBe(4)
    current = second
    next = third
    resyncRequired = false
    await act(async () => {
      await refreshLocalView()
    })
    expect(snapshots).toBe(4)
    expect(sequenceChecks).toEqual([1, 3])
    expect(useLocalView.getState().snapshot?.sequence).toBe(5)
    expect(useLocalView.getState().snapshot?.revision).toBe(6)
  } finally {
    await fixture.dispose()
  }
})
