import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canonicalJson } from '@workspace/shared/common'
import { modelRouteState } from '../src/kernel/policy/index.ts'
import { createTrustedRecorder } from './fixtures/authorization.ts'
import { openScheduleProfileFixture } from './fixtures/schedule-profile.ts'
import { createTestProject } from './fixtures/projects.ts'

const settle = async (check: () => boolean): Promise<void> => {
  for (let attempt = 0; attempt < 400; attempt++) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
  assert.fail('schedule group did not settle')
}

const addProject = async (f: Awaited<ReturnType<typeof openScheduleProfileFixture>>, name: string) => {
  const { project } = await createTestProject(f.resources, f.directory, name)
  await f.resources.permissions({
    ...f.resources.scope,
    projectId: project.id,
    expectedRevision: f.resources.revision(),
    permissions: { fileAccess: true, modelSend: true, browserAccess: false },
  })
  return project
}

const setModelSend = async (f: Awaited<ReturnType<typeof openScheduleProfileFixture>>, projectId: string, modelSend: boolean): Promise<void> => {
  const snapshot = f.resources.snapshot()
  const permissions = snapshot.projects.find((row) => row.id === projectId)!.permissions
  await f.resources.permissions({ ...f.resources.scope, projectId, expectedRevision: snapshot.revision, permissions: { ...permissions, modelSend } })
}

