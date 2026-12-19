import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  TeamError,
  applyTeamTaskUpdate,
  emptyTeam,
  required,
  teamMessageBytes,
  teamMessageContent,
  teamTaskReady,
  writeScopes,
  type TeamState,
  type TeamTask,
  type TeamUpdateTask,
} from '@workspace/shared/tasks'

const task = (patch: Partial<TeamTask> = {}): TeamTask => ({
  id: 'task-1',
  revision: 1,
  subject: 'Subject',
  description: 'Description',
  status: 'pending',
  blockedBy: [],
  writeScopes: [],
  ...patch,
})

const team = (tasks: TeamTask[] = []): TeamState => ({
  id: 'lead',
  revision: 1,
  members: [
    { id: 'member-active', name: 'worker', description: 'Worker', context: 'fresh', phase: 'active', revision: 0, taskId: 'task-member', taskVersion: 1, requestId: 'request-member' },
    { id: 'member-failed', name: 'failed', description: 'Failed', context: 'fork', phase: 'failed', revision: 0, taskId: 'task-failed', taskVersion: 1, requestId: 'request-failed' },
    {
      id: 'member-provisioning',
      name: 'starting',
      description: 'Starting',
      context: 'fresh',
      phase: 'provisioning',
      revision: 0,
      taskId: 'task-starting',
      taskVersion: 1,
      requestId: 'request-starting',
    },
  ],
  tasks,
})

const update = (action: TeamUpdateTask['action'], patch: Partial<TeamUpdateTask> = {}): TeamUpdateTask => ({ taskId: 'task-1', expectedRevision: 1, action, ...patch })
const teamError =
  (code: string) =>
  (error: unknown): boolean => {
    assert.ok(error instanceof TeamError)
    assert.equal(error.code, code)
    return true
  }

test('team metadata helpers validate required text, write scopes and message bounds', () => {
  assert.equal(required('  title  '), 'title')
  assert.throws(() => required('   '), teamError('TEAM_INVALID_ARGUMENT'))
  assert.deepEqual(writeScopes(['./src/', 'src', 'src\\lib\\file.ts', 'src']), ['src', 'src/lib/file.ts'])
  for (const invalid of ['', '/absolute', 'C:/drive', 'a//b', 'a/./b', 'a/../b']) assert.throws(() => writeScopes([invalid]), teamError('TEAM_INVALID_WRITE_SCOPE'))
  const content = teamMessageContent('worker', 'hello')
  assert.deepEqual(content, [
    { type: 'text', text: 'Team message from worker:' },
    { type: 'text', text: 'hello' },
  ])
  assert.ok(teamMessageBytes(content) > 0)
  assert.equal(teamMessageBytes([{ type: 'text', text: 'a' }]), new TextEncoder().encode('[{"type":"text","text":"a"}]').byteLength)
})

test('team task readiness reflects completed dependencies and missing rows', () => {
  const dependent = task({ blockedBy: ['done'] })
  assert.equal(teamTaskReady(team([task({ id: 'done', status: 'completed' })]), dependent), true)
  assert.equal(teamTaskReady(team([task({ id: 'done', status: 'in_progress' })]), dependent), false)
  assert.equal(teamTaskReady(team([]), dependent), false)
  assert.equal(teamTaskReady(team([]), task()), true)
})

test('team task claim, release, complete, reopen and delete transitions enforce ownership and state', () => {
  const current = task()
  const claimed = applyTeamTaskUpdate(team([current]), 'member-active', current, update('claim'))
  assert.equal(claimed.status, 'in_progress')
  assert.equal(claimed.ownerId, 'member-active')
  assert.throws(() => applyTeamTaskUpdate(team([current]), 'member-active', task({ ownerId: 'lead' }), update('claim')), teamError('TEAM_TASK_ALREADY_CLAIMED'))
  assert.throws(() => applyTeamTaskUpdate(team([current]), 'member-active', current, update('claim', { expectedRevision: 2 })), teamError('TEAM_TASK_STALE_REVISION'))
  assert.throws(() => applyTeamTaskUpdate(team([current]), 'member-active', task({ status: 'deleted' }), update('claim')), teamError('TEAM_TASK_DELETED'))
  const blocked = task({ blockedBy: ['missing'] })
  assert.throws(() => applyTeamTaskUpdate(team([blocked]), 'member-active', blocked, update('claim')), teamError('TEAM_TASK_BLOCKED'))
  const inProgress = task({ status: 'in_progress', ownerId: 'member-active' })
  const released = applyTeamTaskUpdate(team([inProgress]), 'member-active', inProgress, update('release'))
  assert.equal(released.status, 'pending')
  assert.equal('ownerId' in released, false)
  const completed = applyTeamTaskUpdate(team([inProgress]), 'member-active', inProgress, update('complete'))
  assert.equal(completed.status, 'completed')
  assert.equal(completed.ownerId, 'member-active')
  assert.throws(() => applyTeamTaskUpdate(team([current]), 'lead', current, update('release')), teamError('TEAM_TASK_INVALID_TRANSITION'))
  assert.throws(() => applyTeamTaskUpdate(team([current]), 'lead', current, update('complete')), teamError('TEAM_TASK_INVALID_TRANSITION'))
  const reopened = applyTeamTaskUpdate(team([completed]), 'lead', completed, update('reopen'))
  assert.equal(reopened.status, 'pending')
  assert.equal('ownerId' in reopened, false)
  assert.throws(() => applyTeamTaskUpdate(team([current]), 'lead', current, update('reopen')), teamError('TEAM_TASK_INVALID_TRANSITION'))
})

