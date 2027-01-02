import { type BlobRef } from '@workspace/shared/common'
import { containsPath } from './path-containment.ts'
import { constants, existsSync, lstatSync, mkdirSync, openSync, closeSync, fstatSync, readSync, writeSync, fsyncSync, linkSync, realpathSync, unlinkSync, type Stats } from 'node:fs'
import { basename, dirname, isAbsolute, join, parse, relative, sep } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import type { DirectoryGrant, ImportedFile } from './profile-storage-schema.ts'
import { LocalOperationError } from '../kernel/errors/domain-error.ts'

export const importLimits = { file: 10_000_000, count: 100, total: 50_000_000 } as const
const sensitive = /(^|[._ -])(secrets?|credentials?|passwords?|tokens?|api[-_]?keys?|private[-_]?keys?|id_rsa|id_ed25519|env)([._ -]|$)/i
/** Reject every symbolic component (including Windows junctions), then check canonical containment. */
export const checkedPath = (root: string, part: string): string => {
  if (isAbsolute(part) || part.split(/[\\/]/).some((segment: string): boolean => segment === '..' || segment === '.')) throw new Error('Path traversal rejected')
  const candidate = join(root, part)
  if (!containsPath(root, candidate) || realpathSync.native(root) !== root || lstatSync(root).isSymbolicLink()) throw new Error('Directory boundary changed')
  let cursor = root
  for (const segment of part.split(sep).filter(Boolean)) {
    cursor = join(cursor, segment)
    if (lstatSync(cursor).isSymbolicLink()) throw new Error('Symbolic links and junctions are forbidden')
  }
  if (!containsPath(root, realpathSync.native(candidate))) throw new Error('Path escapes directory authorization')
  return candidate
}
export interface DirectoryGrantTarget {
  root: string
  device: string
  inode: string
}
/** Resolve the canonical directory identity before showing it in a trusted confirmation. */
export const resolveDirectoryGrant = (selected: string): DirectoryGrantTarget => {
  const root = realpathSync.native(selected)
  if (lstatSync(selected).isSymbolicLink() || !lstatSync(root).isDirectory() || root === parse(root).root || root === realpathSync.native(homedir()))
    throw new LocalOperationError('请选择具体的项目文件夹，不能选择磁盘根目录或用户主目录。')
  const stat = lstatSync(root, { bigint: true })
  return { root, device: String(stat.dev), inode: String(stat.ino) }
}
/** Derive a displayable local project name from the canonical project folder. */
export const projectFolderName = (root: string): string => {
  const name = basename(root)
  if (
    !name ||
    name.length > 160 ||
    [...name].some((char): boolean => {
      const code = char.codePointAt(0)!
      return code < 0x20 || code === 0x7f || code === 0x2f || code === 0x5c
    })
  )
    throw new LocalOperationError('所选文件夹名称不受支持，请重命名文件夹后重试。')
  return name
}
/** Mint a main-only grant from a native dialog result; no renderer path is accepted. */
export const grantDirectory = (selected: string, expected?: DirectoryGrantTarget): DirectoryGrant => {
  const target = resolveDirectoryGrant(selected)
  if (expected && (target.root !== expected.root || target.device !== expected.device || target.inode !== expected.inode)) throw new LocalOperationError('所选文件夹在授权完成前发生变化，请重新选择。')
  return { id: randomUUID(), name: basename(target.root), root: target.root, device: target.device, inode: target.inode, active: true }
}
/** Revalidate the original directory identity before each subsequent filesystem access. */
const checkGrant = (grant: DirectoryGrant): void => {
  if (!grant.active) throw new LocalOperationError('项目目录授权已撤销，请重新授权后再试。')
  checkedPath(grant.root, '')
  const stat = lstatSync(grant.root, { bigint: true })
  if (!stat.isDirectory() || String(stat.dev) !== grant.device || String(stat.ino) !== grant.inode) throw new LocalOperationError('已授权目录已被替换或移动，请重新授权后再试。')
}
/** Reject descriptor identity changes between the initial path check and open. */
const assertOpenedFile = (before: Stats, opened: Stats, limit: number): void => {
  if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino || opened.size > limit) throw new LocalOperationError('文件在读取前发生变化或超过大小限额，请重新选择。')
}

/** Read at most the bounded descriptor size without trusting the initial stat alone. */
const readOpenedBytes = (fd: number, opened: Stats, limit: number): Buffer => {
  const buffer = Buffer.alloc(Math.min(opened.size + 1, limit + 1))
  let length = 0
  while (length < buffer.length) {
    const count = readSync(fd, buffer, length, buffer.length - length, null)
    if (!count) break
    length += count
  }
  return buffer.subarray(0, length)
}

/** Verify the descriptor and path identity stayed stable for the complete read. */
const assertStableRead = (opened: Stats, after: Stats, current: Stats, length: number): void => {
  if (length !== opened.size || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs || after.ctimeMs !== opened.ctimeMs || current.dev !== opened.dev || current.ino !== opened.ino)
    throw new LocalOperationError('文件在读取期间发生变化，请重新选择。')
}

