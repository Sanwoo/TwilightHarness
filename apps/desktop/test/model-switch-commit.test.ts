import assert from 'node:assert/strict'
import { test } from 'node:test'
import { modelMethods } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'
import { captureTaskContext, commitTaskModelSelection, restoreTaskContext } from '../src/execution/models/model-switch-commit.ts'
import { LocalOperationError } from '../src/kernel/errors/domain-error.ts'

const selection = { provider: 'local', model: 'model-a' }
const expectedModel = { provider: 'local', model: 'model-old' }
const route = { provider: 'local', id: 'model-a', baseURL: 'https://example.invalid/v1', api: 'openai-completions' as const }
interface FakeTask {
  agent?: { model?: typeof selection }
}

const createResources = (options: { selectFails?: boolean; rollbackFails?: boolean } = {}) => {
  let task: FakeTask = { agent: { model: expectedModel } }
  let updates = 0
  const commits: { selection: typeof selection; expected: unknown }[] = []
  const resources = {
    taskControl: {},
    updateTask: async (_id: string, update: (saved: FakeTask) => FakeTask, beforeCommit?: () => void): Promise<FakeTask> => {
      updates++
      beforeCommit?.()
      if (options.rollbackFails && updates === 2) throw new Error('Rollback failed')
      task = update(task)
      return task
    },
    models: {
      view: () => ({ selection: { provider: 'local', model: 'profile-default' }, providers: [] }),
      selectPrepared: async (expectedSelection: typeof selection, expected: unknown, guard?: () => void) => {
        commits.push({ selection: expectedSelection, expected })
        guard?.()
        if (options.selectFails) throw new LocalOperationError('Model endpoint changed during confirmation')
        return { selection: expectedSelection, providers: [] }
      },
    },
  }
  return { resources, commits, task: (): FakeTask => task }
}

test('task model commit rolls back the task model when the default selection commit fails', async (): Promise<void> => {
  const fake = createResources({ selectFails: true })
  let commitGuardCalls = 0
  let rollbackGuardCalls = 0
  await assert.rejects(
    commitTaskModelSelection(fake.resources as never, { taskId: 'task-1', expectedModel, selection }, route, {
      commit: () => {
        commitGuardCalls++
      },
      rollback: () => {
        rollbackGuardCalls++
      },
    }),
    /任务模型已回滚/,
  )
  assert.deepEqual(fake.task().agent?.model, expectedModel)
  assert.equal(fake.commits.length, 1)
  assert.equal(commitGuardCalls, 2, 'both writes validate the confirmed route before commit')
  assert.equal(rollbackGuardCalls, 1)
})

test('task model commit surfaces an explicit failure if rollback also fails', async (): Promise<void> => {
  const fake = createResources({ selectFails: true, rollbackFails: true })
  await assert.rejects(
    commitTaskModelSelection(fake.resources as never, { taskId: 'task-1', expectedModel, selection }, route, {
      commit: () => {},
      rollback: () => {},
    }),
    /回滚失败/,
  )
  assert.deepEqual(fake.task().agent?.model, selection)
})

test('task model commit writes both records once when the prepared route remains valid', async (): Promise<void> => {
  const fake = createResources()
  const result = await commitTaskModelSelection(fake.resources as never, { taskId: 'task-1', expectedModel, selection }, route, {
    commit: () => {},
    rollback: () => {},
  })
  assert.deepEqual(fake.task().agent?.model, selection)
  assert.equal(fake.commits.length, 1)
  assert.deepEqual(fake.commits[0], { selection, expected: route })
  assert.deepEqual(result, { selection, providers: [] })
})

test('task model commit can preserve the profile default while updating only the task model', async (): Promise<void> => {
  const fake = createResources()
  let commitGuardCalls = 0
  let rollbackGuardCalls = 0
  const result = await commitTaskModelSelection(fake.resources as never, { taskId: 'task-1', expectedModel, selection, preserveProfileDefault: true }, route, {
    commit: () => {
      commitGuardCalls++
    },
    rollback: () => {
      rollbackGuardCalls++
    },
  })
  assert.deepEqual(fake.task().agent?.model, selection)
  assert.equal(fake.commits.length, 0, 'profile default selection must not be committed')
  assert.equal(commitGuardCalls, 1)
  assert.equal(rollbackGuardCalls, 0)
  assert.deepEqual(result, { selection: { provider: 'local', model: 'profile-default' }, providers: [] })
})

