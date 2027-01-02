import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openInboxProfile } from './fixtures/inbox.ts'
import { createTestProject } from './fixtures/projects.ts'
import { createSession, listSessions, manageSession } from '../src/sessions/session-manager.ts'

test('session sorting persists per project while catalogs without overrides inherit their default sort', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-session-sort-'))
  const opened = await openInboxProfile(directory)
  context.after(async (): Promise<void> => {
    await opened.close()
    await rm(directory, { recursive: true, force: true })
  })
  const { resources } = opened
  const first = await createTestProject(resources, directory, 'first')
  const second = await createTestProject(resources, directory, 'second')
  const a1 = await createSession(resources, { ...resources.scope, projectId: first.project.id })
  const a2 = await createSession(resources, { ...resources.scope, projectId: first.project.id })
  const b1 = await createSession(resources, { ...resources.scope, projectId: second.project.id })
  const b2 = await createSession(resources, { ...resources.scope, projectId: second.project.id })

  await listSessions(resources, resources.scope)
  await resources.conversations.editCatalog((catalog) => ({
    ...catalog,
    sort: 'manual' as const,
    projectSorts: {},
    entries: catalog.entries.map((entry, index) => ({
      ...entry,
      updatedAt: entry.id === a1.id || entry.id === b1.id ? 30 : 10,
      order: entry.id === a2.id || entry.id === b2.id ? 10 : 20 + index,
    })),
  }))
  await assert.rejects(
    resources.conversations.editCatalog((catalog) => {
      const { projectSorts: _projectSorts, ...missing } = catalog
      return missing as never
    }),
    /Invalid request or response/,
  )
  const legacy = await listSessions(resources, resources.scope)
  assert.equal(legacy.sort, 'manual')
  assert.deepEqual(legacy.projectSorts, {})
  assert.deepEqual(
    legacy.entries.map((entry) => entry.id),
    [a2.id, a1.id, b2.id, b1.id],
  )

  const firstRecent = await manageSession(resources, { ...resources.scope, revision: legacy.revision, action: { kind: 'sort', projectId: first.project.id, value: 'recent' } })
  assert.deepEqual(firstRecent.projectSorts, { [first.project.id]: 'recent' })
  assert.deepEqual(
    firstRecent.entries.map((entry) => entry.id),
    [a1.id, a2.id, b2.id, b1.id],
  )

  await resources.conversations.editCatalog((catalog) => ({ ...catalog, projectSorts: { ...catalog.projectSorts, 'removed-project': 'manual' } }))
  const filtered = await listSessions(resources, resources.scope)
  assert.deepEqual(filtered.projectSorts, { [first.project.id]: 'recent' })

  const bothRecent = await manageSession(resources, { ...resources.scope, revision: filtered.revision, action: { kind: 'sort', projectId: second.project.id, value: 'recent' } })
  assert.deepEqual(bothRecent.projectSorts, { [first.project.id]: 'recent', [second.project.id]: 'recent' })
  assert.deepEqual(
    bothRecent.entries.map((entry) => entry.id),
    [a1.id, a2.id, b1.id, b2.id],
  )

  const moved = await manageSession(resources, { ...resources.scope, revision: bothRecent.revision, action: { kind: 'move', id: a2.id, direction: 'up' } })
  assert.deepEqual(moved.projectSorts, { [first.project.id]: 'manual', [second.project.id]: 'recent' })
  assert.deepEqual(
    moved.entries.map((entry) => entry.id),
    [a2.id, a1.id, b1.id, b2.id],
  )
  await assert.rejects(manageSession(resources, { ...resources.scope, revision: moved.revision, action: { kind: 'sort', projectId: 'missing-project', value: 'recent' } }), /项目/)
})
