import { act, createRef, useImperativeHandle, useState, type ReactElement, type RefObject } from 'react'
import { expect, test } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import type { ConversationTurnDisplay, SubagentDirectory } from '@workspace/shared/resources'
import type { CreateWorktree, ProjectWorktreeOptions, ProjectWorktreeOptionsRequest, SessionEntry, WorktreeBinding, WorktreeRequest, WorktreeView } from '@workspace/shared/sessions'
import type { TaskView, TaskViewRow } from '@workspace/shared/tasks'
import { useLocalView } from '../../src/app/local-state.ts'
import { SessionWorktree, WorktreeSelection } from '../../src/workbench/sessions/session-worktree.tsx'
import { SubagentDirectoryContent } from '../../src/workbench/sessions/subagent-directory-parts.tsx'
import { useWorkbench } from '../../src/workbench/workbench-state.ts'
import { mountBrowserTest, settleBrowserTest, workbenchSnapshot } from './fixture.tsx'
import '../../src/styles/globals.css'

const sessionScope = { scopeId: 'worktree-scope', generation: 'one', projectId: 'project', conversationId: 'session-one', taskId: 'task-one' }
const binding: WorktreeBinding = {
  repositoryRoot: '/repo',
  path: '/repo/.agents/worktrees/brave-comet',
  branch: 'brave-comet',
  baseCommit: 'a'.repeat(40),
  originalDirectory: '/repo',
  gitCommonDir: '/repo/.git',
  gitDirectory: '/repo/.git/worktrees/brave-comet',
}
const readyView: WorktreeView = { cwd: binding.path, worktree: binding, status: 'ready', message: '' }

const taskRow = (phase: TaskViewRow['task']['phase'], taskId = sessionScope.taskId, conversationId = sessionScope.conversationId): TaskViewRow => ({
  task: {
    task_id: taskId,
    project_id: sessionScope.projectId,
    task_version: 1,
    revision: 1,
    attempt: 1,
    phase,
    owner_device_id: 'owner',
    question_id: null,
    project_version: 1,
    conversation: {
      id: conversationId,
      rootTaskId: taskId,
      firstTurnId: 'turn-one',
      latestTaskId: taskId,
      revision: 1,
      held: false,
      turns: [],
    },
  },
  current_project_version: 1,
})

const taskView = (phase: TaskViewRow['task']['phase'], taskId = sessionScope.taskId, conversationId = sessionScope.conversationId): TaskView => ({
  tasks: [taskRow(phase, taskId, conversationId)],
  commands: [],
})

const sessionEntry = (overrides: Partial<SessionEntry> = {}): SessionEntry => ({
  id: sessionScope.conversationId,
  projectId: sessionScope.projectId,
  rootTaskId: sessionScope.taskId,
  title: 'Session',
  titleSource: 'default',
  pinned: false,
  archived: false,
  order: 1,
  updatedAt: 1,
  observed: 'v1',
  seen: 'v1',
  taskId: sessionScope.taskId,
  taskVersion: 1,
  local: true,
  draft: false,
  blank: false,
  status: 'ready',
  completion: '',
  unread: false,
  needsAttention: false,
  ...overrides,
})

const options = (overrides: Partial<ProjectWorktreeOptions> = {}): ProjectWorktreeOptions => ({
  status: 'available',
  reason: '',
  repository: '/workspace/repo',
  currentBranch: 'main',
  branches: ['main', 'feature/kept'],
  worktrees: [],
  ...overrides,
})

const notApplicableOptions = (reason = '此文件夹不是 Git 仓库，仅使用原工作目录。'): ProjectWorktreeOptions =>
  options({ status: 'not-applicable', reason, repository: null, currentBranch: null, branches: [], worktrees: [] })

const failedOptions = (reason = '项目文件访问未授权。'): ProjectWorktreeOptions => options({ status: 'failed', reason, repository: null, currentBranch: null, branches: [], worktrees: [] })

const buttonNamed = (container: HTMLElement, name: string): HTMLButtonElement | undefined => Array.from(container.querySelectorAll('button')).find((button) => button.textContent?.trim() === name)

const openWorkspacePicker = async (): Promise<void> => {
  await act(async () => {
    await page.getByRole('button', { name: /^会话工作区 / }).click()
  })
  await settleBrowserTest()
}

const chooseNewWorktree = async (): Promise<void> => {
  await openWorkspacePicker()
  await act(async () => {
    await page.getByRole('option', { name: /新 Git worktree/ }).click()
  })
  await settleBrowserTest()
}

const openBranchPicker = async (): Promise<void> => {
  await act(async () => {
    await page.getByRole('button', { name: /^起点分支 / }).click()
  })
  await settleBrowserTest()
}