test('preserveProfileDefault is an optional boolean in the shared selectTaskModel input schema', (): void => {
  const base = { scopeId: 'scope', generation: 'generation', taskId: 'task-1', selection }
  assert.doesNotThrow(() => parseDto(modelMethods.selectTaskModel.input, base))
  assert.doesNotThrow(() => parseDto(modelMethods.selectTaskModel.input, { ...base, preserveProfileDefault: true }))
  assert.doesNotThrow(() => parseDto(modelMethods.selectTaskModel.input, { ...base, preserveProfileDefault: false }))
  assert.throws(() => parseDto(modelMethods.selectTaskModel.input, { ...base, preserveProfileDefault: 'true' }), /Invalid request or response/)
  assert.throws(() => parseDto(modelMethods.selectTaskModel.input, { ...base, preserveProfileDefault: 1 }), /Invalid request or response/)
})

test('preserveProfileDefault task guard failure skips profile commit and leaves the task unchanged', async (): Promise<void> => {
  const fake = createResources()
  let rollbackGuardCalls = 0
  await assert.rejects(
    commitTaskModelSelection(fake.resources as never, { taskId: 'task-1', expectedModel, selection, preserveProfileDefault: true }, route, {
      commit: () => {
        throw new Error('Stale task guard')
      },
      rollback: () => {
        rollbackGuardCalls++
      },
    }),
    /Stale task guard/,
  )
  assert.deepEqual(fake.task().agent?.model, expectedModel)
  assert.equal(fake.commits.length, 0)
  assert.equal(rollbackGuardCalls, 0)
})

test('task context rollback restores compaction fields only while the original model remains', async (): Promise<void> => {
  const oldContext = [{ id: 'old-context', hash: 'a'.repeat(64), bytes: 10 }]
  const compactedContext = [{ id: 'summary-context', hash: 'b'.repeat(64), bytes: 20 }]
  const original = {
    taskId: 'task-1',
    agent: {
      model: expectedModel,
      context: oldContext,
      contextVersion: 1,
      checkpointMessages: 2,
      contextGeneration: 1,
      contextResources: [{ id: 'resource-1', kind: 'text', content: [{ id: 'content-1', hash: 'c'.repeat(64), bytes: 3 }] }],
      compaction: { id: 'compaction-old', status: 'completed' },
    },
  }
  const snapshot = captureTaskContext(original as never)
  const compacted = {
    ...original,
    agent: {
      ...original.agent,
      context: compactedContext,
      contextVersion: 2,
      checkpointMessages: 4,
      contextGeneration: 2,
      contextResources: [{ id: 'resource-2', kind: 'text', content: [{ id: 'content-2', hash: 'd'.repeat(64), bytes: 4 }] }],
      compaction: { id: 'compaction-switch', source: 'model-switch', status: 'completed' },
    },
  }
  let current = structuredClone(compacted)
  let updates = 0
  const resources = {
    readTask: () => structuredClone(current),
    updateTask: async (_id: string, update: (saved: typeof compacted) => typeof compacted, guard?: () => void): Promise<typeof compacted> => {
      updates++
      guard?.()
      current = update(structuredClone(current))
      return structuredClone(current)
    },
  }
  await restoreTaskContext(resources as never, { taskId: 'task-1', expectedModel }, snapshot)
  assert.equal(updates, 1)
  assert.deepEqual(current.agent.context, oldContext)
  assert.equal(current.agent.contextVersion, 1)
  assert.equal(current.agent.checkpointMessages, 2)
  assert.equal(current.agent.contextGeneration, 1)
  assert.deepEqual(current.agent.contextResources, original.agent.contextResources)
  assert.deepEqual(current.agent.compaction, original.agent.compaction)
  assert.deepEqual(current.agent.model, expectedModel)

  current = { ...compacted, agent: { ...compacted.agent, model: selection } }
  const beforeSkip = structuredClone(current)
  await restoreTaskContext(resources as never, { taskId: 'task-1', expectedModel }, snapshot)
  assert.equal(updates, 1, 'a task already on the new model must not have its context rolled back')
  assert.deepEqual(current, beforeSkip)
})
