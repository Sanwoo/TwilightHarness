export interface SecretCrypto {
  isEncryptionAvailable: () => boolean
  getSelectedStorageBackend?: () => string
  encryptString: (value: string) => Buffer
  decryptString: (value: Buffer) => string
}

/** Accept OS-backed encryption only; unknown and weak Linux backends remain memory-only. */
export const hasProtectedStorage = (crypto: SecretCrypto, platform: string): boolean =>
  crypto.isEncryptionAvailable() && (platform !== 'linux' || ['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'].includes(crypto.getSelectedStorageBackend?.() ?? ''))

/** Keep model secrets in the profile lifetime; only OS-encrypted bytes may reach the store. */
export const createCredentials = (
  crypto: SecretCrypto,
  platform: string,
): {
  protectedStorage: boolean
  encode: (value: string, persistence: 'protected' | 'memory') => string | null
  remember: (id: string, value: string, persistence: 'protected' | 'memory') => void
  read: (id: string, encrypted: string | null) => string
  hasMemory: (id: string) => boolean
  remove: (id: string) => void
  close: () => void
} => {
  const protectedStorage = hasProtectedStorage(crypto, platform)
  const memory = new Map<string, string>()
  return {
    protectedStorage,
    encode: (value, persistence): string | null => {
      if (persistence === 'memory') return null
      if (!protectedStorage) throw new Error('Protected credential storage unavailable')
      return crypto.encryptString(value).toString('base64')
    },
    remember: (id, value, persistence): void => {
      if (persistence === 'memory') memory.set(id, value)
      else memory.delete(id)
    },
    read: (id, encrypted): string => memory.get(id) ?? (encrypted && protectedStorage ? crypto.decryptString(Buffer.from(encrypted, 'base64')) : ''),
    hasMemory: (id): boolean => memory.has(id),
    remove: (id): void => {
      memory.delete(id)
    },
    close: (): void => {
      memory.clear()
    },
  }
}