/** Read a regular file through a checked descriptor with a hard byte bound and stable identity. */
export const readBounded = (root: string, part: string, limit: number): Buffer => {
  const path = checkedPath(root, part)
  const before = lstatSync(path)
  if (!before.isFile() || before.size > limit) throw new LocalOperationError('文件类型不受支持或超过大小限额，请重新选择。')
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | constants.O_NONBLOCK)
  try {
    const opened = fstatSync(fd)
    assertOpenedFile(before, opened, limit)
    checkedPath(root, part)
    const bytes = readOpenedBytes(fd, opened, limit)
    const after = fstatSync(fd)
    const current = lstatSync(checkedPath(root, part))
    assertStableRead(opened, after, current, bytes.length)
    return bytes
  } finally {
    closeSync(fd)
  }
}
/** Commit an immutable file completely before returning its reference to any state snapshot. */
export const writeBlob = (directory: string, bytes: Buffer): BlobRef => {
  if (bytes.length > importLimits.file) throw new Error('Artifact exceeds file limit')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  if (lstatSync(directory).isSymbolicLink() || realpathSync.native(directory) !== directory) throw new Error('Invalid private artifact directory')
  const id = randomUUID()
  const temporary = join(directory, `${id}.partial`)
  const target = join(directory, id)
  const fd = openSync(temporary, 'wx', 0o600)
  try {
    try {
      let offset = 0
      while (offset < bytes.length) offset += writeSync(fd, bytes, offset)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
  } catch (error: unknown) {
    unlinkSync(temporary)
    throw error
  }
  const hash = createHash('sha256').update(bytes).digest('hex')
  try {
    const saved = readBounded(directory, `${id}.partial`, importLimits.file)
    if (saved.length !== bytes.length || createHash('sha256').update(saved).digest('hex') !== hash) throw new Error('Temporary artifact verification failed')
    // Exclusive publication cannot replace another immutable file, even if an ID collides.
    linkSync(temporary, target)
  } finally {
    unlinkSync(temporary)
  }
  return { id, bytes: bytes.length, hash }
}
/** Remove one immutable artifact only after validating its identity and bounded path. */
export const deleteBlob = (directory: string, id: string): boolean => {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) throw new Error('Invalid artifact id')
  if (!existsSync(directory)) return false
  if (lstatSync(directory).isSymbolicLink() || realpathSync.native(directory) !== directory) throw new Error('Invalid private artifact directory')
  const path = join(directory, id)
  if (dirname(path) !== directory || !existsSync(path)) return false
  const info = lstatSync(path)
  if (info.isSymbolicLink() || !info.isFile()) throw new Error('Artifact is not a regular file')
  unlinkSync(path)
  return true
}
/** Read only a completed main-issued artifact and verify its byte length and content hash. */
export const readBlob = (directory: string, reference: BlobRef): Buffer => {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(reference.id)) throw new Error('Invalid artifact id')
  const bytes = readBounded(directory, reference.id, importLimits.file)
  if (bytes.length !== reference.bytes || createHash('sha256').update(bytes).digest('hex') !== reference.hash) throw new Error('Artifact integrity mismatch')
  return bytes
}
/** Snapshot one user-selected file within an existing grant; selection never grants a parent directory. */
export const readSelectedFile = (selected: string, grants: DirectoryGrant[], limit: number): { bytes: Buffer; grant: DirectoryGrant; part: string } => {
  const canonical = realpathSync.native(selected)
  const grant = grants.find((item): boolean => item.active && item.kind === undefined && containsPath(item.root, canonical))
  if (!grant) throw new LocalOperationError('请先在项目设置授权此文件所在目录。选择附件不会扩大目录权限。')
  checkGrant(grant)
  // Resolve OS aliases above the grant (e.g. /var), then check every component below its original boundary.
  let prefix = dirname(selected)
  while (realpathSync.native(prefix) !== grant.root && dirname(prefix) !== prefix) prefix = dirname(prefix)
  if (realpathSync.native(prefix) !== grant.root || lstatSync(prefix).isSymbolicLink()) throw new LocalOperationError('附件来源目录的授权边界已变化，请重新授权该目录后再选择。')
  const part = relative(prefix, selected)
  if (part.split(sep).some((name): boolean => name.startsWith('.') || sensitive.test(name))) throw new LocalOperationError('隐藏或敏感命名的附件已拒绝，请重命名或选择其他文件。')
  return { bytes: readBounded(grant.root, part, limit), grant, part }
}
export const importSelectedFile = (selected: string, grants: DirectoryGrant[], directory: string, existing: ImportedFile[]): ImportedFile => {
  const { bytes, grant, part } = readSelectedFile(selected, grants, importLimits.file)
  new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  if (bytes.includes(0)) throw new LocalOperationError('附件包含二进制内容，请选择 UTF-8 纯文本或支持的图片。')
  const hash = createHash('sha256').update(bytes).digest('hex')
  const old = existing.find((file): boolean => file.readable && file.grantId === grant.id && file.relativeSource === part && file.hash === hash)
  if (old) {
    readBlob(directory, old.blob)
    return old
  }
  if (existing.length >= importLimits.count || existing.reduce((total, file): number => total + file.bytes, bytes.length) > importLimits.total)
    throw new LocalOperationError('项目文件引用数量或总大小超过限额（最多 100 项、50 MB），请减少引用文件后重试。')
  const blob = writeBlob(directory, bytes)
  return {
    id: randomUUID(),
    grantId: grant.id,
    name: basename(part),
    bytes: blob.bytes,
    hash,
    version: 1,
    source: 'directory-import',
    readable: true,
    blob,
    relativeSource: part,
  }
}
