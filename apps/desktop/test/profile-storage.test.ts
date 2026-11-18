import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createCredentials } from '../src/storage/credential-storage.ts'
import { openDurableStore } from '../src/storage/durable-store.ts'

test('project drafts round-trip through owned blobs, including empty text and retired scope rejection', async (context): Promise<void> => {
  const { initializeProfile } = await import('../src/app/profile.ts')
  const { openProfileResources } = await import('../src/app/profile-resources.ts')
  const { createBuiltinPlugins } = await import('../src/app/plugin-runtime.ts')
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-draft-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const identity = { profileId: 'draft-test', deviceId: 'local' }
  initializeProfile(directory, identity)
  const crypto = {
    isAsyncEncryptionAvailable: async (): Promise<boolean> => false,
    getSelectedStorageBackend: (): string => 'basic_text',
    encryptStringAsync: async (): Promise<never> => {
      throw new Error('Not used')
    },
    decryptStringAsync: async (): Promise<never> => {
      throw new Error('Not used')
    },
  }
  const opened = await openProfileResources(createBuiltinPlugins(), directory, identity, crypto, 'linux', () => {})
  try {
    const { resources } = opened
    const created = await resources.createProject({ ...resources.scope, expectedRevision: resources.revision(), name: '项目' })
    const input = { ...resources.scope, projectId: created.projects[0]!.id }
    assert.deepEqual(resources.loadDraft(input), { revision: created.revision, draftId: null, text: '' })
    const saved = await resources.saveDraft({ ...input, expectedRevision: created.revision, text: '项目草稿\n中文输入' })
    const loaded = resources.loadDraft(input)
    assert.equal(loaded.text, '项目草稿\n中文输入')
    assert.equal(loaded.draftId, saved.projects[0]!.draftId)
    assert.equal(loaded.revision, saved.revision)
    assert.equal('text' in saved.projects[0]!, false)
    await resources.saveDraft({ ...input, expectedRevision: saved.revision, text: '' })
    assert.equal(resources.loadDraft(input).text, '')
    assert.throws(() => resources.loadDraft({ ...input, generation: 'retired' }))
    assert.throws(() => resources.loadDraft({ ...input, projectId: 'unowned' }))
  } finally {
    await opened.storage.seal()
    await opened.storage.release()
  }
})

test('Conf reads the existing envelope and retains verified writes, freezing and explicit recovery', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-store-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'existing.json')
  const saved = { snapshot: { state: { revision: 1, value: 'existing' }, version: 1 } }
  await writeFile(path, JSON.stringify(saved))
  const validate = (value: unknown): { revision: number; value: string } => {
    assert.ok(value && typeof value === 'object' && 'revision' in value && typeof value.revision === 'number' && 'value' in value && typeof value.value === 'string')
    return { revision: value.revision, value: value.value }
  }
  const store = await openDurableStore({ directory, name: 'existing', limit: 4096, initial: { revision: 0, value: '' }, validate })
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

test('Profile startup initializes only empty stores and never overwrites incompatible data', async (context): Promise<void> => {
  const { initializeProfile, localDirectory } = await import('../src/app/profile.ts')
  const { mkdir } = await import('node:fs/promises')
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-profile-format-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const identity = { profileId: 'default', deviceId: 'local' }
  const current = initializeProfile(directory, identity)
  assert.equal(await readFile(join(current, 'store-format'), 'utf8'), 'conversation-v1\n')
  await writeFile(join(current, 'projects.json'), 'valuable')
  assert.equal(initializeProfile(directory, identity), current)
  for (const marker of ['conversation-v999\n', 'damaged', null]) {
    if (marker === null) await rm(join(current, 'store-format'))
    else await writeFile(join(current, 'store-format'), marker)
    assert.throws(
      () => initializeProfile(directory, identity),
      (error: unknown) => error instanceof Error && error.message.includes(current),
    )
    assert.equal(await readFile(join(current, 'projects.json'), 'utf8'), 'valuable')
    if (marker !== null) assert.equal(await readFile(join(current, 'store-format'), 'utf8'), marker)
  }
  const legacyRoot = join(directory, 'legacy')
  await mkdir(join(legacyRoot, 'local-v2'), { recursive: true })
  await writeFile(join(legacyRoot, 'local-v2', 'data'), 'legacy')
  assert.throws(() => initializeProfile(legacyRoot, identity), /local-v2/)
  assert.equal(await readFile(join(legacyRoot, 'local-v2', 'data'), 'utf8'), 'legacy')
  await assert.rejects(readFile(join(localDirectory(legacyRoot, identity), 'store-format')))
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
