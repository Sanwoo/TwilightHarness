import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { WorktreeBinding } from '@workspace/shared/sessions'
import type { TaskState } from '@workspace/shared/tasks'
import { createScheduleMaintenance } from '../src/automation/schedules/schedule-maintenance.ts'
import { createTrustedRecorder } from './fixtures/authorization.ts'
import { openScheduleProfileFixture } from './fixtures/schedule-profile.ts'
import { createTestProject } from './fixtures/projects.ts'

const settle = async (check: () => boolean): Promise<void> => {
  for (let attempt = 0; attempt < 400; attempt++) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
  assert.fail('schedule worktree did not settle')
}

const launchWorktreeSchedule = async (context: TestContext) => {
  const f = await openScheduleProfileFixture(context)
  const bindings = new Map<string, WorktreeBinding>()
  const removeCalls: string[] = []
  let removal: { removed: boolean; reason?: string } = { removed: true }
  f.resources.worktrees = {
    prepare: async (taskId, request) => {
      if (typeof request === 'string') throw new Error('Unexpected worktree request')
      const binding: WorktreeBinding = {
        repositoryRoot: request.repository,
        path: join(request.repository, '.agents/worktrees/dsh-test'),
        branch: 'dsh-test',
        baseCommit: 'a'.repeat(40),
        originalDirectory: request.repository,
        gitCommonDir: join(request.repository, '.git'),
        gitDirectory: join(request.repository, '.git/worktrees/dsh-test'),
      }
      bindings.set(taskId, binding)
      return {
        approval: { operation: '创建并进入 Worktree', target: binding.path, scope: 'test', permissions: ['file:write', 'process:execute'], reason: 'test' },
        execute: async () => {
          const conversation = f.resources.conversations.find(taskId)
          if (!conversation) throw new Error('Conversation missing before worktree execute')
          await f.resources.conversations.update(conversation.id, (state) => ({ ...state, worktree: binding, cwd: binding.path }))
          return binding
        },
      }
    },
    inspect: async (taskId) => {
      const binding = bindings.get(taskId)
      return binding ? { cwd: binding.path, worktree: binding, status: 'ready', message: '' } : { cwd: null, worktree: null, status: 'none', message: '' }
    },
    leave: async (taskId) => {
      const binding = bindings.get(taskId)
      return { cwd: binding?.originalDirectory ?? null, worktree: binding ?? null, status: binding ? 'ready' : 'none', message: '' }
    },
    remove: async (taskId) => {
      removeCalls.push(taskId)
      if (removal.removed) bindings.delete(taskId)
      return removal
    },
  }
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) } as never
  const { requests, trusted } = createTrustedRecorder(() => true)
  const { createScheduleGuarded, reconfirmScheduleGuarded } = await import('../src/app/privileged-actions/index.ts')
  const record = await createScheduleGuarded(
    controller,
    trusted,
    {
      ...f.resources.scope,
      projectId: f.project.id,
      target: { kind: 'new-session', model: f.model, worktree: { repository: f.folder, from: 'HEAD' }, executionPolicy: { permissionPreset: 'workspace-write', approvalPolicy: 'never' } },
      request: { title: 'Recurring worktree', prompt: 'Work in worktree', every_seconds: 60 },
    },
    { allowFakeModel: true },
  )
  const detail = requests.at(-1)?.detail ?? ''
  assert.match(detail, /7 天后后台仅尝试安全清理/)
  assert.match(detail, /周期日程也可设置 Worktree/)
  f.setNow(Date.parse('2026-01-01T00:01:00.000Z'))
  f.schedules.requestDrive()
  await settle(() => (f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === record.id)?.runs.length ?? 0) === 1)
  const task = f.schedules.list({ projectId: f.project.id }).tasks.find((row) => row.record.id === record.id)!
  assert.equal(task.runs[0]!.status, 'launched')
  const runTaskId = task.runs[0]!.taskId!
  const conversation = f.resources.conversations.find(runTaskId)!
  assert.ok(conversation.worktree)
  await f.resources.updateTask(runTaskId, (saved) => ({ ...saved, phase: 'completed' }))
  await f.resources.conversations.update(conversation.id, (current) => ({ ...current, turns: current.turns.map((turn) => ({ ...turn, status: 'completed' as const })) }))
  const approvalPolicy = conversation.approvalPolicies?.findLast((row) => row.sessionId === conversation.id)
  assert.ok(approvalPolicy)
  assert.equal(approvalPolicy.preset, 'workspace-write')
  assert.equal(approvalPolicy.policy, 'never')
  assert.equal(task.status, 'active', 'recurring worktree schedule stays active for the next occurrence')
  assert.ok(task.record.scheduledAt > '2026-01-01T00:01:00.000Z')
  const historyRecords = await f.resources.schedules!.listRuns({ projectId: f.project.id, limit: 10 })
  const runRecord = historyRecords.records.find((entry) => entry.scheduleId === record.id)!
  assert.equal(runRecord.status, 'launched')
  const paused = await f.schedules.pause({ projectId: f.project.id }, record.id)
  const pausedTask = f.schedules.list({ projectId: f.project.id }).tasks.find((row) => row.record.id === record.id)!
  const reconfirmed = await reconfirmScheduleGuarded(
    controller,
    trusted,
    { ...f.resources.scope, projectId: f.project.id, request: { id: record.id, expected: { record: pausedTask.record, target: pausedTask.target } } },
    { allowFakeModel: true },
  )
  assert.equal(reconfirmed.id, paused.id)
  assert.match(requests.at(-1)?.detail ?? '', /Worktree：/)
  const restoredTask = f.schedules.list({ projectId: f.project.id }).tasks.find((row) => row.record.id === record.id)!
  assert.equal(restoredTask.status, 'active')
  assert.equal(restoredTask.target.kind === 'new-session' ? restoredTask.target.worktree?.repository : undefined, f.folder)
  assert.equal(restoredTask.target.kind === 'new-session' ? restoredTask.target.executionPolicy?.permissionPreset : undefined, 'workspace-write')
  assert.equal(restoredTask.target.kind === 'new-session' ? restoredTask.target.worktree?.cleanupAfterDays : undefined, undefined)
  f.setNow(Date.parse('2026-01-01T00:02:00.000Z'))
  assert.equal(runRecord.taskId, runTaskId)
  assert.equal(runRecord.worktree?.path, join(f.folder, '.agents/worktrees/dsh-test'))
  assert.equal(runRecord.worktree?.branch, 'dsh-test')
  assert.equal(runRecord.worktree?.cleanupAfterDays, 7)
  const maintenance = createScheduleMaintenance(
    {
      revision: f.resources.revision,
      scope: f.resources.scope,
      conversations: f.resources.conversations,
      findTask: f.resources.findTask,
      worktrees: f.resources.worktrees!,
      taskControl: f.resources.taskControl,
      schedules: f.schedules,
    },
    { clock: f.clock, report: () => {} },
  )
  context.after(() => maintenance.dispose())
  return { f, record, runTaskId, runRecord, removeCalls, bindings, maintenance, setRemoval: (value: { removed: boolean; reason?: string }) => (removal = value), controller, trusted, requests }
}

