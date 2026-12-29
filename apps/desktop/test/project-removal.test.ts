import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { ScheduleHistoryRecord } from '@workspace/shared/schedules'
import type { JobView } from '@workspace/shared/capabilities'
import { localMethods } from '@workspace/shared/shell'
import { createSchedules } from '../src/automation/schedules/schedule-host.ts'
import { localDirectory } from '../src/profile/directory.ts'
import { removeProjectGuarded } from '../src/app/privileged-actions/index.ts'
import type { TrustedConfirmation, TrustedConfirmationRequest } from '../src/kernel/policy/index.ts'
import { createSession } from '../src/sessions/session-manager.ts'
import { collectBackup } from '../src/storage/local-backup-collect.ts'
import { createFakeIpcMain, createFakeWindow, createTrustedRecorder, loadMainIpcBundle } from './fixtures/authorization.ts'
import { profileConfirmation } from '../src/app/profile-confirmation.ts'
import { openInboxProfile } from './fixtures/inbox.ts'
import { createTestProject } from './fixtures/projects.ts'
import { scheduleNewSessionTarget } from './fixtures/schedule-service.ts'

const openRemovalProfile = async (directory: string) => {
  const opened = await openInboxProfile(directory)
  const schedules = createSchedules(opened.resources, { allowFakeModel: true, maintenance: { disabled: true } })
  opened.resources.schedules = schedules
  return {
    ...opened,
    schedules,
    profileDirectory: localDirectory(directory, { profileId: 'inbox', deviceId: 'device' }),
    close: async (): Promise<void> => {
      await schedules.dispose()
      await opened.close()
    },
  }
}

const controllerFor = (resources: Awaited<ReturnType<typeof openRemovalProfile>>['resources']) => ({
  use: async <T>(operation: (value: typeof resources) => T | Promise<T>): Promise<T> => operation(resources),
})

const activeJobView = (projectId: string, conversationId: string, taskId: string, status: JobView['status'] = 'running'): JobView => ({
  id: randomUUID(),
  owner: conversationId,
  kind: 'bash',
  label: 'active job',
  source: { projectId, conversationId, taskId, taskVersion: 1, toolId: 'shell' },
  status,
  delivery: 'wakeup',
  startedAt: 1,
  output: { earliest: 0, total: 0 },
})

const removalInput = (resources: Awaited<ReturnType<typeof openRemovalProfile>>['resources'], projectId: string, expectedRevision = resources.revision()) => ({
  ...resources.scope,
  projectId,
  expectedRevision,
})

