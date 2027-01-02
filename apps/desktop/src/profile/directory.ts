/**
 * Module: profile/directory
 * Responsibility: host profile parsing, hashed profile directory resolution and format initialization.
 * Boundary: filesystem adapter; renderer cannot choose profile directories.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseDto } from '@workspace/shared/common'
import { ProfileIdSchema } from '@workspace/shared/shell'
import { PROFILE_FORMAT } from '../storage/storage-format.ts'
import type { LocalIdentity } from '../kernel/contracts/profile.ts'

export type { LocalIdentity } from '../kernel/contracts/profile.ts'

/** Profile names come only from the host launch; never accept a directory from the renderer. */
export const hostProfile = (argv: string[]): LocalIdentity => ({
  profileId: parseDto(ProfileIdSchema, argv.find((argument) => argument.startsWith('--profile='))?.slice('--profile='.length) ?? 'default'),
  deviceId: 'local',
})

/** Compute the hashed profile directory under userData for a host identity. */
export const localDirectory = (userData: string, identity: LocalIdentity): string => join(realpathSync.native(userData), 'profiles', createHash('sha256').update(identity.profileId).digest('hex'))

/** Unknown stores must remain untouched until the user clears or restores them explicitly. */
export const initializeProfile = (userData: string, identity: LocalIdentity): string => {
  mkdirSync(userData, { recursive: true, mode: 0o700 })
  const directory = localDirectory(userData, identity)
  const format = join(directory, 'store-format')
  if (existsSync(format)) {
    if (readFileSync(format, 'utf8') === PROFILE_FORMAT) return directory
    throw new Error(`本地数据格式不兼容，原文件已保留：${directory}。请清理该 Profile 数据或从已验证的备份恢复。`)
  }
  if (existsSync(directory) && readdirSync(directory).length) throw new Error(`本地数据缺少格式标记，原文件已保留：${directory}。请清理该 Profile 数据或从已验证的备份恢复。`)
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  writeFileSync(format, PROFILE_FORMAT, { mode: 0o600, flag: 'wx', flush: true })
  return directory
}
