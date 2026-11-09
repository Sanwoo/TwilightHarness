import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseDto, ProfileIdSchema } from '@workspace/shared'

export interface LocalIdentity {
  profileId: string
  deviceId: string
}

/** Profile names come only from the host launch; never accept a directory from the renderer. */
export const hostProfile = (argv: string[]): LocalIdentity => ({
  profileId: parseDto(ProfileIdSchema, argv.find((argument) => argument.startsWith('--profile='))?.slice('--profile='.length) ?? 'default'),
  deviceId: 'local',
})

export const localDirectory = (userData: string, identity: LocalIdentity): string => join(realpathSync(userData), 'profiles', createHash('sha256').update(identity.profileId).digest('hex'))

/** Retire only named application stores. Directory grants and their source paths are never consulted. */
export const initializeProfile = (userData: string, identity: LocalIdentity): string => {
  mkdirSync(userData, { recursive: true, mode: 0o700 })
  for (const name of ['local-v2', 'auth-secrets.bin', 'auth-secrets.bin.tmp', 'installation-device.json', 'shell-state.json', 'session', 'Cache', 'Code Cache', 'GPUCache'])
    rmSync(join(userData, name), { recursive: true, force: true })
  const directory = localDirectory(userData, identity)
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const format = join(directory, 'store-format')
  if (!existsSync(format) || readFileSync(format, 'utf8') !== 'conversation-v1\n') {
    for (const name of ['projects.json', 'ui-preferences.json', 'sessions-v2', 'exports.json', 'artifact-staging']) rmSync(join(directory, name), { recursive: true, force: true })
    // Content blobs also hold attachments and transcripts; keep them outside business-store retirement.
    writeFileSync(format, 'conversation-v1\n', { mode: 0o600, flush: true })
  }
  return directory
}
