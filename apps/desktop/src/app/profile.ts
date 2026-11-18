import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseDto } from '@workspace/shared/common'
import { ProfileIdSchema } from '@workspace/shared/shell'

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

/** Unknown stores must remain untouched until an explicit, versioned migration exists. */
export const initializeProfile = (userData: string, identity: LocalIdentity): string => {
  mkdirSync(userData, { recursive: true, mode: 0o700 })
  const directory = localDirectory(userData, identity)
  const format = join(directory, 'store-format')
  if (existsSync(format)) {
    if (readFileSync(format, 'utf8') !== 'conversation-v1\n') throw new Error(`本地数据格式不兼容，原文件已保留：${directory}。请使用兼容版本或从已验证的备份恢复。`)
    return directory
  }
  const legacy = ['local-v2', 'auth-secrets.bin', 'auth-secrets.bin.tmp', 'installation-device.json', 'shell-state.json'].find((name) => existsSync(join(userData, name)))
  if (legacy || (existsSync(directory) && readdirSync(directory).length))
    throw new Error(`本地数据缺少受支持的格式标记，原文件已保留：${legacy ? join(userData, legacy) : directory}。请使用兼容版本或从已验证的备份恢复。`)
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  writeFileSync(format, 'conversation-v1\n', { mode: 0o600, flag: 'wx', flush: true })
  return directory
}
