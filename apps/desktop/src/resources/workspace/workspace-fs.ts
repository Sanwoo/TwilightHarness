import { containsPath } from '../../storage/path-containment.ts'
import { createHash, randomUUID } from 'node:crypto'
import {
  constants,
  closeSync,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  writeSync,
  type BigIntStats,
} from 'node:fs'
import { open, type FileHandle } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, sep, resolve } from 'node:path'
import { homedir } from 'node:os'
import type { WorkspaceTarget, WorkspaceReadResult } from '@workspace/shared/resources'
import type { DirectoryGrant } from '../../storage/profile-storage-schema.ts'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'
import { assertWorkspaceTextSample, consumeWorkspaceReadChunk, createWorkspaceLineAccumulator, flushWorkspaceLine } from './workspace-fs-read.ts'
import { workspaceLimits } from './workspace-fs-limits.ts'

export { workspaceLimits }
export const missingFile = (error: unknown): boolean => error instanceof Error && 'code' in error && error.code === 'ENOENT'
export const workspaceVersion = (stat: BigIntStats): string => `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`

const resolveWorkspaceAncestor = (displayPath: string): string => {
  let ancestor = displayPath
  const suffix: string[] = []
  while (true) {
    try {
      lstatSync(ancestor)
      // A dangling link is a real entry, never an absent target that write may replace.
      const canonical = realpathSync.native(ancestor)
      if (suffix.includes('..')) throw new ToolExecutionError('FS_NOT_FOUND', 'Parent traversal crosses a missing directory')
      return join(canonical, ...suffix)
    } catch (error: unknown) {
      if (!missingFile(error)) throw error
      try {
        if (lstatSync(ancestor).isSymbolicLink()) throw new ToolExecutionError('FS_NOT_FOUND', `Dangling symbolic link: ${ancestor}`)
      } catch (entryError: unknown) {
        if (!missingFile(entryError)) throw entryError
      }
      const parent = dirname(ancestor)
      if (parent === ancestor) throw error
      suffix.unshift(basename(ancestor))
      ancestor = parent
    }
  }
}

/** Preserve physical `symlink/..` traversal; an absent suffix is anchored to its real existing parent. */
export const canonicalWorkspacePath = (cwd: string, input: string): { path: string; displayPath: string } => {
  if (!input.trim() || input.includes('\0')) throw new ToolExecutionError('FS_INVALID_PATH', 'file_path must be a non-empty path without NUL')
  const expanded = input === '~' || input.startsWith('~/') || (process.platform === 'win32' && input.startsWith('~\\')) ? `${homedir()}${input.slice(1)}` : input
  const raw = isAbsolute(expanded) ? expanded : `${cwd}${sep}${expanded}`
  const displayPath = process.platform === 'win32' || !/(?:^|[\\/])\.\.(?:[\\/]|$)/u.test(raw) ? resolve(raw) : raw
  return { path: resolveWorkspaceAncestor(displayPath), displayPath }
}

/** Verify an authorized directory grant still points at the same non-symlink directory identity. */
export const validateGrantRoot = (grant: DirectoryGrant): void => {
  const root = lstatSync(grant.root, { bigint: true })
  if (!root.isDirectory() || root.isSymbolicLink() || realpathSync.native(grant.root) !== grant.root || String(root.dev) !== grant.device || String(root.ino) !== grant.inode)
    throw new ToolExecutionError('FS_ACCESS_DENIED', 'Authorized directory identity changed')
}

const targetIdentity = (projectId: string, grantId: string, path: string): string => createHash('sha256').update(`${projectId}\0${grantId}\0${path}`).digest('hex')

/** User filesystem policy is independent of private blob rules and does not exclude hidden/code files. */
export const resolveWorkspaceTarget = (projectId: string, cwd: string, input: string, grants: readonly DirectoryGrant[]): WorkspaceTarget => {
  const resolved = canonicalWorkspacePath(cwd, input)
  const grant = grants.find((grant) => grant.active && grant.kind === undefined && containsPath(grant.root, resolved.path))
  if (!grant) throw new ToolExecutionError('FS_ACCESS_DENIED', `File access denied: ${resolved.path}`)
  validateGrantRoot(grant)
  return { id: targetIdentity(projectId, grant.id, resolved.path), grantId: grant.id, ...resolved }
}