const addConversationHead = async (run: Awaited<ReturnType<typeof launchWorktreeSchedule>>, taskId: string, phase: TaskState['phase']): Promise<void> => {
  const resources = run.f.resources
  const conversation = resources.conversations.find(run.runTaskId)!
  const rootTask = resources.readTask(run.runTaskId)
  await resources.createTask({
    ...resources.scope,
    expectedRevision: resources.revision(),
    projectId: run.f.project.id,
    taskId,
    control: { project_version: resources.revision(), question_id: null, in_flight: false, receipts: [] },
  })
  await resources.updateTask(taskId, (saved) => ({
    ...saved,
    phase,
    ...(rootTask.authorization ? { authorization: structuredClone(rootTask.authorization) } : {}),
    ...(rootTask.agent ? { agent: structuredClone(rootTask.agent) } : {}),
  }))
  const template = conversation.turns[0]!
  await resources.conversations.update(conversation.id, (saved) => ({
    ...saved,
    latestTaskId: taskId,
    turns: [
      ...saved.turns,
      {
        ...structuredClone(template),
        id: `turn-${taskId}`,
        requestId: `request-${taskId}`,
        taskId,
        status: 'processing' as const,
        submittedTaskId: taskId,
        submittedTaskVersion: 1,
        previousTaskId: run.runTaskId,
        revision: 1,
        step: { taskId, version: 1, attempt: 1 },
        notice: '',
      },
    ],
  }))
}

