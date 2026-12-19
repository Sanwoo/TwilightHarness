import { act, type ReactElement } from 'react'
import { MemoryRouter } from 'react-router'
import { expect, test } from 'vitest'
import { page } from 'vitest/browser'
import { chatDocument } from '@workspace/shared/sessions'
import type { LocalSnapshot } from '@workspace/shared/shell'
import { useLocalView } from '../../src/app/local-state.ts'
import { NewTask } from '../../src/workbench/conversation/new-task.tsx'
import { useWorkspaceShell } from '../../src/workbench/workspace-shell.ts'
import { mountBrowserTest, settleBrowserTest } from './fixture.tsx'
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
