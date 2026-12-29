/**
 * Module: automation/api/automation-api-storage
 * Responsibility: durable loopback API settings and lifecycle-scoped token storage.
 * Boundary: stores only settings/hint/ciphertext; plaintext tokens stay in memory or OS-protected ciphertext and are never logged/backed up.
 */
import { Type, type Static } from 'typebox'
import { parseDto } from '@workspace/shared/common'
import { AutomationApiSettingsSchema, DEFAULT_AUTOMATION_API_PORT } from '@workspace/shared/shell'
import { createCredentials, type SecretCrypto } from '../../storage/credential-storage.ts'
import { openDurableStore } from '../../storage/durable-store.ts'

const TOKEN_CREDENTIAL_ID = 'automation_api_token'

const AutomationApiStateSchema = Type.Object(
  {
    revision: Type.Integer({ minimum: 0 }),
    settings: AutomationApiSettingsSchema,
    tokenEncrypted: Type.Union([Type.String({ minLength: 1, maxLength: 65536 }), Type.Null()]),
    tokenHint: Type.Union([Type.String({ maxLength: 64 }), Type.Null()]),
  },
  { additionalProperties: false },
)
export type AutomationApiState = Static<typeof AutomationApiStateSchema>

export interface AutomationApiTokenUpdate {
  value: string | null
  persistence: 'protected' | 'memory'
}

export interface AutomationApiStorage {
  protectedStorage: boolean
  state: () => AutomationApiState
  revision: () => number
  token: () => string | null
  prepareToken: (value: string) => Promise<{ tokenEncrypted: string | null; tokenHint: string }>
  commit: (expectedRevision: number, guard: () => void, next: AutomationApiState, tokenUpdate?: AutomationApiTokenUpdate) => Promise<AutomationApiState>
  drain: () => Promise<void>
  recover: () => Promise<void>
  close: () => Promise<void>
}

/** Masked hint that never exposes more than the last four token characters. */
export const automationApiTokenHint = (token: string): string => `••••${token.slice(-4)}`

const normalizeAutomationApiState = (value: unknown): unknown => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  const record = value as Record<string, unknown>
  const settings = record.settings
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return value
  const settingsRecord = settings as Record<string, unknown>
  if ('manageSchedules' in settingsRecord) return value
  return { ...record, settings: { ...settingsRecord, manageSchedules: false } }
}

/** Open the profile-local automation API store and memory/ciphertext token cache. */
export const openAutomationApiStorage = async (directory: string, crypto: SecretCrypto, platform: string, freeze: () => void): Promise<AutomationApiStorage> => {
  const credentials = await createCredentials(crypto, platform)
  const store = await openDurableStore<AutomationApiState>({
    directory,
    name: 'automation-api',
    limit: 64 * 1024,
    initial: {
      revision: 0,
      settings: { enabled: false, port: DEFAULT_AUTOMATION_API_PORT, manageSchedules: false },
      tokenEncrypted: null,
      tokenHint: null,
    },
    validate: (value: unknown): AutomationApiState => parseDto(AutomationApiStateSchema, normalizeAutomationApiState(value)),
    onWriteFailure: freeze,
  })
  let token: string | null = null
  const loadToken = async (): Promise<void> => {
    const state = store.read()
    try {
      const loaded = await credentials.read(TOKEN_CREDENTIAL_ID, state.tokenEncrypted)
      token = loaded ? loaded : null
    } catch {
      token = null
    }
  }
  await loadToken()
  let closing: Promise<void> | undefined
  return {
    protectedStorage: credentials.protectedStorage,
    state: () => store.read(),
    revision: () => store.revision(),
    token: () => token,
    prepareToken: async (value: string): Promise<{ tokenEncrypted: string | null; tokenHint: string }> => {
      const tokenHint = automationApiTokenHint(value)
      if (!credentials.protectedStorage) return { tokenEncrypted: null, tokenHint }
      try {
        const tokenEncrypted = await credentials.encode(value, 'protected')
        if (!tokenEncrypted) throw new Error('Protected token encoding unavailable')
        return { tokenEncrypted, tokenHint }
      } catch {
        throw new Error('自动化 API 令牌无法使用系统受保护存储加密。')
      }
    },
    commit: async (expectedRevision: number, guard: () => void, next: AutomationApiState, tokenUpdate?: AutomationApiTokenUpdate): Promise<AutomationApiState> => {
      const saved = await store.commit(expectedRevision, guard, (current) => ({ ...next, revision: current.revision + 1 }))
      if (tokenUpdate !== undefined) {
        credentials.remove(TOKEN_CREDENTIAL_ID)
        token = tokenUpdate.value
        if (tokenUpdate.value !== null && tokenUpdate.persistence === 'memory') credentials.remember(TOKEN_CREDENTIAL_ID, tokenUpdate.value, 'memory')
      }
      return saved
    },
    drain: () => store.drain(),
    recover: async (): Promise<void> => {
      await store.recover()
      await loadToken()
    },
    close: (): Promise<void> => {
      closing ??= (async (): Promise<void> => {
        token = null
        credentials.close()
        await store.close()
      })()
      return closing
    },
  }
}
