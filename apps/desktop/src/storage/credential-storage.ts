export interface SecretCrypto {
  isAsyncEncryptionAvailable: () => Promise<boolean>
  getSelectedStorageBackend?: () => string
  encryptStringAsync: (value: string) => Promise<Buffer>
  decryptStringAsync: (value: Buffer) => Promise<{ result: string; shouldReEncrypt: boolean }>
}

/** Accept OS-backed encryption only; unknown and weak Linux backends remain memory-only. */
export const hasProtectedStorage = async (crypto: SecretCrypto, platform: string): Promise<boolean> =>
  (await crypto.isAsyncEncryptionAvailable()) && (platform !== 'linux' || ['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'].includes(crypto.getSelectedStorageBackend?.() ?? ''))

/** Keep protected-storage secrets in the profile lifetime; only OS-encrypted bytes may reach the store. */
export const createCredentials = async (
  crypto: SecretCrypto,
  platform: string,
): Promise<{
  protectedStorage: boolean
  encode: (value: string, persistence: 'protected' | 'memory') => Promise<string | null>
  remember: (id: string, value: string, persistence: 'protected' | 'memory') => void
  read: (id: string, encrypted: string | null) => Promise<string>
  hasMemory: (id: string) => boolean
  remove: (id: string) => void
  close: () => void
}> => {
  const protectedStorage = await hasProtectedStorage(crypto, platform)
  const memory = new Map<string, string>()
  let closed = false
  const assertOpen = (): void => {
    if (closed) throw new Error('Credential storage closed')
  }
  return {
    protectedStorage,
    encode: async (value, persistence): Promise<string | null> => {
      assertOpen()
      if (persistence === 'memory') return null
      if (!protectedStorage) throw new Error('Protected credential storage unavailable')
      const encrypted = await crypto.encryptStringAsync(value)
      assertOpen()
      return encrypted.toString('base64')
    },
    remember: (id, value, persistence): void => {
      assertOpen()
      if (persistence === 'memory') memory.set(id, value)
      else memory.delete(id)
    },
    read: async (id, encrypted): Promise<string> => {
      assertOpen()
      const value = memory.get(id)
      if (value !== undefined) return value
      if (!encrypted || !protectedStorage) return ''
      const decrypted = await crypto.decryptStringAsync(Buffer.from(encrypted, 'base64'))
      assertOpen()
      return decrypted.result
    },
    hasMemory: (id): boolean => memory.has(id),
    remove: (id): void => {
      memory.delete(id)
    },
    close: (): void => {
      closed = true
      memory.clear()
    },
  }
}