test('multi-project group creates independent copies atomically, runs copies independently, updates all copies and deletes together', async (context) => {
  const f = await openScheduleProfileFixture(context)
  const second = await addProject(f, 'SecondGroup')
  const request = { title: 'Group task', prompt: 'Group prompt', every_seconds: 60 }
  const directory = await f.schedules.createGroup({
    projectIds: [f.project.id, second.id],
    target: { kind: 'new-session', model: f.model, route: f.route() } as never,
    request,
  })
  const createdTasks = directory.tasks.filter((task) => task.groupId)
  assert.equal(createdTasks.length, 2)
  assert.equal(new Set(createdTasks.map((task) => task.groupId)).size, 1)
  assert.equal(new Set(createdTasks.map((task) => task.record.id)).size, 2)
  assert.deepEqual(createdTasks.map((task) => task.projectId).sort(), [f.project.id, second.id].sort())
  assert.ok(createdTasks.every((task) => task.target.kind === 'new-session' && task.status === 'active'))
  const groupId = createdTasks[0]!.groupId!

  // Invalid group shapes are rejected before any task is written.
  const beforeInvalid = f.resources.scheduleStore.read().tasks.length
  await assert.rejects(f.schedules.createGroup({ projectIds: [f.project.id, second.id], target: { kind: 'session', sessionId: 's' }, request }), /新建会话/)
  await assert.rejects(
    f.schedules.createGroup({ projectIds: [f.project.id, second.id], target: { kind: 'new-session', model: f.model, route: f.route(), worktree: { repository: f.folder, from: 'HEAD' } }, request }),
    /Worktree/,
  )
  await assert.rejects(f.schedules.createGroup({ projectIds: [f.project.id, f.project.id], target: { kind: 'new-session', model: f.model, route: f.route() }, request }), /2-20/)
  await assert.rejects(f.schedules.createGroup({ projectIds: [f.project.id, 'missing-project'], target: { kind: 'new-session', model: f.model, route: f.route() }, request }), /项目不可用/)
  assert.equal(f.resources.scheduleStore.read().tasks.length, beforeInvalid)

  // Runtime launches each project copy independently with its own task and history record.
  f.setNow(Date.parse('2026-01-01T00:01:00.000Z'))
  f.schedules.requestDrive()
  await settle(() => {
    const tasks = f.resources.scheduleStore.read().tasks.filter((task) => task.groupId === groupId)
    return tasks.every((task) => task.runs.length === 1)
  })
  const launched = f.resources.scheduleStore.read().tasks.filter((task) => task.groupId === groupId)
  assert.ok(launched.every((task) => task.runs[0]!.status === 'launched'))
  const launchedByProject = new Map(launched.map((task) => [task.projectId, task.runs[0]!.taskId!]))
  assert.equal(new Set(launchedByProject.values()).size, 2, 'each project copy launches an independent taskId')
  assert.equal(f.resources.findTask(launchedByProject.get(f.project.id)!)!.projectId, f.project.id)
  assert.equal(f.resources.findTask(launchedByProject.get(second.id)!)!.projectId, second.id)
  const history = await f.resources.schedules!.listRuns({ projectId: f.project.id, limit: 10 })
  assert.equal(history.records.filter((record) => record.scheduleId === launched.find((task) => task.projectId === f.project.id)!.record.id).length, 1)
  const historySecond = await f.resources.schedules!.listRuns({ projectId: second.id, limit: 10 })
  assert.equal(historySecond.records.filter((record) => record.scheduleId === launched.find((task) => task.projectId === second.id)!.record.id).length, 1)
  assert.equal(history.records[0]!.title, 'Group task')
  assert.equal(historySecond.records[0]!.title, 'Group task')

  const source = launched.find((task) => task.projectId === f.project.id)!
  const updated = await f.schedules.updateGroup({
    sourceProjectId: f.project.id,
    groupId,
    route: f.route(),
    request: {
      id: source.record.id,
      expected: { record: source.record, target: source.target },
      title: 'Group updated',
      prompt: 'Updated prompt',
      change: { kind: 'every', every_seconds: 120 },
      target: { kind: 'new-session', model: f.model, executionPolicy: { permissionPreset: 'read-only', approvalPolicy: 'never' } },
    } as never,
  })
  const updatedTasks = updated.tasks.filter((task) => task.groupId === groupId)
  assert.equal(updatedTasks.length, 2)
  assert.ok(updatedTasks.every((task) => task.record.title === 'Group updated' && task.record.prompt === 'Updated prompt' && task.record.kind === 'every' && task.record.everySeconds === 120))
  assert.ok(updatedTasks.every((task) => task.target.kind === 'new-session' && task.target.executionPolicy?.permissionPreset === 'read-only'))
  assert.ok(updatedTasks.every((task) => task.record.scheduledAt > '2026-01-01T00:01:00.000Z'))
  assert.equal(new Set(updatedTasks.map((task) => task.record.id)).size, 2)

  // Stale expected source rejects without writing any replica.
  const staleExpected = { record: source.record, target: source.target }
  await assert.rejects(f.schedules.updateGroup({ sourceProjectId: f.project.id, groupId, request: { id: source.record.id, expected: staleExpected, title: 'Stale' } }), /日程已更新/)
  assert.ok(
    f.resources.scheduleStore
      .read()
      .tasks.filter((task) => task.groupId === groupId)
      .every((task) => task.record.title === 'Group updated'),
  )

  // Deleting the group removes every replica but leaves other schedules.
  const other = await f.schedules.create({ projectId: f.project.id, target: { kind: 'new-session', model: f.model, route: f.route() } }, { title: 'Standalone', prompt: 'Keep', after_seconds: 3600 })
  assert.equal(await f.schedules.deleteGroup({ projectId: f.project.id, groupId }), true)
  assert.equal(
    f.resources.scheduleStore.read().tasks.some((task) => task.groupId === groupId),
    false,
  )
  assert.ok(f.resources.scheduleStore.read().tasks.some((task) => task.record.id === other.id))
  assert.equal(await f.schedules.deleteGroup({ projectId: f.project.id, groupId }), false)
})