const appendWaitingTurn = async (run: Awaited<ReturnType<typeof launchWorktreeSchedule>>, submittedTaskId: string): Promise<void> => {
  const resources = run.f.resources
  const conversation = resources.conversations.find(run.runTaskId)!
  const template = conversation.turns[0]!
  const { taskId: _taskId, step: _step, claimedAt: _claimedAt, consumedAt: _consumedAt, ...pendingBase } = structuredClone(template)
  await resources.conversations.update(conversation.id, (saved) => ({
    ...saved,
    turns: [
      ...saved.turns,
      {
        ...pendingBase,
        id: `turn-${submittedTaskId}-waiting`,
        requestId: `request-${submittedTaskId}-waiting`,
        target: 'next-turn' as const,
        status: 'waiting' as const,
        submittedTaskId,
        submittedTaskVersion: 1,
        previousTaskId: submittedTaskId,
        revision: 1,
        notice: '',
      },
    ],
  }))
}

const latestHistory = async (f: Awaited<ReturnType<typeof openScheduleProfileFixture>>, runId: string) => {
  const page = await f.resources.schedules!.listRuns({ projectId: f.project.id, limit: 50 })
  return page.records.find((record) => record.runId === runId)!
}

test('recurring worktree schedule launches per occurrence with history snapshot and background maintenance safely removes it', async (context) => {
  const f = await launchWorktreeSchedule(context)
  // Not due yet: no cleanup attempt is made before cleanupAfterDays elapses.
  f.f.setNow(Date.parse('2026-01-02T00:01:00.000Z'))
  await f.maintenance.run()
  assert.equal(f.removeCalls.length, 0)
  assert.equal((await latestHistory(f.f, f.runRecord.runId)).worktreeCleanupState, undefined)
  // After the default 7 days, the clean worktree is removed and marked once.
  f.f.setNow(Date.parse('2026-01-08T00:01:00.000Z'))
  await f.maintenance.run()
  assert.deepEqual(f.removeCalls, [f.runTaskId])
  const removed = await latestHistory(f.f, f.runRecord.runId)
  assert.equal(removed.worktreeCleanupState, 'removed')
  assert.equal(removed.worktreeCleanupReason, undefined)
  assert.ok(removed.worktreeCleanupCheckedAt)
  await f.maintenance.run()
  assert.deepEqual(f.removeCalls, [f.runTaskId], 'removed history is not retried')
})

test('blocked worktree cleanup records reason and retries only after a day, and missing result tasks stay retained', async (context) => {
  const f = await launchWorktreeSchedule(context)
  f.setRemoval({ removed: false, reason: 'Worktree 存在未提交文件，已保留现场。' })
  const dueAt = Date.parse('2026-01-08T00:01:00.000Z')
  f.f.setNow(dueAt)
  await f.maintenance.run()
  assert.equal(f.removeCalls.length, 1)
  const blocked = await latestHistory(f.f, f.runRecord.runId)
  assert.equal(blocked.worktreeCleanupState, 'blocked')
  assert.match(blocked.worktreeCleanupReason ?? '', /未提交文件/)
  await f.maintenance.run()
  assert.equal(f.removeCalls.length, 1, 'blocked records are not retried within 24 hours')
  f.f.setNow(dueAt + 25 * 60 * 60 * 1000)
  f.setRemoval({ removed: true })
  await f.maintenance.run()
  assert.equal(f.removeCalls.length, 2)
  assert.equal((await latestHistory(f.f, f.runRecord.runId)).worktreeCleanupState, 'removed')

  // A missing result task cannot be verified by remove(), so it is recorded blocked without calling Git.
  const f2 = await launchWorktreeSchedule(context)
  let calls = 0
  const realRemove = f2.f.resources.worktrees!.remove
  f2.f.resources.worktrees!.remove = async (taskId, signal) => {
    calls++
    return realRemove(taskId, signal)
  }
  const alwaysMissing = f2.f.resources.findTask
  const maintenance = createScheduleMaintenance(
    {
      revision: f2.f.resources.revision,
      scope: f2.f.resources.scope,
      conversations: f2.f.resources.conversations,
      findTask: (id) => (id === f2.runTaskId ? undefined : alwaysMissing(id)),
      worktrees: f2.f.resources.worktrees!,
      taskControl: f2.f.resources.taskControl,
      schedules: f2.f.schedules,
    },
    { clock: f2.f.clock, report: () => {} },
  )
  context.after(() => maintenance.dispose())
  f2.f.setNow(Date.parse('2026-01-08T00:01:00.000Z'))
  await maintenance.run()
  assert.equal(calls, 0)
  const missing = await f2.f.resources.schedules!.listRuns({ projectId: f2.f.project.id, limit: 50 })
  const missingRecord = missing.records.find((entry) => entry.runId === f2.runRecord.runId)!
  assert.equal(missingRecord.worktreeCleanupState, 'blocked')
  assert.match(missingRecord.worktreeCleanupReason ?? '', /任务或会话已不存在/)
})