test('team task reassign, edit, dependency and delete actions validate lead, members, fields and dependents', () => {
  const current = task({ status: 'in_progress', ownerId: 'member-active' })
  const baseTeam = team([current])
  assert.throws(() => applyTeamTaskUpdate(baseTeam, 'member-active', current, update('reassign', { owner: 'worker' })), teamError('TEAM_LEAD_REQUIRED'))
  const reassigned = applyTeamTaskUpdate(baseTeam, 'lead', current, update('reassign', { owner: 'worker' }))
  assert.equal(reassigned.ownerId, 'member-active')
  assert.equal(reassigned.status, 'in_progress')
  const reassignedLead = applyTeamTaskUpdate(baseTeam, 'lead', current, update('reassign', { owner: ' lead ' }))
  assert.equal(reassignedLead.ownerId, 'lead')
  const unassigned = applyTeamTaskUpdate(baseTeam, 'lead', current, update('reassign', { owner: '  ' }))
  assert.equal(unassigned.status, 'pending')
  assert.equal('ownerId' in unassigned, false)
  assert.throws(() => applyTeamTaskUpdate(baseTeam, 'lead', current, update('reassign', { owner: 'failed' })), teamError('TEAM_MEMBER_NOT_FOUND'))
  assert.throws(() => applyTeamTaskUpdate(baseTeam, 'lead', current, update('reassign', { owner: 'starting' })), teamError('TEAM_MEMBER_NOT_FOUND'))
  assert.throws(() => applyTeamTaskUpdate(baseTeam, 'lead', current, update('reassign', { owner: 'missing' })), teamError('TEAM_MEMBER_NOT_FOUND'))
  const completed = task({ status: 'completed' })
  assert.throws(() => applyTeamTaskUpdate(team([completed]), 'lead', completed, update('reassign', { owner: 'worker' })), teamError('TEAM_TASK_INVALID_TRANSITION'))
  const blocked = task({ blockedBy: ['missing'] })
  assert.throws(() => applyTeamTaskUpdate(team([blocked]), 'lead', blocked, update('reassign', { owner: 'worker' })), teamError('TEAM_TASK_BLOCKED'))
  assert.throws(() => applyTeamTaskUpdate(baseTeam, 'lead', current, update('edit')), teamError('TEAM_INVALID_ARGUMENT'))
  const edited = applyTeamTaskUpdate(baseTeam, 'lead', current, update('edit', { subject: ' New ', description: ' Next ', writeScopes: ['./src/'] }))
  assert.equal(edited.subject, 'New')
  assert.equal(edited.description, 'Next')
  assert.deepEqual(edited.writeScopes, ['src'])
  assert.throws(() => applyTeamTaskUpdate(baseTeam, 'lead', current, update('set_dependencies')), teamError('TEAM_INVALID_ARGUMENT'))
  const withDeps = applyTeamTaskUpdate(baseTeam, 'lead', current, update('set_dependencies', { blockedBy: ['other'] }))
  assert.deepEqual(withDeps.blockedBy, ['other'])
  assert.throws(() => applyTeamTaskUpdate(team([current, task({ id: 'child', blockedBy: ['task-1'] })]), 'lead', current, update('delete')), teamError('TEAM_TASK_HAS_DEPENDENTS'))
  assert.equal(emptyTeam('x').tasks.length, 0)
})
