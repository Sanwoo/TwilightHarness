import { beforeEach, expect, test } from 'vitest'
import { toast } from 'sonner'
import { act, type ReactElement } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { defaultPreferences, type DesktopBridge, type LocalSnapshot } from '@workspace/shared/shell'
import { createSessionDraft } from '../../src/app/session-draft.ts'
import { desktopClient } from '../../src/app/clients/app.ts'
import { AppLayout } from '../../src/app/layout.tsx'
import { refreshLocalView, reloadLocalData, useLocalView } from '../../src/app/local-state.ts'
import { useStorageRecovery } from '../../src/app/storage-recovery-state.ts'
import { LocalResourcesSettings } from '../../src/settings/local-resources.tsx'
import { clickButton, localSnapshot, mountBrowserTest, settleBrowserTest } from './fixture.tsx'
import '../../src/styles/globals.css'

const initialScope = { scopeId: 'recovery-scope', generation: 'one' }
const recoveredScope = { scopeId: 'recovery-scope', generation: 'two' }
const initial = localSnapshot(initialScope, { revision: 1, sequence: 0 })
const recovered = localSnapshot(recoveredScope, { revision: 2, sequence: 2 })

const storageError = (channel = 'local:snapshot', message = '本机存储写入未确认，请重新加载本机数据。'): Error =>
  new Error(`Error invoking remote method '${channel}': StorageRecoveryError: ${message}`)

const plainError = (channel = 'local:snapshot'): Error => new Error(`Error invoking remote method '${channel}': Error: 本地操作未完成，请检查授权、文件格式、限额或磁盘后重试。`)

const baseBridge = (overrides: Partial<DesktopBridge>): Partial<DesktopBridge> => ({
  getProfile: async () => ({ id: 'default', hasApiKey: true }),
  onLocalChange: () => () => {},
  onModelCatalogChange: () => () => {},
  ...overrides,
})

const renderLayout = (fixture: ReturnType<typeof mountBrowserTest>, content = <div>工作区内容</div>): Promise<void> =>
  settleBrowserTest(() =>
    fixture.root.render(
      <MemoryRouter>
        <Routes>
          <Route element={<AppLayout />}>
            <Route index element={content} />
          </Route>
        </Routes>
      </MemoryRouter>,
    ),
  )

const waitFor = async (predicate: () => boolean, label: string): Promise<void> => {
  const deadline = Date.now() + 5000
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`等待超时：${label}`)
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 10))
    })
  }
}

beforeEach(() => {
  toast.dismiss()
})

const findRecoveryButton = (container: HTMLElement): HTMLButtonElement | undefined =>
  [...container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim() === '重新加载本机数据')

test('local resources settings only renders local speech input without storage recovery controls', async () => {
  const fixture = mountBrowserTest()
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: initial })
      fixture.root.render(<LocalResourcesSettings />)
    })
    const text = fixture.container.textContent ?? ''
    expect(text).not.toContain('本机存储与恢复')
    expect(text).not.toContain('读取本地工作区')
    expect(text).not.toContain('核对磁盘并恢复')
    expect(text).not.toContain('项目')
    expect(text).not.toContain('打开项目文件夹')
    expect(text).not.toContain('本地功能')
    expect(text).toContain('本地语音输入')
  } finally {
    await fixture.dispose()
  }
})