test('removing a project cleans sessions, tombstones, tasks, jobs/workflows, schedules, event triggers, history, artifacts and preferences while preserving other projects and disk folders', async (context: TestContext): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-project-removal-'))
  let active: Awaited<ReturnType<typeof openRemovalProfile>> | undefined
  context.after(async (): Promise<void> => {
    await active?.close().catch((): void => {})
    await rm(directory, { recursive: true, force: true })
  })
  const first = await openRemovalProfile(directory)
  active = first
  const { resources } = first
  const { project: projectA, folder: folderA } = await createTestProject(resources, directory, 'ProjectA')
  const { project: projectB, folder: folderB } = await createTestProject(resources, directory, 'ProjectB')
  const scopeA = { ...resources.scope, projectId: projectA.id }
  const scopeB = { ...resources.scope, projectId: projectB.id }
  await writeFile(join(folderA, 'keep.txt'), 'disk A')
  await writeFile(join(folderB, 'keep.txt'), 'disk B')

  const sessionA1 = await createSession(resources, scopeA)
  const sessionA2 = await createSession(resources, scopeA)
  const sessionA3 = await createSession(resources, scopeA)
  const sessionA4 = await createSession(resources, scopeA)
  const sessionB = await createSession(resources, scopeB)
  // Remove A4's catalog row only so its orphan identity must be cleaned by project deletion.
  await resources.conversations.editCatalog((catalog) => ({
    ...catalog,
    projectSorts: { ...(catalog.projectSorts ?? {}), [projectA.id]: 'manual', [projectB.id]: 'recent' },
    entries: catalog.entries.filter((row) => row.id !== sessionA4.id).map((row) => (row.id === sessionA2.id ? { ...row, archived: true } : row)),
  }))
  assert.ok(resources.conversations.identities().some((row) => row.id === sessionA4.id && row.projectId === projectA.id))

  // A terminal task tied to session A1, a queued turn is intentionally absent for the deletable case.
  await resources.createTurnTask({
    taskId: sessionA1.rootTaskId,
    projectId: projectA.id,
    owner_device_id: resources.deviceId,
    conversation: { id: sessionA1.id, turnId: 'turn-a', history: [] },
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
  await resources.updateTask(sessionA1.rootTaskId, (saved) => ({ ...saved, phase: 'completed' }))

  // Tombstoned session with an artifact draft to finish during project cleanup.
  const tombBlob = resources.writeArtifact(scopeA, Buffer.from('tombstone draft'))
  await resources.conversations.saveChatDraft({ projectId: projectA.id, conversationId: sessionA3.id, revision: 0, blob: tombBlob }, 0)
  await resources.conversations.editCatalog((catalog) => ({
    ...catalog,
    entries: catalog.entries.map((row) => (row.id === sessionA3.id ? { ...row, deleting: true as const } : row)),
  }))

  // Artifacts/drafts and an orphan file under the project artifact namespace.
  resources.writeArtifact(scopeA, Buffer.from('artifact A'))
  const artifactB = resources.writeArtifact(scopeB, Buffer.from('artifact B'))
  const orphanA = join(first.profileDirectory, 'artifacts', projectA.id, 'orphan.tmp')
  await mkdir(dirname(orphanA), { recursive: true })
  await writeFile(orphanA, 'orphan')
  const savedA = await resources.saveDraft({ ...scopeA, expectedRevision: resources.revision(), text: 'draft A' })
  assert.ok(savedA.projects.find((row) => row.id === projectA.id)?.draftId)
  await resources.saveDraft({ ...scopeB, expectedRevision: resources.revision(), text: 'draft B' })

  const initialPrefs = resources.loadPreferences(resources.scope)
  const anchor = (projectId: string, conversationId: string) => ({ projectId, conversationId, taskId: 'task', messageId: 'm', offset: 0, following: false })
  await resources.savePreferences({ ...resources.scope, expectedRevision: initialPrefs.revision, preferences: initialPrefs.preferences }, anchor(projectA.id, sessionA1.id))
  const nextPrefs = resources.loadPreferences(resources.scope)
  await resources.savePreferences({ ...resources.scope, expectedRevision: nextPrefs.revision, preferences: nextPrefs.preferences }, anchor(projectB.id, sessionB.id))
  // Residual preferences for non-existent sessions must also be removed by project id.
  const residualReading = resources.loadPreferences(resources.scope)
  await resources.savePreferences({ ...resources.scope, expectedRevision: residualReading.revision, preferences: residualReading.preferences }, anchor(projectA.id, 'missing-reading-session'))
  const residualLayout = resources.loadPreferences(resources.scope)
  await resources.savePreferences({ ...resources.scope, expectedRevision: residualLayout.revision, preferences: residualLayout.preferences }, undefined, {
    projectId: projectA.id,
    conversationId: 'missing-layout-session',
    layout: { version: 2, tabs: [], primary: null, secondary: null, active: null, split: false, ratio: 50, mode: 'hidden' },
  })
  const survivingLayout = resources.loadPreferences(resources.scope)
  await resources.savePreferences({ ...resources.scope, expectedRevision: survivingLayout.revision, preferences: survivingLayout.preferences }, undefined, {
    projectId: projectB.id,
    conversationId: sessionB.id,
    layout: { version: 2, tabs: [], primary: null, secondary: null, active: null, split: false, ratio: 50, mode: 'hidden' },
  })

  // Project-scoped schedules/event triggers across every target kind.
  const sessionScheduleA = await first.schedules.createSession({ projectId: projectA.id, sessionId: sessionA1.id }, { title: 'A session schedule', prompt: 'Prompt A', every_seconds: 3600 })
  const newSessionScheduleA = await first.schedules.create({ projectId: projectA.id, target: scheduleNewSessionTarget }, { title: 'A new session schedule', prompt: 'Prompt A', every_seconds: 3600 })
  const commandScheduleA = await first.schedules.create(
    { projectId: projectA.id, target: { kind: 'command', timeoutSeconds: 30, permissionPreset: 'read-only' } },
    { title: 'A command schedule', prompt: 'echo A', every_seconds: 3600 },
  )
  const scriptScheduleA = await first.schedules.create(
    { projectId: projectA.id, target: { kind: 'script', timeoutSeconds: 30, permissionPreset: 'read-only' } },
    { title: 'A script schedule', prompt: 'console.log(1)', every_seconds: 3600 },
  )
  const sessionScheduleB = await first.schedules.createSession({ projectId: projectB.id, sessionId: sessionB.id }, { title: 'B session schedule', prompt: 'Prompt B', every_seconds: 3600 })
  resources.mcp = { view: () => ({ revision: 1, servers: [{ serverName: 'mcp-a', enabled: true }] }), pluginServers: () => [] } as never
  const eventSessionA = await first.schedules.createEventTrigger({
    projectId: projectA.id,
    target: { kind: 'session', sessionId: sessionA1.id },
    title: 'A session event',
    prompt: 'Handle A',
    serverName: 'mcp-a',
    method: 'notifications/a',
  })
  const eventCommandA = await first.schedules.createEventTrigger({
    projectId: projectA.id,
    target: { kind: 'command', timeoutSeconds: 30, permissionPreset: 'read-only' },
    title: 'A command event',
    prompt: 'echo event',
    serverName: 'mcp-a',
    method: 'notifications/a-cmd',
  })
  const eventScriptA = await first.schedules.createEventTrigger({
    projectId: projectA.id,
    target: { kind: 'script', timeoutSeconds: 30, permissionPreset: 'read-only' },
    title: 'A script event',
    prompt: 'console.log(2)',
    serverName: 'mcp-a',
    method: 'notifications/a-script',
  })
  assert.ok(sessionScheduleA.id && newSessionScheduleA.id && commandScheduleA.id && scriptScheduleA.id && sessionScheduleB.id && eventSessionA.id && eventCommandA.id && eventScriptA.id)

  const historyRecord = (projectId: string, runId: string, scheduleId: string): ScheduleHistoryRecord => ({
    runId,
    projectId,
    scheduleId,
    originKind: 'schedule',
    title: 'History record',
    source: 'timer',
    occurrenceAt: '2026-01-01T00:00:00.000Z',
    startedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: '2026-01-01T00:00:01.000Z',
    status: 'launched',
  })
  const historyState = resources.scheduleHistoryStore.read()
  await resources.scheduleHistoryStore.commit(
    historyState.revision,
    () => resources.assertScope(resources.scope),
    (saved) => ({
      revision: saved.revision + 1,
      records: [...saved.records, historyRecord(projectA.id, 'run-a', sessionScheduleA.id), historyRecord(projectB.id, 'run-b', sessionScheduleB.id)],
    }),
  )

  // Job/workflow history in the session journal for A, and a persisted workflow for B.
  await resources.jobHistory.record(activeJobView(projectA.id, sessionA1.id, sessionA1.rootTaskId, 'completed'), 'producer', true)
  const workflowEvent = { namespace: 'harness.workflow' as const, runId: 'workflow-a', time: 1, type: 'workflow/start' as const }
  const workflowAInfo = {
    runId: 'workflow-a',
    owner: sessionA1.id,
    source: { projectId: projectA.id, conversationId: sessionA1.id, taskId: sessionA1.rootTaskId, taskVersion: 1, toolId: 'workflow' },
    meta: { name: 'wf', description: 'workflow A' },
  }
  await resources.workflowHistory.record(workflowAInfo, workflowEvent)
  await resources.workflowHistory.record(workflowAInfo, {
    namespace: 'harness.workflow',
    runId: 'workflow-a',
    time: 2,
    type: 'workflow/end',
    result: { value: null, stopReason: 'completed', agentsStarted: 1 },
  })
  const workflowB = { namespace: 'harness.workflow' as const, runId: 'workflow-b', time: 1, type: 'workflow/start' as const }
  await resources.workflowHistory.record(
    {
      runId: 'workflow-b',
      owner: sessionB.id,
      source: { projectId: projectB.id, conversationId: sessionB.id, taskId: sessionB.rootTaskId, taskVersion: 1, toolId: 'workflow' },
      meta: { name: 'wf', description: 'workflow B' },
    },
    workflowB,
  )

  // Orphan actor/intent/fork:seed entries in a stale project-owned Journal session without catalog/identity rows.
  type RawJournalValue = { revision: number } & Record<string, unknown>
  const orphanJournalSession = 'stale-project-journal-session'
  const recordOrphanJournal = async (key: string, value: Record<string, unknown>): Promise<void> => {
    const store = resources.journal.open({
      session: orphanJournalSession,
      key,
      projectId: projectA.id,
      initial: { ...value, revision: 0 },
      validate: (candidate: unknown): RawJournalValue => candidate as RawJournalValue,
    })
    try {
      await store.commit(
        0,
        () => resources.assertScope(resources.scope),
        (saved) => ({ ...saved, revision: saved.revision + 1 }),
      )
    } finally {
      await store.close()
    }
  }
  await recordOrphanJournal('actor:orphan-actor', { projectId: projectA.id, actorId: 'orphan-actor', phase: 'completed', version: 1, attempt: 1, tools: [], messages: [] })
  await recordOrphanJournal('intent:orphan-intent', { command: { command_id: 'orphan-intent', task_id: sessionA1.rootTaskId, action: { kind: 'submit_turn' } }, status: 'pending' })
  await recordOrphanJournal('fork:seed', { boundary: 0, inheritedEventCount: 1, task: { projectId: projectA.id }, events: [] })
  assert.ok(resources.journal.entry('actor:orphan-actor'))
  assert.ok(resources.journal.entry('intent:orphan-intent'))
  assert.ok(resources.journal.entry('fork:seed'))

  const before = resources.snapshot()
  const detailFolderA = resources.projectSnapshot(projectA.id)?.folder?.path ?? folderA
  const { requests, trusted } = createTrustedRecorder(() => true)
  const removed = await removeProjectGuarded(controllerFor(resources) as never, trusted, removalInput(resources, projectA.id, before.revision))
  assert.equal(requests.length, 1)
  assert.equal(requests[0]!.kind, 'project-removal')
  assert.match(requests[0]!.detail, /ProjectA/)
  assert.ok(requests[0]!.detail.includes(detailFolderA.replaceAll('\\', '\\\\')))
  assert.match(requests[0]!.detail, /将删除 4 个会话、4 个定时日程、3 个事件触发器。/)
  assert.match(requests[0]!.detail, /定时日程/)
  assert.match(requests[0]!.detail, /项目目录磁盘上的文件不受影响/)
  assert.equal(removed.revision, before.revision + 1)
  assert.deepEqual(
    removed.projects.map((row) => row.id),
    [projectB.id],
  )
  assert.equal(existsSync(join(folderA, 'keep.txt')), true, 'project disk files are never deleted')
  assert.equal(existsSync(join(folderB, 'keep.txt')), true)
  assert.equal(existsSync(join(first.profileDirectory, 'artifacts', projectA.id)), false)
  assert.equal(existsSync(join(first.profileDirectory, 'artifacts', projectB.id, artifactB.id)), true)
  assert.equal(existsSync(orphanA), false)
  assert.equal(resources.loadDraft(scopeB).text, 'draft B')

  const catalog = resources.conversations.catalog()
  assert.equal(
    catalog.entries.some((row) => row.projectId === projectA.id),
    false,
  )
  assert.equal(
    catalog.entries.some((row) => row.id === sessionB.id),
    true,
  )
  assert.equal(
    resources.conversations.identities().some((row) => row.projectId === projectA.id),
    false,
  )
  assert.equal(
    resources.conversations.identities().some((row) => row.id === sessionB.id),
    true,
  )
  assert.equal(Object.hasOwn(catalog.projectSorts ?? {}, projectA.id), false)
  assert.equal(catalog.projectSorts?.[projectB.id], 'recent')
  assert.equal(resources.findTask(sessionA1.rootTaskId), undefined)
  assert.equal(
    resources.journal.entries('task:').some((entry) => (entry.metadata as { projectId?: string }).projectId === projectA.id),
    false,
  )
  assert.equal(
    resources.journal.files().some((path) => [sessionA1.id, sessionA2.id, sessionA3.id, sessionA4.id, sessionA1.rootTaskId].some((id) => decodeURIComponent(path).includes(id))),
    false,
  )
  assert.equal(
    resources.journal.entries('job:').some((entry) => (entry.metadata as { job?: { source?: { projectId?: string } } }).job?.source?.projectId === projectA.id),
    false,
  )
  assert.equal(
    resources.journal.entries('workflow:').some((entry) => (entry.metadata as { source?: { projectId?: string } }).source?.projectId === projectA.id),
    false,
  )
  assert.ok(resources.journal.entries('workflow:').some((entry) => (entry.metadata as { source?: { projectId?: string } }).source?.projectId === projectB.id))
  assert.equal(resources.journal.entry('actor:orphan-actor'), undefined)
  assert.equal(resources.journal.entry('intent:orphan-intent'), undefined)
  assert.equal(resources.journal.entry('fork:seed'), undefined)
  assert.equal(
    resources.journal.files().some((path) => decodeURIComponent(path).includes(orphanJournalSession)),
    false,
  )
  assert.equal(
    resources.journal.entries('').some((entry) => decodeURIComponent(entry.session).includes(orphanJournalSession)),
    false,
  )

  const scheduleState = resources.scheduleStore.read()
  assert.equal(
    scheduleState.tasks.some((row) => row.projectId === projectA.id),
    false,
  )
  assert.equal(
    (scheduleState.eventTriggers ?? []).some((row) => row.projectId === projectA.id),
    false,
  )
  assert.ok(scheduleState.tasks.some((row) => row.record.id === sessionScheduleB.id))
  const history = resources.scheduleHistoryStore.read()
  assert.equal(
    history.records.some((record) => record.projectId === projectA.id),
    false,
  )
  assert.ok(history.records.some((record) => record.projectId === projectB.id))
  const preferences = resources.loadPreferences(resources.scope).preferences
  assert.equal(
    preferences.reading?.some((row) => row.projectId === projectA.id),
    false,
  )
  assert.equal(
    preferences.reading?.some((row) => row.conversationId === 'missing-reading-session'),
    false,
  )
  assert.ok(preferences.reading?.some((row) => row.projectId === projectB.id))
  assert.equal(
    preferences.resources?.some((row) => row.projectId === projectA.id),
    false,
  )
  assert.equal(
    preferences.resources?.some((row) => row.conversationId === 'missing-layout-session'),
    false,
  )
  assert.ok(preferences.resources?.some((row) => row.projectId === projectB.id && row.conversationId === sessionB.id))

  // Backup collection must not fail on removed project/schedule history ownership.
  const backupFiles = collectBackup(first.profileDirectory, () => {}, resources.historyRoot)
  assert.equal(
    [...backupFiles.keys()].some((path) => path.startsWith(`artifacts/${projectA.id}/`)),
    false,
  )

  // The remaining project and its data reload through a fresh profile open.
  await first.close()
  active = undefined
  const second = await openRemovalProfile(directory)
  active = second
  assert.deepEqual(
    second.resources.snapshot().projects.map((row) => row.id),
    [projectB.id],
  )
  assert.deepEqual(
    second.resources.conversations.identities().map((row) => row.id),
    [sessionB.id],
  )
  assert.equal(
    second.resources.scheduleStore.read().tasks.some((row) => row.projectId === projectA.id),
    false,
  )
  assert.ok(second.resources.scheduleStore.read().tasks.some((row) => row.projectId === projectB.id))
  assert.equal(
    second.resources.scheduleHistoryStore.read().records.some((record) => record.projectId === projectA.id),
    false,
  )
})

test('project removal requires native confirmation, rejects revision mismatch and drift, and leaves state untouched on cancel', async (context: TestContext): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-project-removal-guards-'))
  const opened = await openRemovalProfile(directory)
  context.after(async (): Promise<void> => {
    await opened.close()
    await rm(directory, { recursive: true, force: true })
  })
  const { resources } = opened
  const { project, folder } = await createTestProject(resources, directory, 'GuardedProject')
  const scope = { ...resources.scope, projectId: project.id }
  const session = await createSession(resources, scope)
  const artifact = resources.writeArtifact(scope, Buffer.from('guarded artifact'))

  const staleTrusted = createTrustedRecorder(() => true)
  await assert.rejects(removeProjectGuarded(controllerFor(resources) as never, staleTrusted.trusted, removalInput(resources, project.id, resources.revision() - 1)), /已变化|刷新|revision/i)
  assert.equal(staleTrusted.requests.length, 0, 'expectedRevision mismatch rejects before confirmation')

  const denied = createTrustedRecorder(() => false)
  await assert.rejects(removeProjectGuarded(controllerFor(resources) as never, denied.trusted, removalInput(resources, project.id)), /取消/)
  assert.equal(denied.requests.length, 1)
  assert.equal(denied.requests[0]!.kind, 'project-removal')
  assert.ok(resources.snapshot().projects.some((row) => row.id === project.id))
  assert.ok(resources.conversations.findById(session.id))
  assert.ok(existsSync(join(folder, 'keep-does-not-exist.txt')) === false)
  assert.ok(resources.readArtifact(project.id, { id: artifact.id, bytes: artifact.bytes, hash: artifact.hash }))

  const unavailable: TrustedConfirmation = {
    confirm: async (): Promise<boolean> => {
      throw new Error('原生确认窗口不可用')
    },
  }
  await assert.rejects(removeProjectGuarded(controllerFor(resources) as never, unavailable, removalInput(resources, project.id)), /原生确认窗口不可用/)
  assert.ok(resources.snapshot().projects.some((row) => row.id === project.id))
  assert.ok(resources.conversations.findById(session.id))
  assert.ok(resources.readArtifact(project.id, { id: artifact.id, bytes: artifact.bytes, hash: artifact.hash }))

  const { LocalOperationError } = await import('../src/storage/local-error.ts')
  const suspendedController = {
    use: async (): Promise<never> => {
      throw new LocalOperationError('Profile lifecycle requires recovery or shutdown retry')
    },
  }
  await assert.rejects(removeProjectGuarded(suspendedController as never, removalInput(resources, project.id)), /主窗口原生确认不可用/)
  assert.ok(resources.snapshot().projects.some((row) => row.id === project.id))

  // Project metadata/revision drift during confirmation rejects before cleanup.
  const beforeDraft = resources.snapshot()
  const revisionDrift: TrustedConfirmation = {
    confirm: async (): Promise<boolean> => {
      await resources.saveDraft({ ...scope, expectedRevision: resources.revision(), text: 'changed during prompt' })
      return true
    },
  }
  await assert.rejects(removeProjectGuarded(controllerFor(resources) as never, revisionDrift, removalInput(resources, project.id, beforeDraft.revision)), /已变化|刷新/)
  assert.ok(resources.snapshot().projects.some((row) => row.id === project.id))
  assert.ok(resources.conversations.findById(session.id))
  assert.ok(resources.readArtifact(project.id, { id: artifact.id, bytes: artifact.bytes, hash: artifact.hash }))

  // Session count drift without project revision change is caught by the binding.
  const beforeSessionDrift = resources.revision()
  const sessionDrift: TrustedConfirmation = {
    confirm: async (): Promise<boolean> => {
      await createSession(resources, scope)
      return true
    },
  }
  await assert.rejects(removeProjectGuarded(controllerFor(resources) as never, sessionDrift, removalInput(resources, project.id, beforeSessionDrift)), /已变化/)
  assert.ok(resources.snapshot().projects.some((row) => row.id === project.id))
  assert.equal(resources.conversations.identities().filter((row) => row.projectId === project.id).length, 2)
  assert.ok(resources.readArtifact(project.id, { id: artifact.id, bytes: artifact.bytes, hash: artifact.hash }))
})