test('maintenance reconciles missing worktree bindings as removed while pending-only records remain blocked', async (context) => {
  const f = await launchWorktreeSchedule(context)
  const conversation = f.f.resources.conversations.find(f.runTaskId)!
  const binding = conversation.worktree!
  await f.f.resources.conversations.update(conversation.id, (saved) => {
    const next = { ...saved, cwd: binding.originalDirectory }
    delete next.worktree
    delete next.pendingWorktree
    return next
  })
  f.f.setNow(Date.parse('2026-01-08T00:01:00.000Z'))
  await f.maintenance.run()
  assert.equal(f.removeCalls.length, 0, 'no Git removal is attempted when both bindings are already absent')
  const reconciled = await latestHistory(f.f, f.runRecord.runId)
  assert.equal(reconciled.worktreeCleanupState, 'removed')
  assert.equal(reconciled.worktreeCleanupReason, undefined)
  assert.ok(reconciled.worktreeCleanupCheckedAt)

  const f2 = await launchWorktreeSchedule(context)
  const pendingConversation = f2.f.resources.conversations.find(f2.runTaskId)!
  await f2.f.resources.conversations.update(pendingConversation.id, (saved) => {
    const next = { ...saved, pendingWorktree: { repository: f2.f.folder, from: 'HEAD' } }
    delete next.worktree
    return next
  })
  f2.setRemoval({ removed: false, reason: 'Worktree 尚未创建成功，未清理。' })
  f2.f.setNow(Date.parse('2026-01-08T00:01:00.000Z'))
  await f2.maintenance.run()
  assert.equal(f2.removeCalls.length, 1)
  const blocked = await latestHistory(f2.f, f2.runRecord.runId)
  assert.equal(blocked.worktreeCleanupState, 'blocked')
  assert.match(blocked.worktreeCleanupReason ?? '', /尚未创建成功/)
})

test('background maintenance and guarded cleanup block historical T1 records while newer T2 turns are active, waiting, pending or terminal', async (context) => {
  const run = await launchWorktreeSchedule(context)
  const { cleanupScheduleWorktreeGuarded } = await import('../src/app/privileged-actions/index.ts')
  const secondTaskId = 'schedule-second-task'
  await addConversationHead(run, secondTaskId, 'running')
  const input = { ...run.f.resources.scope, projectId: run.f.project.id, runId: run.runRecord.runId }
  run.f.setNow(Date.parse('2026-01-08T00:01:00.000Z'))
  await run.maintenance.run()
  assert.equal(run.removeCalls.length, 0)
  let blocked = await latestHistory(run.f, run.runRecord.runId)
  assert.equal(blocked.worktreeCleanupState, 'blocked')
  assert.match(blocked.worktreeCleanupReason ?? '', /不是会话最新任务/)
  const requestsBefore = run.requests.length
  assert.equal(await cleanupScheduleWorktreeGuarded(run.controller, run.trusted, input), false)
  assert.equal(run.requests.length, requestsBefore)
  assert.equal(run.removeCalls.length, 0)
  blocked = await latestHistory(run.f, run.runRecord.runId)
  assert.equal(blocked.worktreeCleanupState, 'blocked')
  assert.match(blocked.worktreeCleanupReason ?? '', /不是会话最新任务/)

  const resources = run.f.resources
  await resources.updateTask(secondTaskId, (saved) => ({ ...saved, phase: 'waiting' }))
  assert.equal(await cleanupScheduleWorktreeGuarded(run.controller, run.trusted, input), false)
  assert.equal(run.requests.length, requestsBefore)
  assert.equal(run.removeCalls.length, 0)

  await resources.updateTask(secondTaskId, (saved) => ({ ...saved, phase: 'completed' }))
  const conversation = resources.conversations.find(run.runTaskId)!
  await resources.conversations.update(conversation.id, (saved) => ({
    ...saved,
    turns: saved.turns.map((turn) => (turn.taskId === secondTaskId ? { ...turn, status: 'completed' as const } : turn)),
  }))
  await appendWaitingTurn(run, secondTaskId)
  assert.equal(await cleanupScheduleWorktreeGuarded(run.controller, run.trusted, input), false)
  assert.equal(run.removeCalls.length, 0)
  run.f.setNow(Date.parse('2026-01-09T02:01:00.000Z'))
  await run.maintenance.run()
  assert.equal(run.removeCalls.length, 0)

  const pending = resources.conversations.find(run.runTaskId)!
  await resources.conversations.update(pending.id, (saved) => ({
    ...saved,
    turns: saved.turns.filter((turn) => turn.id !== `turn-${secondTaskId}-waiting`),
  }))
  assert.equal(await cleanupScheduleWorktreeGuarded(run.controller, run.trusted, input), false)
  assert.equal(run.requests.length, requestsBefore)
  assert.equal(run.removeCalls.length, 0)
  blocked = await latestHistory(run.f, run.runRecord.runId)
  assert.equal(blocked.worktreeCleanupState, 'blocked')
  assert.match(blocked.worktreeCleanupReason ?? '', /不是会话最新任务/)
})