test('guarded group create/update confirm per-project permissions and route drift, and update rejects when any project is unavailable', async (context) => {
  const f = await openScheduleProfileFixture(context)
  const second = await addProject(f, 'SecondGuard')
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) } as never
  const { createScheduleGroupGuarded, updateScheduleGroupGuarded } = await import('../src/app/privileged-actions/index.ts')
  const { requests, trusted } = createTrustedRecorder(() => true)
  const request = { title: 'Guarded group', prompt: 'Group prompt', every_seconds: 60 }

  await setModelSend(f, second.id, false)
  await assert.rejects(
    createScheduleGroupGuarded(controller, trusted, {
      ...f.resources.scope,
      projectIds: [f.project.id, second.id],
      target: { kind: 'new-session', model: f.model },
      request,
    }),
    /Model send/,
  )
  assert.equal(requests.length, 0)
  assert.equal(f.resources.scheduleStore.read().tasks.length, 0)
  await setModelSend(f, second.id, true)

  // Route drift during the confirmation dialog rejects group creation.
  const created = await createScheduleGroupGuarded(controller, trusted, {
    ...f.resources.scope,
    projectIds: [f.project.id, second.id],
    target: { kind: 'new-session', model: f.model, executionPolicy: { permissionPreset: 'workspace-write', approvalPolicy: 'never' } },
    request,
  })
  assert.equal(requests.at(-1)?.title, '创建多项目自动新建会话日程')
  const detail = requests.at(-1)?.detail ?? ''
  assert.match(detail, /项目（2 个）/)
  assert.match(detail, /https:\/\/local\.invalid\/v1/)
  assert.match(detail, /不允许 Worktree/)
  assert.match(detail, /权限预设 workspace-write/)
  const groupTasks = created.tasks.filter((task) => task.groupId)
  assert.equal(groupTasks.length, 2)
  assert.ok(groupTasks.every((task) => task.target.kind === 'new-session' && task.target.executionPolicy?.permissionPreset === 'workspace-write'))
  const groupId = groupTasks[0]!.groupId!
  const source = groupTasks.find((task) => task.projectId === f.project.id)!

  const beforeDrift = f.resources.scheduleStore.read().tasks.length
  await assert.rejects(
    createScheduleGroupGuarded(
      controller,
      {
        confirm: async () => {
          await f.setProvider('https://attacker.invalid/v1')
          return true
        },
      },
      {
        ...f.resources.scope,
        projectIds: [f.project.id, second.id],
        target: { kind: 'new-session', model: f.model },
        request: { title: 'Drift group', prompt: 'Prompt', every_seconds: 60 },
      },
    ),
    /已变化/,
  )
  await f.setProvider('https://local.invalid/v1')
  assert.equal(f.resources.scheduleStore.read().tasks.length, beforeDrift)

  const beforeUpdate = requests.length
  const updated = await updateScheduleGroupGuarded(controller, trusted, {
    ...f.resources.scope,
    sourceProjectId: f.project.id,
    groupId,
    request: {
      id: source.record.id,
      expected: { record: source.record, target: source.target },
      prompt: 'Updated all replicas',
    },
  })
  assert.equal(requests.length, beforeUpdate + 1)
  assert.equal(requests.at(-1)?.title, '修改多项目自动新建会话日程')
  assert.match(requests.at(-1)?.detail ?? '', /Updated all replicas/)
  assert.ok(updated.tasks.filter((task) => task.groupId === groupId).every((task) => task.record.prompt === 'Updated all replicas'))

  const currentSource = f.resources.scheduleStore.read().tasks.find((task) => task.record.id === source.record.id)!
  // A permission loss on one project rejects the whole group update before prompting or writing.
  await setModelSend(f, second.id, false)
  await assert.rejects(
    updateScheduleGroupGuarded(controller, trusted, {
      ...f.resources.scope,
      sourceProjectId: f.project.id,
      groupId,
      request: {
        id: currentSource.record.id,
        expected: { record: currentSource.record, target: currentSource.target },
        prompt: 'Should not write',
      },
    }),
    /Model send/,
  )
  await setModelSend(f, second.id, true)

  // A replica change during the confirmation rejects the group update.
  await assert.rejects(
    updateScheduleGroupGuarded(
      controller,
      {
        confirm: async () => {
          const other = f.resources.scheduleStore.read().tasks.find((task) => task.groupId === groupId && task.projectId === second.id)!
          await f.resources.scheduleStore.commit(
            f.resources.scheduleStore.revision(),
            () => {},
            (state) => ({
              ...state,
              revision: state.revision + 1,
              tasks: state.tasks.map((task) => (task.record.id === other.record.id ? { ...task, record: { ...task.record, title: 'Changed replica' } } : task)),
            }),
          )
          return true
        },
      },
      {
        ...f.resources.scope,
        sourceProjectId: f.project.id,
        groupId,
        request: {
          id: currentSource.record.id,
          expected: { record: currentSource.record, target: currentSource.target },
          prompt: 'Stale update',
        },
      },
    ),
    /已变化/,
  )
  assert.ok(
    f.resources.scheduleStore
      .read()
      .tasks.filter((task) => task.projectId === f.project.id)
      .every((task) => task.record.prompt === 'Updated all replicas'),
  )
})

