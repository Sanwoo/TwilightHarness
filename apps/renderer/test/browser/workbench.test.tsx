import { type DesktopBridge } from '@workspace/shared/shell'
import { type TaskStream, type WorkbenchDetails, type WorkbenchSnapshot } from '@workspace/shared/resources'
import { act, type ReactElement } from 'react'
import { type Root } from 'react-dom/client'
import { expect, test } from 'vitest'
import { useTaskStream } from '../../src/workbench/execution/use-task-stream.ts'
import { clearWorkbench, refreshWorkbench, useWorkbench } from '../../src/workbench/workbench-state.ts'
import { mountBrowserTest } from './fixture.tsx'

const scope = { scopeId: 'workbench-scope', generation: 'generation' }
const snapshot = (revision = 1, access = 'a'): WorkbenchSnapshot => ({
  ...scope,
  revision,
  connected: true,
  sessions: { revision: 1, sort: 'recent', projectSorts: {}, entries: [] },
  projects: [{ id: 'project', name: 'Project' }],
  projectAccess: { project: access.repeat(64) },
  control: null,
  localTasks: [],
})
const settle = async (operation: () => void): Promise<void> => {
  await act(async (): Promise<void> => {
    operation()
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
  })
}
const withWorkbench = async (bridge: Partial<DesktopBridge>, run: (root: Root, container: HTMLDivElement) => Promise<void>): Promise<void> => {
  const { root, container, dispose } = mountBrowserTest(bridge)
  clearWorkbench()
  try {
    await run(root, container)
  } finally {
    await dispose()
  }
}

test('workbench discards details after failed authority revalidation and ignores a cleared generation response', async (): Promise<void> => {
  const reads: ReturnType<typeof Promise.withResolvers<WorkbenchSnapshot>>[] = []
  const details: ReturnType<typeof Promise.withResolvers<WorkbenchDetails>>[] = []
  await withWorkbench(
    {
      getWorkbenchSnapshot: () => {
        const read = Promise.withResolvers<WorkbenchSnapshot>()
        reads.push(read)
        return read.promise
      },
      getWorkbenchDetails: () => {
        const read = Promise.withResolvers<WorkbenchDetails>()
        details.push(read)
        return read.promise
      },
    },
    async (): Promise<void> => {
      const first = refreshWorkbench(scope)
      reads[0]!.resolve(snapshot())
      await expect.poll(() => details.length).toBe(1)
      details[0]!.resolve({ ...scope, projectId: 'project', taskId: null, pi: [] })
      await first
      const revoked = refreshWorkbench(scope, 'notice')
      reads[1]!.resolve(snapshot(2, 'b'))
      await expect.poll(() => details.length).toBe(2)
      details[1]!.reject(new Error('revoked'))
      await revoked
      expect(useWorkbench.getState().details).toBeNull()
      expect(useWorkbench.getState().snapshot!.connected).toBe(false)
      const retired = refreshWorkbench(scope)
      clearWorkbench()
      await retired
      reads[2]!.resolve(snapshot(3))
      await settle((): void => {})
      expect(useWorkbench.getState().snapshot).toBeNull()
      expect(useWorkbench.getState().details).toBeNull()
    },
  )
})

test('task stream previews wait for committed records and ignore replaced access', async (): Promise<void> => {
  const reads: ReturnType<typeof Promise.withResolvers<TaskStream>>[] = []
  const snapshots: ReturnType<typeof Promise.withResolvers<WorkbenchSnapshot>>[] = []
  const notices = new Set<() => void>()
  const preview: NonNullable<TaskStream> = { runId: 'run', requestId: 'request', text: 'stream preview', truncated: false, committedId: null }
  const View = ({ access = 'a', generation = scope.generation }: { access?: string; generation?: string }): ReactElement => {
    const { stream } = useTaskStream({ scope: { ...scope, generation }, projectId: 'project', taskId: 'task', version: 1, access, enabled: true })
    return <span>{stream?.text ?? 'no preview'}</span>
  }
  await withWorkbench(
    {
      getTaskStream: () => {
        const read = Promise.withResolvers<TaskStream>()
        reads.push(read)
        return read.promise
      },
      onTaskStream: (input, listener) => {
        const notify = (): void => listener({ ...input, subscriptionId: 'subscription', sequence: 1 })
        notices.add(notify)
        return (): void => {
          notices.delete(notify)
        }
      },
      getWorkbenchSnapshot: () => {
        const read = Promise.withResolvers<WorkbenchSnapshot>()
        snapshots.push(read)
        return read.promise
      },
    },
    async (root, container): Promise<void> => {
      await settle(() => root.render(<View />))
      await settle(() => reads[0]!.resolve(null))
      await settle(() => notices.forEach((notice) => notice()))
      await settle(() => reads[1]!.resolve(preview))
      expect(snapshots).toHaveLength(1)
      expect(container.textContent).not.toContain(preview.text)
      await settle(() => snapshots[0]!.resolve({ ...snapshot(), projects: [] }))
      await expect.poll(() => container.textContent).toContain(preview.text)
      await settle(() => notices.forEach((notice) => notice()))
      await settle(() => reads[2]!.resolve(null))
      expect(snapshots).toHaveLength(2)
      expect(container.textContent).toContain(preview.text)
      await settle(() => snapshots[1]!.resolve({ ...snapshot(2), projects: [] }))
      await expect.poll(() => container.textContent).not.toContain(preview.text)
      await settle(() => notices.forEach((notice) => notice()))
      await settle(() => root.render(<View access="b" />))
      expect(reads).toHaveLength(5)
      await settle(() => reads[3]!.resolve({ ...preview, text: 'retired access' }))
      await settle(() => reads[4]!.resolve(null))
      expect(container.textContent).not.toContain('retired access')
      await settle(() => notices.forEach((notice) => notice()))
      await settle(() => root.render(<View access="b" generation="replacement" />))
      expect(reads).toHaveLength(7)
      await settle(() => reads[5]!.resolve({ ...preview, text: 'retired generation' }))
      await settle(() => reads[6]!.resolve(null))
      expect(container.textContent).not.toContain('retired generation')
      await settle(() => root.render(null))
      expect(notices.size).toBe(0)
    },
  )
})

test('task stream subscriptions stay stable across re-renders with unchanged inputs', async (): Promise<void> => {
  let subscribes = 0
  let unsubscribes = 0
  const View = ({ tick }: { tick: number }): ReactElement => {
    const { stream } = useTaskStream({ scope: { ...scope }, projectId: 'project', taskId: 'task', version: 1, access: 'a', enabled: true })
    return (
      <span>
        {tick}:{stream?.text ?? 'no preview'}
      </span>
    )
  }
  await withWorkbench(
    {
      getTaskStream: async () => null,
      onTaskStream: () => {
        subscribes++
        return (): void => {
          unsubscribes++
        }
      },
    },
    async (root): Promise<void> => {
      await settle(() => root.render(<View tick={0} />))
      expect(subscribes).toBe(1)
      await settle(() => root.render(<View tick={1} />))
      await settle(() => root.render(<View tick={2} />))
      expect(subscribes).toBe(1)
      expect(unsubscribes).toBe(0)
    },
  )
  expect(unsubscribes).toBe(1)
})
