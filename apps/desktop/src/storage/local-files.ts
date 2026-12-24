import { type BlobRef } from '@workspace/shared/common'
import { containsPath } from './path-containment.ts'
import { constants, existsSync, lstatSync, mkdirSync, openSync, closeSync, fstatSync, readSync, writeSync, fsyncSync, linkSync, opendirSync, realpathSync, unlinkSync, type Stats } from 'node:fs'
import { basename, dirname, isAbsolute, join, parse, relative, sep } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import type { DirectoryGrant, ImportedFile } from './profile-storage-schema.ts'
import { LocalOperationError } from './local-error.ts'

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
    throw new Error('Select a project folder, not a disk or home directory')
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
  if (expected && (target.root !== expected.root || target.device !== expected.device || target.inode !== expected.inode)) throw new Error('Directory identity changed before authorization completed')
  return { id: randomUUID(), name: basename(target.root), root: target.root, device: target.device, inode: target.inode, active: true }
}
/** Revalidate the original directory identity before each subsequent filesystem access. */
const checkGrant = (grant: DirectoryGrant): void => {
  if (!grant.active) throw new Error('Directory authorization revoked')
  checkedPath(grant.root, '')
  const stat = lstatSync(grant.root, { bigint: true })
  if (!stat.isDirectory() || String(stat.dev) !== grant.device || String(stat.ino) !== grant.inode) throw new Error('Authorized directory was replaced')
}
/** Reject descriptor identity changes between the initial path check and open. */
const assertOpenedFile = (before: Stats, opened: Stats, limit: number): void => {
  if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino || opened.size > limit) throw new Error('File changed before reading')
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
    throw new Error('File changed while reading')
}

/** Read a regular file through a checked descriptor with a hard byte bound and stable identity. */
export const readBounded = (root: string, part: string, limit: number): Buffer => {
  const path = checkedPath(root, part)
  const before = lstatSync(path)
  if (!before.isFile() || before.size > limit) throw new Error('Unsupported file type or file size limit exceeded')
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
/** Import a bounded UTF-8 directory selection; hidden/secrets are ignored and links fail closed. */
export const importGrant = (grant: DirectoryGrant, directory: string, existing: ImportedFile[]): ImportedFile[] => {
  checkGrant(grant)
  const pending: { part: string; bytes: Buffer }[] = []
  let total = existing.reduce((sum: number, file: ImportedFile): number => sum + file.bytes, 0)
  let visited = 0
  /** Walk only the selected subtree with depth and entry budgets, never the entire disk. */
  const visit = (part: string, depth: number): void => {
    if (depth > 16) throw new Error('Directory depth limit exceeded')
    checkGrant(grant)
    const handle = opendirSync(checkedPath(grant.root, part))
    try {
      for (let entry = handle.readSync(); entry; entry = handle.readSync()) {
        if (++visited > 10000) throw new Error('Directory entry limit exceeded')
        if (entry.name.startsWith('.') || sensitive.test(entry.name) || /\.(pem|key|p12|pfx|keystore)$/i.test(entry.name) || ['node_modules', 'vendor'].includes(entry.name)) continue
        const child = part ? join(part, entry.name) : entry.name
        const path = checkedPath(grant.root, child)
        const stat = lstatSync(path)
        if (stat.isDirectory()) visit(child, depth + 1)
        else {
          if (!stat.isFile()) throw new Error('Non-regular file rejected')
          if (existing.length + pending.length >= importLimits.count) throw new Error('Import exceeds 100 files')
          const bytes = readBounded(grant.root, child, importLimits.file)
          total += bytes.length
          if (total > importLimits.total) throw new Error('Import exceeds 50 MB')
          try {
            new TextDecoder('utf-8', { fatal: true }).decode(bytes)
          } catch {
            throw new Error('Only valid UTF-8 text is supported')
          }
          if (bytes.includes(0)) throw new Error('Binary content rejected')
          pending.push({ part: child, bytes })
        }
      }
    } finally {
      handle.closeSync()
    }
  }
  visit('', 0)
  checkGrant(grant)
  return pending.map(({ part, bytes }): ImportedFile => {
    const blob = writeBlob(directory, bytes)
    return { id: randomUUID(), grantId: grant.id, name: basename(part), bytes: blob.bytes, hash: blob.hash, version: 1, source: 'directory-import', readable: true, blob, relativeSource: part }
  })
}

/** Snapshot one user-selected file within an existing grant; selection never grants a parent directory. */
export const readSelectedFile = (selected: string, grants: DirectoryGrant[], limit: number): { bytes: Buffer; grant: DirectoryGrant; part: string } => {
  const canonical = realpathSync.native(selected)
  const grant = grants.find((item): boolean => item.active && item.kind === undefined && containsPath(item.root, canonical))
  if (!grant) throw new Error('请先在项目设置授权此文件所在目录。选择附件不会扩大目录权限。')
  checkGrant(grant)
  // Resolve OS aliases above the grant (e.g. /var), then check every component below its original boundary.
  let prefix = dirname(selected)
  while (realpathSync.native(prefix) !== grant.root && dirname(prefix) !== prefix) prefix = dirname(prefix)
  if (realpathSync.native(prefix) !== grant.root || lstatSync(prefix).isSymbolicLink()) throw new Error('Symbolic source boundary rejected')
  const part = relative(prefix, selected)
  if (part.split(sep).some((name): boolean => name.startsWith('.') || sensitive.test(name))) throw new Error('隐藏或敏感命名的附件已拒绝。')
  return { bytes: readBounded(grant.root, part, limit), grant, part }
}
export const importSelectedFile = (selected: string, grants: DirectoryGrant[], directory: string, existing: ImportedFile[]): ImportedFile => {
  const { bytes, grant, part } = readSelectedFile(selected, grants, importLimits.file)
  new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  if (bytes.includes(0)) throw new Error('不支持二进制内容。')
  const hash = createHash('sha256').update(bytes).digest('hex')
  const old = existing.find((file): boolean => file.readable && file.grantId === grant.id && file.relativeSource === part && file.hash === hash)
  if (old) {
    readBlob(directory, old.blob)
    return old
  }
  if (existing.length >= importLimits.count || existing.reduce((total, file): number => total + file.bytes, bytes.length) > importLimits.total) throw new Error('输入快照超过项目限额。')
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