test('storage recovery toast recovers once with the current scope, disables while pending and clears after scope transition', async () => {
  const current = initial
  let failRead = false
  const recoverCalls: Parameters<DesktopBridge['recoverLocalStorage']>[0][] = []
  const recovery = Promise.withResolvers<LocalSnapshot>()
  const preferenceScopes: string[] = []
  const { useDraft } = createSessionDraft<{ text: string }>()
  const DraftProbe = (): ReactElement => {
    useLocalView((state) => state.snapshot?.generation)
    const draft = useDraft(initialScope, 'probe', { text: '' })
    return (
      <button type="button" onClick={() => draft.change({ text: '旧草稿' })}>
        {draft.edited ? `草稿:${draft.value.text}` : '无草稿'}
      </button>
    )
  }
  const fixture = mountBrowserTest(
    baseBridge({
      getLocalSnapshot: async () => {
        if (failRead) throw storageError()
        return current
      },
      checkLocalSequence: async () => ({ scopeId: current.scopeId, generation: current.generation, version: 1, sequence: current.sequence, resyncRequired: false }),
      loadUiPreferences: async (input) => {
        preferenceScopes.push(`${input.scopeId}:${input.generation}`)
        return { scopeId: input.scopeId, generation: input.generation, version: 1, revision: 1, preferences: defaultPreferences() }
      },
      recoverLocalStorage: async (input) => {
        recoverCalls.push(input)
        return recovery.promise
      },
    }),
  )
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: current })
      fixture.root.render(
        <MemoryRouter>
          <Routes>
            <Route element={<AppLayout />}>
              <Route index element={<DraftProbe />} />
            </Route>
          </Routes>
        </MemoryRouter>,
      )
    })
    expect(fixture.container.querySelector('.app-toast')).toBeNull()
    await clickButton('无草稿')
    expect(fixture.container.textContent).toContain('草稿:旧草稿')

    failRead = true
    await act(async () => {
      await refreshLocalView()
    })
    await settleBrowserTest()
    const toastElement = fixture.container.querySelector<HTMLElement>('[role="alert"].app-toast')
    expect(toastElement).not.toBeNull()
    expect(toastElement?.textContent).toContain('本机存储写入失败，当前更改未保存。请检查磁盘空间或权限后重试。')
    expect(toastElement?.textContent ?? '').not.toContain('DurableStore')
    expect(toastElement?.textContent ?? '').not.toContain('generation')
    expect(toastElement?.textContent ?? '').not.toContain('核对磁盘')
    const button = findRecoveryButton(fixture.container)
    expect(button).toBeDefined()
    expect(button?.disabled).toBe(false)

    await clickButton('重新加载本机数据')
    expect(recoverCalls).toEqual([{ scopeId: initialScope.scopeId, generation: initialScope.generation }])
    expect(recoverCalls).toHaveLength(1)
    expect(findRecoveryButton(fixture.container)?.disabled).toBe(true)
    const recoveringAlert = fixture.container.querySelector<HTMLElement>('[role="alert"].app-toast')
    expect(recoveringAlert?.textContent).toContain('正在重新加载…')
    expect(recoveringAlert?.querySelectorAll('[role="status"]')).toHaveLength(0)
    const recoveringMessage = recoveringAlert?.querySelector<HTMLElement>('.app-toast-message')
    expect(recoveringMessage?.title).toContain('正在重新加载…')
    expect(getComputedStyle(recoveringMessage!).whiteSpace).toBe('pre-line')
    expect(recoveringMessage!.scrollHeight).toBeLessThanOrEqual(recoveringMessage!.clientHeight + 1)
    await act(async () => {
      await reloadLocalData()
    })
    expect(recoverCalls).toHaveLength(1)

    await settleBrowserTest(() => recovery.resolve(recovered))
    await waitFor(() => useLocalView.getState().snapshot?.generation === recoveredScope.generation && !useLocalView.getState().busy, '恢复成功更新快照')
    await waitFor(() => fixture.container.querySelector('[role="alert"].app-toast') === null, '恢复成功后 toast 消失')
    expect(findRecoveryButton(fixture.container)).toBeUndefined()
    expect(useLocalView.getState().snapshot).toMatchObject({ scopeId: recoveredScope.scopeId, generation: recoveredScope.generation, revision: 2 })
    expect(useLocalView.getState().error).toBeNull()
    expect(useStorageRecovery.getState()).toMatchObject({ required: false, recovering: false, notice: null })
    expect(preferenceScopes.at(-1)).toBe(`${recoveredScope.scopeId}:${recoveredScope.generation}`)
    await settleBrowserTest()
    expect(fixture.container.textContent).toContain('无草稿')
  } finally {
    await fixture.dispose()
  }
})

test('failed storage recovery keeps the toast and snapshot, then a retry succeeds', async () => {
  let current = initial
  let failRead = false
  let failRecover = true
  const recoverCalls: Parameters<DesktopBridge['recoverLocalStorage']>[0][] = []
  const fixture = mountBrowserTest(
    baseBridge({
      getLocalSnapshot: async () => {
        if (failRead) throw storageError()
        return current
      },
      checkLocalSequence: async () => ({ scopeId: current.scopeId, generation: current.generation, version: 1, sequence: current.sequence, resyncRequired: false }),
      loadUiPreferences: async (input) => ({ scopeId: input.scopeId, generation: input.generation, version: 1, revision: 1, preferences: defaultPreferences() }),
      recoverLocalStorage: async (input) => {
        recoverCalls.push(input)
        if (failRecover) throw storageError('local:recover')
        current = recovered
        return recovered
      },
    }),
  )
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: current })
      fixture.root.render(
        <MemoryRouter>
          <Routes>
            <Route element={<AppLayout />}>
              <Route index element={<div>工作区内容</div>} />
            </Route>
          </Routes>
        </MemoryRouter>,
      )
    })
    failRead = true
    await act(async () => {
      await refreshLocalView()
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('[role="alert"].app-toast')).not.toBeNull()

    await clickButton('重新加载本机数据')
    await settleBrowserTest()
    expect(recoverCalls).toEqual([{ scopeId: initialScope.scopeId, generation: initialScope.generation }])
    expect(fixture.container.querySelector('[role="alert"].app-toast')).not.toBeNull()
    expect(findRecoveryButton(fixture.container)?.disabled).toBe(false)
    expect(useLocalView.getState().snapshot?.generation).toBe(initialScope.generation)
    expect(useLocalView.getState().error).not.toBeNull()
    expect(useStorageRecovery.getState()).toMatchObject({ required: true, recovering: false })

    failRecover = false
    await clickButton('重新加载本机数据')
    await waitFor(() => useLocalView.getState().snapshot?.generation === recoveredScope.generation && !useLocalView.getState().busy, '重试恢复成功')
    expect(recoverCalls).toHaveLength(2)
    expect(recoverCalls[1]).toEqual({ scopeId: initialScope.scopeId, generation: initialScope.generation })
    await waitFor(() => fixture.container.querySelector('[role="alert"].app-toast') === null, '重试恢复成功后 toast 消失')
    expect(useStorageRecovery.getState().required).toBe(false)
  } finally {
    await fixture.dispose()
  }
})

