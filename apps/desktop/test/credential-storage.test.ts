import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createCredentials } from '../src/storage/credential-storage.ts'

/** A weak Linux backend must never supply plaintext or weakly encrypted bytes for persistence. */
test('weak safeStorage backend is memory only with no plaintext fallback', (): void => {
  const crypto = {
    isEncryptionAvailable: (): boolean => true,
    getSelectedStorageBackend: (): string => 'basic_text',
    encryptString: (): never => {
      throw new Error('Must not encrypt with weak backend')
    },
    decryptString: (): never => {
      throw new Error('Must not read weak storage')
    },
  }
  const storage = createCredentials(crypto, 'linux')
  assert.equal(storage.protectedStorage, false)
  assert.equal(storage.encode('secret-key', 'memory'), null)
  assert.throws(() => storage.encode('secret-key', 'protected'), /unavailable/)
  storage.remember('provider', 'secret-key', 'memory')
  assert.equal(storage.read('provider', null), 'secret-key')
  assert.equal(createCredentials(crypto, 'linux').read('provider', 'weak-storage'), '')
  storage.close()
  assert.equal(storage.read('provider', null), '')
})
