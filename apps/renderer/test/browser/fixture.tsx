import type { DesktopBridge, LocalSnapshot } from '@workspace/shared/shell'
import type { SpeechStatus } from '@workspace/shared/capabilities'
import type { ResourceScope, WorkbenchSnapshot } from '@workspace/shared/resources'
import { act } from 'react'
import { page } from 'vitest/browser'
import { createRoot, type Root } from 'react-dom/client'
import { clearLocalView } from '../../src/app/local-state.ts'

/** Own only React mounting and the preload/act environment; domain state stays with each test. */
export const mountBrowserTest = (
  bridge?: Partial<DesktopBridge>,
): {
  root: Root
  container: HTMLDivElement
  dispose: () => Promise<void>
} => {
  const previousBridge = Object.getOwnPropertyDescriptor(window, 'harness')
  const previousAct = Reflect.get(globalThis, 'IS_REACT_ACT_ENVIRONMENT')
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
  const harness = {
    getWindowVisible: async () => true,
    onWindowVisibility: () => (): void => {},
    onQuitPreparation: () => (): void => {},
    completeQuitPreparation: async () => {},
    getSpeechStatus: async (): Promise<SpeechStatus> => ({
      revision: 0,
      config: { source: 'huggingface', offlineDirectory: '', language: 'auto' },
      phase: 'unprepared',
      worker: 'idle',
      directory: '',
      cacheDirectory: '',
      platform: 'darwin',
      stage: '',
      completedBytes: 0,
      totalBytes: 0,
      error: null,
      assets: [],
    }),
    onSpeechChanged: () => (): void => {},
    ...bridge,
  } satisfies Partial<DesktopBridge>
  if (bridge) Object.defineProperty(window, 'harness', { value: harness, configurable: true })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  return {
    root,
    container,
    dispose: async (): Promise<void> => {
      try {
        await act(async (): Promise<void> => {
          root.unmount()
        })
      } finally {
        clearLocalView()
        container.remove()
        if (previousBridge) Object.defineProperty(window, 'harness', previousBridge)
        else Reflect.deleteProperty(window, 'harness')
        if (previousAct === undefined) Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT')
        else Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', previousAct)
      }
    },
  }
}

export const localSnapshot = (scope: Pick<LocalSnapshot, 'scopeId' | 'generation'>, overrides: Partial<LocalSnapshot> = {}): LocalSnapshot => ({
  scopeId: scope.scopeId,
  generation: scope.generation,
  version: 1,
  revision: 1,
  sequence: 0,
  projects: [],
  protectedStorage: false,
  models: { providers: [], selection: null },
  executionSettings: { revision: 1, settings: { maxActiveSubagents: 8, maxDepth: 1 } },
  ...overrides,
})

export const workbenchSnapshot = (scope: ResourceScope, revision: number): WorkbenchSnapshot => ({
  scopeId: scope.scopeId,
  generation: scope.generation,
  revision,
  connected: true,
  sessions: { revision: 1, sort: 'recent', entries: [] },
  projects: [],
  projectAccess: { [scope.projectId]: 'a'.repeat(64) },
  control: null,
  localTasks: [{ taskId: scope.taskId, projectId: scope.projectId, version: 1, revision, sequence: revision, phase: 'running', owner: 'owner' }],
})

const delayBrowserTest = (milliseconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, milliseconds))

/** Flush both the React effect that reads IPC and Query's subsequent observer notification. */
export const settleBrowserTest = async (operation: () => void = () => {}): Promise<void> => {
  await act(async () => {
    operation()
    await delayBrowserTest(0)
  })
  await act(async () => {
    await delayBrowserTest(0)
  })
}

export const clickButton = async (name: string | RegExp): Promise<void> => {
  await act(async () => {
    await page.getByRole('button', { name, ...(typeof name === 'string' ? { exact: true } : {}) }).click()
  })
  await settleBrowserTest()
}