test('group get/delete guards, divergence rejection, guarded model/policy updates and single-update boundaries', async (context) => {
  const f = await openScheduleProfileFixture(context)
  const second = await addProject(f, 'SecondGroupDetail')
  const third = await addProject(f, 'ThirdGroupOther')
  const m2 = { provider: 'local', model: 'm2' }
  await f.resources.models.save({
    ...f.resources.scope,
    provider: {
      id: 'local',
      name: 'Local',
      baseURL: 'https://local.invalid/v1',
      api: 'openai-completions',
      models: [
        { id: 'm1', name: 'M1', contextWindow: 100000, maxTokens: 1024, input: ['text'], reasoning: false },
        { id: 'm2', name: 'M2', contextWindow: 100000, maxTokens: 1024, input: ['text'], reasoning: false },
      ],
    },
    key: 'local-key',
  })
  const route2 = modelRouteState(f.resources.models.view().providers, f.resources.models.planSelection(m2).route)
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) } as never
  const { createScheduleGroupGuarded, deleteScheduleGroupGuarded, getScheduleGroupGuarded, updateScheduleGroupGuarded, updateScheduleGuarded } = await import('../src/app/privileged-actions/index.ts')
  const { requests, trusted } = createTrustedRecorder(() => true)
  const created = await createScheduleGroupGuarded(controller, trusted, {
    ...f.resources.scope,
    projectIds: [f.project.id, second.id],
    target: { kind: 'new-session', model: f.model, executionPolicy: { permissionPreset: 'workspace-write', approvalPolicy: 'never' } },
    request: { title: 'Guarded group detail', prompt: 'Initial prompt', every_seconds: 3600 },
  })
  const groupTasks = created.tasks.filter((task) => task.groupId)
  assert.equal(groupTasks.length, 2)
  const groupId = groupTasks[0]!.groupId!
  const source = groupTasks.find((task) => task.projectId === f.project.id)!
  const sourceSecond = groupTasks.find((task) => task.projectId === second.id)!

  const read = await f.schedules.getGroup({ projectId: f.project.id, groupId })
  assert.equal(read.tasks.length, 2)
  assert.ok(read.tasks.every((task) => task.groupId === groupId))
  await assert.rejects(f.schedules.getGroup({ projectId: third.id, groupId }), /项目不属于/)
  await assert.rejects(f.schedules.getGroup({ projectId: f.project.id, groupId: 'missing-group' }), /日程组不存在/)
  const guardedRead = await getScheduleGroupGuarded(controller, { ...f.resources.scope, projectId: f.project.id, groupId })
  assert.deepEqual(guardedRead.tasks.map((task) => task.record.id).sort(), read.tasks.map((task) => task.record.id).sort())
  await assert.rejects(getScheduleGroupGuarded(controller, { scopeId: 'bad', generation: f.resources.scope.generation, projectId: f.project.id, groupId }), /scope|expired/)

  const updated = await updateScheduleGroupGuarded(controller, trusted, {
    ...f.resources.scope,
    sourceProjectId: f.project.id,
    groupId,
    request: {
      id: source.record.id,
      expected: { record: source.record, target: source.target },
      prompt: 'Updated all copies',
      target: { kind: 'new-session', model: m2, executionPolicy: { permissionPreset: 'read-only', approvalPolicy: 'never' } },
    },
  })
  const updateDetail = requests.at(-1)?.detail ?? ''
  assert.equal(requests.at(-1)?.title, '修改多项目自动新建会话日程')
  assert.match(updateDetail, /组内副本：/)
  assert.match(updateDetail, new RegExp(f.project.name))
  assert.match(updateDetail, new RegExp(second.name))
  assert.match(updateDetail, new RegExp(source.record.id))
  assert.match(updateDetail, new RegExp(sourceSecond.record.id))
  assert.match(updateDetail, /模型选择：.*m1 → .*m2/)
  assert.match(updateDetail, /执行策略：workspace-write\/never → read-only\/never/)
  assert.match(updateDetail, /https:\/\/local\.invalid\/v1/)
  const updatedTasks = updated.tasks.filter((task) => task.groupId === groupId)
  assert.equal(updatedTasks.length, 2)
  assert.ok(updatedTasks.every((task) => task.target.kind === 'new-session' && task.target.model.model === 'm2' && task.target.executionPolicy?.permissionPreset === 'read-only'))
  assert.ok(updatedTasks.every((task) => task.target.kind === 'new-session' && canonicalJson(task.target.route) === canonicalJson(route2)))
  assert.ok(updatedTasks.every((task) => task.record.prompt === 'Updated all copies'))

  const currentSource = f.resources.scheduleStore.read().tasks.find((task) => task.record.id === source.record.id)!

  // Pending launches reject group update/delete until the launch settles.
  f.schedules.suspend()
  await f.resources.scheduleStore.commit(
    f.resources.scheduleStore.revision(),
    () => {},
    (state) => ({
      ...state,
      revision: state.revision + 1,
      tasks: state.tasks.map((task) =>
        task.record.id === sourceSecond.record.id
          ? { ...task, pendingLaunch: { runId: 'group-pending', source: 'timer' as const, occurrenceAt: '2026-01-01T00:00:00.000Z', startedAt: '2026-01-01T00:00:01.000Z' } }
          : task,
      ),
    }),
  )
  await assert.rejects(
    updateScheduleGroupGuarded(controller, trusted, {
      ...f.resources.scope,
      sourceProjectId: f.project.id,
      groupId,
      request: { id: currentSource.record.id, expected: { record: currentSource.record, target: currentSource.target }, prompt: 'Blocked pending' },
    }),
    /启动中/,
  )
  await assert.rejects(
    f.schedules.updateGroup({
      sourceProjectId: f.project.id,
      groupId,
      request: { id: currentSource.record.id, expected: { record: currentSource.record, target: currentSource.target }, prompt: 'Blocked pending' },
    }),
    /启动中/,
  )
  const pendingBefore = requests.length
  await assert.rejects(deleteScheduleGroupGuarded(controller, trusted, { ...f.resources.scope, projectId: f.project.id, groupId }), /启动中/)
  await assert.rejects(f.schedules.deleteGroup({ projectId: f.project.id, groupId }), /启动中/)
  assert.equal(requests.length, pendingBefore)
  await f.resources.scheduleStore.commit(
    f.resources.scheduleStore.revision(),
    () => {},
    (state) => ({
      ...state,
      revision: state.revision + 1,
      tasks: state.tasks.map((task) => {
        if (task.record.id !== sourceSecond.record.id) return task
        const { pendingLaunch: _pending, ...rest } = task
        return rest
      }),
    }),
  )

  // Diverged replica targets reject updateGroup instead of being silently unified.
  await f.resources.scheduleStore.commit(
    f.resources.scheduleStore.revision(),
    () => {},
    (state) => ({
      ...state,
      revision: state.revision + 1,
      tasks: state.tasks.map((task) =>
        task.record.id === sourceSecond.record.id && task.target.kind === 'new-session'
          ? { ...task, target: { ...task.target, executionPolicy: { permissionPreset: 'workspace-write' as const, approvalPolicy: 'never' as const } } }
          : task,
      ),
    }),
  )
  const beforeDiverged = requests.length
  await assert.rejects(
    updateScheduleGroupGuarded(controller, trusted, {
      ...f.resources.scope,
      sourceProjectId: f.project.id,
      groupId,
      request: { id: currentSource.record.id, expected: { record: currentSource.record, target: currentSource.target }, prompt: 'Should reject' },
    }),
    /分叉/,
  )
  await assert.rejects(
    f.schedules.updateGroup({
      sourceProjectId: f.project.id,
      groupId,
      request: { id: currentSource.record.id, expected: { record: currentSource.record, target: currentSource.target }, prompt: 'Should reject' },
    }),
    /分叉/,
  )
  assert.equal(requests.length, beforeDiverged)
  const divergedRead = await f.schedules.getGroup({ projectId: f.project.id, groupId })
  assert.equal(divergedRead.tasks.length, 2)

  // Individual update or Agent-guard update cannot change target fields on a group copy.
  await assert.rejects(
    f.schedules.update(
      { projectId: f.project.id },
      {
        id: currentSource.record.id,
        expected: { record: currentSource.record, target: currentSource.target },
        target: { kind: 'new-session', model: f.model, executionPolicy: { permissionPreset: 'workspace-write', approvalPolicy: 'never' } },
      },
      { route: f.route() },
    ),
    /多项目日程不能单独修改/,
  )
  await assert.rejects(
    updateScheduleGuarded(
      controller,
      trusted,
      {
        ...f.resources.scope,
        projectId: f.project.id,
        request: {
          id: currentSource.record.id,
          expected: { record: currentSource.record, target: currentSource.target },
          target: { kind: 'new-session', model: f.model, executionPolicy: { permissionPreset: 'workspace-write', approvalPolicy: 'never' } },
        },
      },
      { allowFakeModel: true },
    ),
    /多项目日程不能单独修改/,
  )
  assert.equal(requests.length, beforeDiverged)

  // Project membership is validated for delete; guarded delete confirms all replicas and preserves history.
  await assert.rejects(deleteScheduleGroupGuarded(controller, trusted, { ...f.resources.scope, projectId: third.id, groupId }), /项目不属于/)
  await assert.rejects(f.schedules.deleteGroup({ projectId: third.id, groupId }), /项目不属于/)
  const instant = '2026-02-01T00:00:00.000Z'
  await f.resources.scheduleHistoryStore.commit(
    f.resources.scheduleHistoryStore.revision(),
    () => {},
    (state) => ({
      ...state,
      revision: state.revision + 1,
      records: [
        {
          runId: 'group-history',
          projectId: f.project.id,
          scheduleId: source.record.id,
          originKind: 'schedule',
          title: 'Group history',
          source: 'timer',
          startedAt: instant,
          finishedAt: instant,
          status: 'launched',
        },
      ],
    }),
  )
  const { trusted: cancelTrusted } = createTrustedRecorder(() => false)
  await assert.rejects(deleteScheduleGroupGuarded(controller, cancelTrusted, { ...f.resources.scope, projectId: f.project.id, groupId }), /取消/)
  assert.equal(f.resources.scheduleStore.read().tasks.filter((task) => task.groupId === groupId).length, 2)
  const { requests: deleteRequests, trusted: allowTrusted } = createTrustedRecorder(() => true)
  assert.equal(await deleteScheduleGroupGuarded(controller, allowTrusted, { ...f.resources.scope, projectId: f.project.id, groupId }), true)
  const deleteDetail = deleteRequests.at(0)?.detail ?? ''
  assert.equal(deleteRequests.at(0)?.title, '删除多项目日程组')
  assert.match(deleteDetail, /副本数量：2/)
  assert.match(deleteDetail, new RegExp(f.project.name))
  assert.match(deleteDetail, new RegExp(second.name))
  assert.match(deleteDetail, /历史保留|运行历史保留/)
  assert.equal(
    f.resources.scheduleStore.read().tasks.some((task) => task.groupId === groupId),
    false,
  )
  const retained = await f.resources.schedules!.listRuns({ projectId: f.project.id, limit: 10 })
  assert.ok(retained.records.some((record) => record.runId === 'group-history'))
})

