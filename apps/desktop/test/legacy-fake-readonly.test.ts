import assert from 'node:assert/strict'
import { test } from 'node:test'
import { jobMethods, type JobListRequest } from '@workspace/shared/capabilities'
import { createFakeIpcMain, createFakeWindow, loadMainIpcBundle } from './fixtures/authorization.ts'

test('job cancellation rejects fake sessions in product composition and remains available in the test harness', async (): Promise<void> => {
  const { handlers, ipcMain } = createFakeIpcMain()
  const module = await loadMainIpcBundle('automation/jobs/job-ipc.ts', { ipcMain })
  const registerJobIpc = module.registerJobIpc as (controller: unknown, window: unknown, url: string) => () => void
  const { window, event } = createFakeWindow()
  const url = 'file:///app/index.html'
  const scope = { scopeId: 'scope', generation: 'generation' }
  const request: JobListRequest = { ...scope, projectId: 'project', conversationId: 'conversation' }
  const job = {
    id: 'job-1',
    owner: 'owner',
    kind: 'bash',
    label: 'Fake job',
    source: { projectId: 'project', conversationId: 'conversation', taskId: 'task', taskVersion: 1, toolId: 'tool-1' },
    status: 'running' as const,
    delivery: 'quiet' as const,
    startedAt: 1,
    output: { earliest: 0, total: 0 },
  }
  let cancelled = 0
  const cancelReasons: string[] = []
  const resources = {
    assertScope: (): void => {},
    executionPolicy: { allowFakeModel: false },
    projectSnapshot: () => ({ id: 'project' }),
    conversations: { identities: () => [{ id: 'conversation', projectId: 'project' }] },
    jobs: {
      list: () => [job],
      cancel: async (_id: string, _owner: string, reason: string): Promise<'requested'> => {
        cancelled++
        cancelReasons.push(reason)
        return 'requested'
      },
      get: () => job,
    },
    findTask: (): { taskId: string; children: []; agent: { mode: 'fake' } } | undefined => ({ taskId: 'task', children: [], agent: { mode: 'fake' } }),
    readTaskVersion: (): never => {
      throw new Error('Historical task version unavailable')
    },
  }
  const controllerFor = (executionPolicy: { allowFakeModel: boolean }) => ({
    use: async <T>(operation: (value: typeof resources) => T | Promise<T>): Promise<T> => operation({ ...resources, executionPolicy }),
  })
  const disposeProduct = registerJobIpc(controllerFor({ allowFakeModel: false }), window, url)
  const handler = handlers.get(jobMethods.cancelJob.channel)!
  try {
    await assert.rejects(handler(event, { ...request, jobId: job.id }), /演示会话仅用于开发与测试/)
    assert.equal(cancelled, 0)
  } finally {
    disposeProduct()
  }
  const disposeHarness = registerJobIpc(controllerFor({ allowFakeModel: true }), window, url)
  try {
    const harnessHandler = handlers.get(jobMethods.cancelJob.channel)!
    const result = await harnessHandler(event, { ...request, jobId: job.id })
    assert.equal(cancelled, 1)
    assert.equal((result as { outcome: string }).outcome, 'requested')
  } finally {
    disposeHarness()
  }
  const disposeOrphan = registerJobIpc(
    { use: async <T>(operation: (value: typeof resources) => T | Promise<T>): Promise<T> => operation({ ...resources, executionPolicy: { allowFakeModel: false }, findTask: () => undefined }) },
    window,
    url,
  )
  try {
    const orphanHandler = handlers.get(jobMethods.cancelJob.channel)!
    const result = await orphanHandler(event, { ...request, jobId: job.id })
    assert.equal(cancelled, 2)
    assert.equal((result as { outcome: string }).outcome, 'requested')
  } finally {
    disposeOrphan()
  }
  assert.deepEqual(cancelReasons, ['用户请求取消', '用户请求取消'])
})