test('project removal rejects a foreign descendant session whose parentSession belongs to the removed project', async (context: TestContext): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-project-removal-descendant-'))
  const opened = await openRemovalProfile(directory)
  context.after(async (): Promise<void> => {
    await opened.close()
    await rm(directory, { recursive: true, force: true })
  })
  const { resources } = opened
  const { project: projectA } = await createTestProject(resources, directory, 'ParentProject')
  const { project: projectB } = await createTestProject(resources, directory, 'ChildProject')
  const sessionA = await createSession(resources, { ...resources.scope, projectId: projectA.id })
  let childProjectId = ''
  const foreign = resources.journal.open<{ revision: number; projectId: string }>({
    session: 'foreign-child-session',
    key: 'actor:foreign-child',
    projectId: projectB.id,
    parentSession: sessionA.id,
    initial: { revision: 0, projectId: projectB.id },
    validate: (value) => {
      const row = value as { revision: number; projectId: string }
      childProjectId = row.projectId
      return row
    },
  })
  await foreign.commit(
    0,
    () => resources.assertScope(resources.scope),
    (saved) => ({ ...saved, revision: saved.revision + 1 }),
  )
  await foreign.close()
  assert.equal(childProjectId, projectB.id)
  const trusted = createTrustedRecorder(() => true)
  await assert.rejects(removeProjectGuarded(controllerFor(resources) as never, trusted.trusted, removalInput(resources, projectA.id)), /跨项目残留/)
  assert.equal(trusted.requests.length, 0, 'cross-project descendant rejects before confirmation')
  assert.ok(resources.snapshot().projects.some((row) => row.id === projectA.id))
  assert.ok(resources.conversations.findById(sessionA.id))
  assert.ok(resources.journal.header('foreign-child-session'))
})