test('session worktree remove requires a terminal phase and ready status while exposing busy, cancel, failure and success', async () => {
  const calls: { action: string; conversationId: string }[] = []
  let view = readyView
  let phase: TaskViewRow['task']['phase'] = 'completed'
  let removeResult: Promise<WorktreeView> | undefined
  const fixture = mountBrowserTest({
    sessionWorktree: async (input) => {
      calls.push({ action: input.action, conversationId: input.conversationId })
      if (input.action === 'remove' && removeResult) return removeResult
      if (input.action === 'remove') return { cwd: binding.originalDirectory, worktree: null, status: 'none', message: '' }
      return view
    },
    getTaskView: async (input) => taskView(phase, input.taskId),
  })
  const setSnapshot = (nextPhase: TaskViewRow['task']['phase']): void => {
    phase = nextPhase
    useWorkbench.setState({ snapshot: { ...workbenchSnapshot(sessionScope, 1), control: { tasks: [taskRow(nextPhase)], commands: [] } } })
  }
  const render = (): void => fixture.root.render(<SessionWorktree scope={sessionScope} visible />)
  try {
    await settleBrowserTest(() => {
      setSnapshot('completed')
      render()
    })
    expect(fixture.container.textContent).toContain('检出路径：/repo/.agents/worktrees/brave-comet')
    expect(fixture.container.textContent).toContain('检出可用')
    expect(buttonNamed(fixture.container, '移除 Worktree')?.disabled).toBe(false)

    await settleBrowserTest(() => setSnapshot('running'))
    expect(buttonNamed(fixture.container, '移除 Worktree')).toBeUndefined()
    expect(buttonNamed(fixture.container, '进入 Worktree')).toBeUndefined()

    await settleBrowserTest(() => setSnapshot('cancelled'))
    expect(buttonNamed(fixture.container, '移除 Worktree')).toBeDefined()

    view = { ...readyView, status: 'missing', message: '检出缺失。' }
    await settleBrowserTest(() => setSnapshot('completed'))
    await act(async () => {
      await page.getByRole('button', { name: '刷新工作区', exact: true }).click()
    })
    await settleBrowserTest()
    expect(buttonNamed(fixture.container, '恢复已提交的检出')).toBeDefined()
    expect(buttonNamed(fixture.container, '移除 Worktree')).toBeUndefined()
    expect(fixture.container.textContent).toContain('检出缺失')

    view = readyView
    await settleBrowserTest(() => setSnapshot('cancelled'))
    await act(async () => {
      await page.getByRole('button', { name: '刷新工作区', exact: true }).click()
    })
    await settleBrowserTest()
    const removedPending = Promise.withResolvers<WorktreeView>()
    removeResult = removedPending.promise
    const beforeRemove = calls.length
    await act(async () => {
      await page.getByRole('button', { name: '移除 Worktree', exact: true }).click()
    })
    expect(calls.slice(beforeRemove).map((call) => call.action)).toEqual(['remove'])
    expect(buttonNamed(fixture.container, '移除 Worktree')?.disabled).toBe(true)
    expect(buttonNamed(fixture.container, '刷新工作区')?.disabled).toBe(true)
    await settleBrowserTest(() => removedPending.resolve(readyView))
    expect(buttonNamed(fixture.container, '移除 Worktree')?.disabled).toBe(false)
    expect(fixture.container.textContent).toContain('检出路径：')

    const failedRemove = Promise.withResolvers<WorktreeView>()
    removeResult = failedRemove.promise
    await act(async () => {
      await page.getByRole('button', { name: '移除 Worktree', exact: true }).click()
    })
    await settleBrowserTest(() => failedRemove.reject(new Error('移除失败')))
    expect(fixture.container.querySelector('[role="alert"]')?.textContent).toBe('移除失败')
    expect(buttonNamed(fixture.container, '移除 Worktree')?.disabled).toBe(false)
    expect(fixture.container.textContent).toContain('检出路径：')

    await act(async () => {
      await page.getByRole('button', { name: '刷新工作区', exact: true }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
    expect(fixture.container.textContent).toContain('检出路径：')

    removeResult = Promise.resolve(readyView)
    await act(async () => {
      await page.getByRole('button', { name: '移除 Worktree', exact: true }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
    expect(fixture.container.textContent).toContain('检出路径：')
    expect(buttonNamed(fixture.container, '移除 Worktree')?.disabled).toBe(false)

    removeResult = Promise.resolve({ cwd: binding.originalDirectory, worktree: null, status: 'none', message: '已恢复原目录。' })
    await act(async () => {
      await page.getByRole('button', { name: '移除 Worktree', exact: true }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.textContent).not.toContain('检出路径：')
    expect(fixture.container.textContent).toContain('已恢复原目录。')
    expect(buttonNamed(fixture.container, '移除 Worktree')).toBeUndefined()
  } finally {
    await fixture.dispose()
  }
})

test('session worktree resets by scope, ignores stale responses and clears stale views on read failure', async () => {
  const pending: { conversationId: string; resolve: (value: WorktreeView) => void; reject: (error: Error) => void }[] = []
  const fixture = mountBrowserTest({
    sessionWorktree: (input) =>
      new Promise<WorktreeView>((resolve, reject) => {
        pending.push({ conversationId: input.conversationId, resolve, reject })
      }),
    getTaskView: async (input) => taskView('completed', input.taskId),
  })
  const otherScope = { ...sessionScope, conversationId: 'session-two', taskId: 'task-two' }
  const otherBinding = { ...binding, path: '/repo/.agents/worktrees/quiet-otter', branch: 'quiet-otter', gitDirectory: '/repo/.git/worktrees/quiet-otter' }
  const otherView: WorktreeView = { cwd: otherBinding.path, worktree: otherBinding, status: 'ready', message: '' }
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot: { ...workbenchSnapshot(sessionScope, 1), control: { tasks: [taskRow('completed')], commands: [] } } })
      fixture.root.render(<SessionWorktree scope={sessionScope} visible />)
    })
    expect(pending).toHaveLength(1)
    await settleBrowserTest(() => fixture.root.render(<SessionWorktree scope={otherScope} visible />))
    expect(pending).toHaveLength(2)
    expect(pending[1]!.conversationId).toBe('session-two')
    pending[1]!.resolve(otherView)
    await settleBrowserTest()
    expect(fixture.container.textContent).toContain(otherBinding.path)
    pending[0]!.resolve(readyView)
    await settleBrowserTest()
    expect(fixture.container.textContent).toContain(otherBinding.path)
    expect(fixture.container.textContent).not.toContain(binding.path)

    await act(async () => {
      await page.getByRole('button', { name: '刷新工作区', exact: true }).click()
    })
    expect(pending).toHaveLength(3)
    pending[2]!.reject(new Error('工作区读取失败'))
    await settleBrowserTest()
    expect(fixture.container.querySelector('[role="alert"]')?.textContent).toBe('工作区读取失败')
    expect(fixture.container.textContent).not.toContain(otherBinding.path)
  } finally {
    await fixture.dispose()
  }
})

test('session worktree catches up an automatic inspect skipped while an operation is busy', async () => {
  const calls: WorktreeRequest[] = []
  const pendingActions: PromiseWithResolvers<WorktreeView>[] = []
  const fixture = mountBrowserTest({
    sessionWorktree: (input) => {
      calls.push(input)
      if (input.action !== 'leave') return Promise.resolve(readyView)
      const pending = Promise.withResolvers<WorktreeView>()
      pendingActions.push(pending)
      return pending.promise
    },
    getTaskView: async (input) => taskView('completed', input.taskId),
  })
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot: { ...workbenchSnapshot(sessionScope, 1), control: { tasks: [taskRow('completed')], commands: [] } } })
      fixture.root.render(<SessionWorktree scope={sessionScope} visible />)
    })
    expect(calls.map((call) => call.action)).toEqual(['inspect'])
    await act(async () => {
      await page.getByRole('button', { name: '切换回原目录', exact: true }).click()
    })
    expect(calls.map((call) => call.action)).toEqual(['inspect', 'leave'])
    await settleBrowserTest(() => useLocalView.setState({ projectAccess: { [sessionScope.projectId]: 'b'.repeat(64) } }))
    expect(calls).toHaveLength(2)
    await settleBrowserTest(() => pendingActions[0]!.resolve(readyView))
    expect(calls.map((call) => call.action)).toEqual(['inspect', 'leave', 'inspect'])
    expect(buttonNamed(fixture.container, '刷新工作区')?.disabled).toBe(false)

    await act(async () => {
      await page.getByRole('button', { name: '切换回原目录', exact: true }).click()
    })
    expect(calls.map((call) => call.action)).toEqual(['inspect', 'leave', 'inspect', 'leave'])
    await settleBrowserTest(() => fixture.root.render(<SessionWorktree scope={sessionScope} visible={false} />))
    expect(calls).toHaveLength(4)
    await settleBrowserTest(() => fixture.root.render(<SessionWorktree scope={sessionScope} visible />))
    expect(calls).toHaveLength(4)
    await settleBrowserTest(() => pendingActions[1]!.resolve(readyView))
    expect(calls.map((call) => call.action)).toEqual(['inspect', 'leave', 'inspect', 'leave', 'inspect'])
  } finally {
    await fixture.dispose()
  }
})

test('session worktree ignores stale remove responses after scope changes', async () => {
  const pending: { request: WorktreeRequest; resolve: (value: WorktreeView) => void; reject: (error: Error) => void }[] = []
  const fixture = mountBrowserTest({
    sessionWorktree: (input) =>
      new Promise<WorktreeView>((resolve, reject) => {
        pending.push({ request: input, resolve, reject })
      }),
    getTaskView: async (input) => taskView('completed', input.taskId),
  })
  const otherScope = { ...sessionScope, conversationId: 'session-remove-race', taskId: 'task-remove-race' }
  const otherBinding = { ...binding, path: '/repo/.agents/worktrees/steady-heron', branch: 'steady-heron', gitDirectory: '/repo/.git/worktrees/steady-heron' }
  const otherView: WorktreeView = { cwd: otherBinding.path, worktree: otherBinding, status: 'ready', message: '' }
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot: { ...workbenchSnapshot(sessionScope, 1), control: { tasks: [taskRow('completed')], commands: [] } } })
      fixture.root.render(<SessionWorktree scope={sessionScope} visible />)
    })
    expect(pending).toHaveLength(1)
    await settleBrowserTest(() => pending[0]!.resolve(readyView))
    await act(async () => {
      await page.getByRole('button', { name: '移除 Worktree', exact: true }).click()
    })
    expect(pending.at(-1)!.request.action).toBe('remove')
    await settleBrowserTest(() => fixture.root.render(<SessionWorktree scope={otherScope} visible />))
    const otherInspect = pending.at(-1)!
    expect(otherInspect.request.action).toBe('inspect')
    await settleBrowserTest(() => otherInspect.resolve(otherView))
    expect(fixture.container.textContent).toContain(otherBinding.path)
    await settleBrowserTest(() => pending[1]!.resolve({ cwd: binding.originalDirectory, worktree: null, status: 'none', message: '已移除旧会话。' }))
    expect(fixture.container.textContent).toContain(otherBinding.path)
    expect(fixture.container.textContent).not.toContain('已移除旧会话')
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

interface SelectionControl {
  setValue: (value: CreateWorktree | undefined) => void
}

const SelectionHarness = ({
  scope,
  onValue,
  onAvailable,
  control,
  disabled = false,
}: {
  scope: { scopeId: string; generation: string; projectId: string }
  onValue: (value: CreateWorktree | undefined) => void
  onAvailable: (available: boolean) => void
  control?: RefObject<SelectionControl | null>
  disabled?: boolean
}): ReactElement => {
  const [value, setValue] = useState<CreateWorktree | undefined>(undefined)
  useImperativeHandle(control, () => ({ setValue }), [])
  return (
    <>
      <WorktreeSelection
        scope={scope}
        value={value}
        onChange={(next): void => {
          setValue(next)
          onValue(next)
        }}
        disabled={disabled}
        onOptionsAvailableChange={onAvailable}
      />
      <output data-testid="worktree-value">{value ? `${value.repository}|${value.from}|${value.name ?? ''}` : 'none'}</output>
    </>
  )
}

