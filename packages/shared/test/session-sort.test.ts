import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sessionSortFor, sortSessions, sortSessionsByProject, type SessionMetadata } from '@workspace/shared/sessions'

const entry = (id: string, projectId: string, overrides: Partial<SessionMetadata> = {}): SessionMetadata => ({
  id,
  projectId,
  rootTaskId: `root-${id}`,
  title: id,
  titleSource: 'default',
  pinned: false,
  archived: false,
  order: 0,
  updatedAt: 0,
  observed: '',
  seen: '',
  ...overrides,
})

test('session sort keeps pinned rows first and applies recent or manual order inside a project', (): void => {
  const rows = [entry('a', 'one', { order: 20, updatedAt: 10 }), entry('b', 'one', { order: 10, updatedAt: 30 }), entry('pinned', 'one', { order: 30, updatedAt: 5, pinned: true })]
  assert.deepEqual(
    sortSessions(rows, 'recent').map((row) => row.id),
    ['pinned', 'b', 'a'],
  )
  assert.deepEqual(
    sortSessions(rows, 'manual').map((row) => row.id),
    ['pinned', 'b', 'a'],
  )
})

test('per-project sort applies each project mode and falls back to the legacy default', (): void => {
  const rows = [
    entry('a1', 'a', { order: 20, updatedAt: 10 }),
    entry('a2', 'a', { order: 10, updatedAt: 30 }),
    entry('b1', 'b', { order: 20, updatedAt: 10 }),
    entry('b2', 'b', { order: 10, updatedAt: 30 }),
  ]
  const directory = { sort: 'manual' as const, projectSorts: { a: 'recent' as const } }
  assert.equal(sessionSortFor(directory, 'a'), 'recent')
  assert.equal(sessionSortFor(directory, 'b'), 'manual')
  assert.equal(sessionSortFor(undefined, 'a'), 'recent')
  assert.deepEqual(
    sortSessionsByProject(rows, (projectId) => sessionSortFor(directory, projectId)).map((row) => row.id),
    ['a2', 'a1', 'b2', 'b1'],
  )
})