test('project removal precheck rejects active tasks, queued turns and active jobs before any confirmation or cleanup', async (context: TestContext): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-project-removal-active-'))
  const opened = await openRemovalProfile(directory)
  context.after(async (): Promise<void> => {
    await opened.close()
    await rm(directory, { recursive: true, force: true })
  })
  const { resources } = opened
  const { trusted, requests } = createTrustedRecorder(() => true)
  const controller = controllerFor(resources)

  const taskProject = (await createTestProject(resources, directory, 'TaskProject')).project
  const taskSession = await createSession(resources, { ...resources.scope, projectId: taskProject.id })
  await resources.createTurnTask({
    taskId: taskSession.rootTaskId,
    projectId: taskProject.id,
    owner_device_id: resources.deviceId,
    conversation: { id: taskSession.id, turnId: 'turn-active', history: [] },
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
  const beforeTasks = resources.snapshot()
  await assert.rejects(removeProjectGuarded(controller as never, trusted, removalInput(resources, taskProject.id)), /任务.*活动|活动.*任务|先停止/)
  assert.equal(requests.length, 0)
  assert.deepEqual(resources.snapshot(), beforeTasks)

  const queueProject = (await createTestProject(resources, directory, 'QueueProject')).project
  const queueSession = await createSession(resources, { ...resources.scope, projectId: queueProject.id })
  const turn = {
    id: 'turn-waiting',
    requestId: 'req-waiting',
    source: { kind: 'user' as const },
    content: [{ kind: 'text' as const, text: 'queued turn' }],
    target: 'next-turn' as const,
    wakeup: true,
    inputHash: 'a'.repeat(64),
    acceptedAt: 1,
    acceptedRevision: 1,
    queueOrder: 1,
    included: [],
    submittedTaskId: queueSession.rootTaskId,
    submittedTaskVersion: 1,
    previousTaskId: null,
    revision: 1,
    text: 'queued turn',
    status: 'waiting' as const,
    notice: '',
    createdAt: 1,
    projectVersion: 1,
  }
  await resources.conversations.update(queueSession.id, (saved) => ({ ...saved, turns: [...saved.turns, turn] }))
  const beforeQueue = resources.snapshot()
  await assert.rejects(removeProjectGuarded(controller as never, trusted, removalInput(resources, queueProject.id)), /排队|执行中的要求|先处理/)
  assert.equal(requests.length, 0)
  assert.deepEqual(resources.snapshot(), beforeQueue)

  const jobProject = (await createTestProject(resources, directory, 'JobProject')).project
  const jobSession = await createSession(resources, { ...resources.scope, projectId: jobProject.id })
  const previousJobs = resources.jobs
  resources.jobs = { list: () => [activeJobView(jobProject.id, jobSession.id, jobSession.rootTaskId)] } as never
  const beforeJob = resources.snapshot()
  await assert.rejects(removeProjectGuarded(controller as never, trusted, removalInput(resources, jobProject.id)), /活动后台 Job|后台 Job|Job/)
  assert.equal(requests.length, 0)
  assert.deepEqual(resources.snapshot(), beforeJob)
  if (previousJobs) resources.jobs = previousJobs
  else delete resources.jobs

  const childProject = (await createTestProject(resources, directory, 'ChildProject')).project
  const childSession = await createSession(resources, { ...resources.scope, projectId: childProject.id })
  await resources.createTurnTask({
    taskId: childSession.rootTaskId,
    projectId: childProject.id,
    owner_device_id: resources.deviceId,
    conversation: { id: childSession.id, turnId: 'turn-child', history: [] },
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
  await resources.updateTask(childSession.rootTaskId, (saved) => ({
    ...saved,
    phase: 'completed',
    children: [{ id: 'child-active', phase: 'running', version: 1, attempt: 1 }],
  }))
  const beforeChild = resources.snapshot()
  await assert.rejects(removeProjectGuarded(controller as never, trusted, removalInput(resources, childProject.id)), /子 Agent|子代理/)
  assert.equal(requests.length, 0)
  assert.deepEqual(resources.snapshot(), beforeChild)

  const unknownProject = (await createTestProject(resources, directory, 'UnknownEffectProject')).project
  const unknownScope = { ...resources.scope, projectId: unknownProject.id }
  const unknownSession = await createSession(resources, { ...resources.scope, projectId: unknownProject.id })
  const unknownIntent = resources.writeArtifact(unknownScope, Buffer.from('tool intent'))
  await resources.createTurnTask({
    taskId: unknownSession.rootTaskId,
    projectId: unknownProject.id,
    owner_device_id: resources.deviceId,
    conversation: { id: unknownSession.id, turnId: 'turn-unknown', history: [] },
    version: 1,
    attempt: 1,
    revision: 0,
    sequence: 0,
    generation: resources.scope.generation,
    phase: 'ready',
    children: [],
    tools: [{ id: 'tool-unknown', intent: unknownIntent, result: null }],
    messages: [],
    usage: { requests: 0, outputTokens: 0 },
    control: { project_version: resources.revision(), question_id: null, in_flight: false, receipts: [] },
  })
  await resources.updateTask(unknownSession.rootTaskId, (saved) => ({ ...saved, phase: 'completed' }))
  const beforeUnknown = resources.snapshot()
  await assert.rejects(removeProjectGuarded(controller as never, trusted, removalInput(resources, unknownProject.id)), /任务.*活动|需要核验|核验/)
  assert.equal(requests.length, 0)
  assert.deepEqual(resources.snapshot(), beforeUnknown)

  const workflowProject = (await createTestProject(resources, directory, 'WorkflowProject')).project
  const workflowSession = await createSession(resources, { ...resources.scope, projectId: workflowProject.id })
  const workflowSource = { projectId: workflowProject.id, conversationId: workflowSession.id, taskId: workflowSession.rootTaskId, taskVersion: 1, toolId: 'workflow' }
  await resources.workflowHistory.record(
    { runId: 'active-workflow', owner: workflowSession.id, source: workflowSource, meta: { name: 'active', description: 'active workflow' } },
    { namespace: 'harness.workflow', runId: 'active-workflow', time: 1, type: 'workflow/start' },
  )
  const beforeWorkflow = resources.snapshot()
  await assert.rejects(removeProjectGuarded(controller as never, trusted, removalInput(resources, workflowProject.id)), /活动 Workflow|Workflow/)
  assert.equal(requests.length, 0)
  assert.deepEqual(resources.snapshot(), beforeWorkflow)
})

test('project removal precheck rejects pendingLaunch, in-flight delivery and active PTC/process without cleanup', async (context: TestContext): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-project-removal-schedule-'))
  const opened = await openRemovalProfile(directory)
  context.after(async (): Promise<void> => {
    await opened.close()
    await rm(directory, { recursive: true, force: true })
  })
  const { resources } = opened
  const { trusted, requests } = createTrustedRecorder(() => true)
  const controller = controllerFor(resources)
  const { project, folder } = await createTestProject(resources, directory, 'ScheduleBlockedProject')
  const session = await createSession(resources, { ...resources.scope, projectId: project.id })
  const scope = { ...resources.scope, projectId: project.id }
  const artifact = resources.writeArtifact(scope, Buffer.from('sched artifact'))
  const schedule = await opened.schedules.createSession({ projectId: project.id, sessionId: session.id }, { title: 'Blocked schedule', prompt: 'Prompt', every_seconds: 3600 })

  const pending = { runId: 'pending-project-run', source: 'timer' as const, occurrenceAt: '2026-01-01T00:00:00.000Z', startedAt: '2026-01-01T00:00:01.000Z' }
  await resources.scheduleStore.commit(
    resources.scheduleStore.revision(),
    () => resources.assertScope(resources.scope),
    (state) => ({
      ...state,
      revision: state.revision + 1,
      tasks: state.tasks.map((row) => (row.record.id === schedule.id ? { ...row, pendingLaunch: pending } : row)),
    }),
  )
  const beforePending = resources.snapshot()
  await assert.rejects(removeProjectGuarded(controller as never, trusted, removalInput(resources, project.id)), /启动中的日程|启动中/)
  assert.equal(requests.length, 0)
  assert.deepEqual(resources.snapshot(), beforePending)
  assert.ok(existsSync(join(folder, 'unused-safe-check')) === false)
  assert.ok(resources.scheduleStore.read().tasks.some((row) => row.record.id === schedule.id))
  await resources.scheduleStore.commit(
    resources.scheduleStore.revision(),
    () => resources.assertScope(resources.scope),
    (state) => ({
      ...state,
      revision: state.revision + 1,
      tasks: state.tasks.map((row): typeof row => {
        if (row.record.id !== schedule.id) return row
        const { pendingLaunch: _pending, ...rest } = row
        return rest
      }),
    }),
  )

  const realSchedules = resources.schedules!
  resources.schedules = { ...realSchedules, projectActivity: () => ({ taskCount: 1, eventTriggerCount: 0, pendingLaunch: false, scheduleDeliveryActive: true, eventDeliveryActive: false }) } as never
  const beforeDelivery = resources.snapshot()
  await assert.rejects(removeProjectGuarded(controller as never, trusted, removalInput(resources, project.id)), /投递中/)
  assert.equal(requests.length, 0)
  assert.deepEqual(resources.snapshot(), beforeDelivery)
  resources.schedules = realSchedules

  const ptcCalls: number[] = []
  const previousPtc = resources.ptc
  resources.ptc = {
    invalidate: async () => {
      ptcCalls.push(1)
    },
    isActive: () => true,
  } as never
  await assert.rejects(removeProjectGuarded(controller as never, trusted, removalInput(resources, project.id)), /PTC/)
  assert.equal(ptcCalls.length, 0, 'active PTC precheck must reject before cleanup invalidation')
  assert.equal(requests.length, 0)
  if (previousPtc) resources.ptc = previousPtc
  else delete resources.ptc

  const processCalls: number[] = []
  const previousProcesses = resources.processes
  resources.processes = {
    cancel: async () => {
      processCalls.push(1)
    },
    isActive: () => true,
  } as never
  await assert.rejects(removeProjectGuarded(controller as never, trusted, removalInput(resources, project.id)), /活动进程|进程/)
  assert.equal(processCalls.length, 0, 'active process precheck must reject before cleanup cancellation')
  assert.equal(requests.length, 0)
  if (previousProcesses) resources.processes = previousProcesses
  else delete resources.processes

  resources.mcp = { view: () => ({ revision: 1, servers: [{ serverName: 'mcp-a', enabled: true }] }), pluginServers: () => [] } as never
  const eventTrigger = await opened.schedules.createEventTrigger({
    projectId: project.id,
    target: { kind: 'command', timeoutSeconds: 30, permissionPreset: 'read-only' },
    title: 'Blocked event trigger',
    prompt: 'echo blocked event',
    serverName: 'mcp-a',
    method: 'notifications/blocked',
  })
  const pendingEvent = { runId: 'pending-event-run', source: 'mcp-event' as const, occurrenceAt: '2026-01-01T00:00:00.000Z', startedAt: '2026-01-01T00:00:01.000Z' }
  await resources.scheduleStore.commit(
    resources.scheduleStore.revision(),
    () => resources.assertScope(resources.scope),
    (state) => ({
      ...state,
      revision: state.revision + 1,
      eventTriggers: (state.eventTriggers ?? []).map((row) => (row.id === eventTrigger.id ? { ...row, pendingLaunch: pendingEvent } : row)),
    }),
  )
  const beforeEventPending = resources.snapshot()
  await assert.rejects(removeProjectGuarded(controller as never, trusted, removalInput(resources, project.id)), /启动中的日程|启动中/)
  assert.equal(requests.length, 0)
  assert.deepEqual(resources.snapshot(), beforeEventPending)
  assert.ok((resources.scheduleStore.read().eventTriggers ?? []).some((row) => row.id === eventTrigger.id))
  await resources.scheduleStore.commit(
    resources.scheduleStore.revision(),
    () => resources.assertScope(resources.scope),
    (state) => ({
      ...state,
      revision: state.revision + 1,
      eventTriggers: (state.eventTriggers ?? []).map((row): NonNullable<typeof state.eventTriggers>[number] => {
        if (row.id !== eventTrigger.id) return row
        const { pendingLaunch: _pending, ...rest } = row
        return rest
      }),
    }),
  )

  resources.schedules = { ...realSchedules, projectActivity: () => ({ taskCount: 1, eventTriggerCount: 1, pendingLaunch: false, scheduleDeliveryActive: false, eventDeliveryActive: true }) } as never
  const beforeEventDelivery = resources.snapshot()
  await assert.rejects(removeProjectGuarded(controller as never, trusted, removalInput(resources, project.id)), /投递中/)
  assert.equal(requests.length, 0)
  assert.deepEqual(resources.snapshot(), beforeEventDelivery)
  resources.schedules = realSchedules

  assert.ok(resources.readArtifact(project.id, { id: artifact.id, bytes: artifact.bytes, hash: artifact.hash }))
  assert.ok(resources.conversations.findById(session.id))
  assert.ok(resources.scheduleStore.read().tasks.some((row) => row.record.id === schedule.id))
  assert.ok((resources.scheduleStore.read().eventTriggers ?? []).some((row) => row.id === eventTrigger.id))
})

test('project removal clears schedule stores and history when Schedule service is unavailable', async (context: TestContext): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-project-removal-fallback-'))
  const opened = await openRemovalProfile(directory)
  context.after(async (): Promise<void> => {
    await opened.close()
    await rm(directory, { recursive: true, force: true })
  })
  const { resources } = opened
  const { project: projectA } = await createTestProject(resources, directory, 'FallbackA')
  const { project: projectB } = await createTestProject(resources, directory, 'FallbackB')
  const sessionA = await createSession(resources, { ...resources.scope, projectId: projectA.id })
  const sessionB = await createSession(resources, { ...resources.scope, projectId: projectB.id })
  const scopeA = { ...resources.scope, projectId: projectA.id }
  const artifactA = resources.writeArtifact(scopeA, Buffer.from('fallback artifact A'))
  const artifactB = resources.writeArtifact({ ...resources.scope, projectId: projectB.id }, Buffer.from('fallback artifact B'))
  const scheduleA = await opened.schedules.createSession({ projectId: projectA.id, sessionId: sessionA.id }, { title: 'Fallback A schedule', prompt: 'Prompt A', every_seconds: 3600 })
  const scheduleB = await opened.schedules.createSession({ projectId: projectB.id, sessionId: sessionB.id }, { title: 'Fallback B schedule', prompt: 'Prompt B', every_seconds: 3600 })
  resources.mcp = { view: () => ({ revision: 1, servers: [{ serverName: 'mcp-a', enabled: true }] }), pluginServers: () => [] } as never
  const triggerA = await opened.schedules.createEventTrigger({
    projectId: projectA.id,
    target: { kind: 'command', timeoutSeconds: 30, permissionPreset: 'read-only' },
    title: 'Fallback A event',
    prompt: 'echo fallback',
    serverName: 'mcp-a',
    method: 'notifications/fallback',
  })
  const record = (projectId: string, runId: string, scheduleId: string): ScheduleHistoryRecord => ({
    runId,
    projectId,
    scheduleId,
    originKind: 'schedule',
    title: 'Fallback history',
    source: 'timer',
    occurrenceAt: '2026-01-01T00:00:00.000Z',
    startedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: '2026-01-01T00:00:01.000Z',
    status: 'launched',
  })
  const historyState = resources.scheduleHistoryStore.read()
  await resources.scheduleHistoryStore.commit(
    historyState.revision,
    () => resources.assertScope(resources.scope),
    (saved) => ({
      revision: saved.revision + 1,
      records: [...saved.records, record(projectA.id, 'fallback-run-a', scheduleA.id), record(projectB.id, 'fallback-run-b', scheduleB.id)],
    }),
  )

  const savedSchedules = resources.schedules!
  delete resources.schedules
  const { trusted, requests } = createTrustedRecorder(() => true)
  const removed = await removeProjectGuarded(controllerFor(resources) as never, trusted, removalInput(resources, projectA.id))
  assert.equal(requests.length, 1)
  assert.deepEqual(
    removed.projects.map((row) => row.id),
    [projectB.id],
  )
  const scheduleState = resources.scheduleStore.read()
  assert.equal(
    scheduleState.tasks.some((row) => row.projectId === projectA.id),
    false,
  )
  assert.equal(
    (scheduleState.eventTriggers ?? []).some((row) => row.projectId === projectA.id || row.id === triggerA.id),
    false,
  )
  assert.ok(scheduleState.tasks.some((row) => row.record.id === scheduleB.id))
  assert.equal(
    resources.scheduleHistoryStore.read().records.some((entry) => entry.projectId === projectA.id),
    false,
  )
  assert.ok(resources.scheduleHistoryStore.read().records.some((entry) => entry.projectId === projectB.id))
  assert.equal(existsSync(join(opened.profileDirectory, 'artifacts', projectA.id)), false)
  assert.equal(existsSync(join(opened.profileDirectory, 'artifacts', projectB.id, artifactB.id)), true)
  assert.equal(existsSync(join(opened.profileDirectory, 'artifacts', projectB.id, artifactA.id)), false)
  assert.ok(resources.readArtifact(projectB.id, artifactB))
  resources.schedules = savedSchedules
})

test('project removal uses the live Profile confirmation channel, fails closed when unavailable and aborts on suspend', async (context: TestContext): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-project-removal-profile-confirm-'))
  const opened = await openRemovalProfile(directory)
  context.after(async (): Promise<void> => {
    await opened.close()
    await rm(directory, { recursive: true, force: true })
  })
  const { resources } = opened
  const { project } = await createTestProject(resources, directory, 'ProfileConfirmProject')
  const scope = { ...resources.scope, projectId: project.id }
  const session = await createSession(resources, scope)
  const artifact = resources.writeArtifact(scope, Buffer.from('profile confirmation artifact'))
  const input = removalInput(resources, project.id)

  await assert.rejects(removeProjectGuarded(controllerFor(resources) as never, input), /主窗口原生确认不可用/)
  assert.ok(resources.snapshot().projects.some((row) => row.id === project.id))
  assert.ok(resources.conversations.findById(session.id))
  assert.ok(resources.readArtifact(project.id, { id: artifact.id, bytes: artifact.bytes, hash: artifact.hash }))

  const channel = profileConfirmation(resources)
  const started = Promise.withResolvers<void>()
  let captured: TrustedConfirmationRequest | undefined
  let aborted = false
  const trusted: TrustedConfirmation = {
    confirm: async (request, options): Promise<boolean> => {
      captured = request
      started.resolve()
      return new Promise<boolean>((resolve): void => {
        const signal = options?.signal
        if (!signal || signal.aborted) {
          resolve(false)
          return
        }
        signal.addEventListener(
          'abort',
          (): void => {
            aborted = true
            resolve(false)
          },
          { once: true },
        )
      })
    },
  }
  const release = channel.attach({ trusted, available: () => true })
  try {
    assert.equal(channel.available(), true)
    const pending = removeProjectGuarded(controllerFor(resources) as never, input)
    await started.promise
    assert.equal(captured?.kind, 'project-removal')
    assert.ok(captured?.detail.includes('将删除 1 个会话、0 个定时日程、0 个事件触发器。'))
    channel.suspend()
    await assert.rejects(pending, /取消/)
    assert.equal(aborted, true, 'Profile suspend aborts the in-flight prompt signal')
    assert.equal(channel.available(), false)
    assert.ok(resources.snapshot().projects.some((row) => row.id === project.id))
    assert.ok(resources.conversations.findById(session.id))
    assert.ok(resources.readArtifact(project.id, { id: artifact.id, bytes: artifact.bytes, hash: artifact.hash }))
    await assert.rejects(removeProjectGuarded(controllerFor(resources) as never, input), /主窗口原生确认不可用/)
  } finally {
    release()
    channel.cancel(true)
  }
})