test('non-storage errors keep ordinary error handling without a recovery button, while arbitrary IPC storage errors show the global toast', async () => {
  const fixture = mountBrowserTest(
    baseBridge({
      getLocalSnapshot: async () => {
        throw plainError()
      },
      checkLocalSequence: async () => ({ scopeId: initialScope.scopeId, generation: initialScope.generation, version: 1, sequence: 0, resyncRequired: false }),
      loadUiPreferences: async (input) => ({ scopeId: input.scopeId, generation: input.generation, version: 1, revision: 1, preferences: defaultPreferences() }),
      setLocalPermissions: async () => {
        throw storageError('local:permissions')
      },
    }),
  )
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: initial })
      fixture.root.render(
        <MemoryRouter>
          <Routes>
            <Route element={<AppLayout />}>
              <Route index element={<div>工作区内容</div>} />
            </Route>
          </Routes>
        </MemoryRouter>,
      )
    })
    await act(async () => {
      await refreshLocalView()
    })
    await settleBrowserTest()
    expect(useLocalView.getState().error).not.toBeNull()
    expect(fixture.container.querySelector('[role="alert"].app-toast')).toBeNull()
    expect(findRecoveryButton(fixture.container)).toBeUndefined()

    await act(async () => {
      await desktopClient.setLocalPermissions({ ...initialScope, expectedRevision: 1, projectId: 'project', permissions: { fileAccess: true } }).catch((): void => {})
    })
    await settleBrowserTest()
    const toastElement = fixture.container.querySelector<HTMLElement>('[role="alert"].app-toast')
    expect(toastElement).not.toBeNull()
    expect(findRecoveryButton(fixture.container)).toBeDefined()
  } finally {
    await fixture.dispose()
  }
})

test('recovery without a snapshot never calls an invalid scope and asks for a restart', async () => {
  let recoverCalls = 0
  const fixture = mountBrowserTest(
    baseBridge({
      getLocalSnapshot: async () => {
        throw storageError()
      },
      checkLocalSequence: async () => ({ scopeId: initialScope.scopeId, generation: initialScope.generation, version: 1, sequence: 0, resyncRequired: false }),
      loadUiPreferences: async (input) => ({ scopeId: input.scopeId, generation: input.generation, version: 1, revision: 1, preferences: defaultPreferences() }),
      recoverLocalStorage: async () => {
        recoverCalls++
        return recovered
      },
    }),
  )
  try {
    await renderLayout(fixture)
    await act(async () => {
      await refreshLocalView()
    })
    await settleBrowserTest()
    expect(useLocalView.getState().snapshot).toBeNull()
    const toastElement = fixture.container.querySelector<HTMLElement>('[role="alert"].app-toast')
    expect(toastElement).not.toBeNull()
    const button = findRecoveryButton(fixture.container)
    expect(button).toBeDefined()
    await act(async () => {
      button!.click()
    })
    await settleBrowserTest()
    expect(recoverCalls).toBe(0)
    const noticeAlert = fixture.container.querySelector<HTMLElement>('[role="alert"].app-toast')
    expect(noticeAlert?.textContent).toContain('当前没有可用的本机数据，请重启应用后重试。')
    expect(noticeAlert?.querySelectorAll('[role="status"]')).toHaveLength(0)
    const noticeMessage = noticeAlert?.querySelector<HTMLElement>('.app-toast-message')
    expect(noticeMessage?.title).toContain('当前没有可用的本机数据，请重启应用后重试。')
    expect(noticeMessage!.scrollHeight).toBeLessThanOrEqual(noticeMessage!.clientHeight + 1)
    expect(useStorageRecovery.getState()).toMatchObject({ required: true, recovering: false })
  } finally {
    await fixture.dispose()
  }
})

test('storage recovery toast stays persistent until the user reloads local data', async () => {
  const fixture = mountBrowserTest(
    baseBridge({
      getProfile: async () => ({ id: 'default', hasApiKey: true }),
      getLocalSnapshot: async () => {
        throw storageError()
      },
      checkLocalSequence: async () => ({ scopeId: initialScope.scopeId, generation: initialScope.generation, version: 1, sequence: 0, resyncRequired: false }),
      loadUiPreferences: async (input) => ({ scopeId: input.scopeId, generation: input.generation, version: 1, revision: 1, preferences: defaultPreferences() }),
    }),
  )
  try {
    await renderLayout(fixture)
    await act(async () => {
      await refreshLocalView()
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('[role="alert"].app-toast')?.textContent).toContain('本机存储写入失败')
    expect(toast.getToasts().find((row) => row.id === 'storage-recovery')).toMatchObject({ duration: Infinity, dismissible: false })
  } finally {
    await fixture.dispose()
  }
})
