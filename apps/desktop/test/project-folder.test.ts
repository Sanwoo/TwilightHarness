import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import { openProjectFolderGuarded } from '../src/app/privileged-actions/index.ts'
import type { TrustedConfirmation } from '../src/kernel/policy/index.ts'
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
  assert.equal(requests[0]?.title, '打开并授权文件夹')
  assert.equal(requests[0]?.confirmLabel, '打开并授权')
  assert.match(requests[0]?.detail ?? '', /market-research/)
  assert.ok(requests[0]?.detail.includes(`文件夹：${basename(canonical)}`))
  assert.equal(requests[0]?.detail.includes(canonical), false)
  assert.equal(requests[0]?.detail.includes('Renderer'), false)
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
  assert.deepEqual(Object.keys(project.permissions), ['fileAccess'])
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
})

test('reopening an existing folder with file access disabled confirms and atomically re-enables it, while cancelling leaves permissions unchanged', async (context): Promise<void> => {
  const profile = await mkdtemp(join(tmpdir(), 'TwilightHarness-project-folder-reenable-'))
  const opened = await openInboxProfile(profile)
  context.after(async (): Promise<void> => {
    await opened.close()
    await rm(profile, { recursive: true, force: true })
  })
  const folder = join(profile, 'market-research')
  await mkdir(folder)
  const canonical = await realpath(folder)
  const { project, snapshot: createdSnapshot } = await createTestProject(opened.resources, profile, 'market-research', { folder })
  const disabledSnapshot = await opened.resources.permissions({
    ...opened.resources.scope,
    projectId: project.id,
    expectedRevision: createdSnapshot.revision,
    permissions: { ...project.permissions, fileAccess: false },
  })
  let allow = false
  const { requests, trusted } = createTrustedRecorder(() => allow)
  const controller = { use: <T>(operation: (value: typeof opened.resources) => T | Promise<T>): Promise<T> => Promise.resolve(operation(opened.resources)) }
  const choose = async (): Promise<string> => folder

  const declined = await openProjectFolderGuarded(controller, trusted, { ...opened.resources.scope, expectedRevision: disabledSnapshot.revision }, choose)
  assert.equal(declined.outcome, 'cancelled')
  assert.equal(declined.snapshot.revision, disabledSnapshot.revision)
  assert.equal(declined.snapshot.projects.find((row) => row.id === project.id)?.permissions.fileAccess, false)
  assert.equal(requests.length, 1)
  assert.equal(requests[0]?.kind, 'directory-grant')
  assert.equal(requests[0]?.title, '重新启用文件访问')
  assert.equal(requests[0]?.confirmLabel, '重新启用文件访问')
  assert.ok(requests[0]?.detail.includes(`目录：${basename(canonical)}`))
  assert.equal(requests[0]?.detail.includes(canonical), false)
  assert.ok(requests[0]?.detail.includes('恢复可读目录：market-research'))
  assert.ok(requests[0]?.detail.includes('可在项目设置中撤销授权'))
  assert.equal(requests[0]?.detail.includes('Renderer'), false)

  allow = true
  requests.length = 0
  const reopened = await openProjectFolderGuarded(controller, trusted, { ...opened.resources.scope, expectedRevision: disabledSnapshot.revision }, choose)
  assert.equal(reopened.outcome, 'existing')
  assert.equal(reopened.projectId, project.id)
  assert.equal('notice' in reopened, false)
  assert.equal(reopened.snapshot.revision, disabledSnapshot.revision + 1)
  const enabled = reopened.snapshot.projects.find((row) => row.id === project.id)!
  assert.equal(enabled.permissions.fileAccess, true)
  assert.equal(enabled.grants.length, 1)
  assert.equal(reopened.snapshot.projects.length, 1)
  assert.equal(requests.length, 1)
})

