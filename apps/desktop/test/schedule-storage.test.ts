import assert from 'node:assert/strict'
import { realpathSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { snapshotEnvelope } from '../src/storage/envelope.ts'
import { openScheduleStorage } from '../src/automation/schedules/schedule-storage.ts'
import { createScheduleService } from '../src/automation/schedules/schedule-service.ts'
import { scheduleClock } from '../src/automation/schedules/schedule-runtime.ts'
import { collectBackup } from '../src/storage/local-backup-collect.ts'

test('schedules.json rejects legacy sessionId records and reads current targets without rewriting disk', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-schedule-storage-'))
  const legacyState = {
    revision: 2,
    tasks: [
      {
        projectId: 'project',
        sessionId: 'session',
        record: { id: 'legacy', title: 'Legacy', prompt: 'Prompt', kind: 'every', everySeconds: 60, scheduledAt: '2026-02-01T00:00:00.000Z' },
        status: 'active',
        deliveries: [],
        earlierRecordsPruned: false,
      },
    ],
    eventTriggers: [],
  }
  await writeFile(join(directory, 'schedules.json'), Buffer.from(JSON.stringify(snapshotEnvelope(1, legacyState))))
  await assert.rejects(
    openScheduleStorage(directory, () => {}),
    /Invalid request/,
  )
  const currentState = {
    revision: 2,
    tasks: [
      {
        projectId: 'project',
        target: { kind: 'session', sessionId: 'session' },
        record: { id: 'current', title: 'Current', prompt: 'Prompt', kind: 'every', everySeconds: 60, scheduledAt: '2026-02-01T00:00:00.000Z' },
        completedRuns: 0,
        status: 'active',
        deliveries: [],
        earlierRecordsPruned: false,
        runs: [],
      },
    ],
    eventTriggers: [],
  }
  const currentBytes = Buffer.from(JSON.stringify(snapshotEnvelope(1, currentState)))
  await writeFile(join(directory, 'schedules.json'), currentBytes)
  const store = await openScheduleStorage(directory, () => {})
  try {
    const normalized = store.read()
    assert.deepEqual(normalized.tasks[0]!.target, { kind: 'session', sessionId: 'session' })
    assert.deepEqual(normalized.tasks[0]!.runs, [])
    assert.deepEqual(await readFile(join(directory, 'schedules.json')), currentBytes, 'read normalization must not rewrite disk')
    const schedules = createScheduleService(store, {
      guard: () => {},
      assertTarget: () => {},
      clock: { ...scheduleClock, now: () => Date.parse('2026-01-01T00:00:00.000Z') },
      resolve: async () => {
        throw new Error('Not due')
      },
    })
    await schedules.createSession({ projectId: 'project', sessionId: 'session' }, { title: 'New', prompt: 'Prompt', after_seconds: 3600 })
    await schedules.dispose()
    const saved = JSON.parse(await readFile(join(directory, 'schedules.json'), 'utf8')) as { snapshot: { version: number; state: { tasks: Record<string, unknown>[] } } }
    assert.equal(saved.snapshot.version, 1)
    assert.equal(saved.snapshot.state.tasks.length, 2)
    for (const task of saved.snapshot.state.tasks) {
      assert.equal('sessionId' in task, false)
      assert.ok('target' in task)
      assert.equal(typeof task.completedRuns, 'number')
      assert.ok(Array.isArray(task.runs))
    }
  } finally {
    await store.close().catch(() => {})
    await rm(directory, { recursive: true, force: true })
  }
})