test('project removal commit recheck rejects active Job, PTC and process that appear after confirmation without cleanup', async (context: TestContext): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-project-removal-recheck-'))
  const opened = await openRemovalProfile(directory)
  context.after(async (): Promise<void> => {
    await opened.close()
    await rm(directory, { recursive: true, force: true })
  })
  const { resources } = opened
  const { project } = await createTestProject(resources, directory, 'RecheckProject')
  const scope = { ...resources.scope, projectId: project.id }
  const session = await createSession(resources, scope)
  const artifact = resources.writeArtifact(scope, Buffer.from('recheck artifact'))
  const previousJobs = resources.jobs
  const previousPtc = resources.ptc
  const previousProcesses = resources.processes
  let ptcCancels = 0
  let processCancels = 0

  const expectRejectedAfterMutation = async (pattern: RegExp, mutate: () => () => void): Promise<void> => {
    const requests: TrustedConfirmationRequest[] = []
    let restore: (() => void) | undefined
    const trusted: TrustedConfirmation = {
      confirm: async (request): Promise<boolean> => {
        requests.push(request)
        restore = mutate()
        return true
      },
    }
    try {
      await assert.rejects(removeProjectGuarded(controllerFor(resources) as never, trusted, removalInput(resources, project.id)), pattern)
    } finally {
      restore?.()
    }
    assert.equal(requests.length, 1)
    assert.ok(resources.snapshot().projects.some((row) => row.id === project.id))
    assert.ok(resources.conversations.findById(session.id))
    assert.ok(resources.readArtifact(project.id, { id: artifact.id, bytes: artifact.bytes, hash: artifact.hash }))
  }

  await expectRejectedAfterMutation(/活动后台 Job/, () => {
    resources.jobs = { list: () => [activeJobView(project.id, session.id, session.rootTaskId)] } as never
    return (): void => {
      if (previousJobs) resources.jobs = previousJobs
      else delete resources.jobs
    }
  })
  await expectRejectedAfterMutation(/PTC/, () => {
    resources.ptc = {
      invalidate: async () => {
        ptcCancels++
      },
      isActive: () => true,
    } as never
    return (): void => {
      if (previousPtc) resources.ptc = previousPtc
      else delete resources.ptc
    }
  })
  await expectRejectedAfterMutation(/活动进程|进程/, () => {
    resources.processes = {
      cancel: async () => {
        processCancels++
      },
      isActive: () => true,
    } as never
    return (): void => {
      if (previousProcesses) resources.processes = previousProcesses
      else delete resources.processes
    }
  })
  assert.equal(ptcCancels, 0, 'commit recheck must reject before PTC invalidation')
  assert.equal(processCancels, 0, 'commit recheck must reject before process cancellation')
})

