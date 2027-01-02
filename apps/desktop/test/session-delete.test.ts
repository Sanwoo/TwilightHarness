import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openInboxProfile } from './fixtures/inbox.ts'
import { createTestProject } from './fixtures/projects.ts'
import { listSessions, manageSession, createSession } from '../src/sessions/session-manager.ts'
import { reconcileSessionDeletions } from '../src/sessions/session-delete.ts'
import { localDirectory } from '../src/profile/directory.ts'

test('deleting a quiescent session removes its journal, tasks, preferences and unreferenced artifacts while preserving other sessions', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-session-delete-'))
  const opened = await openInboxProfile(directory)
  context.after(async (): Promise<void> => {
    await opened.close()
    await rm(directory, { recursive: true, force: true })
  })
  const { resources } = opened
  const profileDirectory = localDirectory(directory, { profileId: 'inbox', deviceId: 'device' })
  const { project } = await createTestProject(resources, directory, 'projects')
  const scope = { ...resources.scope, projectId: project.id }
  const doomed = await createSession(resources, { ...resources.scope, projectId: project.id })
  const survivor = await createSession(resources, { ...resources.scope, projectId: project.id })
  const sharedBlob = resources.writeArtifact(scope, Buffer.from('shared'))
  const doomedDraftBlob = resources.writeArtifact(scope, Buffer.from(JSON.stringify({ version: 1, parts: [], attachments: [], shared: sharedBlob })))
  const survivorDraftBlob = resources.writeArtifact(scope, Buffer.from(JSON.stringify({ version: 1, parts: [], attachments: [], shared: sharedBlob })))
  await resources.conversations.saveChatDraft({ projectId: project.id, conversationId: doomed.id, revision: 0, blob: doomedDraftBlob }, 0)
  await resources.conversations.saveChatDraft({ projectId: project.id, conversationId: survivor.id, revision: 0, blob: survivorDraftBlob }, 0)
  const preferences = resources.loadPreferences(resources.scope)
  const anchor = (conversationId: string) => ({ projectId: project.id, conversationId, taskId: doomed.rootTaskId, messageId: 'message', offset: 0, following: false })
  await resources.savePreferences({ ...resources.scope, expectedRevision: preferences.revision, preferences: preferences.preferences }, anchor(doomed.id))
  const afterDoomedPrefs = resources.loadPreferences(resources.scope)
  await resources.savePreferences({ ...resources.scope, expectedRevision: afterDoomedPrefs.revision, preferences: afterDoomedPrefs.preferences }, anchor(survivor.id))
  assert.equal(resources.loadPreferences(resources.scope).preferences.reading?.length, 2)

  const before = await listSessions(resources, resources.scope)
  const remaining = await manageSession(resources, { ...resources.scope, revision: before.revision, action: { kind: 'delete', id: doomed.id } })
  assert.equal(
    remaining.entries.some((row) => row.id === doomed.id),
    false,
  )
  assert.equal(
    remaining.entries.some((row) => row.id === survivor.id),
    true,
  )
  assert.equal(
    resources.conversations.identities().some((row) => row.id === doomed.id),
    false,
  )
  assert.equal(
    resources.conversations.chatDrafts().some((row) => row.conversationId === doomed.id),
    false,
  )
  assert.equal(
    resources.conversations.chatDrafts().some((row) => row.conversationId === survivor.id),
    true,
  )
  assert.equal(resources.conversations.findById(doomed.id), undefined)
  assert.equal(
    resources.loadPreferences(resources.scope).preferences.reading?.some((row) => row.conversationId === doomed.id),
    false,
  )
  assert.equal(
    resources.loadPreferences(resources.scope).preferences.reading?.some((row) => row.conversationId === survivor.id),
    true,
  )
  assert.throws(() => resources.readArtifact(project.id, doomedDraftBlob))
  assert.match(resources.readArtifact(project.id, survivorDraftBlob), /"version":1/)
  assert.equal(resources.readArtifact(project.id, sharedBlob), 'shared')
  assert.equal(
    resources.journal.files().some((path) => decodeURIComponent(path).includes(doomed.id)),
    false,
  )
  assert.equal(
    resources.journal.files().some((path) => decodeURIComponent(path).includes(survivor.id)),
    true,
  )
  assert.equal(existsSync(join(profileDirectory, 'artifacts', project.id, doomedDraftBlob.id)), false)
  assert.equal(existsSync(join(profileDirectory, 'artifacts', project.id, survivorDraftBlob.id)), true)
  assert.equal(existsSync(join(profileDirectory, 'artifacts', project.id, sharedBlob.id)), true)
})