test('worktree options hide loading until available, clear stale drafts and preserve branch selection across scopes', async () => {
  const scope = { scopeId: 'selection', generation: 'one', projectId: 'project' }
  const nextScope = { ...scope, scopeId: 'selection-two' }
  const preservedScope = { ...scope, scopeId: 'selection-preserved' }
  const detachedScope = { ...scope, scopeId: 'selection-three' }
  const unauthorizedScope = { ...scope, scopeId: 'selection-four' }
  const plainScope = { ...scope, scopeId: 'selection-five' }
  const calls: ProjectWorktreeOptionsRequest[] = []
  const firstFailure = Promise.withResolvers<ProjectWorktreeOptions>()
  const retryRead = Promise.withResolvers<ProjectWorktreeOptions>()
  const available: boolean[] = []
  const control = createRef<SelectionControl>()
  const changes: (CreateWorktree | undefined)[] = []
  const fixture = mountBrowserTest({
    worktreeOptions: async (input) => {
      calls.push({ scopeId: input.scopeId, generation: input.generation, projectId: input.projectId })
      if (input.scopeId === scope.scopeId) {
        const attempt = calls.filter((call) => call.scopeId === scope.scopeId).length
        if (attempt === 1) return firstFailure.promise
        if (attempt === 2) return retryRead.promise
        return options()
      }
      if (input.scopeId === nextScope.scopeId) return options({ repository: '/workspace/repository-b', currentBranch: null, branches: ['release'] })
      if (input.scopeId === preservedScope.scopeId) return options({ repository: '/workspace/repository-preserved', currentBranch: 'main', branches: ['main', 'feature/kept'] })
      if (input.scopeId === detachedScope.scopeId) return options({ repository: '/workspace/repository-c', currentBranch: null, branches: [] })
      if (input.scopeId === unauthorizedScope.scopeId) return failedOptions()
      return notApplicableOptions()
    },
  })
  const value = (): string => fixture.container.querySelector('output')?.textContent ?? ''
  const renderScope = async (next: typeof scope): Promise<void> => {
    await settleBrowserTest(() => {
      fixture.root.render(
        <SelectionHarness
          scope={next}
          control={control}
          onAvailable={(nextAvailable): void => {
            available.push(nextAvailable)
          }}
          onValue={(changed): void => {
            changes.push(changed)
          }}
        />,
      )
    })
  }
  try {
    await renderScope(scope)
    expect(calls).toHaveLength(1)
    expect(value()).toBe('none')
    expect(fixture.container.querySelector('.worktree-selection')).toBeNull()
    expect(fixture.container.textContent).not.toMatch(/git|worktree|正在读取/i)
    expect(available.at(-1)).toBe(false)

    await settleBrowserTest(() => control.current!.setValue({ repository: '', from: '' }))
    expect(fixture.container.textContent).toContain('正在读取项目 Git 信息…')
    expect(fixture.container.querySelector('button[aria-haspopup="listbox"]')).toBeNull()
    expect(available.at(-1)).toBe(false)

    await settleBrowserTest(() => firstFailure.reject(new Error('Git 读取失败')))
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
    const failedHint = fixture.container.querySelector('.worktree-location-hint')
    expect(failedHint?.getAttribute('role')).toBe('status')
    expect(failedHint?.textContent).toContain('Git Worktree 暂不可用，仍可在原文件夹中新建会话。')
    expect(failedHint?.textContent).toContain('Git 读取失败')
    expect(buttonNamed(fixture.container, '重试')).toBeDefined()
    expect(fixture.container.querySelector('button[aria-haspopup="listbox"]')).toBeNull()
    expect(value()).toBe('none')
    expect(changes.at(-1)).toBeUndefined()
    expect(available.at(-1)).toBe(false)

    await act(async () => {
      await page.getByRole('button', { name: '重试', exact: true }).click()
    })
    await settleBrowserTest()
    expect(calls).toHaveLength(2)
    const retryingButton = page.getByRole('button', { name: '正在重试…', exact: true })
    await expect.element(retryingButton).toBeVisible()
    expect(retryingButton.element().getAttribute('aria-busy')).toBe('true')
    expect(fixture.container.querySelector('.worktree-location-hint')?.textContent).toBe('正在重试读取项目 Git 信息…')
    expect(fixture.container.querySelector('.worktree-selection')).not.toBeNull()
    expect(document.activeElement).toBe(retryingButton.element())
    expect(available.at(-1)).toBe(false)
    await settleBrowserTest(() => retryRead.resolve(options()))
    expect(available.at(-1)).toBe(true)
    await expect.element(page.getByRole('button', { name: '会话工作区 原工作目录', exact: true })).toBeVisible()
    expect(document.activeElement).toBe(fixture.container.querySelector('button[aria-haspopup="listbox"]'))
    await chooseNewWorktree()
    expect(value()).toBe('/workspace/repo|main|')
    expect(fixture.container.textContent).toContain('从 main')
    expect(fixture.container.textContent).not.toContain('请先在项目设置授权项目文件夹')
    await openWorkspacePicker()
    expect(document.body.textContent).toContain('/workspace/repo · 当前分支 main')
    expect(document.body.textContent).toContain('已有 Worktree：0 个')
    expect(document.body.textContent).toContain('暂无已有 Worktree')
    await openWorkspacePicker()
    await expect.poll(() => getComputedStyle(document.body).pointerEvents).toBe('auto')
    await expect.poll(() => fixture.container.querySelector('[data-aria-hidden="true"]')).toBeNull()
    await openBranchPicker()
    await act(async () => {
      await page.getByRole('option', { name: 'feature/kept' }).click()
    })
    await settleBrowserTest()
    expect(value()).toBe('/workspace/repo|feature/kept|')

    await renderScope(preservedScope)
    expect(calls).toHaveLength(3)
    expect(fixture.container.textContent).toContain('从 feature/kept')
    expect(value()).toBe('/workspace/repository-preserved|feature/kept|')
    await openWorkspacePicker()
    expect(document.body.textContent).toContain('/workspace/repository-preserved · 当前分支 main')
    await openWorkspacePicker()

    await renderScope(nextScope)
    expect(calls).toHaveLength(4)
    expect(fixture.container.textContent).toContain('从 release')
    expect(value()).toBe('/workspace/repository-b|release|')
    await openWorkspacePicker()
    expect(document.body.textContent).toContain('/workspace/repository-b · 当前分支 （游离 HEAD）')
    await openWorkspacePicker()

    await renderScope(detachedScope)
    expect(fixture.container.textContent).toContain('从 HEAD')
    expect(value()).toBe('/workspace/repository-c|HEAD|')
    await openWorkspacePicker()
    expect(document.body.textContent).toContain('/workspace/repository-c · 当前分支 （游离 HEAD）')
    await openWorkspacePicker()
    await openBranchPicker()
    const optionTexts = Array.from(document.body.querySelectorAll('[role="option"]')).map((option) => option.textContent ?? '')
    expect(optionTexts.some((text) => text.includes('release'))).toBe(false)
    expect(optionTexts.some((text) => text.includes('使用主检出'))).toBe(true)
    await act(async () => {
      await userEvent.keyboard('{Escape}')
    })
    await settleBrowserTest()
    expect(document.body.querySelector('input[placeholder="搜索分支…"]')).toBeNull()
    expect(value()).toBe('/workspace/repository-c|HEAD|')
    await expect.poll(() => getComputedStyle(document.body).pointerEvents).toBe('auto')
    await expect.poll(() => fixture.container.querySelector('[data-aria-hidden="true"]')).toBeNull()

    await act(async () => {
      control.current!.setValue({ name: 'kept-name', repository: '/stale', from: 'stale-branch' })
    })
    await renderScope(unauthorizedScope)
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
    expect(fixture.container.querySelector('.worktree-location-hint')?.textContent).toContain('项目文件访问未授权。')
    expect(buttonNamed(fixture.container, '重试')).toBeDefined()
    expect(value()).toBe('none')
    expect(changes.at(-1)).toBeUndefined()
    expect(available.at(-1)).toBe(false)
    const changesAfterFailed = changes.length
    await settleBrowserTest()
    expect(changes).toHaveLength(changesAfterFailed)

    await act(async () => {
      control.current!.setValue({ name: 'kept-name', repository: '/stale', from: 'stale-branch' })
    })
    await renderScope(plainScope)
    await expect.poll(() => value()).toBe('none')
    expect(fixture.container.querySelector('.worktree-selection')).toBeNull()
    expect(fixture.container.textContent).not.toMatch(/git|worktree|正在读取/i)
    expect(changes.at(-1)).toBeUndefined()
    expect(available.at(-1)).toBe(false)
    const changesAfterPlain = changes.length
    await settleBrowserTest()
    expect(changes).toHaveLength(changesAfterPlain)
  } finally {
    await fixture.dispose()
  }
})

