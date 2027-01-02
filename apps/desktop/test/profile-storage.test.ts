import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createCredentials } from '../src/storage/credential-storage.ts'
import { openDurableStore } from '../src/storage/durable-store.ts'
import { createTestProject } from './fixtures/projects.ts'

const validateStoreValue = (value: unknown): { revision: number; value: string } => {
  assert.ok(value && typeof value === 'object' && 'revision' in value && typeof value.revision === 'number' && 'value' in value && typeof value.value === 'string')
  return { revision: value.revision, value: value.value }
}

test('current projects schema preserves file references across backup and rejects retired fields', async (context): Promise<void> => {
  const { initializeProfile, localDirectory } = await import('../src/profile/directory.ts')
  const { openInboxProfile } = await import('./fixtures/inbox.ts')
  const { collectBackup } = await import('../src/storage/local-backup-collect.ts')
  const { restoreBackup, verifyBackup, writeBackup } = await import('../src/storage/local-backup.ts')
  const sourceUserData = await mkdtemp(join(tmpdir(), 'TwilightHarness-current-project-source-'))
  const backupParent = await mkdtemp(join(tmpdir(), 'TwilightHarness-current-project-backup-'))
  const restoredUserData = await mkdtemp(join(tmpdir(), 'TwilightHarness-current-project-restored-'))
  context.after(async () => {
    await Promise.all([sourceUserData, backupParent, restoredUserData].map((folder) => rm(folder, { recursive: true, force: true })))
  })
  const identity = { profileId: 'inbox', deviceId: 'device' }
  initializeProfile(sourceUserData, identity)
  const profileDirectory = localDirectory(sourceUserData, identity)
  let projectId: string
  let fileId: string
  const opened = await openInboxProfile(sourceUserData)
  try {
    const folder = join(sourceUserData, 'current-project')
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, 'note.txt'), 'current body')
    const { project } = await createTestProject(opened.resources, sourceUserData, 'current-project', { folder })
    projectId = project.id
    await opened.resources.importChatPaths({ ...opened.resources.scope, projectId }, [join(folder, 'note.txt')])
    const row = opened.resources.snapshot().projects.find((item) => item.id === projectId)!
    assert.deepEqual(row.permissions, { fileAccess: true })
    assert.equal(row.files.length, 1)
    fileId = row.files[0]!.id
    assert.equal(opened.resources.readText(projectId, fileId), 'current body')
  } finally {
    await opened.close()
  }

  const files = collectBackup(profileDirectory)
  assert.equal(files.has('projects.json'), true)
  assert.equal([...files.keys()].filter((path): boolean => path.startsWith(`artifacts/${projectId}/`)).length, 1)
  const backup = writeBackup(profileDirectory, backupParent, identity, 'test')
  assert.ok(verifyBackup(backup, 'test').files.some((file): boolean => file.path === 'projects.json'))
  const restored = restoreBackup(backup, backupParent, identity, 'test')
  initializeProfile(restoredUserData, identity)
  await cp(restored, localDirectory(restoredUserData, identity), { recursive: true })
  const restoredOpened = await openInboxProfile(restoredUserData)
  try {
    assert.equal(restoredOpened.resources.snapshot().projects.find((item) => item.id === projectId)?.files[0]?.id, fileId)
    assert.equal(restoredOpened.resources.readText(projectId, fileId), 'current body')
  } finally {
    await restoredOpened.close()
  }

  const persistedPath = join(profileDirectory, 'projects.json')
  const persisted = JSON.parse(await readFile(persistedPath, 'utf8')) as { snapshot: { state: { projects: Record<string, unknown>[] } } }
  const row = persisted.snapshot.state.projects[0]!
  row.permissions = { fileAccess: true, modelSend: false }
  await writeFile(persistedPath, JSON.stringify(persisted))
  assert.throws(() => collectBackup(profileDirectory), /Invalid request or response/)
  row.permissions = { fileAccess: true }
  row.draft = null
  await writeFile(persistedPath, JSON.stringify(persisted))
  assert.throws(() => collectBackup(profileDirectory), /Invalid request or response/)
  delete row.draft
  delete row.networkAllowlist
  await writeFile(persistedPath, JSON.stringify(persisted))
  assert.throws(() => collectBackup(profileDirectory), /Invalid request or response/)
  await assert.rejects(openInboxProfile(sourceUserData), /Invalid request or response/)
})