test('session deletion rejects active tasks and resumes a persisted tombstone during reconciliation', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-session-delete-guard-'))
  const opened = await openInboxProfile(directory)
  context.after(async (): Promise<void> => {
    await opened.close()
    await rm(directory, { recursive: true, force: true })
  })
  const { resources } = opened
  const { project } = await createTestProject(resources, directory, 'projects')
  const scope = { ...resources.scope, projectId: project.id }
  const active = await createSession(resources, { ...resources.scope, projectId: project.id })
  await resources.createTurnTask({
    taskId: active.rootTaskId,
    projectId: project.id,
    owner_device_id: resources.deviceId,
    conversation: { id: active.id, turnId: 'turn-active', history: [] },
    version: 1,
    attempt: 1,
    revision: 0,
    sequence: 0,
    generation: resources.scope.generation,
    phase: 'ready',
    children: [],
    tools: [],
    messages: [],
    usage: { requests: 0, outputTokens: 0 },
    control: { project_version: resources.revision(), question_id: null, in_flight: false, receipts: [] },
  })
  let directoryState = await listSessions(resources, resources.scope)
  await assert.rejects(manageSession(resources, { ...resources.scope, revision: directoryState.revision, action: { kind: 'delete', id: active.id } }), /任务仍在活动/)
  directoryState = await listSessions(resources, resources.scope)
  assert.ok(directoryState.entries.some((row) => row.id === active.id))
  await resources.updateTask(active.rootTaskId, (saved) => ({ ...saved, phase: 'completed' }))
  directoryState = await listSessions(resources, resources.scope)
  await manageSession(resources, { ...resources.scope, revision: directoryState.revision, action: { kind: 'delete', id: active.id } })
  assert.equal(
    (await listSessions(resources, resources.scope)).entries.some((row) => row.id === active.id),
    false,
  )

  const interrupted = await createSession(resources, { ...resources.scope, projectId: project.id })
  const interruptedBlob = resources.writeArtifact(scope, Buffer.from('reconcile'))
  await resources.conversations.saveChatDraft({ projectId: project.id, conversationId: interrupted.id, revision: 0, blob: interruptedBlob }, 0)
  await resources.conversations.editCatalog((catalog) => ({
    ...catalog,
    entries: catalog.entries.map((row) => (row.id === interrupted.id ? { ...row, deleting: true as const } : row)),
  }))
  assert.equal(
    (await listSessions(resources, resources.scope)).entries.some((row) => row.id === interrupted.id),
    false,
  )
  await reconcileSessionDeletions(resources)
  assert.equal(
    resources.conversations.catalog().entries.some((row) => row.id === interrupted.id),
    false,
  )
  assert.equal(
    resources.journal.files().some((path) => decodeURIComponent(path).includes(interrupted.id)),
    false,
  )
  assert.throws(() => resources.readArtifact(project.id, interruptedBlob))
})

test('deleting a source session preserves an independent fork and its inherited input entries', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-session-fork-delete-'))
  const opened = await openInboxProfile(directory)
  context.after(async (): Promise<void> => {
    await opened.close()
    await rm(directory, { recursive: true, force: true })
  })
  const { resources } = opened
  const { project, folder } = await createTestProject(resources, directory, 'projects')
  const scope = { ...resources.scope, projectId: project.id }
  const source = await createSession(resources, { ...resources.scope, projectId: project.id })
  const blob = resources.writeArtifact(scope, Buffer.from('input'))
  await resources.conversations.saveChatInput({ id: randomUUID(), projectId: project.id, conversationId: source.id, taskId: source.rootTaskId, blob })
  const sourceEntry = resources.conversations.catalog().entries.find((row) => row.id === source.id)!
  const seedEvents = resources.journal.events(source.id)
  const conversation = resources.conversations.findById(source.id)!
  const forkId = randomUUID()
  await resources.conversations.create(
    {
      ...sourceEntry,
      id: forkId,
      rootTaskId: randomUUID(),
      title: '分支',
      source: { requestId: randomUUID(), conversationId: source.id, taskId: source.rootTaskId, version: 1, attempt: 1, mode: 'real' },
    },
    resources.deviceId,
    { events: seedEvents, inheritedEventCount: seedEvents.length },
    { cwd: folder, ...(conversation.worktree ? { worktree: conversation.worktree } : {}) },
    undefined,
  )
  assert.ok(resources.journal.entries('input:').some((row) => decodeURIComponent(row.session).includes(forkId)))
  const before = await listSessions(resources, resources.scope)
  await manageSession(resources, { ...resources.scope, revision: before.revision, action: { kind: 'delete', id: source.id } })
  assert.equal(
    resources.journal.files().some((path) => decodeURIComponent(path).includes(source.id)),
    false,
  )
  assert.equal(
    resources.journal.files().some((path) => decodeURIComponent(path).includes(forkId)),
    true,
  )
  assert.ok(resources.conversations.findById(forkId))
  assert.ok(resources.conversations.catalog().entries.some((row) => row.id === forkId))
  assert.ok(resources.journal.entries('input:').some((row) => decodeURIComponent(row.session).includes(forkId)))
})

test('deleting a session closes workflow history handles and removes auxiliary workflow logs', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-session-workflow-delete-'))
  const opened = await openInboxProfile(directory)
  context.after(async (): Promise<void> => {
    await opened.close()
    await rm(directory, { recursive: true, force: true })
  })
  const { resources } = opened
  const { project } = await createTestProject(resources, directory, 'projects')
  const session = await createSession(resources, { ...resources.scope, projectId: project.id })
  const owner = randomUUID()
  const runId = randomUUID()
  const event = { namespace: 'harness.workflow' as const, runId, time: Date.now(), type: 'workflow/start' as const }
  await resources.workflowHistory.record(
    {
      runId,
      owner,
      source: { projectId: project.id, conversationId: session.id, taskId: session.rootTaskId, taskVersion: 1, toolId: 'workflow-call' },
      meta: { name: 'workflow', description: 'delete test' },
    },
    event,
  )
  assert.equal(resources.workflowHistory.list(project.id, session.id).length, 1)
  assert.ok(resources.journal.files().some((path) => decodeURIComponent(path).includes(owner)))
  const before = await listSessions(resources, resources.scope)
  await manageSession(resources, { ...resources.scope, revision: before.revision, action: { kind: 'delete', id: session.id } })
  assert.equal(resources.workflowHistory.list(project.id, session.id).length, 0)
  assert.equal(
    resources.journal.files().some((path) => decodeURIComponent(path).includes(owner)),
    false,
  )
})
