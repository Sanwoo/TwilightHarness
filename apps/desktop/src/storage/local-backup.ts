import { Sha256Schema, Revision, parseDto } from '@workspace/shared/common'
import { type LocalIdentity } from '../profile/directory.ts'

import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Type, type Static } from 'typebox'

import { readBounded } from './local-files.ts'
import { collectBackup, type BackupFiles } from './local-backup-collect.ts'
import { BACKUP_FORMAT } from './storage-format.ts'

const exact = { additionalProperties: false }
const ManifestSchema = Type.Object(
  {
    format: Type.Literal(BACKUP_FORMAT),
    appVersion: Type.String({ maxLength: 64 }),
    createdAt: Revision,
    identity: Type.Object({ profileId: Type.String(), deviceId: Type.String() }, exact),
    files: Type.Array(Type.Object({ path: Type.String({ maxLength: 1024 }), bytes: Revision, sha256: Sha256Schema }, exact), { maxItems: 50000 }),
  },
  exact,
)
type Manifest = Static<typeof ManifestSchema>

/** Write a new versioned backup after the caller has checkpointed, sealed and closed all writers. */
export const writeBackup = (directory: string, parent: string, identity: LocalIdentity, appVersion: string, expected?: Manifest, historyRoot?: string): string => {
  const destination = join(realpathSync.native(parent), `TwilightHarness-backup-${randomUUID()}`)
  const staging = `${destination}.partial`
  mkdirSync(staging, { mode: 0o700 })
  try {
    const files = collectBackup(
      directory,
      (path, bytes): void => {
        mkdirSync(dirname(join(staging, path)), { recursive: true, mode: 0o700 })
        writeFileSync(join(staging, path), bytes, { flag: 'wx', mode: 0o600, flush: true })
      },
      historyRoot,
    )
    if (expected) verifyFiles(expected, files)
    const manifest = {
      format: BACKUP_FORMAT,
      appVersion,
      createdAt: Date.now(),
      identity,
      files: [...files].map(([path, digest]): Manifest['files'][number] => ({ path, ...digest })),
    }
    writeFileSync(join(staging, 'manifest.json'), JSON.stringify(manifest, null, 2), { flag: 'wx', mode: 0o600, flush: true })
    verifyBackup(staging, appVersion)
    renameSync(staging, destination)
    return destination
  } catch (error: unknown) {
    rmSync(staging, { recursive: true, force: true })
    throw error
  }
}

export class UnsupportedBackupError extends Error {
  constructor() {
    super('旧备份格式不兼容当前版本的数据结构，请使用兼容版本读取或生成新格式备份。')
  }
}

/** Verify exact file membership, versions, references and hashes before any isolated restore. */
export const verifyBackup = (directory: string, appVersion: string): Manifest => {
  directory = realpathSync.native(directory)
  const encoded: unknown = JSON.parse(readBounded(directory, 'manifest.json', 8 * 1024 * 1024).toString('utf8'))
  if (!encoded || typeof encoded !== 'object' || !('format' in encoded) || encoded.format !== BACKUP_FORMAT) throw new UnsupportedBackupError()
  const manifest = parseDto(ManifestSchema, encoded)
  if (manifest.appVersion !== appVersion) throw new Error('Unsupported backup application version')
  verifyFiles(manifest, collectBackup(directory))
  return manifest
}

/** Require the same verified bytes and reference set during validation and isolated copying. */
const verifyFiles = (manifest: Manifest, files: BackupFiles): void => {
  if (manifest.files.length !== files.size || new Set(manifest.files.map((file): string => file.path)).size !== files.size) throw new Error('Backup file manifest mismatch')
  for (const file of manifest.files) {
    const digest = files.get(file.path)
    if (!digest || digest.bytes !== file.bytes || digest.sha256 !== file.sha256) throw new Error('Backup hash mismatch')
  }
}

/** Restore only into a fresh quarantine; credentials, directory grants and execution ownership are never activated. */
export const restoreBackup = (source: string, parent: string, identity: LocalIdentity, appVersion: string): string => {
  const manifest = verifyBackup(source, appVersion)
  if (manifest.identity.profileId !== identity.profileId) throw new Error('Open the original profile before restoring')
  const destination = writeBackup(source, parent, manifest.identity, appVersion, manifest)
  writeFileSync(
    join(destination, 'RESTORE-REQUIRES-REVIEW.json'),
    JSON.stringify({ requiresOwnerReview: true, executionEnabled: false, originalDevice: manifest.identity.deviceId, currentDevice: identity.deviceId }),
    { flag: 'wx', mode: 0o600, flush: true },
  )
  return destination
}

/** Remove only reproducible indexes and unfinished staging after writers have stopped. */
export const clearRebuildableCache = (directory: string, historyRoot = join(directory, 'sessions-v2')): void => {
  rmSync(join(directory, 'cache', 'attachments', 'request-images'), { recursive: true, force: true })
  if (existsSync(historyRoot)) {
    for (const name of readdirSync(historyRoot).filter((name) => /^storage\.json\.[\da-f-]{36}\.partial$/.test(name))) rmSync(join(historyRoot, name))
    for (const project of readdirSync(historyRoot, { withFileTypes: true }).filter((row) => row.isDirectory() && !row.isSymbolicLink()))
      for (const session of readdirSync(join(historyRoot, project.name), { withFileTypes: true }).filter((row) => row.isDirectory() && !row.isSymbolicLink())) {
        const path = join(historyRoot, project.name, session.name)
        for (const name of readdirSync(path).filter((name) => /^session\.v2\.jsonl(?:\.zstd)?(?:\.index\.json(?:\.tmp)?|\.[\da-f-]{36}\.partial)$/.test(name))) rmSync(join(path, name))
      }
  }
}