test('maintenance and guarded cleanup block pending inputs before advancing the conversation head', async (context) => {
  const run = await launchWorktreeSchedule(context)
  const { cleanupScheduleWorktreeGuarded } = await import('../src/app/privileged-actions/index.ts')
  await appendWaitingTurn(run, run.runTaskId)
  run.f.setNow(Date.parse('2026-01-08T00:01:00.000Z'))
  await run.maintenance.run()
  assert.equal(run.removeCalls.length, 0)
  const blocked = await latestHistory(run.f, run.runRecord.runId)
  assert.equal(blocked.worktreeCleanupState, 'blocked')
  assert.match(blocked.worktreeCleanupReason ?? '', /待执行输入/)
  const requestsBefore = run.requests.length
  assert.equal(await cleanupScheduleWorktreeGuarded(run.controller, run.trusted, { ...run.f.resources.scope, projectId: run.f.project.id, runId: run.runRecord.runId }), false)
  assert.equal(run.requests.length, requestsBefore)
  assert.equal(run.removeCalls.length, 0)
  const guardedBlocked = await latestHistory(run.f, run.runRecord.runId)
  assert.equal(guardedBlocked.worktreeCleanupState, 'blocked')
  assert.match(guardedBlocked.worktreeCleanupReason ?? '', /待执行输入/)
})

test('background maintenance fails closed when task control is unavailable', async (context) => {
  const run = await launchWorktreeSchedule(context)
  const maintenance = createScheduleMaintenance(
    {
      revision: run.f.resources.revision,
      scope: run.f.resources.scope,
      conversations: run.f.resources.conversations,
      findTask: run.f.resources.findTask,
      worktrees: run.f.resources.worktrees!,
      taskControl: undefined,
      schedules: run.f.schedules,
    },
    { clock: run.f.clock, report: () => {} },
  )
  context.after(() => maintenance.dispose())
  run.f.setNow(Date.parse('2026-01-08T00:01:00.000Z'))
  await maintenance.run()
  assert.equal(run.removeCalls.length, 0)
  const blocked = await latestHistory(run.f, run.runRecord.runId)
  assert.equal(blocked.worktreeCleanupState, 'blocked')
  assert.match(blocked.worktreeCleanupReason ?? '', /任务维护不可用/)
})

test('guarded cleanup reconciles absent bindings without confirmation and blocks pending-only bindings', async (context) => {
  const { cleanupScheduleWorktreeGuarded } = await import('../src/app/privileged-actions/index.ts')
  const f = await launchWorktreeSchedule(context)
  const conversation = f.f.resources.conversations.find(f.runTaskId)!
  const binding = conversation.worktree!
  await f.f.resources.conversations.update(conversation.id, (saved) => {
    const next = { ...saved, cwd: binding.originalDirectory }
    delete next.worktree
    delete next.pendingWorktree
    return next
  })
  const baseInput = { ...f.f.resources.scope, projectId: f.f.project.id, runId: f.runRecord.runId }
  const beforeRequests = f.requests.length
  assert.equal(await cleanupScheduleWorktreeGuarded(f.controller, f.trusted, baseInput), true)
  assert.equal(f.requests.length, beforeRequests, 'reconciliation does not require native confirmation')
  assert.equal(f.removeCalls.length, 0)
  const reconciled = await latestHistory(f.f, f.runRecord.runId)
  assert.equal(reconciled.worktreeCleanupState, 'removed')

  const f2 = await launchWorktreeSchedule(context)
  const pendingConversation = f2.f.resources.conversations.find(f2.runTaskId)!
  await f2.f.resources.conversations.update(pendingConversation.id, (saved) => {
    const next = { ...saved, pendingWorktree: { repository: f2.f.folder, from: 'HEAD' } }
    delete next.worktree
    return next
  })
  const beforePendingRequests = f2.requests.length
  assert.equal(await cleanupScheduleWorktreeGuarded(f2.controller, f2.trusted, { ...f2.f.resources.scope, projectId: f2.f.project.id, runId: f2.runRecord.runId }), false)
  assert.equal(f2.requests.length, beforePendingRequests)
  assert.equal(f2.removeCalls.length, 0)
  const blocked = await latestHistory(f2.f, f2.runRecord.runId)
  assert.equal(blocked.worktreeCleanupState, 'blocked')
  assert.match(blocked.worktreeCleanupReason ?? '', /绑定不存在/)
})