test('worktree options remount on access changes and do not revive stale picker state', async () => {
  const scope = { scopeId: 'access-change', generation: 'one', projectId: 'project' }
  const calls: string[] = []
  const fixture = mountBrowserTest({
    worktreeOptions: async (input) => {
      calls.push(input.scopeId)
      return options()
    },
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ projectAccess: { [scope.projectId]: 'a'.repeat(64) } })
      fixture.root.render(<SelectionHarness scope={scope} onAvailable={() => {}} onValue={() => {}} />)
    })
    await chooseNewWorktree()
    expect(calls).toHaveLength(1)
    await expect.poll(() => getComputedStyle(document.body).pointerEvents).toBe('auto')
    await expect.poll(() => fixture.container.querySelector('[data-aria-hidden="true"]')).toBeNull()
    await openBranchPicker()
    await act(async () => {
      await page.getByPlaceholder('搜索分支…').fill('kept')
    })
    expect(document.body.querySelector<HTMLInputElement>('input[placeholder="搜索分支…"]')?.value).toBe('kept')

    await settleBrowserTest(() => useLocalView.setState({ projectAccess: { [scope.projectId]: 'b'.repeat(64) } }))
    expect(calls).toHaveLength(2)
    expect(document.body.querySelector('input[placeholder="搜索分支…"]')).toBeNull()
    expect(fixture.container.textContent).toContain('从 main')

    await settleBrowserTest(() => useLocalView.setState({ projectAccess: { [scope.projectId]: 'a'.repeat(64) } }))
    expect(calls).toHaveLength(3)
    expect(document.body.querySelector('input[placeholder="搜索分支…"]')).toBeNull()
    await expect.poll(() => getComputedStyle(document.body).pointerEvents).toBe('auto')
    await expect.poll(() => fixture.container.querySelector('[data-aria-hidden="true"]')).toBeNull()
    await openBranchPicker()
    expect(document.body.querySelector<HTMLInputElement>('input[placeholder="搜索分支…"]')?.value).toBe('')
  } finally {
    await fixture.dispose()
  }
})

test('worktree options ignore an older out-of-order response after the scope changes', async () => {
  const scope = { scopeId: 'race-one', generation: 'one', projectId: 'project' }
  const nextScope = { scopeId: 'race-two', generation: 'one', projectId: 'project' }
  const first = Promise.withResolvers<ProjectWorktreeOptions>()
  const calls: string[] = []
  const control = createRef<SelectionControl>()
  const fixture = mountBrowserTest({
    worktreeOptions: async (input) => {
      calls.push(input.scopeId)
      if (input.scopeId === scope.scopeId) return first.promise
      return options({ repository: '/workspace/repository-new', currentBranch: 'new-main', branches: ['new-main'] })
    },
  })
  const render = (active: typeof scope): void => {
    fixture.root.render(<SelectionHarness scope={active} control={control} onAvailable={() => {}} onValue={() => {}} />)
  }
  try {
    await settleBrowserTest(() => render(scope))
    expect(calls).toEqual(['race-one'])
    expect(fixture.container.querySelector('.worktree-selection')).toBeNull()
    await settleBrowserTest(() => control.current!.setValue({ repository: '', from: '' }))
    expect(fixture.container.textContent).toContain('正在读取项目 Git 信息…')
    await settleBrowserTest(() => render(nextScope))
    expect(calls).toEqual(['race-one', 'race-two'])
    await expect.poll(() => fixture.container.querySelector('output')?.textContent).toBe('/workspace/repository-new|new-main|')
    expect(fixture.container.textContent).toContain('从 new-main')
    await openWorkspacePicker()
    expect(document.body.textContent).toContain('/workspace/repository-new · 当前分支 new-main')
    await settleBrowserTest(() => first.resolve(options({ repository: '/workspace/repository-old', currentBranch: 'old-main', branches: ['old-main'] })))
    expect(document.body.textContent).toContain('/workspace/repository-new · 当前分支 new-main')
    expect(document.body.textContent).not.toContain('repository-old')
    expect(fixture.container.textContent).not.toContain('从 old-main')
    expect(fixture.container.querySelector('output')?.textContent).toBe('/workspace/repository-new|new-main|')
    await openWorkspacePicker()
  } finally {
    await fixture.dispose()
  }
})

test('not-applicable project options render no worktree UI, Git text, alert or retry', async () => {
  const scopes = [
    { scope: { scopeId: 'plain-folder', generation: 'one', projectId: 'project' }, reason: '此文件夹不是 Git 仓库，仅使用原工作目录。' },
    { scope: { scopeId: 'repo-subfolder', generation: 'one', projectId: 'project' }, reason: 'Git Worktree 仅支持以仓库根目录打开的项目。' },
  ]
  const available: boolean[] = []
  const fixture = mountBrowserTest({
    worktreeOptions: async (input) => notApplicableOptions(scopes.find((entry) => entry.scope.scopeId === input.scopeId)?.reason ?? ''),
  })
  try {
    for (const entry of scopes) {
      await settleBrowserTest(() => {
        fixture.root.render(<SelectionHarness scope={entry.scope} onAvailable={(next) => available.push(next)} onValue={() => {}} />)
      })
      expect(fixture.container.querySelector('.worktree-selection')).toBeNull()
      expect(fixture.container.textContent).not.toMatch(/git|worktree|正在读取/i)
      expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
      expect(buttonNamed(fixture.container, '重试')).toBeUndefined()
      expect(available.at(-1)).toBe(false)
    }
  } finally {
    await fixture.dispose()
  }
})

test('default location picker loads checkout context, existing worktrees, search filtering and empty state', async () => {
  const scope = { scopeId: 'selection-default', generation: 'one', projectId: 'project' }
  const calls: ProjectWorktreeOptionsRequest[] = []
  const fixture = mountBrowserTest({
    worktreeOptions: async (input) => {
      calls.push({ scopeId: input.scopeId, generation: input.generation, projectId: input.projectId })
      return options({
        repository: '/workspace/default-repository',
        currentBranch: 'default-main',
        branches: ['default-main', 'feature/kept'],
        worktrees: ['/workspace/default-repository/.agents/worktrees/existing', '/workspace/default-repository/.agents/worktrees/quiet-otter'],
      })
    },
  })
  try {
    await settleBrowserTest(() => {
      fixture.root.render(<SelectionHarness scope={scope} onAvailable={() => {}} onValue={() => {}} />)
    })
    expect(calls).toHaveLength(1)
    expect(fixture.container.querySelector('output')?.textContent).toBe('none')
    await openWorkspacePicker()
    expect(document.body.querySelector('[aria-label="位置列表"] [role="option"][aria-current="true"]')?.textContent).toContain('原工作目录')
    expect(document.body.textContent).toContain('/workspace/default-repository · 当前分支 default-main')
    expect(document.body.textContent).toContain('已有 Worktree：2 个')
    expect(document.body.textContent).toContain('/workspace/default-repository/.agents/worktrees/existing')
    expect(document.body.textContent).toContain('/workspace/default-repository/.agents/worktrees/quiet-otter')
    await act(async () => {
      await page.getByPlaceholder('搜索位置…').fill('quiet')
    })
    expect(document.body.querySelector('[aria-label="位置列表"]')?.textContent).toContain('quiet-otter')
    expect(document.body.querySelector('[aria-label="位置列表"]')?.textContent).not.toContain('新 Git worktree')
    await act(async () => {
      await page.getByPlaceholder('搜索位置…').fill('no-such-location')
    })
    await expect.element(page.getByText('无匹配位置', { exact: true })).toBeVisible()
    await act(async () => {
      await userEvent.keyboard('{Escape}')
    })
    await settleBrowserTest()
    expect(document.body.querySelector('.worktree-location-popover')).toBeNull()
    expect(document.activeElement).toBe(page.getByRole('button', { name: '会话工作区 原工作目录', exact: true }).element())
    await openWorkspacePicker()
    expect(document.body.querySelector<HTMLInputElement>('input[placeholder="搜索位置…"]')?.value).toBe('')
    await act(async () => {
      await userEvent.keyboard('{Escape}')
    })
    await settleBrowserTest()
  } finally {
    await fixture.dispose()
  }
})

