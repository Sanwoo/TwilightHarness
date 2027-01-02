import { act, type ReactElement } from 'react'
import { expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'
import type { TeamAction, TeamView } from '@workspace/shared/tasks'
import type { TaskConversationView, ConversationContent } from '@workspace/shared/resources'
import { mountBrowserTest, settleBrowserTest } from './fixture.tsx'
import { AgentTeam } from '../../src/workbench/execution/agent-team.tsx'
import { ReadingVisibility } from '../../src/hooks/reading-visibility.ts'
import { useConversationHistory } from '../../src/workbench/conversation/use-conversation-history.ts'
import { ContentBoundary } from '../../src/app/content-boundary.tsx'
import { lazyContent } from '../../src/app/lazy-content.tsx'
import { ConversationMessage } from '../../src/workbench/conversation/conversation-message.tsx'
import { HistoryRequestContext } from '../../src/workbench/conversation/conversation-history-context.ts'
import '../../src/styles/globals.css'

const scope = { scopeId: 'lifecycle', generation: 'one', projectId: 'project', conversationId: 'conversation', taskId: 'task' }

test('team task revisions retain editor identity and require explicit conflict resolution', async () => {
  let team: TeamView = {
    id: scope.conversationId,
    revision: 1,
    mutable: true,
    reason: null,
    members: [],
    tasks: [{ id: 'item', revision: 1, subject: '任务', description: '说明', status: 'pending', ready: true, blockedBy: [], writeScopes: [], writeScopeWarnings: [] }],
  }
  let changed = (): void => {}
  const actions: TeamAction[] = []
  const fixture = mountBrowserTest({
    getTeam: async () => team,
    onTeamChanged: (listener) => {
      changed = listener
      return () => {}
    },
    actOnTeam: async ({ action }) => {
      actions.push(action)
      if (action.kind === 'update' && action.action === 'edit') team = { ...team, revision: 3, tasks: [{ ...team.tasks[0]!, revision: 3, subject: action.subject!, description: action.description! }] }
      const task = team.tasks[0]
      return { teamId: team.id, revision: team.revision, message: '已保存', ...(task ? { task } : {}) }
    },
  })
  try {
    await settleBrowserTest(() => fixture.root.render(<AgentTeam {...scope} />))
    await act(async () => {
      await page.getByRole('button', { name: /item · 任务/ }).click()
    })
    const disclosure = [...fixture.container.querySelectorAll<HTMLElement>('[data-disclosure]')].find(
      (node) => node.querySelector('[data-slot="collapsible-trigger"]')?.textContent === '编辑任务与依赖',
    )!
    await settleBrowserTest(() => {
      disclosure.querySelector<HTMLElement>('[data-slot="collapsible-trigger"]')!.click()
    })
    await act(async () => {
      await page.getByRole('textbox', { name: '编辑标题', exact: true }).fill('尚未提交的标题')
    })
    const editor = fixture.container.querySelector('#team-edit-subject')
    team = { ...team, revision: 2, tasks: [{ ...team.tasks[0]!, revision: 2, subject: '外部标题' }] }
    await settleBrowserTest(changed)
    expect(fixture.container.querySelector('#team-edit-subject')).toBe(editor)
    expect((editor as HTMLInputElement).value).toBe('尚未提交的标题')
    expect(disclosure.getAttribute('data-state')).toBe('open')
    await act(async () => {
      await page.getByRole('button', { name: '保留修改并采用最新版本', exact: true }).click()
    })
    await act(async () => {
      await page.getByRole('button', { name: '保存任务', exact: true }).click()
    })
    expect(actions).toMatchObject([{ kind: 'update', action: 'edit', expectedRevision: 2, subject: '尚未提交的标题' }])
    expect(fixture.container.textContent).not.toContain('已保存版本发生变化')
  } finally {
    await fixture.dispose()
  }
})

test('history visibility retires pending reads while preserving the reading window', async () => {
  const pages: ReturnType<typeof Promise.withResolvers<TaskConversationView>>[] = []
  const view: TaskConversationView = { messages: [], truncated: false, unavailable: false }
  const Reader = ({ visible, revision }: { visible: boolean; revision: number }): ReactElement => {
    const reading = useConversationHistory({ input: { ...scope, taskVersion: 1 }, access: 'access', enabled: true, revision, visible })
    return (
      <div ref={reading.viewport} data-following={reading.following}>
        <span>{reading.conversation ? '已读内容' : '等待'}</span>
        <button onClick={reading.pause}>暂停跟随</button>
      </div>
    )
  }
  const fixture = mountBrowserTest({
    getReadingAnchor: async () => null,
    getConversationHistory: () => {
      const response = Promise.withResolvers<TaskConversationView>()
      pages.push(response)
      return response.promise
    },
  })
  try {
    await settleBrowserTest(() => fixture.root.render(<Reader visible revision={1} />))
    expect(pages).toHaveLength(1)
    await settleBrowserTest(() => pages[0]!.resolve(view))
    await settleBrowserTest(() => fixture.container.querySelector('button')!.click())
    await settleBrowserTest(() => fixture.root.render(<Reader visible={false} revision={2} />))
    expect(fixture.container.textContent).toContain('已读内容')
    expect(pages).toHaveLength(1)
    await settleBrowserTest(() => fixture.root.render(<Reader visible revision={2} />))
    expect(pages).toHaveLength(2)
    await settleBrowserTest(() => pages[1]!.resolve(view))
    expect(fixture.container.firstElementChild?.getAttribute('data-following')).toBe('false')
  } finally {
    await fixture.dispose()
  }
})

test('a lazy import with a null fallback renders nothing until loaded', async () => {
  const pending = Promise.withResolvers<{ default: () => ReactElement }>()
  const Content = lazyContent(async () => pending.promise, '项目设置', { fallback: null })
  const fixture = mountBrowserTest()
  try {
    await settleBrowserTest(() => fixture.root.render(<Content />))
    expect(fixture.container.textContent).not.toContain('正在载入项目设置')
    await settleBrowserTest(() => pending.resolve({ default: (): ReactElement => <p>项目设置已载入</p> }))
    expect(fixture.container.textContent).toContain('项目设置已载入')
  } finally {
    await fixture.dispose()
  }
})

test('a failed lazy import creates a new loader on retry without removing surrounding controls', async () => {
  let loads = 0
  const pending = Promise.withResolvers<{ default: () => ReactElement }>()
  const Content = lazyContent(
    async () => {
      loads++
      if (loads === 1) return pending.promise
      return { default: (): ReactElement => <p>已恢复内容</p> }
    },
    '测试内容',
    { fallback: <p role="status">保留面板结构</p> },
  )
  const expectedError = vi.spyOn(console, 'error').mockImplementation(() => {})
  const fixture = mountBrowserTest()
  try {
    await settleBrowserTest(() =>
      fixture.root.render(
        <>
          <button>关闭面板</button>
          <ContentBoundary>
            <Content />
          </ContentBoundary>
        </>,
      ),
    )
    expect(fixture.container.textContent).toContain('保留面板结构')
    await settleBrowserTest(() => pending.reject(new Error('temporary chunk failure')))
    await act(async () => {
      await page.getByRole('button', { name: '重新加载测试内容', exact: true }).click()
    })
    expect(loads).toBe(2)
    expect(fixture.container.textContent).toContain('已恢复内容')
    expect(fixture.container.querySelector('button')!.textContent).toBe('关闭面板')
  } finally {
    expectedError.mockRestore()
    await fixture.dispose()
  }
})

test('expanded messages pause between chunks while hidden and resume from the retained cursor', async () => {
  const chunks: ReturnType<typeof Promise.withResolvers<ConversationContent>>[] = []
  const cursors: string[] = []
  const fixture = mountBrowserTest({
    getConversationContent: ({ contentCursor }) => {
      cursors.push(contentCursor)
      const result = Promise.withResolvers<ConversationContent>()
      chunks.push(result)
      return result.promise
    },
  })
  const render = (visible: boolean): void =>
    fixture.root.render(
      <ReadingVisibility value={visible}>
        <HistoryRequestContext value={{ ...scope, taskVersion: 1 }}>
          <ConversationMessage entry={{ id: 'message', role: 'assistant', text: '摘录', at: 1, truncated: true, contentCursor: 'first', contentVersion: 'a'.repeat(64) }} />
        </HistoryRequestContext>
      </ReadingVisibility>,
    )
  try {
    await settleBrowserTest(() => render(true))
    await act(async () => {
      await page.getByRole('button', { name: '读取完整消息', exact: true }).click()
    })
    expect(cursors).toEqual(['first'])
    await settleBrowserTest(() => render(false))
    await settleBrowserTest(() => chunks[0]!.resolve({ messageId: 'message', offset: 0, text: '保留', totalBytes: 12, nextCursor: 'second' }))
    expect(cursors).toEqual(['first'])
    expect(fixture.container.textContent).toContain('保留')
    await settleBrowserTest(() => render(true))
    expect(cursors).toEqual(['first', 'second'])
    await settleBrowserTest(() => chunks[1]!.resolve({ messageId: 'message', offset: 6, text: '内容', totalBytes: 12, nextCursor: null }))
    expect(fixture.container.textContent).toContain('保留内容')
  } finally {
    await fixture.dispose()
  }
})