/** Resolve writable directory grants first, then enabled plugin cache roots as read-only targets. */
export const resolveReadableWorkspaceTarget = (
  projectId: string,
  cwd: string,
  input: string,
  grants: readonly DirectoryGrant[],
  readableRoots: readonly { pluginId: string; root: string }[] = [],
): WorkspaceTarget => {
  const resolved = canonicalWorkspacePath(cwd, input)
  const readable = readableRoots.find((entry) => containsPath(entry.root, resolved.path))
  if (readable) {
    const root = lstatSync(readable.root, { bigint: true })
    if (!root.isDirectory() || root.isSymbolicLink() || realpathSync.native(readable.root) !== readable.root)
      throw new ToolExecutionError('FS_ACCESS_DENIED', 'Authorized plugin root identity changed')
    const grantId = `plugin_${targetIdentity(projectId, readable.pluginId, readable.root).slice(0, 40)}`
    return { id: targetIdentity(projectId, grantId, resolved.path), grantId, ...resolved, readOnly: true, pluginId: readable.pluginId }
  }
  const grant = grants.find((grant) => grant.active && grant.kind === undefined && containsPath(grant.root, resolved.path))
  if (grant) {
    validateGrantRoot(grant)
    return { id: targetIdentity(projectId, grant.id, resolved.path), grantId: grant.id, ...resolved }
  }
  throw new ToolExecutionError('FS_ACCESS_DENIED', `File access denied: ${resolved.path}`)
}

export const probeWorkspaceFile = (path: string): BigIntStats | null => {
  try {
    return lstatSync(path, { bigint: true })
  } catch (error: unknown) {
    if (!missingFile(error)) throw error
    return null
  }
}

/** Check readability and both final components without reading or retaining file contents. */
export const inspectWorkspaceFile = (target: WorkspaceTarget): void => {
  try {
    const entry = lstatSync(target.displayPath)
    if (!entry.isFile() || entry.isSymbolicLink()) throw new ToolExecutionError('FS_NOT_REGULAR_FILE', 'Source must be a regular file, not a directory or final symbolic link')
    if (target.readOnly && entry.nlink > 1) throw new ToolExecutionError('FS_ACCESS_DENIED', 'Hard-linked files are not readable from plugin package roots')
    const fd = openSync(target.path, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0))
    try {
      if (!fstatSync(fd).isFile()) throw new ToolExecutionError('FS_NOT_REGULAR_FILE', 'Source must be a regular file')
    } finally {
      closeSync(fd)
    }
  } catch (error: unknown) {
    if (missingFile(error)) throw new ToolExecutionError('FS_NOT_FOUND', 'Source file was moved, deleted or does not exist')
    if (error instanceof Error && 'code' in error) {
      if (error.code === 'EACCES' || error.code === 'EPERM') throw new ToolExecutionError('FS_ACCESS_DENIED', 'Source file is not readable')
      if (error.code === 'ELOOP') throw new ToolExecutionError('FS_NOT_REGULAR_FILE', 'Final symbolic links cannot be presented or opened')
    }
    throw error
  }
}

export const decodeWorkspaceText = (bytes: Buffer, path: string): string => {
  if (bytes.subarray(0, 8192).includes(0)) throw new ToolExecutionError('FS_NOT_TEXT', `cannot read "${path}": binary file`)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new ToolExecutionError('FS_NOT_TEXT', `cannot read "${path}": invalid UTF-8`)
  }
}

/** Descriptor checks prevent FIFOs, final-link substitutions and changing reads from becoming observations. */
export const readWorkspaceBytes = (target: WorkspaceTarget, check: () => void, maxBytes: number = workspaceLimits.fileBytes): { bytes: Buffer; version: string; mode: number } => {
  check()
  const fd = openSync(target.path, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0))
  try {
    const before = fstatSync(fd, { bigint: true })
    if (!before.isFile()) throw new ToolExecutionError('FS_NOT_REGULAR_FILE', `cannot read "${target.path}": not a regular file`)
    if (target.readOnly && before.nlink > 1n) throw new ToolExecutionError('FS_ACCESS_DENIED', 'Hard-linked files are not readable from plugin package roots')
    if (before.size > BigInt(maxBytes)) throw new ToolExecutionError('FS_SIZE_LIMIT', `File exceeds ${maxBytes} bytes`)
    const bytes = Buffer.alloc(Number(before.size) + 1)
    let length = 0
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null)
      if (!count) break
      length += count
    }
    check()
    const current = probeWorkspaceFile(target.path)
    if (length !== Number(before.size) || workspaceVersion(fstatSync(fd, { bigint: true })) !== workspaceVersion(before) || !current || workspaceVersion(current) !== workspaceVersion(before))
      throw new ToolExecutionError('FS_STALE_VERSION', 'File changed while reading — re-read the file, then retry')
    return { bytes: bytes.subarray(0, length), version: workspaceVersion(before), mode: Number(before.mode & 0o777n) }
  } finally {
    closeSync(fd)
  }
}

const assertWorkspaceReadStable = async (target: WorkspaceTarget, before: BigIntStats, handle: FileHandle): Promise<void> => {
  const after = probeWorkspaceFile(target.path)
  if (!after || workspaceVersion(after) !== workspaceVersion(before) || workspaceVersion(await handle.stat({ bigint: true })) !== workspaceVersion(before))
    throw new ToolExecutionError('FS_STALE_VERSION', 'File changed while reading — re-read the file, then retry')
}

