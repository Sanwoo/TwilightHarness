import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TaskView, WorkbenchSnapshot } from '@workspace/contracts'
import { resourceCatalogRevisions } from '../src/resources/resource-projection.ts'

test('catalog indexing retains the first control match and snapshot ordering within the project', (): void => {
  const task: TaskView['tasks'][number]['task'] = {
    task_id: 'latest',
    project_id: 'project',
    owner_device_id: 'owner',
    task_version: 1,
    revision: 1,
    attempt: 1,
    phase: 'completed',
    question_id: null,
    project_version: 1,
    conversation: { id: 'conversation', rootTaskId: 'root', firstTurnId: 'turn', latestTaskId: 'latest', revision: 1, held: false, turns: [] },
  }
  const local: WorkbenchSnapshot['localTasks'][number] = { taskId: 'root', projectId: 'project', owner: 'owner', version: 1, revision: 3, sequence: 3, phase: 'completed' }
  const snapshot: WorkbenchSnapshot = {
    scopeId: 'scope',
    generation: 'generation',
    revision: 1,
    connected: true,
    sessions: { revision: 1, sort: 'recent', entries: [] },
    projects: [{ id: 'project', name: 'Project' }],
    projectAccess: {},
    control: {
      tasks: [
        { task, current_project_version: 1 },
        { task: { ...task, conversation: { ...task.conversation!, rootTaskId: 'wrong-root' } }, current_project_version: 1 },
      ],
      commands: [],
    },
    localTasks: [local, { ...local, taskId: 'latest', revision: 4 }, { ...local, taskId: 'unrelated' }, { ...local, projectId: 'other', revision: 99 }],
  }
  const result = resourceCatalogRevisions(snapshot)
  assert.deepEqual(JSON.parse(result.latest!), [
    ['latest', 'root'],
    [
      ['root', 1, 3],
      ['latest', 1, 4],
    ],
  ])
  assert.deepEqual(JSON.parse(result.unrelated!), [['unrelated'], [['unrelated', 1, 3]]])
  assert.deepEqual(resourceCatalogRevisions({ ...snapshot, control: null, localTasks: [] }), {})
})