test('project removal binding rejects same-count schedule content edits during confirmation', async (context: TestContext): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-project-removal-schedule-drift-'))
  const opened = await openRemovalProfile(directory)
  context.after(async (): Promise<void> => {
    await opened.close()
    await rm(directory, { recursive: true, force: true })
  })
  const { resources } = opened
  const { project } = await createTestProject(resources, directory, 'ScheduleDriftProject')
  const scope = { ...resources.scope, projectId: project.id }
  const session = await createSession(resources, scope)
  const schedule = await opened.schedules.createSession({ projectId: project.id, sessionId: session.id }, { title: 'Stable count schedule', prompt: 'Prompt', every_seconds: 3600 })
  const beforeRevision = resources.revision()
  const requests: TrustedConfirmationRequest[] = []
  const trusted: TrustedConfirmation = {
    confirm: async (request): Promise<boolean> => {
      requests.push(request)
      const state = resources.scheduleStore.read()
      await resources.scheduleStore.commit(
        state.revision,
        () => resources.assertScope(resources.scope),
        (saved) => ({
          ...saved,
          revision: saved.revision + 1,
          tasks: saved.tasks.map((row) => (row.record.id === schedule.id ? { ...row, record: { ...row.record, title: 'Edited during confirmation' } } : row)),
        }),
      )
      return true
    },
  }
  await assert.rejects(removeProjectGuarded(controllerFor(resources) as never, trusted, removalInput(resources, project.id, beforeRevision)), /已变化|重新确认/)
  assert.equal(requests.length, 1)
  assert.ok(requests[0]!.detail.includes('将删除 1 个会话、1 个定时日程、0 个事件触发器。'))
  assert.ok(resources.snapshot().projects.some((row) => row.id === project.id))
  assert.ok(resources.conversations.findById(session.id))
  assert.equal(resources.scheduleStore.read().tasks.find((row) => row.record.id === schedule.id)?.record.title, 'Edited during confirmation')
})