test('guarded worktree cleanup confirms context, updates history reason on block and rejects drift', async (context) => {
  const f = await launchWorktreeSchedule(context)
  const { cleanupScheduleWorktreeGuarded } = await import('../src/app/privileged-actions/index.ts')
  const baseInput = { ...f.f.resources.scope, projectId: f.f.project.id, runId: f.runRecord.runId }
  const result = await cleanupScheduleWorktreeGuarded(f.controller, f.trusted, baseInput)
  assert.equal(result, true)
  assert.match(f.requests.at(-1)?.title ?? '', /清理日程 Worktree/)
  const detail = f.requests.at(-1)?.detail ?? ''
  assert.match(detail, /dsh-test/)
  assert.match(detail, /\.agents[\\/]+worktrees[\\/]+dsh-test/)
  assert.match(detail, /仅清理任务已终态/)
  assert.equal(f.removeCalls.length, 1)
  const removed = await latestHistory(f.f, f.runRecord.runId)
  assert.equal(removed.worktreeCleanupState, 'removed')

  const f2 = await launchWorktreeSchedule(context)
  f2.setRemoval({ removed: false, reason: '分支尚未合并，保留现场。' })
  const blockedInput = { ...f2.f.resources.scope, projectId: f2.f.project.id, runId: f2.runRecord.runId }
  const blockedResult = await cleanupScheduleWorktreeGuarded(f2.controller, f2.trusted, blockedInput)
  assert.equal(blockedResult, false)
  const blocked = await latestHistory(f2.f, f2.runRecord.runId)
  assert.equal(blocked.worktreeCleanupState, 'blocked')
  assert.equal(blocked.worktreeCleanupReason, '分支尚未合并，保留现场。')

  // Task state drift during the confirmation dialog rejects before removal.
  const beforeCalls = f2.removeCalls.length
  await assert.rejects(
    cleanupScheduleWorktreeGuarded(
      f2.controller,
      {
        confirm: async () => {
          const task = f2.f.resources.findTask(f2.runTaskId)!
          await f2.f.resources.updateTask(task.taskId, (saved) => ({ ...saved, phase: 'cancelled' }))
          return true
        },
      },
      blockedInput,
    ),
    /已变化/,
  )
  assert.equal(f2.removeCalls.length, beforeCalls)
})

test('guarded cleanup rejects revoked project file access before confirmation', async (context) => {
  const f = await launchWorktreeSchedule(context)
  const { cleanupScheduleWorktreeGuarded } = await import('../src/app/privileged-actions/index.ts')
  const project = f.f.resources.snapshot().projects.find((row) => row.id === f.f.project.id)!
  await f.f.resources.permissions({
    ...f.f.resources.scope,
    projectId: f.f.project.id,
    expectedRevision: f.f.resources.revision(),
    permissions: { ...project.permissions, fileAccess: false },
  })
  const beforeRequests = f.requests.length
  await assert.rejects(cleanupScheduleWorktreeGuarded(f.controller, f.trusted, { ...f.f.resources.scope, projectId: f.f.project.id, runId: f.runRecord.runId }), /项目文件访问许可已撤销/)
  assert.equal(f.requests.length, beforeRequests)
  assert.equal(f.removeCalls.length, 0)
})