test('keyboard navigation preserves focus across location and branch mode switches', async () => {
  const scope = { scopeId: 'selection-keyboard', generation: 'one', projectId: 'project' }
  const fixture = mountBrowserTest({
    worktreeOptions: async () => options({ repository: '/workspace/keyboard-repo', currentBranch: 'main', branches: ['main', 'feature/kept'] }),
  })
  try {
    await settleBrowserTest(() => {
      fixture.root.render(<SelectionHarness scope={scope} onAvailable={() => {}} onValue={() => {}} />)
    })
    await act(async () => {
      await userEvent.keyboard('{Tab}')
    })
    const location = page.getByRole('button', { name: '会话工作区 原工作目录', exact: true }).element()
    expect(document.activeElement).toBe(location)
    await act(async () => {
      await userEvent.keyboard('{Enter}')
    })
    await settleBrowserTest()
    expect(document.activeElement).toBe(page.getByLabelText('搜索位置', { exact: true }).element())
    await act(async () => {
      await userEvent.keyboard('新')
    })
    expect(document.body.querySelectorAll('[aria-label="位置列表"] [role="option"]')).toHaveLength(1)
    await act(async () => {
      await userEvent.keyboard('{Enter}')
    })
    await settleBrowserTest()
    const locationWorktree = page.getByRole('button', { name: '会话工作区 新 Git worktree', exact: true }).element()
    expect(document.activeElement).toBe(locationWorktree)
    expect(fixture.container.querySelector('output')?.textContent).toBe('/workspace/keyboard-repo|main|')

    const branch = page.getByRole('button', { name: '起点分支 从 main', exact: true }).element()
    await act(async () => {
      branch.focus()
      await userEvent.keyboard('{Enter}')
    })
    await settleBrowserTest()
    expect(document.activeElement).toBe(page.getByLabelText('搜索分支', { exact: true }).element())
    await act(async () => {
      await userEvent.keyboard('kept')
    })
    await act(async () => {
      await userEvent.keyboard('{Enter}')
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('output')?.textContent).toBe('/workspace/keyboard-repo|feature/kept|')
    const branchKept = page.getByRole('button', { name: '起点分支 从 feature/kept', exact: true }).element()
    expect(document.activeElement).toBe(branchKept)

    await act(async () => {
      await page.getByRole('button', { name: '起点分支 从 feature/kept', exact: true }).click()
    })
    await settleBrowserTest()
    await act(async () => {
      await page.getByRole('option', { name: /使用主检出/ }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('output')?.textContent).toBe('none')
    expect(fixture.container.querySelector('#worktree-from-trigger')).toBeNull()
    expect(document.activeElement).toBe(page.getByRole('button', { name: '会话工作区 原工作目录', exact: true }).element())
  } finally {
    await fixture.dispose()
  }
})

test('a branch named main-checkout remains distinct from the use main checkout row', async () => {
  const scope = { scopeId: 'selection-main-checkout-branch', generation: 'one', projectId: 'project' }
  const fixture = mountBrowserTest({
    worktreeOptions: async () => options({ repository: '/workspace/collision-repo', currentBranch: 'main', branches: ['main', 'main-checkout', 'feature/kept'] }),
  })
  try {
    await settleBrowserTest(() => {
      fixture.root.render(<SelectionHarness scope={scope} onAvailable={() => {}} onValue={() => {}} />)
    })
    await chooseNewWorktree()
    await openBranchPicker()
    expect(document.body.querySelector('[aria-label="分支列表"]')?.textContent).toContain('使用主检出')
    expect(document.body.querySelector('[aria-label="分支列表"]')?.textContent).toContain('main-checkout')
    await act(async () => {
      await page.getByPlaceholder('搜索分支…').fill('main-checkout')
    })
    expect(document.body.querySelector('[aria-label="分支列表"]')?.textContent).not.toContain('使用主检出')
    await act(async () => {
      await page.getByRole('option', { name: 'main-checkout', exact: true }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('output')?.textContent).toBe('/workspace/collision-repo|main-checkout|')
    await expect.element(page.getByRole('button', { name: '起点分支 从 main-checkout', exact: true })).toBeVisible()
  } finally {
    await fixture.dispose()
  }
})

test('workspace and branch triggers are disabled while busy and reopen when idle', async () => {
  const scope = { scopeId: 'selection-disabled', generation: 'one', projectId: 'project' }
  const control = createRef<SelectionControl>()
  const fixture = mountBrowserTest({
    worktreeOptions: async () => options({ repository: '/workspace/disabled-repo', currentBranch: 'main', branches: ['main', 'feature/kept'] }),
  })
  const render = (disabled: boolean): void => {
    fixture.root.render(<SelectionHarness scope={scope} control={control} disabled={disabled} onAvailable={() => {}} onValue={() => {}} />)
  }
  try {
    await settleBrowserTest(() => render(true))
    const location = page.getByRole('button', { name: '会话工作区 原工作目录', exact: true }).element() as HTMLButtonElement
    expect(location.disabled).toBe(true)
    expect(location.getAttribute('aria-expanded')).toBe('false')
    await act(async () => {
      location.click()
    })
    expect(document.body.querySelector('.worktree-location-popover')).toBeNull()

    await act(async () => {
      control.current!.setValue({ repository: '', from: '' })
    })
    await settleBrowserTest()
    const branch = page.getByRole('button', { name: '起点分支 从 main', exact: true }).element() as HTMLButtonElement
    expect(branch.disabled).toBe(true)
    expect(branch.getAttribute('aria-expanded')).toBe('false')
    await act(async () => {
      branch.click()
    })
    expect(document.body.querySelector('.worktree-picker-popover')).toBeNull()
    expect(fixture.container.querySelector('output')?.textContent).toBe('/workspace/disabled-repo|main|')

    await settleBrowserTest(() => render(false))
    expect((page.getByRole('button', { name: '会话工作区 新 Git worktree', exact: true }).element() as HTMLButtonElement).disabled).toBe(false)
    expect((page.getByRole('button', { name: '起点分支 从 main', exact: true }).element() as HTMLButtonElement).disabled).toBe(false)
    await openBranchPicker()
    expect(document.body.querySelector('.worktree-picker-popover')).not.toBeNull()
    await act(async () => {
      await userEvent.keyboard('{Escape}')
    })
    await settleBrowserTest()
  } finally {
    await fixture.dispose()
  }
})

test('worktree pickers close and reject selection when disabled while open', async () => {
  const scope = { scopeId: 'selection-disabled-open', generation: 'one', projectId: 'project' }
  const control = createRef<SelectionControl>()
  const changes: (CreateWorktree | undefined)[] = []
  const fixture = mountBrowserTest({
    worktreeOptions: async () => options({ repository: '/workspace/disabled-open-repo', currentBranch: 'main', branches: ['main', 'feature/kept'] }),
  })
  const render = (disabled: boolean): void => {
    fixture.root.render(<SelectionHarness scope={scope} control={control} disabled={disabled} onAvailable={() => {}} onValue={(value) => changes.push(value)} />)
  }
  try {
    await settleBrowserTest(() => render(false))
    await openWorkspacePicker()
    expect(document.body.querySelector('.worktree-location-popover')).not.toBeNull()
    await settleBrowserTest(() => render(true))
    expect(document.body.querySelector('.worktree-location-popover')).toBeNull()
    expect(fixture.container.querySelector('output')?.textContent).toBe('none')
    expect(changes).toHaveLength(0)
    await expect.poll(() => getComputedStyle(document.body).pointerEvents).toBe('auto')
    await expect.poll(() => fixture.container.querySelector('[data-aria-hidden="true"]')).toBeNull()

    await settleBrowserTest(() => render(false))
    expect(document.body.querySelector('.worktree-location-popover')).toBeNull()
    await chooseNewWorktree()
    expect(fixture.container.querySelector('output')?.textContent).toBe('/workspace/disabled-open-repo|main|')
    await openBranchPicker()
    expect(document.body.querySelector('.worktree-picker-popover')).not.toBeNull()
    const before = changes.length
    await settleBrowserTest(() => render(true))
    expect(document.body.querySelector('.worktree-picker-popover')).toBeNull()
    expect(fixture.container.querySelector('output')?.textContent).toBe('/workspace/disabled-open-repo|main|')
    expect(changes).toHaveLength(before)
    await expect.poll(() => getComputedStyle(document.body).pointerEvents).toBe('auto')
    await expect.poll(() => fixture.container.querySelector('[data-aria-hidden="true"]')).toBeNull()

    await settleBrowserTest(() => render(false))
    expect(document.body.querySelector('.worktree-picker-popover')).toBeNull()
    await openBranchPicker()
    expect(document.body.querySelector('.worktree-picker-popover')).not.toBeNull()
    await act(async () => {
      await page.getByRole('option', { name: 'feature/kept' }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('output')?.textContent).toBe('/workspace/disabled-open-repo|feature/kept|')
    await expect.poll(() => getComputedStyle(document.body).pointerEvents).toBe('auto')
    await expect.poll(() => fixture.container.querySelector('[data-aria-hidden="true"]')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('choosing the current new-worktree location again keeps the selected branch and name', async () => {
  const scope = { scopeId: 'selection-reselect', generation: 'one', projectId: 'project' }
  const control = createRef<SelectionControl>()
  const changes: (CreateWorktree | undefined)[] = []
  const fixture = mountBrowserTest({
    worktreeOptions: async () => options({ repository: '/workspace/reselect-repo', currentBranch: 'main', branches: ['main', 'feature/kept'] }),
  })
  try {
    await settleBrowserTest(() => {
      fixture.root.render(<SelectionHarness scope={scope} control={control} onAvailable={() => {}} onValue={(value) => changes.push(value)} />)
    })
    await act(async () => {
      control.current!.setValue({ repository: '/workspace/reselect-repo', from: 'feature/kept', name: 'kept-name' })
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('output')?.textContent).toBe('/workspace/reselect-repo|feature/kept|kept-name')
    await openWorkspacePicker()
    await act(async () => {
      await page.getByRole('option', { name: /新 Git worktree/ }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('output')?.textContent).toBe('/workspace/reselect-repo|feature/kept|kept-name')
    expect(changes).toHaveLength(0)
    expect(document.body.querySelector('.worktree-location-popover')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('choosing the current original location again does not emit a redundant change', async () => {
  const scope = { scopeId: 'selection-reselect-original', generation: 'one', projectId: 'project' }
  const changes: (CreateWorktree | undefined)[] = []
  const fixture = mountBrowserTest({
    worktreeOptions: async () => options({ repository: '/workspace/original-repo', currentBranch: 'main', branches: ['main'] }),
  })
  try {
    await settleBrowserTest(() => {
      fixture.root.render(<SelectionHarness scope={scope} onAvailable={() => {}} onValue={(value) => changes.push(value)} />)
    })
    await openWorkspacePicker()
    await act(async () => {
      await page.getByRole('option', { name: /原工作目录/ }).click()
    })
    await settleBrowserTest()
    expect(changes).toHaveLength(0)
    expect(fixture.container.querySelector('output')?.textContent).toBe('none')
    expect(document.body.querySelector('.worktree-location-popover')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('worktree options keep non-Git entries silent and show neutral retry states before becoming available', async () => {
  const scope = { scopeId: 'selection-default-failure', generation: 'one', projectId: 'project' }
  const first = Promise.withResolvers<ProjectWorktreeOptions>()
  const available: boolean[] = []
  let call = 0
  const fixture = mountBrowserTest({
    worktreeOptions: async () => {
      call += 1
      if (call === 1) return first.promise
      if (call === 2) return failedOptions()
      return options({ repository: '/workspace/ready-repo', currentBranch: 'main', branches: ['main'] })
    },
  })
  const closePopover = async (): Promise<void> => {
    await act(async () => {
      await userEvent.keyboard('{Escape}')
    })
    await settleBrowserTest()
  }
  try {
    await settleBrowserTest(() => {
      fixture.root.render(<SelectionHarness scope={scope} onAvailable={(next) => available.push(next)} onValue={() => {}} />)
    })
    expect(call).toBe(1)
    expect(fixture.container.querySelector('output')?.textContent).toBe('none')
    expect(fixture.container.querySelector('.worktree-selection')).toBeNull()
    expect(fixture.container.textContent).not.toMatch(/git|worktree|正在读取/i)
    expect(available.at(-1)).toBe(false)

    await settleBrowserTest(() => first.reject(new Error('Git 读取失败')))
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
    const readFailedHint = fixture.container.querySelector('.worktree-location-hint')
    expect(readFailedHint?.getAttribute('role')).toBe('status')
    expect(readFailedHint?.textContent).toContain('Git Worktree 暂不可用，仍可在原文件夹中新建会话。')
    expect(readFailedHint?.textContent).toContain('Git 读取失败')
    expect(buttonNamed(fixture.container, '重试')).toBeDefined()
    expect(fixture.container.querySelector('button[aria-haspopup="listbox"]')).toBeNull()
    expect(fixture.container.querySelector('output')?.textContent).toBe('none')
    expect(available.at(-1)).toBe(false)

    await act(async () => {
      await page.getByRole('button', { name: '重试', exact: true }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
    expect(fixture.container.querySelector('.worktree-location-hint')?.textContent).toContain('项目文件访问未授权。')
    expect(buttonNamed(fixture.container, '重试')).toBeDefined()
    expect(fixture.container.querySelector('button[aria-haspopup="listbox"]')).toBeNull()
    expect(fixture.container.querySelector('output')?.textContent).toBe('none')
    expect(available.at(-1)).toBe(false)

    await act(async () => {
      await page.getByRole('button', { name: '重试', exact: true }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
    expect(buttonNamed(fixture.container, '重试')).toBeUndefined()
    expect(fixture.container.querySelector('.worktree-location-hint')).toBeNull()
    expect(fixture.container.querySelector('output')?.textContent).toBe('none')
    expect(available.at(-1)).toBe(true)
    await expect.element(page.getByRole('button', { name: '会话工作区 原工作目录', exact: true })).toBeVisible()
    await openWorkspacePicker()
    expect(document.body.textContent).toContain('/workspace/ready-repo · 当前分支 main')
    await closePopover()
  } finally {
    await fixture.dispose()
  }
})

test('zero worktree inventory follows location search filtering', async () => {
  const scope = { scopeId: 'selection-zero-inventory', generation: 'one', projectId: 'project' }
  const fixture = mountBrowserTest({
    worktreeOptions: async () => options({ repository: '/workspace/empty-inventory', currentBranch: 'main', branches: ['main'], worktrees: [] }),
  })
  try {
    await settleBrowserTest(() => {
      fixture.root.render(<SelectionHarness scope={scope} onAvailable={() => {}} onValue={() => {}} />)
    })
    await openWorkspacePicker()
    expect(document.body.textContent).toContain('已有 Worktree：0 个')
    expect(document.body.textContent).toContain('暂无已有 Worktree')
    await act(async () => {
      await page.getByPlaceholder('搜索位置…').fill('no-such-location')
    })
    await expect.element(page.getByText('无匹配位置', { exact: true })).toBeVisible()
    expect(document.body.textContent).not.toContain('暂无已有 Worktree')
    await act(async () => {
      await page.getByPlaceholder('搜索位置…').fill('暂无')
    })
    expect(document.body.querySelector('[aria-label="位置列表"]')?.textContent).toContain('暂无已有 Worktree')
    await expect.poll(() => document.body.textContent?.includes('无匹配位置') ?? false).toBe(false)
    await act(async () => {
      await userEvent.keyboard('{Escape}')
    })
    await settleBrowserTest()
  } finally {
    await fixture.dispose()
  }
})

test('worktree options report unavailable while remounting and after unmount', async () => {
  const scope = { scopeId: 'selection-remount-ready', generation: 'one', projectId: 'project' }
  const second = Promise.withResolvers<ProjectWorktreeOptions>()
  const available: boolean[] = []
  let calls = 0
  const fixture = mountBrowserTest({
    worktreeOptions: async () => {
      calls += 1
      return calls === 1 ? options() : second.promise
    },
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ projectAccess: { [scope.projectId]: 'a'.repeat(64) } })
      fixture.root.render(<SelectionHarness scope={scope} onAvailable={(next) => available.push(next)} onValue={() => {}} />)
    })
    expect(available.at(-1)).toBe(true)
    const beforeRemount = available.length
    await settleBrowserTest(() => useLocalView.setState({ projectAccess: { [scope.projectId]: 'b'.repeat(64) } }))
    expect(calls).toBe(2)
    expect(available.length).toBeGreaterThan(beforeRemount)
    expect(available.slice(beforeRemount).every((value) => !value)).toBe(true)
    await settleBrowserTest(() => second.resolve(options()))
    expect(available.at(-1)).toBe(true)
    await settleBrowserTest(() => fixture.root.render(null))
    expect(available.at(-1)).toBe(false)
  } finally {
    await fixture.dispose()
  }
})

test('session worktree reads task phase with scope and task identity instead of trusting snapshot fallbacks', async () => {
  let phase: TaskViewRow['task']['phase'] = 'completed'
  const taskReads: { scopeId?: string; generation?: string; taskId: string | undefined }[] = []
  const otherTask = taskRow('running', 'other-task', 'other-conversation')
  const fixture = mountBrowserTest({
    sessionWorktree: async () => readyView,
    getTaskView: async (input) => {
      taskReads.push({ scopeId: input.scopeId, generation: input.generation, taskId: input.taskId })
      return taskView(phase, input.taskId)
    },
  })
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot: { ...workbenchSnapshot(sessionScope, 1), control: { tasks: [otherTask], commands: [] } } })
      fixture.root.render(<SessionWorktree scope={sessionScope} visible />)
    })
    expect(taskReads).toEqual([{ scopeId: sessionScope.scopeId, generation: sessionScope.generation, taskId: sessionScope.taskId }])
    expect(buttonNamed(fixture.container, '移除 Worktree')?.disabled).toBe(false)

    await settleBrowserTest(() => fixture.root.render(null))
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot: null })
      phase = 'cancelled'
      fixture.root.render(<SessionWorktree scope={sessionScope} visible />)
    })
    expect(taskReads).toEqual([
      { scopeId: sessionScope.scopeId, generation: sessionScope.generation, taskId: sessionScope.taskId },
      { scopeId: sessionScope.scopeId, generation: sessionScope.generation, taskId: sessionScope.taskId },
    ])
    expect(buttonNamed(fixture.container, '移除 Worktree')?.disabled).toBe(false)

    await settleBrowserTest(() => fixture.root.render(null))
    await settleBrowserTest(() => {
      phase = 'running'
      useWorkbench.setState({ snapshot: { ...workbenchSnapshot(sessionScope, 1), control: { tasks: [taskRow('completed')], commands: [] } } })
      fixture.root.render(<SessionWorktree scope={sessionScope} visible />)
    })
    expect(taskReads).toHaveLength(3)
    expect(buttonNamed(fixture.container, '移除 Worktree')).toBeUndefined()
  } finally {
    await fixture.dispose()
  }
})

test('session worktree exposes task phase read failures and retries phase reads from retry and refresh', async () => {
  const phaseReads: { scopeId?: string; generation?: string; taskId: string | undefined }[] = []
  const entries: { resolve: (value: TaskView) => void; reject: (error: Error) => void }[] = []
  const actions: string[] = []
  const fixture = mountBrowserTest({
    sessionWorktree: async (input) => {
      actions.push(input.action)
      return readyView
    },
    getTaskView: (input) => {
      phaseReads.push({ scopeId: input.scopeId, generation: input.generation, taskId: input.taskId })
      return new Promise<TaskView>((resolve, reject) => {
        entries.push({ resolve, reject })
      })
    },
  })
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot: { ...workbenchSnapshot(sessionScope, 1), control: { tasks: [taskRow('completed')], commands: [] } } })
      fixture.root.render(<SessionWorktree scope={sessionScope} visible />)
    })
    expect(phaseReads).toHaveLength(1)
    expect(actions).toEqual(['inspect'])
    await settleBrowserTest(() => entries[0]!.reject(new Error('任务状态读取失败')))
    expect(fixture.container.querySelector('[role="alert"]')?.textContent).toContain('任务状态读取失败')
    expect(buttonNamed(fixture.container, '移除 Worktree')).toBeUndefined()

    await act(async () => {
      await page.getByRole('button', { name: '重试读取任务状态', exact: true }).click()
    })
    await settleBrowserTest()
    expect(phaseReads).toHaveLength(2)
    expect(entries).toHaveLength(2)
    await settleBrowserTest(() => entries[1]!.resolve(taskView('cancelled')))
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
    expect(buttonNamed(fixture.container, '移除 Worktree')?.disabled).toBe(false)

    const beforeRefresh = actions.length
    await act(async () => {
      await page.getByRole('button', { name: '刷新工作区', exact: true }).click()
    })
    await settleBrowserTest()
    expect(phaseReads).toHaveLength(3)
    expect(entries).toHaveLength(3)
    expect(actions.slice(beforeRefresh)).toEqual(['inspect'])
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
    expect(buttonNamed(fixture.container, '移除 Worktree')).toBeUndefined()
    await settleBrowserTest(() => entries[2]!.resolve(taskView('completed')))
    expect(buttonNamed(fixture.container, '移除 Worktree')?.disabled).toBe(false)
  } finally {
    await fixture.dispose()
  }
})

test('session worktree phase reads ignore snapshot noise and phase changes do not resend inspect or clear the view', async () => {
  const inspectCalls: WorktreeRequest[] = []
  const phaseReads: string[] = []
  const pending: { resolve: (value: TaskView) => void; reject: (error: Error) => void }[] = []
  const fixture = mountBrowserTest({
    sessionWorktree: async (input) => {
      inspectCalls.push(input)
      return readyView
    },
    getTaskView: (input) => {
      phaseReads.push(input.taskId ?? '')
      return new Promise<TaskView>((resolve, reject) => {
        pending.push({ resolve, reject })
      })
    },
  })
  const otherTask = taskRow('running', 'other-task', 'other-conversation')
  const snapshotWith = (entry: SessionEntry, revision: number, tasks: TaskViewRow[]): void => {
    useWorkbench.setState({
      snapshot: {
        ...workbenchSnapshot(sessionScope, revision),
        sessions: { revision: 1, sort: 'recent', projectSorts: {}, entries: [entry] },
        control: { tasks, commands: [] },
      },
    })
  }
  try {
    const entry = sessionEntry()
    await settleBrowserTest(() => {
      snapshotWith(entry, 1, [otherTask])
      fixture.root.render(<SessionWorktree scope={sessionScope} visible />)
    })
    expect(inspectCalls).toHaveLength(1)
    expect(phaseReads).toEqual([sessionScope.taskId])
    expect(buttonNamed(fixture.container, '移除 Worktree')).toBeUndefined()
    expect(fixture.container.textContent).toContain(binding.path)

    await settleBrowserTest(() => pending[0]!.resolve(taskView('completed')))
    expect(buttonNamed(fixture.container, '移除 Worktree')?.disabled).toBe(false)
    expect(inspectCalls).toHaveLength(1)
    expect(fixture.container.textContent).toContain(binding.path)

    await settleBrowserTest(() => {
      snapshotWith({ ...entry, taskVersion: 2, status: 'running', observed: 'v2' }, 2, [otherTask])
    })
    expect(phaseReads).toHaveLength(1)
    expect(inspectCalls).toHaveLength(1)
    expect(buttonNamed(fixture.container, '移除 Worktree')?.disabled).toBe(false)

    await settleBrowserTest(() => {
      snapshotWith({ ...entry, taskVersion: 3, status: 'running', observed: 'v3' }, 3, [taskRow('running')])
    })
    expect(phaseReads).toHaveLength(1)
    expect(inspectCalls).toHaveLength(1)
    expect(buttonNamed(fixture.container, '移除 Worktree')).toBeUndefined()

    await settleBrowserTest(() => {
      snapshotWith({ ...entry, taskVersion: 4, status: 'completed', observed: 'v4' }, 4, [taskRow('cancelled')])
    })
    expect(phaseReads).toHaveLength(1)
    expect(inspectCalls).toHaveLength(1)
    expect(buttonNamed(fixture.container, '移除 Worktree')?.disabled).toBe(false)
    expect(fixture.container.textContent).toContain(binding.path)

    await act(async () => {
      await page.getByRole('button', { name: '刷新工作区', exact: true }).click()
    })
    await settleBrowserTest()
    expect(inspectCalls).toHaveLength(2)
    expect(phaseReads).toHaveLength(2)
    await settleBrowserTest(() => {
      snapshotWith({ ...entry, taskVersion: 5, status: 'running', observed: 'v5' }, 5, [taskRow('completed')])
    })
    expect(buttonNamed(fixture.container, '移除 Worktree')?.disabled).toBe(false)
    await settleBrowserTest(() => pending[1]!.resolve(taskView('running')))
    expect(phaseReads).toHaveLength(2)
    expect(inspectCalls).toHaveLength(2)
    expect(buttonNamed(fixture.container, '移除 Worktree')?.disabled).toBe(false)
  } finally {
    await fixture.dispose()
  }
})

test('session worktree ignores stale phase reads and clears phase state while hidden', async () => {
  const phaseReads: { scopeId?: string; generation?: string; taskId: string | undefined; resolve: (value: TaskView) => void; reject: (error: Error) => void }[] = []
  const fixture = mountBrowserTest({
    sessionWorktree: async () => readyView,
    getTaskView: (input) =>
      new Promise<TaskView>((resolve, reject) => {
        phaseReads.push({ scopeId: input.scopeId, generation: input.generation, taskId: input.taskId, resolve, reject })
      }),
  })
  const otherScope = { ...sessionScope, conversationId: 'phase-race', taskId: 'task-race' }
  const otherTask = taskRow('running', 'other-task', 'other-conversation')
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot: { ...workbenchSnapshot(sessionScope, 1), control: { tasks: [otherTask], commands: [] } } })
      fixture.root.render(<SessionWorktree scope={sessionScope} visible />)
    })
    expect(phaseReads).toHaveLength(1)
    expect(phaseReads[0]).toMatchObject({ scopeId: sessionScope.scopeId, generation: sessionScope.generation, taskId: sessionScope.taskId })

    await settleBrowserTest(() => fixture.root.render(<SessionWorktree scope={otherScope} visible />))
    expect(phaseReads).toHaveLength(2)
    expect(phaseReads[1]).toMatchObject({ scopeId: otherScope.scopeId, generation: otherScope.generation, taskId: otherScope.taskId })
    await settleBrowserTest(() => phaseReads[1]!.resolve(taskView('completed', otherScope.taskId, otherScope.conversationId)))
    expect(buttonNamed(fixture.container, '移除 Worktree')?.disabled).toBe(false)

    await settleBrowserTest(() => phaseReads[0]!.resolve(taskView('running', sessionScope.taskId, sessionScope.conversationId)))
    expect(buttonNamed(fixture.container, '移除 Worktree')?.disabled).toBe(false)

    await settleBrowserTest(() => fixture.root.render(<SessionWorktree scope={otherScope} visible={false} />))
    await settleBrowserTest(() => fixture.root.render(<SessionWorktree scope={otherScope} visible />))
    expect(phaseReads).toHaveLength(3)
    expect(buttonNamed(fixture.container, '移除 Worktree')).toBeUndefined()
    await settleBrowserTest(() => phaseReads[2]!.reject(new Error('保留会话状态读取失败')))
    expect(fixture.container.querySelector('[role="alert"]')?.textContent).toContain('保留会话状态读取失败')
    expect(buttonNamed(fixture.container, '移除 Worktree')).toBeUndefined()
  } finally {
    await fixture.dispose()
  }
})

test('session worktree ignores snapshot task identity from another scope generation and mismatched task rows', async () => {
  const phaseReads: (string | undefined)[] = []
  const fixture = mountBrowserTest({
    sessionWorktree: async () => readyView,
    getTaskView: async (input) => {
      phaseReads.push(input.taskId)
      return taskView('completed', input.taskId, sessionScope.conversationId)
    },
  })
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({
        snapshot: {
          ...workbenchSnapshot({ ...sessionScope, generation: 'stale-generation' }, 1),
          sessions: { revision: 1, sort: 'recent', projectSorts: {}, entries: [sessionEntry({ taskId: 'stale-entry-task' })] },
          control: { tasks: [taskRow('running', 'stale-entry-task')], commands: [] },
        },
      })
      fixture.root.render(<SessionWorktree scope={sessionScope} visible />)
    })
    expect(phaseReads).toEqual([sessionScope.taskId])
    expect(buttonNamed(fixture.container, '移除 Worktree')?.disabled).toBe(false)

    await settleBrowserTest(() => {
      useWorkbench.setState({
        snapshot: {
          ...workbenchSnapshot(sessionScope, 2),
          sessions: { revision: 1, sort: 'recent', projectSorts: {}, entries: [sessionEntry()] },
          control: { tasks: [taskRow('running', 'other-task', sessionScope.conversationId)], commands: [] },
        },
      })
    })
    expect(phaseReads).toEqual([sessionScope.taskId])
    expect(buttonNamed(fixture.container, '移除 Worktree')?.disabled).toBe(false)
  } finally {
    await fixture.dispose()
  }
})

test('session worktree prefers a scope-matching snapshot entry task and rejects task rows for another task', async () => {
  const phaseReads: { taskId: string | undefined; resolve: (value: TaskView) => void }[] = []
  const fixture = mountBrowserTest({
    sessionWorktree: async () => readyView,
    getTaskView: (input) => {
      const pending = Promise.withResolvers<TaskView>()
      phaseReads.push({ taskId: input.taskId, resolve: pending.resolve })
      return pending.promise
    },
  })
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({
        snapshot: {
          ...workbenchSnapshot(sessionScope, 1),
          sessions: { revision: 1, sort: 'recent', projectSorts: {}, entries: [sessionEntry({ taskId: 'entry-task' })] },
          control: { tasks: [taskRow('running', 'entry-task', sessionScope.conversationId)], commands: [] },
        },
      })
      fixture.root.render(<SessionWorktree scope={sessionScope} visible />)
    })
    expect(phaseReads.map((read) => read.taskId)).toEqual(['entry-task'])
    await settleBrowserTest(() => phaseReads[0]!.resolve(taskView('completed', 'entry-task', sessionScope.conversationId)))
    expect(buttonNamed(fixture.container, '移除 Worktree')?.disabled).toBe(false)

    await settleBrowserTest(() => fixture.root.render(null))
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot: { ...workbenchSnapshot(sessionScope, 2), control: { tasks: [], commands: [] } } })
      fixture.root.render(<SessionWorktree scope={sessionScope} visible />)
    })
    expect(phaseReads).toHaveLength(2)
    await settleBrowserTest(() => phaseReads[1]!.resolve(taskView('running', 'other-task', sessionScope.conversationId)))
    expect(fixture.container.querySelector('[role="alert"]')?.textContent).toContain('未找到任务状态。')
    expect(buttonNamed(fixture.container, '移除 Worktree')).toBeUndefined()
  } finally {
    await fixture.dispose()
  }
})