test('DurableStore removes only its own stale partial files when opened', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-store-partials-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const stale = join(directory, 'existing.json.00000000-0000-4000-8000-000000000000.partial')
  const unrelated = join(directory, 'other.json.00000000-0000-4000-8000-000000000000.partial')
  await Promise.all([writeFile(stale, 'stale'), writeFile(unrelated, 'keep')])
  const store = await openDurableStore({ directory, name: 'existing', limit: 4096, initial: { revision: 0, value: '' }, validate: validateStoreValue })
  try {
    assert.deepEqual(await readdir(directory), ['other.json.00000000-0000-4000-8000-000000000000.partial'])
  } finally {
    await store.close()
  }
})

test('local sequence checks require resync after a durable sequence advance', async (): Promise<void> => {
  const { openInboxProfile } = await import('./fixtures/inbox.ts')
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-sequence-'))
  const opened = await openInboxProfile(directory)
  try {
    const scope = opened.resources.scope
    const initial = opened.resources.checkSequence({ ...scope, after: opened.resources.snapshot().sequence })
    assert.equal(initial.resyncRequired, false)
    const { snapshot: created } = await createTestProject(opened.resources, directory, 'Sequence')
    assert.ok(created.sequence > initial.sequence)
    const stale = opened.resources.checkSequence({ ...scope, after: initial.sequence })
    assert.equal(stale.resyncRequired, true)
    assert.equal(stale.sequence, created.sequence)
    const current = opened.resources.checkSequence({ ...scope, after: created.sequence })
    assert.equal(current.resyncRequired, false)
  } finally {
    await opened.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('DurableStore reads the existing envelope and retains verified writes, freezing and explicit recovery', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-store-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'existing.json')
  const saved = { snapshot: { state: { revision: 1, value: 'existing' }, version: 1 } }
  await writeFile(path, JSON.stringify(saved))
  const store = await openDurableStore({ directory, name: 'existing', limit: 4096, initial: { revision: 0, value: '' }, validate: validateStoreValue })
  assert.deepEqual(store.read(), saved.snapshot.state)
  await store.commit(
    1,
    (): void => {},
    (state) => ({ ...state, revision: 2, value: 'confirmed' }),
  )
  assert.equal(await readFile(path, 'utf8'), JSON.stringify({ snapshot: { state: { revision: 2, value: 'confirmed' }, version: 1 } }))
  await writeFile(path, 'corrupt')
  await assert.rejects(
    store.commit(
      2,
      (): void => {},
      (state) => ({ ...state, revision: 3 }),
    ),
  )
  assert.equal(store.read().value, 'confirmed')
  assert.equal(await readFile(path, 'utf8'), 'corrupt')
  await assert.rejects(store.drain())
  await writeFile(path, JSON.stringify({ snapshot: { state: { revision: 3, value: 'recovered' }, version: 1 } }))
  await store.recover()
  assert.equal(store.read().value, 'recovered')
  await store.close()
})

/** A weak Linux backend must never supply plaintext or weakly encrypted bytes for persistence. */
test('weak safeStorage backend is memory only with no plaintext fallback', async (): Promise<void> => {
  const crypto = {
    isAsyncEncryptionAvailable: async (): Promise<boolean> => true,
    getSelectedStorageBackend: (): string => 'basic_text',
    encryptStringAsync: async (): Promise<never> => {
      throw new Error('Must not encrypt with weak backend')
    },
    decryptStringAsync: async (): Promise<never> => {
      throw new Error('Must not read weak storage')
    },
  }
  const storage = await createCredentials(crypto, 'linux')
  assert.equal(storage.protectedStorage, false)
  assert.equal(await storage.encode('secret-key', 'memory'), null)
  await assert.rejects(storage.encode('secret-key', 'protected'), /unavailable/)
  storage.remember('provider', 'secret-key', 'memory')
  assert.equal(await storage.read('provider', null), 'secret-key')
  assert.equal(await (await createCredentials(crypto, 'linux')).read('provider', 'weak-storage'), '')
  storage.close()
  await assert.rejects(storage.read('provider', null), /closed/)
})

test('legacy ui-preferences density is rejected by profile open and backup validation while current preferences persist', async (context): Promise<void> => {
  const { initializeProfile } = await import('../src/profile/directory.ts')
  const { openInboxProfile } = await import('./fixtures/inbox.ts')
  const { collectBackup } = await import('../src/storage/local-backup-collect.ts')
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-legacy-preferences-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const profileDirectory = initializeProfile(directory, { profileId: 'inbox', deviceId: 'device' })
  const preferencesPath = join(profileDirectory, 'ui-preferences.json')
  await writeFile(preferencesPath, JSON.stringify({ snapshot: { version: 1, state: { revision: 1, preferences: { density: 'comfortable', showRuntimeDetails: true, theme: 'dark' } } } }))
  assert.throws(() => collectBackup(profileDirectory), /Invalid request or response/)
  await assert.rejects(openInboxProfile(directory), /Invalid request or response/)

  await writeFile(preferencesPath, JSON.stringify({ snapshot: { version: 1, state: { revision: 1, preferences: { showRuntimeDetails: true, theme: 'dark' } } } }))
  assert.equal(collectBackup(profileDirectory).has('ui-preferences.json'), true)
  const opened = await openInboxProfile(directory)
  try {
    const loaded = opened.resources.loadPreferences(opened.resources.scope)
    assert.equal(loaded.revision, 1)
    assert.deepEqual(loaded.preferences, { showRuntimeDetails: true, theme: 'dark' })
    const saved = await opened.resources.savePreferences({ ...opened.resources.scope, expectedRevision: 1, preferences: { ...loaded.preferences, theme: 'light' } })
    assert.equal(saved.revision, 2)
    const persisted = JSON.parse(await readFile(preferencesPath, 'utf8')) as { snapshot: { state: { preferences: Record<string, unknown> } } }
    assert.deepEqual(persisted.snapshot.state.preferences, { showRuntimeDetails: true, theme: 'light' })
  } finally {
    await opened.close()
  }
})

test('execution settings reject persisted subagent fields while current settings persist', async (context): Promise<void> => {
  const { initializeProfile } = await import('../src/profile/directory.ts')
  const { openInboxProfile } = await import('./fixtures/inbox.ts')
  const { collectBackup } = await import('../src/storage/local-backup-collect.ts')
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-legacy-execution-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const profileDirectory = initializeProfile(directory, { profileId: 'inbox', deviceId: 'device' })
  const settingsPath = join(profileDirectory, 'execution-settings.json')
  const writeSettings = async (settings: Record<string, unknown>): Promise<void> => {
    await writeFile(settingsPath, JSON.stringify({ snapshot: { version: 1, state: { revision: 1, settings } } }))
  }
  await writeSettings({
    maxActiveSubagents: 64,
    maxDepth: 2,
    maxParallelToolCalls: 9,
    allowParallelInProgress: false,
    userQuestions: { mode: 'timed', timeout: 60 },
  })
  assert.throws(() => collectBackup(profileDirectory), /Invalid request or response/)
  await assert.rejects(openInboxProfile(directory), /Invalid request or response/)
  await writeSettings({ maxActiveSubagents: 100, maxDepth: 9 })
  assert.throws(() => collectBackup(profileDirectory), /Invalid request or response/)
  await writeSettings({ maxActiveSubagents: 64, maxDepth: 2 })
  assert.throws(() => collectBackup(profileDirectory), /Invalid request or response/)

  await writeSettings({ permissionPreset: 'workspace-write' })
  assert.equal(collectBackup(profileDirectory).has('execution-settings.json'), true)
  const opened = await openInboxProfile(directory)
  try {
    const loaded = opened.resources.executionSettings()
    assert.equal(loaded.revision, 1)
    assert.deepEqual(loaded.settings, { permissionPreset: 'workspace-write' })
    const saved = await opened.resources.saveExecutionSettings({ ...opened.resources.scope, expectedRevision: 1, settings: loaded.settings })
    assert.equal(saved.revision, 2)
    const persisted = JSON.parse(await readFile(settingsPath, 'utf8')) as { snapshot: { state: { settings: Record<string, unknown> } } }
    assert.deepEqual(persisted.snapshot.state.settings, { permissionPreset: 'workspace-write' })
  } finally {
    await opened.close()
  }
})

test('execution-settings backup rejects persisted subagent fields while current backup restores exact bytes', async (context): Promise<void> => {
  const { initializeProfile, localDirectory } = await import('../src/profile/directory.ts')
  const { openInboxProfile } = await import('./fixtures/inbox.ts')
  const { restoreBackup, verifyBackup, writeBackup } = await import('../src/storage/local-backup.ts')
  const { cp } = await import('node:fs/promises')
  const sourceUserData = await mkdtemp(join(tmpdir(), 'TwilightHarness-legacy-execution-backup-source-'))
  const backupParent = await mkdtemp(join(tmpdir(), 'TwilightHarness-legacy-execution-backup-parent-'))
  const restoredUserData = await mkdtemp(join(tmpdir(), 'TwilightHarness-legacy-execution-backup-restored-'))
  context.after(async () => {
    await Promise.all([sourceUserData, backupParent, restoredUserData].map((directory) => rm(directory, { recursive: true, force: true })))
  })
  const identity = { profileId: 'inbox', deviceId: 'device' }
  const sourceProfile = initializeProfile(sourceUserData, identity)
  const settingsPath = join(sourceProfile, 'execution-settings.json')
  await writeFile(
    settingsPath,
    JSON.stringify({
      snapshot: {
        version: 1,
        state: {
          revision: 1,
          settings: {
            maxActiveSubagents: 100,
            maxDepth: 9,
            maxParallelToolCalls: 9,
            allowParallelInProgress: false,
            userQuestions: { mode: 'timed', timeout: 60 },
          },
        },
      },
    }),
  )
  assert.throws(() => writeBackup(sourceProfile, backupParent, identity, 'test'), /Invalid request or response/)

  const currentBytes = Buffer.from(JSON.stringify({ snapshot: { version: 1, state: { revision: 1, settings: { permissionPreset: 'workspace-write' } } } }))
  await writeFile(settingsPath, currentBytes)
  const backup = writeBackup(sourceProfile, backupParent, identity, 'test')
  assert.ok(verifyBackup(backup, 'test').files.some((file): boolean => file.path === 'execution-settings.json'))
  const restored = restoreBackup(backup, backupParent, identity, 'test')
  assert.equal(await readFile(join(restored, 'RESTORE-REQUIRES-REVIEW.json'), 'utf8').then((text) => JSON.parse(text).executionEnabled), false)
  assert.deepEqual(await readFile(join(restored, 'execution-settings.json')), currentBytes)
  initializeProfile(restoredUserData, identity)
  await cp(restored, localDirectory(restoredUserData, identity), { recursive: true })
  const opened = await openInboxProfile(restoredUserData)
  try {
    const loaded = opened.resources.executionSettings()
    assert.equal(loaded.revision, 1)
    assert.deepEqual(loaded.settings, { permissionPreset: 'workspace-write' })
    const saved = await opened.resources.saveExecutionSettings({ ...opened.resources.scope, expectedRevision: 1, settings: loaded.settings })
    assert.equal(saved.revision, 2)
    const persisted = JSON.parse(await readFile(join(localDirectory(restoredUserData, identity), 'execution-settings.json'), 'utf8')) as {
      snapshot: { state: { settings: Record<string, unknown> } }
    }
    assert.deepEqual(persisted.snapshot.state.settings, { permissionPreset: 'workspace-write' })
  } finally {
    await opened.close()
  }
})

test('backup manifests reject legacy formats explicitly and accept the current format', async (context): Promise<void> => {
  const { verifyBackup, writeBackup, UnsupportedBackupError } = await import('../src/storage/local-backup.ts')
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-backup-format-'))
  const profile = await mkdtemp(join(tmpdir(), 'TwilightHarness-backup-profile-'))
  context.after(async () => {
    await rm(directory, { recursive: true, force: true })
    await rm(profile, { recursive: true, force: true })
  })
  const manifest = { format: 5, appVersion: 'test', createdAt: 1, identity: { profileId: 'profile', deviceId: 'device' }, files: [] }
  await writeFile(join(directory, 'manifest.json'), JSON.stringify({ ...manifest, format: 4 }))
  assert.throws(
    () => verifyBackup(directory, 'test'),
    (error: unknown) => error instanceof UnsupportedBackupError,
  )
  await writeFile(join(directory, 'manifest.json'), JSON.stringify(manifest))
  assert.deepEqual(verifyBackup(directory, 'test'), manifest)
  const backup = writeBackup(profile, directory, manifest.identity, 'test')
  assert.equal(verifyBackup(backup, 'test').identity.profileId, 'profile')
})

test('Profile startup accepts current format and rejects old or unknown formats without archiving data', async (context): Promise<void> => {
  const { initializeProfile } = await import('../src/profile/directory.ts')
  const { mkdir } = await import('node:fs/promises')
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-profile-format-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const identity = { profileId: 'default', deviceId: 'local' }
  const current = initializeProfile(directory, identity)
  assert.equal(await readFile(join(current, 'store-format'), 'utf8'), 'conversation-v2\n')
  await writeFile(join(current, 'projects.json'), 'valuable')
  assert.equal(initializeProfile(directory, identity), current)
  assert.equal(await readFile(join(current, 'projects.json'), 'utf8'), 'valuable')

  await writeFile(join(current, 'store-format'), 'conversation-v1\n')
  assert.throws(
    () => initializeProfile(directory, identity),
    (error: unknown) => error instanceof Error && error.message.includes(current) && error.message.includes('清理') && !error.message.includes('兼容版本'),
  )
  assert.equal(await readFile(join(current, 'store-format'), 'utf8'), 'conversation-v1\n')
  assert.equal(await readFile(join(current, 'projects.json'), 'utf8'), 'valuable')
  assert.deepEqual(
    (await readdir(join(directory, 'profiles'))).filter((name) => name.includes('.conversation-v1-backup-')),
    [],
  )

  for (const marker of ['conversation-v999\n', 'damaged', null]) {
    if (marker === null) await rm(join(current, 'store-format'))
    else await writeFile(join(current, 'store-format'), marker)
    assert.throws(
      () => initializeProfile(directory, identity),
      (error: unknown) => error instanceof Error && error.message.includes(current) && !error.message.includes('兼容版本'),
    )
    assert.equal(await readFile(join(current, 'projects.json'), 'utf8'), 'valuable')
    if (marker !== null) assert.equal(await readFile(join(current, 'store-format'), 'utf8'), marker)
  }

  const legacyRoot = join(directory, 'legacy-root')
  await mkdir(join(legacyRoot, 'local-v2'), { recursive: true })
  await writeFile(join(legacyRoot, 'local-v2', 'data'), 'legacy')
  await writeFile(join(legacyRoot, 'auth-secrets.bin'), 'secrets')
  await writeFile(join(legacyRoot, 'installation-device.json'), 'device')
  await writeFile(join(legacyRoot, 'shell-state.json'), 'probe')
  const fresh = initializeProfile(legacyRoot, identity)
  assert.equal(await readFile(join(fresh, 'store-format'), 'utf8'), 'conversation-v2\n')
  assert.equal(await readFile(join(legacyRoot, 'local-v2', 'data'), 'utf8'), 'legacy')
  assert.equal(await readFile(join(legacyRoot, 'auth-secrets.bin'), 'utf8'), 'secrets')
  assert.equal(await readFile(join(legacyRoot, 'installation-device.json'), 'utf8'), 'device')
  assert.equal(await readFile(join(legacyRoot, 'shell-state.json'), 'utf8'), 'probe')
})

test('async credentials preserve encrypted bytes, reject late results after close and never cache protected plaintext', async (): Promise<void> => {
  const decoded = Promise.withResolvers<{ result: string; shouldReEncrypt: boolean }>()
  let reads = 0
  const crypto = {
    isAsyncEncryptionAvailable: async (): Promise<boolean> => true,
    encryptStringAsync: async (value: string): Promise<Buffer> => Buffer.from(`encrypted:${value}`),
    decryptStringAsync: async (value: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }> => {
      reads++
      if (value.toString() === 'waiting') return decoded.promise
      return { result: value.toString().slice('encrypted:'.length), shouldReEncrypt: false }
    },
  }
  const storage = await createCredentials(crypto, 'darwin')
  const encrypted = await storage.encode('secret', 'protected')
  assert.equal(encrypted, Buffer.from('encrypted:secret').toString('base64'))
  assert.equal(await storage.read('provider', encrypted), 'secret')
  assert.equal(await storage.read('provider', encrypted), 'secret')
  assert.equal(reads, 2)
  const late = storage.read('provider', Buffer.from('waiting').toString('base64'))
  storage.close()
  decoded.resolve({ result: 'secret', shouldReEncrypt: false })
  await assert.rejects(late, /closed/)
  const unavailable = await createCredentials({ ...crypto, isAsyncEncryptionAvailable: async () => false }, 'darwin')
  assert.equal(await unavailable.read('provider', encrypted), '')
  unavailable.close()
})