test('project removal retries idempotently after partial session and artifact cleanup failures while keeping the project row', async (context: TestContext): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-project-removal-retry-'))
  const opened = await openRemovalProfile(directory)
  context.after(async (): Promise<void> => {
    await opened.close()
    await rm(directory, { recursive: true, force: true })
  })
  const { resources } = opened
  const { project } = await createTestProject(resources, directory, 'RetryProject')
  const scope = { ...resources.scope, projectId: project.id }
  await createSession(resources, scope)
  await createSession(resources, scope)
  resources.writeArtifact(scope, Buffer.from('retry artifact'))
  await opened.schedules.createSession(
    { projectId: project.id, sessionId: (await resources.conversations.identities().find((row) => row.projectId === project.id))!.id },
    { title: 'Retry schedule', prompt: 'Prompt', every_seconds: 3600 },
  )
  const beforeRevision = resources.revision()
  const { trusted, requests } = createTrustedRecorder(() => true)

  const originalRemoveTasks = resources.removeTasks
  let failedTasks = false
  resources.removeTasks = async (ids): Promise<void> => {
    if (!failedTasks) {
      failedTasks = true
      throw new Error('injected partial session cleanup failure')
    }
    await originalRemoveTasks(ids)
  }
  try {
    await assert.rejects(removeProjectGuarded(controllerFor(resources) as never, trusted, removalInput(resources, project.id, beforeRevision)), /injected partial session cleanup failure/)
  } finally {
    resources.removeTasks = originalRemoveTasks
  }
  assert.equal(resources.revision(), beforeRevision)
  assert.ok(resources.snapshot().projects.some((row) => row.id === project.id))
  assert.equal(
    resources.scheduleStore.read().tasks.some((row) => row.projectId === project.id),
    false,
  )
  assert.ok(resources.conversations.catalog().entries.some((row) => row.projectId === project.id && row.deleting === true))
  assert.ok(existsSync(join(opened.profileDirectory, 'artifacts', project.id)))

  const originalRemoveArtifacts = resources.removeProjectArtifacts
  let failedArtifacts = false
  resources.removeProjectArtifacts = (projectId): void => {
    originalRemoveArtifacts(projectId)
    if (!failedArtifacts) {
      failedArtifacts = true
      throw new Error('injected artifact cleanup failure')
    }
  }
  try {
    await assert.rejects(removeProjectGuarded(controllerFor(resources) as never, trusted, removalInput(resources, project.id, beforeRevision)), /injected artifact cleanup failure/)
  } finally {
    resources.removeProjectArtifacts = originalRemoveArtifacts
  }
  assert.equal(resources.revision(), beforeRevision)
  assert.ok(resources.snapshot().projects.some((row) => row.id === project.id))
  assert.equal(
    resources.conversations.catalog().entries.some((row) => row.projectId === project.id),
    false,
  )
  assert.equal(
    resources.conversations.identities().some((row) => row.projectId === project.id),
    false,
  )
  assert.equal(existsSync(join(opened.profileDirectory, 'artifacts', project.id)), false)

  const removed = await removeProjectGuarded(controllerFor(resources) as never, trusted, removalInput(resources, project.id, beforeRevision))
  assert.equal(requests.length, 3)
  assert.equal(removed.revision, beforeRevision + 1)
  assert.deepEqual(
    removed.projects.map((row) => row.id),
    [],
  )
})