test('maintenance and guarded cleanup reconcile a binding cleared by a concurrent removal', async (context) => {
  const f = await launchWorktreeSchedule(context)
  const binding = f.bindings.get(f.runTaskId)!
  const clearBinding = async (): Promise<{ removed: boolean; reason: string }> => {
    const conversation = f.f.resources.conversations.find(f.runTaskId)!
    await f.f.resources.conversations.update(conversation.id, (current) => {
      const next = { ...current, cwd: binding.originalDirectory }
      delete next.worktree
      delete next.pendingWorktree
      return next
    })
    return { removed: false, reason: '此会话没有 Worktree。' }
  }
  f.f.resources.worktrees!.remove = clearBinding
  f.f.setNow(Date.parse('2026-01-08T00:01:00.000Z'))
  await f.maintenance.run()
  const reconciled = await latestHistory(f.f, f.runRecord.runId)
  assert.equal(reconciled.worktreeCleanupState, 'removed')
  assert.equal(reconciled.worktreeCleanupReason, undefined)

  const guarded = await launchWorktreeSchedule(context)
  const guardedBinding = guarded.bindings.get(guarded.runTaskId)!
  guarded.f.resources.worktrees!.remove = async () => {
    const conversation = guarded.f.resources.conversations.find(guarded.runTaskId)!
    await guarded.f.resources.conversations.update(conversation.id, (current) => {
      const next = { ...current, cwd: guardedBinding.originalDirectory }
      delete next.worktree
      delete next.pendingWorktree
      return next
    })
    return { removed: false, reason: '此会话没有 Worktree。' }
  }
  const { cleanupScheduleWorktreeGuarded } = await import('../src/app/privileged-actions/index.ts')
  assert.equal(await cleanupScheduleWorktreeGuarded(guarded.controller, guarded.trusted, { ...guarded.f.resources.scope, projectId: guarded.f.project.id, runId: guarded.runRecord.runId }), true)
  const guardedReconciled = await latestHistory(guarded.f, guarded.runRecord.runId)
  assert.equal(guardedReconciled.worktreeCleanupState, 'removed')
  assert.equal(guardedReconciled.worktreeCleanupReason, undefined)
})

test('guarded cleanup runs long removal outside the profile lock under task maintenance', async (context) => {
  const f = await launchWorktreeSchedule(context)
  const { cleanupScheduleWorktreeGuarded } = await import('../src/app/privileged-actions/index.ts')
  let held = 0
  const controller = {
    use: async <T>(operation: (resources: typeof f.f.resources) => T | Promise<T>): Promise<T> => {
      held += 1
      try {
        return await operation(f.f.resources)
      } finally {
        held -= 1
      }
    },
  }
  let startedResolve!: () => void
  const started = new Promise<void>((resolve) => {
    startedResolve = resolve
  })
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const originalMaintain = f.f.resources.taskControl!.maintain.bind(f.f.resources.taskControl)
  let maintainCalls = 0
  f.f.resources.taskControl!.maintain = (taskId, action, purpose) => {
    maintainCalls += 1
    return originalMaintain(taskId, action, purpose)
  }
  const originalRemove = f.f.resources.worktrees!.remove
  f.f.resources.worktrees!.remove = async (taskId, signal) => {
    startedResolve()
    await gate
    return originalRemove(taskId, signal)
  }
  const pending = cleanupScheduleWorktreeGuarded(controller, f.trusted, { ...f.f.resources.scope, projectId: f.f.project.id, runId: f.runRecord.runId })
  await started
  assert.equal(maintainCalls, 1, 'cleanup must hold the task maintenance flight while removing')
  assert.equal(held, 0, 'long removal must not hold the profile controller lock')
  release()
  assert.equal(await pending, true)
  assert.equal(held, 0)
  const removed = await latestHistory(f.f, f.runRecord.runId)
  assert.equal(removed.worktreeCleanupState, 'removed')
})