test('session worktree isolates phase reads across scope generations and ignores late rejections after hiding', async () => {
  const phaseReads: { scopeId: string; generation: string; taskId: string | undefined; resolve: (value: TaskView) => void; reject: (error: Error) => void }[] = []
  const fixture = mountBrowserTest({
    sessionWorktree: async () => readyView,
    getTaskView: (input) =>
      new Promise<TaskView>((resolve, reject) => {
        phaseReads.push({ scopeId: input.scopeId, generation: input.generation, taskId: input.taskId, resolve, reject })
      }),
  })
  const nextScope = { ...sessionScope, generation: 'two' }
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot: { ...workbenchSnapshot(sessionScope, 1), control: { tasks: [taskRow('completed')], commands: [] } } })
      fixture.root.render(<SessionWorktree scope={sessionScope} visible />)
    })
    expect(phaseReads).toHaveLength(1)
    expect(phaseReads[0]).toMatchObject({ scopeId: sessionScope.scopeId, generation: 'one', taskId: sessionScope.taskId })

    await settleBrowserTest(() => fixture.root.render(<SessionWorktree scope={nextScope} visible />))
    expect(phaseReads).toHaveLength(2)
    expect(phaseReads[1]).toMatchObject({ scopeId: sessionScope.scopeId, generation: 'two', taskId: sessionScope.taskId })
    await settleBrowserTest(() => fixture.root.render(<SessionWorktree scope={nextScope} visible={false} />))
    await settleBrowserTest(() => fixture.root.render(<SessionWorktree scope={nextScope} visible />))
    expect(phaseReads).toHaveLength(3)
    expect(phaseReads[2]).toMatchObject({ scopeId: sessionScope.scopeId, generation: 'two', taskId: sessionScope.taskId })

    await settleBrowserTest(() => phaseReads[2]!.resolve(taskView('cancelled', sessionScope.taskId, sessionScope.conversationId)))
    expect(buttonNamed(fixture.container, '移除 Worktree')?.disabled).toBe(false)
    await settleBrowserTest(() => phaseReads[1]!.reject(new Error('旧作用域读取失败')))
    await settleBrowserTest(() => phaseReads[0]!.reject(new Error('旧隐藏读取失败')))
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
    expect(buttonNamed(fixture.container, '移除 Worktree')?.disabled).toBe(false)
    expect(phaseReads).toHaveLength(3)
  } finally {
    await fixture.dispose()
  }
})