test('schedules.json backup validation rejects old sessionId records and accepts recurring worktree while rejecting named worktree schedules', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-schedule-backup-'))
  const legacyState = {
    revision: 1,
    tasks: [
      {
        projectId: 'project',
        sessionId: 'session',
        record: { id: 'legacy', title: 'Legacy', prompt: 'Prompt', kind: 'every', everySeconds: 60, scheduledAt: '2026-02-01T00:00:00.000Z' },
        status: 'active',
        deliveries: [],
        earlierRecordsPruned: false,
      },
    ],
    eventTriggers: [],
  }
  const canonical = realpathSync.native(directory)
  await writeFile(join(canonical, 'schedules.json'), Buffer.from(JSON.stringify(snapshotEnvelope(1, legacyState))))
  try {
    assert.throws(() => collectBackup(canonical), /Invalid request/)
    const recurringWorktree = {
      revision: 1,
      tasks: [
        {
          projectId: 'project',
          target: {
            kind: 'new-session',
            model: { provider: 'p', model: 'm' },
            route: { provider: 'p', model: 'm', baseURL: 'https://example.invalid/v1', api: 'openai-completions', summary: { provider: 'p', model: 'm' } },
            worktree: { repository: '/repo', from: 'HEAD' },
            networkAllowlist: [],
          },
          record: { id: 'current', title: 'Current', prompt: 'Prompt', kind: 'every', everySeconds: 60, scheduledAt: '2026-02-01T00:00:00.000Z' },
          completedRuns: 0,
          status: 'active',
          deliveries: [],
          earlierRecordsPruned: false,
          runs: [],
        },
      ],
      eventTriggers: [],
    }
    await writeFile(join(canonical, 'schedules.json'), Buffer.from(JSON.stringify(snapshotEnvelope(1, recurringWorktree))))
    assert.ok(collectBackup(canonical).has('schedules.json'))
    const invalid = {
      revision: 1,
      tasks: [
        {
          ...recurringWorktree.tasks[0]!,
          target: {
            ...recurringWorktree.tasks[0]!.target,
            worktree: { repository: '/repo', from: 'HEAD', name: 'feature' },
          },
        },
      ],
    }
    await writeFile(join(canonical, 'schedules.json'), Buffer.from(JSON.stringify(snapshotEnvelope(1, invalid))))
    assert.throws(() => collectBackup(canonical), /Invalid request|Worktree/)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('schedule-history.json backup validates bounded state and round-trips through isolated restore', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-schedule-history-backup-'))
  const canonical = realpathSync.native(directory)
  const { writeBackup, verifyBackup, restoreBackup } = await import('../src/storage/local-backup.ts')
  const record = {
    runId: 'run-1',
    projectId: 'project',
    scheduleId: 'schedule-1',
    originKind: 'schedule',
    title: 'History',
    source: 'timer',
    occurrenceAt: '2026-01-01T00:00:00.000Z',
    startedAt: '2026-01-01T00:00:01.000Z',
    finishedAt: '2026-01-01T00:00:02.000Z',
    status: 'launched',
    command: { exitCode: 0, output: 'command output', durationMs: 12, timedOut: false, truncated: false },
    executionKind: 'command' as const,
  }
  const writeState = async (state: unknown): Promise<void> => {
    await writeFile(join(canonical, 'schedule-history.json'), Buffer.from(JSON.stringify(snapshotEnvelope(1, state))))
  }
  const project = { id: 'project', name: 'Project', permissions: { fileAccess: false }, networkAllowlist: [], grants: [], files: [] }
  try {
    await writeFile(join(canonical, 'projects.json'), Buffer.from(JSON.stringify(snapshotEnvelope(2, { revision: 0, sequence: 0, projects: [project] }))))
    await writeState({ revision: 2, records: [record] })
    assert.ok(collectBackup(canonical).has('schedule-history.json'))
    await writeState({ revision: 1, records: [{ ...record, projectId: 'other-project' }] })
    assert.throws(() => collectBackup(canonical), /ownership mismatch/)
    await writeState({ revision: 1, records: [{ ...record, projectId: 'bad id!' }] })
    assert.throws(() => collectBackup(canonical), /Invalid request/)
    await writeState({ revision: 1, records: [{ ...record, startedAt: '2026-01-01T00:00:01.00Z' }] })
    assert.throws(() => collectBackup(canonical), /Invalid request/)
    await writeState({ revision: 1, records: [{ ...record, projectId: 'project' }] })
    const parent = await mkdtemp(join(tmpdir(), 'TwilightHarness-schedule-history-restore-'))
    const identity = { profileId: 'profile', deviceId: 'device' }
    const backup = writeBackup(canonical, parent, identity, 'test')
    assert.equal(verifyBackup(backup, 'test').format, 5)
    const restored = restoreBackup(backup, parent, identity, 'test')
    assert.deepEqual(await readFile(join(restored, 'schedule-history.json')), await readFile(join(canonical, 'schedule-history.json')))
    // Older compatible backups without schedule-history.json still verify and restore.
    await rm(join(canonical, 'schedule-history.json'), { force: true })
    assert.equal(collectBackup(canonical).has('schedule-history.json'), false)
    const legacyBackup = writeBackup(canonical, parent, identity, 'test')
    assert.equal(
      verifyBackup(legacyBackup, 'test').files.some((file: { path: string }) => file.path === 'schedule-history.json'),
      false,
    )
    const restoredLegacy = restoreBackup(legacyBackup, parent, identity, 'test')
    assert.equal(await readFile(join(restoredLegacy, 'projects.json'), 'utf8').then((text) => text.length > 0), true)
    await rm(parent, { recursive: true, force: true })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