test('re-enabling file access rejects state drift during confirmation without partially updating permissions', async (context): Promise<void> => {
  const profile = await mkdtemp(join(tmpdir(), 'TwilightHarness-project-folder-reenable-drift-'))
  const opened = await openInboxProfile(profile)
  context.after(async (): Promise<void> => {
    await opened.close()
    await rm(profile, { recursive: true, force: true })
  })
  const folder = join(profile, 'market-research')
  await mkdir(folder)
  const { project, snapshot: createdSnapshot } = await createTestProject(opened.resources, profile, 'market-research', { folder })
  const disabledSnapshot = await opened.resources.permissions({
    ...opened.resources.scope,
    projectId: project.id,
    expectedRevision: createdSnapshot.revision,
    permissions: { ...project.permissions, fileAccess: false },
  })
  const trusted: TrustedConfirmation = {
    confirm: async (): Promise<boolean> => {
      const snapshot = opened.resources.snapshot()
      await opened.resources.permissions({
        ...opened.resources.scope,
        projectId: project.id,
        expectedRevision: snapshot.revision,
        permissions: { fileAccess: false },
      })
      return true
    },
  }
  const controller = { use: <T>(operation: (value: typeof opened.resources) => T | Promise<T>): Promise<T> => Promise.resolve(operation(opened.resources)) }
  await assert.rejects(
    openProjectFolderGuarded(controller, trusted, { ...opened.resources.scope, expectedRevision: disabledSnapshot.revision }, async () => folder),
    /项目授权已变化/,
  )
  const after = opened.resources.snapshot()
  assert.equal(after.revision, disabledSnapshot.revision + 1)
  const current = after.projects.find((row) => row.id === project.id)!
  assert.equal(current.permissions.fileAccess, false)
  assert.equal(current.grants.length, 1)
  assert.equal(after.projects.length, 1)
})

test('re-enabling file access rejects a target directory identity change during confirmation without partially updating permissions', async (context): Promise<void> => {
  const profile = await mkdtemp(join(tmpdir(), 'TwilightHarness-project-folder-reenable-identity-'))
  const opened = await openInboxProfile(profile)
  context.after(async (): Promise<void> => {
    await opened.close()
    await rm(profile, { recursive: true, force: true })
  })
  const folder = join(profile, 'market-research')
  await mkdir(folder)
  const { project, snapshot: createdSnapshot } = await createTestProject(opened.resources, profile, 'market-research', { folder })
  const disabledSnapshot = await opened.resources.permissions({
    ...opened.resources.scope,
    projectId: project.id,
    expectedRevision: createdSnapshot.revision,
    permissions: { ...project.permissions, fileAccess: false },
  })
  const movedFolder = join(profile, 'market-research-moved')
  const trusted: TrustedConfirmation = {
    confirm: async (): Promise<boolean> => {
      await rename(folder, movedFolder)
      await mkdir(folder)
      return true
    },
  }
  const controller = { use: <T>(operation: (value: typeof opened.resources) => T | Promise<T>): Promise<T> => Promise.resolve(operation(opened.resources)) }
  await assert.rejects(
    openProjectFolderGuarded(controller, trusted, { ...opened.resources.scope, expectedRevision: disabledSnapshot.revision }, async () => folder),
    /所选文件夹已变化/,
  )
  const after = opened.resources.snapshot()
  assert.deepEqual(after, disabledSnapshot)
  const current = after.projects.find((row) => row.id === project.id)!
  assert.equal(current.permissions.fileAccess, false)
  assert.equal(current.grants.length, 1)
  assert.equal(after.projects.length, 1)
})

test('re-enabling file access rejects a deleted target directory during confirmation without updating permissions', async (context): Promise<void> => {
  const profile = await mkdtemp(join(tmpdir(), 'TwilightHarness-project-folder-reenable-deleted-'))
  const opened = await openInboxProfile(profile)
  context.after(async (): Promise<void> => {
    await opened.close()
    await rm(profile, { recursive: true, force: true })
  })
  const folder = join(profile, 'market-research')
  await mkdir(folder)
  const { project, snapshot: createdSnapshot } = await createTestProject(opened.resources, profile, 'market-research', { folder })
  const disabledSnapshot = await opened.resources.permissions({
    ...opened.resources.scope,
    projectId: project.id,
    expectedRevision: createdSnapshot.revision,
    permissions: { ...project.permissions, fileAccess: false },
  })
  const trusted: TrustedConfirmation = {
    confirm: async (): Promise<boolean> => {
      await rm(folder, { recursive: true, force: true })
      return true
    },
  }
  const controller = { use: <T>(operation: (value: typeof opened.resources) => T | Promise<T>): Promise<T> => Promise.resolve(operation(opened.resources)) }
  await assert.rejects(
    openProjectFolderGuarded(controller, trusted, { ...opened.resources.scope, expectedRevision: disabledSnapshot.revision }, async () => folder),
    { message: '所选文件夹已变化，请重新选择文件夹。' },
  )
  const after = opened.resources.snapshot()
  assert.deepEqual(after, disabledSnapshot)
  const current = after.projects.find((row) => row.id === project.id)!
  assert.equal(current.permissions.fileAccess, false)
  assert.equal(current.grants.length, 1)
  assert.equal(after.projects.length, 1)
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
      await opened.resources.permissions({
        ...opened.resources.scope,
        projectId: existing.id,
        expectedRevision: snapshot.revision,
        permissions: { ...existing.permissions },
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