/** Bounded line buffering still scans to an exact total, including very large/newline-free files. */
export const readWorkspaceWindow = async (target: WorkspaceTarget, offset: number, limit: number, check: () => void, signal: AbortSignal): Promise<WorkspaceReadResult> => {
  check()
  const handle = await open(target.path, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0))
  try {
    const before = await handle.stat({ bigint: true })
    if (!before.isFile()) throw new ToolExecutionError('FS_NOT_REGULAR_FILE', `cannot read "${target.path}": not a regular file`)
    if (target.readOnly && before.nlink > 1n) throw new ToolExecutionError('FS_ACCESS_DENIED', 'Hard-linked files are not readable from plugin package roots')
    const accumulator = createWorkspaceLineAccumulator(offset, limit)
    const decoder = new TextDecoder('utf-8', { fatal: true })
    const buffer = Buffer.alloc(65536)
    let sampled = 0
    while (true) {
      signal.throwIfAborted()
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null)
      if (!bytesRead) break
      const chunk = buffer.subarray(0, bytesRead)
      assertWorkspaceTextSample(chunk, sampled, target)
      sampled += chunk.length
      consumeWorkspaceReadChunk(accumulator, decoder.decode(chunk, { stream: true }))
    }
    consumeWorkspaceReadChunk(accumulator, decoder.decode())
    if (accumulator.pending.length) flushWorkspaceLine(accumulator)
    check()
    await assertWorkspaceReadStable(target, before, handle)
    if (offset > accumulator.totalLines && !(accumulator.totalLines === 0 && offset === 1))
      throw new ToolExecutionError('FS_NOT_FOUND', `offset ${offset} is out of range for "${target.path}" (${accumulator.totalLines} lines)`)
    const end = accumulator.lines.at(-1)?.number ?? offset - 1
    return {
      target,
      version: workspaceVersion(before),
      offset,
      lines: accumulator.lines,
      totalLines: accumulator.totalLines,
      truncatedByBytes: accumulator.truncatedByBytes,
      truncatedLines: accumulator.truncatedLines,
      next: end < accumulator.totalLines ? end + 1 : null,
    }
  } catch (error: unknown) {
    if (error instanceof TypeError) throw new ToolExecutionError('FS_NOT_TEXT', `cannot read "${target.path}": invalid UTF-8`)
    throw error
  } finally {
    await handle.close()
  }
}

type WorkspaceWriteSecurity = { copy: (source: string, target: string) => void; replace: (source: string, target: string) => void }

const writeStagedWorkspaceFile = (temporary: string, bytes: Buffer, mode: number | undefined, expected: string | null, target: WorkspaceTarget, security?: WorkspaceWriteSecurity): void => {
  const fd = openSync(temporary, 'wx', 0o600)
  try {
    if (security && expected !== null) security.copy(target.path, temporary)
    let offset = 0
    while (offset < bytes.length) offset += writeSync(fd, bytes, offset)
    if (mode !== undefined && process.platform !== 'win32') {
      // Use the descriptor, never a model path, to preserve existing POSIX access bits.
      fchmodSync(fd, mode)
    }
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

const publishStagedWorkspaceFile = (temporary: string, target: WorkspaceTarget, expected: string | null, security?: WorkspaceWriteSecurity): void => {
  const current = probeWorkspaceFile(target.path)
  if (expected !== null && (!current || workspaceVersion(current) !== expected))
    throw new ToolExecutionError('FS_STALE_VERSION', `cannot modify "${target.path}": file changed since it was read — re-read the file, then retry`)
  if (expected === null) {
    if (current) throw new ToolExecutionError('FS_NOT_OBSERVED', `cannot modify "${target.path}": file has not been read — read the file, then retry`)
    try {
      linkSync(temporary, target.path)
    } catch (error: unknown) {
      if (probeWorkspaceFile(target.path)) throw new ToolExecutionError('FS_NOT_OBSERVED', 'A concurrent writer created the target — read the file, then retry')
      throw error
    }
  } else if (security) security.replace(target.path, temporary)
  else renameSync(temporary, target.path)
}

/** The final version/path check and atomic publication have no asynchronous gap. */
export const writeWorkspaceAtomic = (target: WorkspaceTarget, bytes: Buffer, expected: string | null, mode: number | undefined, check: () => void, security?: WorkspaceWriteSecurity): string => {
  if (bytes.length > workspaceLimits.fileBytes) throw new ToolExecutionError('FS_SIZE_LIMIT', `Writes are limited to ${workspaceLimits.fileBytes} bytes`)
  check()
  mkdirSync(dirname(target.path), { recursive: true })
  check()
  const staging = mkdtempSync(join(dirname(target.path), '.twilight-write-'))
  const temporary = join(staging, randomUUID())
  try {
    writeStagedWorkspaceFile(temporary, bytes, mode, expected, target, security)
    check()
    publishStagedWorkspaceFile(temporary, target, expected, security)
  } catch (error: unknown) {
    rmSync(staging, { recursive: true, force: true })
    throw error
  }
  try {
    rmSync(staging, { recursive: true, force: true })
  } catch {
    // Publication already succeeded; private staging residue must not invite a replay of the mutation.
  }
  return workspaceVersion(lstatSync(target.path, { bigint: true }))
}