test('single-replica group update, pause, reconfirm and delete are rejected while group API remains the editing entry', async (context) => {
  const f = await openScheduleProfileFixture(context)
  const second = await addProject(f, 'SecondLockedGroup')
  const directory = await f.schedules.createGroup({
    projectIds: [f.project.id, second.id],
    target: { kind: 'new-session', model: f.model, route: f.route() } as never,
    request: { title: 'Locked group', prompt: 'Prompt', every_seconds: 60, policy: { maxRuns: 2 } },
  })
  const groupTasks = directory.tasks.filter((task) => task.groupId)
  const groupId = groupTasks[0]!.groupId!
  const source = f.resources.scheduleStore.read().tasks.find((task) => task.groupId === groupId && task.projectId === f.project.id)!
  const other = f.resources.scheduleStore.read().tasks.find((task) => task.groupId === groupId && task.projectId === second.id)!
  await assert.rejects(
    f.schedules.update({ projectId: f.project.id }, { id: source.record.id, expected: { record: source.record, target: source.target }, policy: { jitterSeconds: 9 } }),
    /多项目日程.*组/,
  )
  await assert.rejects(f.schedules.pause({ projectId: f.project.id }, source.record.id), /多项目日程.*组/)
  await assert.rejects(f.schedules.reconfirm({ projectId: f.project.id }, { id: source.record.id, expected: { record: source.record, target: source.target } }), /多项目日程.*组/)
  await assert.rejects(f.schedules.delete({ projectId: f.project.id }, source.record.id), /多项目日程.*组/)
  await assert.rejects(f.schedules.deleteExpected({ projectId: f.project.id }, source.record.id, { record: source.record, target: source.target }), /多项目日程.*组/)
  assert.ok(f.resources.scheduleStore.read().tasks.some((task) => task.record.id === other.record.id))

  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) } as never
  const { requests, trusted } = createTrustedRecorder(() => true)
  const { reconfirmScheduleGuarded, updateScheduleGuarded } = await import('../src/app/privileged-actions/index.ts')
  const beforeRequests = requests.length
  await assert.rejects(
    updateScheduleGuarded(
      controller,
      trusted,
      { ...f.resources.scope, projectId: f.project.id, request: { id: source.record.id, expected: { record: source.record, target: source.target }, policy: { jitterSeconds: 3 } } },
      { allowFakeModel: true },
    ),
    /多项目日程.*组/,
  )
  await assert.rejects(
    reconfirmScheduleGuarded(
      controller,
      trusted,
      { ...f.resources.scope, projectId: f.project.id, request: { id: source.record.id, expected: { record: source.record, target: source.target } } },
      { allowFakeModel: true },
    ),
    /多项目日程.*组/,
  )
  assert.equal(requests.length, beforeRequests, 'locked single-replica actions reject before confirmation')

  const updated = await f.schedules.updateGroup({
    sourceProjectId: f.project.id,
    groupId,
    request: { id: source.record.id, expected: { record: source.record, target: source.target }, policy: { jitterSeconds: 4 }, prompt: 'Group API edit' },
  })
  const updatedTasks = updated.tasks.filter((task) => task.groupId === groupId)
  assert.ok(updatedTasks.every((task) => task.policy?.jitterSeconds === 4 && task.record.prompt === 'Group API edit'))
  assert.equal(await f.schedules.deleteGroup({ projectId: f.project.id, groupId }), true)
  assert.equal(
    f.resources.scheduleStore.read().tasks.some((task) => task.groupId === groupId),
    false,
  )
})
