import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import { openProjectFolderGuarded } from '../src/app/privileged-actions/index.ts'
import type { TrustedConfirmation } from '../src/kernel/policy/index.ts'
import { escapedText } from '../src/kernel/policy/shared.ts'
import { openInboxProfile } from './fixtures/inbox.ts'
import { createTrustedRecorder } from './fixtures/authorization.ts'
import { createTestProject } from './fixtures/projects.ts'

test('opening a project folder confirms once, creates the project and grant atomically, and reuses an existing folder', async (context): Promise<void> => {
  const profile = await mkdtemp(join(tmpdir(), 'TwilightHarness-project-folder-'))
  const opened = await openInboxProfile(profile)
  context.after(async (): Promise<void> => {
    await opened.close()
    await rm(profile, { recursive: true, force: true })
  })
  const folder = join(profile, 'market-research')
  await mkdir(folder)
  const canonical = await realpath(folder)
  let allow = false
  const { requests, trusted } = createTrustedRecorder(() => allow)
  const controller = { use: <T>(operation: (value: typeof opened.resources) => T | Promise<T>): Promise<T> => Promise.resolve(operation(opened.resources)) }
  const input = () => ({ ...opened.resources.scope, expectedRevision: opened.resources.revision() })
  const choose = async (): Promise<string> => folder
  const initial = opened.resources.snapshot()

  requests.length = 0
  const declined = await openProjectFolderGuarded(controller, trusted, input(), choose)
  assert.equal(declined.outcome, 'cancelled')
  assert.equal(declined.snapshot.revision, initial.revision)
  assert.equal(requests.length, 1)
  assert.equal(requests[0]?.kind, 'directory-grant')
  assert.match(requests[0]?.title ?? '', /创建项目并授权文件夹/)
  assert.match(requests[0]?.detail ?? '', /market-research/)
  assert.ok(requests[0]?.detail.includes(escapedText(canonical)))
  assert.equal(declined.snapshot.projects.length, 0)

  const noDialog = await openProjectFolderGuarded(controller, trusted, input(), async () => undefined)
  assert.equal(noDialog.outcome, 'cancelled')
  assert.equal(requests.length, 1, 'cancelling the native folder dialog must not ask for confirmation')

  allow = true
  requests.length = 0
  const created = await openProjectFolderGuarded(controller, trusted, input(), choose)
  assert.equal(created.outcome, 'created')
  assert.ok(created.projectId)
  const project = created.snapshot.projects.find((row) => row.id === created.projectId)!
  assert.equal(project.name, basename(canonical))
  assert.equal(project.folder?.path, canonical)
  assert.equal(project.folder?.name, basename(canonical))
  assert.equal(project.permissions.fileAccess, true)
  assert.equal(project.permissions.modelSend, false)
  assert.equal(project.permissions.browserAccess, false)
  assert.equal(project.grants.length, 1)
  assert.equal(created.snapshot.revision, initial.revision + 1)
  assert.equal(requests.length, 1)

  const revisionBeforeReuse = opened.resources.revision()
  const reused = await openProjectFolderGuarded(controller, trusted, { ...opened.resources.scope, expectedRevision: revisionBeforeReuse }, choose)
  assert.equal(reused.outcome, 'existing')
  assert.equal(reused.projectId, created.projectId)
  assert.equal(reused.snapshot.revision, revisionBeforeReuse)
  assert.equal(reused.snapshot.projects.length, 1)
  assert.equal(requests.length, 1, 'reusing the same folder must not repeat confirmation')

  await opened.resources.permissions({
    ...opened.resources.scope,
    projectId: created.projectId,
    expectedRevision: opened.resources.revision(),
    permissions: { ...project.permissions, fileAccess: false },
  })
  const closed = await openProjectFolderGuarded(controller, trusted, { ...opened.resources.scope, expectedRevision: opened.resources.revision() }, choose)
  assert.equal(closed.outcome, 'existing')
  assert.match(closed.notice ?? '', /文件访问已关闭/)
})

test('project folder creation rejects revision drift during the trusted confirmation and creates no partial project', async (context): Promise<void> => {
  const profile = await mkdtemp(join(tmpdir(), 'TwilightHarness-project-folder-drift-'))
  const opened = await openInboxProfile(profile)
  context.after(async (): Promise<void> => {
    await opened.close()
    await rm(profile, { recursive: true, force: true })
  })
  const existingFolder = join(profile, 'existing-project')
  await mkdir(existingFolder)
  const { project: existing } = await createTestProject(opened.resources, profile, 'existing-project', { folder: existingFolder })
  const folder = join(profile, 'new-project')
  await mkdir(folder)
  const trusted: TrustedConfirmation = {
    confirm: async (): Promise<boolean> => {
      const snapshot = opened.resources.snapshot()
      await opened.resources.saveDraft({
        ...opened.resources.scope,
        projectId: existing.id,
        expectedRevision: snapshot.revision,
        text: 'changed while confirmation was open',
      })
      return true
    },
  }
  const controller = { use: <T>(operation: (value: typeof opened.resources) => T | Promise<T>): Promise<T> => Promise.resolve(operation(opened.resources)) }
  const before = opened.resources.snapshot()
  await assert.rejects(
    openProjectFolderGuarded(controller, trusted, { ...opened.resources.scope, expectedRevision: before.revision }, async () => folder),
    /项目列表已变化/,
  )
  const after = opened.resources.snapshot()
  assert.equal(after.projects.length, 1)
  assert.equal(after.projects[0]?.id, existing.id)
  assert.equal(
    after.projects.some((row) => row.folder?.path === join(profile, 'new-project')),
    false,
  )
})