test('cleanup IPC scopes by project/history, blocks missing tasks without confirmation, and maintenance dispose does not wait for hanging removal', async (context) => {
  const fixture = await launchWorktreeSchedule(context)
  const { cleanupScheduleWorktreeGuarded } = await import('../src/app/privileged-actions/index.ts')
  const { project: second } = await createTestProject(fixture.f.resources, fixture.f.directory, 'SecondWorktree')
  const base = { ...fixture.f.resources.scope, projectId: fixture.f.project.id, runId: fixture.runRecord.runId }
  const beforeRequests = fixture.requests.length
  await assert.rejects(cleanupScheduleWorktreeGuarded(fixture.controller, fixture.trusted, { ...base, projectId: second.id }), /没有对应的日程运行历史/)
  assert.equal(fixture.requests.length, beforeRequests)
  assert.equal(fixture.removeCalls.length, 0)
  await assert.rejects(
    cleanupScheduleWorktreeGuarded(fixture.controller, fixture.trusted, { ...fixture.f.resources.scope, projectId: fixture.f.project.id, taskId: 'non-schedule-task' }),
    /没有对应的日程运行历史/,
  )
  await assert.rejects(cleanupScheduleWorktreeGuarded(fixture.controller, fixture.trusted, { ...base, taskId: 'mismatched-task' }), /不匹配/)
  assert.equal(fixture.removeCalls.length, 0)
  assert.equal(fixture.requests.length, beforeRequests)

  const originalFindTask = fixture.f.resources.findTask
  fixture.f.resources.findTask = (id) => (id === fixture.runTaskId ? undefined : originalFindTask(id))
  const result = await cleanupScheduleWorktreeGuarded(fixture.controller, fixture.trusted, base)
  assert.equal(result, false)
  assert.equal(fixture.requests.length, beforeRequests, 'missing result task is recorded as blocked without native confirmation')
  assert.equal(fixture.removeCalls.length, 0)
  const blocked = await latestHistory(fixture.f, fixture.runRecord.runId)
  assert.equal(blocked.worktreeCleanupState, 'blocked')
  assert.match(blocked.worktreeCleanupReason ?? '', /结果任务或会话已不存在/)
  assert.ok(blocked.worktreeCleanupCheckedAt)
  fixture.f.resources.findTask = originalFindTask

  const fixture2 = await launchWorktreeSchedule(context)
  let startedResolve!: () => void
  const started = new Promise<void>((resolve) => {
    startedResolve = resolve
  })
  let releaseRemove!: () => void
  fixture2.f.resources.worktrees!.remove = async () => {
    startedResolve()
    await new Promise<void>((resolve) => {
      releaseRemove = resolve
    })
    return { removed: true }
  }
  const hangingMaintenance = createScheduleMaintenance(
    {
      revision: fixture2.f.resources.revision,
      scope: fixture2.f.resources.scope,
      conversations: fixture2.f.resources.conversations,
      findTask: fixture2.f.resources.findTask,
      worktrees: fixture2.f.resources.worktrees!,
      taskControl: fixture2.f.resources.taskControl,
      schedules: fixture2.f.schedules,
    },
    { clock: fixture2.f.clock, report: () => {} },
  )
  fixture2.f.setNow(Date.parse('2026-01-08T00:01:00.000Z'))
  const scan = hangingMaintenance.run()
  await started
  hangingMaintenance.dispose()
  assert.equal((await latestHistory(fixture2.f, fixture2.runRecord.runId)).worktreeCleanupState, undefined, 'dispose returns immediately while cleanup is still pending')
  releaseRemove()
  await scan
  assert.equal((await latestHistory(fixture2.f, fixture2.runRecord.runId)).worktreeCleanupState, undefined)
})

test('guarded cleanup fails closed when task maintenance is unavailable', async (context) => {
  const f = await launchWorktreeSchedule(context)
  const { cleanupScheduleWorktreeGuarded } = await import('../src/app/privileged-actions/index.ts')
  const control = f.f.resources.taskControl
  f.f.resources.taskControl = undefined
  try {
    const result = await cleanupScheduleWorktreeGuarded(f.controller, f.trusted, { ...f.f.resources.scope, projectId: f.f.project.id, runId: f.runRecord.runId })
    assert.equal(result, false)
    assert.equal(f.removeCalls.length, 0, 'cleanup must not remove without task maintenance protection')
    const blocked = await latestHistory(f.f, f.runRecord.runId)
    assert.equal(blocked.worktreeCleanupState, 'blocked')
    assert.match(blocked.worktreeCleanupReason ?? '', /任务维护不可用/)
  } finally {
    f.f.resources.taskControl = control
  }
})

test('guarded cleanup passes the confirmed binding snapshot to locked removal', async (context) => {
  const f = await launchWorktreeSchedule(context)
  const { cleanupScheduleWorktreeGuarded } = await import('../src/app/privileged-actions/index.ts')
  const binding = f.bindings.get(f.runTaskId)!
  let expected: unknown
  f.f.resources.worktrees!.remove = async (_taskId, _signal, options) => {
    expected = options?.expected
    return { removed: false, reason: '绑定已改变测试。' }
  }
  const result = await cleanupScheduleWorktreeGuarded(f.controller, f.trusted, { ...f.f.resources.scope, projectId: f.f.project.id, runId: f.runRecord.runId })
  assert.equal(result, false)
  assert.deepEqual(expected, binding)
  const blocked = await latestHistory(f.f, f.runRecord.runId)
  assert.equal(blocked.worktreeCleanupState, 'blocked')
  assert.equal(blocked.worktreeCleanupReason, '绑定已改变测试。')
})
