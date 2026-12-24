/**
 * Module: profile/directory
 * Responsibility: host profile parsing, hashed profile directory resolution and format initialization.
 * Boundary: filesystem adapter; renderer cannot choose profile directories.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseDto } from '@workspace/shared/common'
import { ProfileIdSchema } from '@workspace/shared/shell'
import { PROFILE_FORMAT, RETIRED_PROFILE_FORMATS } from '../storage/storage-format.ts'
import type { LocalIdentity } from '../kernel/contracts/profile.ts'

export type { LocalIdentity } from '../kernel/contracts/profile.ts'

/** Profile names come only from the host launch; never accept a directory from the renderer. */
export const hostProfile = (argv: string[]): LocalIdentity => ({
  profileId: parseDto(ProfileIdSchema, argv.find((argument) => argument.startsWith('--profile='))?.slice('--profile='.length) ?? 'default'),
  deviceId: 'local',
})

/** Compute the hashed profile directory under userData for a host identity. */
export const localDirectory = (userData: string, identity: LocalIdentity): string => join(realpathSync.native(userData), 'profiles', createHash('sha256').update(identity.profileId).digest('hex'))

const archiveProfile = (directory: string): void => {
  const stamp = new Date().toISOString().replace(/[:.]/gu, '-')
  const base = `${directory}.conversation-v1-backup-${stamp}`
  renameSync(directory, existsSync(base) ? `${base}-${Date.now()}` : base)
}

/** Unknown stores must remain untouched until an explicit, versioned migration exists. */
export const initializeProfile = (userData: string, identity: LocalIdentity): string => {
  mkdirSync(userData, { recursive: true, mode: 0o700 })
  const directory = localDirectory(userData, identity)
  const format = join(directory, 'store-format')
  let reset = false
  if (existsSync(format)) {
    const saved = readFileSync(format, 'utf8')
    if (saved === PROFILE_FORMAT) return directory
    if (!RETIRED_PROFILE_FORMATS.has(saved)) throw new Error(`本地数据格式不兼容，原文件已保留：${directory}。请使用兼容版本或从已验证的备份恢复。`)
    reset = true
  }
  if (reset) {
    /** v1 profiles predate the v2 schema; archive them intact instead of deleting user data during an upgrade. */
    archiveProfile(directory)
  } else {
    const legacy = ['local-v2', 'auth-secrets.bin', 'auth-secrets.bin.tmp', 'installation-device.json', 'shell-state.json'].find((name) => existsSync(join(userData, name)))
    if (legacy || (existsSync(directory) && readdirSync(directory).length))
      throw new Error(`本地数据缺少受支持的格式标记，原文件已保留：${legacy ? join(userData, legacy) : directory}。请使用兼容版本或从已验证的备份恢复。`)
  }
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  writeFileSync(format, PROFILE_FORMAT, { mode: 0o600, flag: 'wx', flush: true })
  return directory
}