test('project artifact cleanup rejects invalid ids and symlinked artifact directories without deleting targets', async (context: TestContext): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-project-removal-artifacts-'))
  const external = await mkdtemp(join(tmpdir(), 'TwilightHarness-project-removal-artifacts-target-'))
  const externalRoot = await mkdtemp(join(tmpdir(), 'TwilightHarness-project-removal-artifacts-root-'))
  const opened = await openRemovalProfile(directory)
  context.after(async (): Promise<void> => {
    await opened.close()
    await rm(directory, { recursive: true, force: true })
    await rm(external, { recursive: true, force: true })
    await rm(externalRoot, { recursive: true, force: true })
  })
  const { resources } = opened
  const { project } = await createTestProject(resources, directory, 'ArtifactGuardProject')
  await writeFile(join(external, 'keep.txt'), 'keep external')
  const artifactsRoot = join(opened.profileDirectory, 'artifacts')
  await mkdir(artifactsRoot, { recursive: true })
  const projectLink = join(artifactsRoot, project.id)
  await symlink(external, projectLink)
  assert.throws(() => resources.removeProjectArtifacts(project.id), /Invalid private artifact directory/)
  assert.equal(existsSync(join(external, 'keep.txt')), true)
  assert.throws(() => resources.removeProjectArtifacts('../escape'), /Project does not belong to this scope|Unknown local project|Invalid local project id/)
  await unlink(projectLink)

  await rm(artifactsRoot, { recursive: true, force: true })
  await writeFile(join(externalRoot, 'keep.txt'), 'keep root external')
  await symlink(externalRoot, artifactsRoot)
  assert.throws(() => resources.removeProjectArtifacts(project.id), /Invalid private artifact directory/)
  assert.equal(existsSync(join(externalRoot, 'keep.txt')), true)
})

test('local IPC registers removeProject through the confirmed guarded action without exposing an unconfirmed path', async (context: TestContext): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-project-removal-ipc-'))
  const opened = await openRemovalProfile(directory)
  context.after(async (): Promise<void> => {
    await opened.close()
    await rm(directory, { recursive: true, force: true })
  })
  const { project } = await createTestProject(opened.resources, directory, 'IpcProject')
  const { requests, trusted } = createTrustedRecorder(() => false)
  const electron = createFakeIpcMain()
  const module = await loadMainIpcBundle('app/ipc/local-ipc.ts', {
    ipcMain: electron.ipcMain,
    dialog: { showOpenDialog: async (): Promise<{ canceled: boolean; filePaths: string[] }> => ({ canceled: true, filePaths: [] }) },
  })
  const window = createFakeWindow('file:///app/index.html')
  const controller = {
    builtin: opened.resources.builtin,
    onModelCatalogChange: () => () => {},
    use: async <T>(operation: (value: typeof opened.resources) => T | Promise<T>): Promise<T> => operation(opened.resources),
    recover: async () => opened.resources.snapshot(),
    activeScheduleCount: () => 0,
    resume: async () => {},
    disconnect: async () => {},
    verify: async () => {},
    maintain: async () => {},
    serial: async <T>(operation: () => Promise<T>): Promise<T> => operation(),
    shutdown: async () => {},
  }
  const registerLocalIpc = module.registerLocalIpc as (
    controller: never,
    window: never,
    url: string,
    readStream: () => unknown,
    watchStream: () => () => void,
    trusted: TrustedConfirmation,
    options: { allowFakeModel?: boolean },
  ) => () => Promise<void>
  const dispose = registerLocalIpc(
    controller as never,
    window.window as never,
    'file:///app/index.html',
    () => null,
    () => () => {},
    trusted,
    { allowFakeModel: true },
  )
  const channel = profileConfirmation(opened.resources)
  try {
    const handler = electron.handlers.get(localMethods.removeProject.channel)
    assert.ok(handler, 'local:remove-project is registered')
    await assert.rejects(handler(window.event, { ...opened.resources.scope, projectId: project.id, expectedRevision: opened.resources.revision() }), /主窗口原生确认不可用/)
    assert.equal(requests.length, 0)
    assert.ok(opened.resources.snapshot().projects.some((row) => row.id === project.id))
    const release = channel.attach({ trusted, available: () => true })
    try {
      await assert.rejects(handler(window.event, { ...opened.resources.scope, projectId: project.id, expectedRevision: opened.resources.revision() }), /取消/)
      assert.equal(requests.length, 1)
      assert.equal(requests[0]!.kind, 'project-removal')
      assert.ok(requests[0]!.detail.includes('将删除 0 个会话、0 个定时日程、0 个事件触发器。'))
      assert.ok(opened.resources.snapshot().projects.some((row) => row.id === project.id))
    } finally {
      release()
      channel.cancel(true)
    }
  } finally {
    await dispose()
  }
})