test('subagent directory maps ready children to a pending trace state and running children to spinning', async () => {
  const child = (id: string, phase: SubagentDirectory[number]['phase']): SubagentDirectory[number] => ({
    id,
    attempt: 1,
    role: 'agent',
    title: `子代理 ${id}`,
    phase,
    dependencies: [],
    required: false,
    attempts: [1],
    elapsedMs: null,
    usage: null,
    usageKind: 'fake-placeholder',
    capability: { history: false, continuable: false, reason: '', parentAttempt: 1, revision: 1 },
  })
  const row = taskRow('running')
  const turn: ConversationTurnDisplay = {
    id: 'turn-one',
    taskId: row.task.task_id,
    taskVersion: row.task.task_version,
    attempt: 1,
    revision: 1,
    order: 0,
    phase: 'running',
    elapsedMs: null,
    toolCount: 0,
    completedTools: 0,
  }
  const fixture = mountBrowserTest({
    getSubagents: async () => [child('ready-child', 'ready'), child('running-child', 'running')],
  })
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot: workbenchSnapshot(sessionScope, 1) })
      fixture.root.render(
        <SubagentDirectoryContent scope={{ scopeId: sessionScope.scopeId, generation: sessionScope.generation }} row={row} turn={turn} disabled={false} send={async () => true} visible />,
      )
    })
    await expect.poll(() => fixture.container.querySelectorAll('[aria-label="子代理目录"] [data-child-id]').length).toBe(2)
    const readyLine = fixture.container.querySelector('[data-child-id="ready-child"]')!
    expect(readyLine.getAttribute('data-status')).toBe('pending')
    expect(readyLine.querySelector('[data-slot="trace-icon"]')?.getAttribute('data-status')).toBe('pending')
    expect(readyLine.querySelector('svg')?.getAttribute('class') ?? '').not.toContain('animate-spin')
    expect(readyLine.textContent).toContain('待执行')
    const runningLine = fixture.container.querySelector('[data-child-id="running-child"]')!
    expect(runningLine.getAttribute('data-status')).toBe('running')
    expect(runningLine.querySelector('[data-slot="trace-icon"]')?.getAttribute('data-status')).toBe('running')
    expect(runningLine.querySelector('svg')?.getAttribute('class') ?? '').toContain('animate-spin')
    expect(runningLine.textContent).toContain('执行中')
  } finally {
    await fixture.dispose()
  }
})
