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
import { open } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, sep, relative, resolve } from 'node:path'
import { homedir } from 'node:os'
import type { WorkspaceTarget, WorkspaceReadResult } from '@workspace/shared'
import type { DirectoryGrant } from '../../storage/local-schema.ts'
import { ToolExecutionError } from '../../tools/tool-registry.ts'

export const workspaceLimits = { fileBytes: 10000000, readLines: 2000, lineChars: 2000, readBytes: 51200, searchEntries: 10000, searchBytes: 20000000, searchMs: 30000 } as const
export const missingFile = (error: unknown): boolean => error instanceof Error && 'code' in error && error.code === 'ENOENT'
export const workspaceVersion = (stat: BigIntStats): string => `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`
export const containsWorkspacePath = (root: string, path: string): boolean => {
  const part = relative(root, path)
  return part === '' || (!isAbsolute(part) && part !== '..' && !part.startsWith(`..${sep}`))
}

/** Preserve physical `symlink/..` traversal; an absent suffix is anchored to its real existing parent. */
export const canonicalWorkspacePath = (cwd: string, input: string): { path: string; displayPath: string } => {
  if (!input.trim() || input.includes('\0')) throw new ToolExecutionError('FS_INVALID_PATH', 'file_path must be a non-empty path without NUL')
  const expanded = input === '~' || input.startsWith('~/') || (process.platform === 'win32' && input.startsWith('~\\')) ? `${homedir()}${input.slice(1)}` : input
  const raw = isAbsolute(expanded) ? expanded : `${cwd}${sep}${expanded}`
  const displayPath = process.platform === 'win32' || !/(?:^|[\\/])\.\.(?:[\\/]|$)/u.test(raw) ? resolve(raw) : raw
  let ancestor = displayPath
  const suffix: string[] = []
  while (true) {
    try {
      lstatSync(ancestor)
      // A dangling link is a real entry, never an absent target that write may replace.
      const canonical = realpathSync.native(ancestor)
      if (suffix.includes('..')) throw new ToolExecutionError('FS_NOT_FOUND', 'Parent traversal crosses a missing directory')
      return { path: join(canonical, ...suffix), displayPath }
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

/** User filesystem policy is independent of private blob rules and does not exclude hidden/code files. */
export const resolveWorkspaceTarget = (projectId: string, cwd: string, input: string, grants: readonly DirectoryGrant[]): WorkspaceTarget => {
  const resolved = canonicalWorkspacePath(cwd, input)
  const grant = grants.find((grant) => grant.active && grant.kind === undefined && containsWorkspacePath(grant.root, resolved.path))
  if (!grant) throw new ToolExecutionError('FS_ACCESS_DENIED', `File access denied: ${resolved.path}`)
  const root = lstatSync(grant.root, { bigint: true })
  if (!root.isDirectory() || root.isSymbolicLink() || realpathSync.native(grant.root) !== grant.root || String(root.dev) !== grant.device || String(root.ino) !== grant.inode)
    throw new ToolExecutionError('FS_ACCESS_DENIED', 'Authorized directory identity changed')
  return { id: createHash('sha256').update(`${projectId}\0${grant.id}\0${resolved.path}`).digest('hex'), grantId: grant.id, ...resolved }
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

/** Bounded line buffering still scans to an exact total, including very large/newline-free files. */
export const readWorkspaceWindow = async (target: WorkspaceTarget, offset: number, limit: number, check: () => void, signal: AbortSignal): Promise<WorkspaceReadResult> => {
  check()
  const handle = await open(target.path, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0))
  try {
    const before = await handle.stat({ bigint: true })
    if (!before.isFile()) throw new ToolExecutionError('FS_NOT_REGULAR_FILE', `cannot read "${target.path}": not a regular file`)
    const lines: WorkspaceReadResult['lines'] = []
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let pending = ''
    let totalLines = 0
    let outputBytes = 0
    let sampled = 0
    let truncatedByBytes = false
    let truncatedLines = false
    const flush = (): void => {
      totalLines++
      const raw = pending.endsWith('\r') ? pending.slice(0, -1) : pending
      pending = ''
      if (truncatedByBytes || totalLines < offset || lines.length >= limit) return
      const length = /[\uD800-\uDBFF]/u.test(raw[workspaceLimits.lineChars - 1] ?? '') ? workspaceLimits.lineChars - 1 : workspaceLimits.lineChars
      const cut = raw.length > workspaceLimits.lineChars
      const text = cut ? `${raw.slice(0, length)}... (line truncated to ${workspaceLimits.lineChars} chars)` : raw
      const bytes = Buffer.byteLength(text) + (lines.length ? 1 : 0)
      if (outputBytes + bytes > workspaceLimits.readBytes) {
        truncatedByBytes = true
        return
      }
      outputBytes += bytes
      truncatedLines ||= cut
      lines.push({ number: totalLines, text })
    }
    const consume = (chunk: string): void => {
      let start = 0
      let newline = chunk.indexOf('\n')
      while (newline >= 0) {
        pending += chunk.slice(start, Math.min(newline, start + workspaceLimits.lineChars + 1 - pending.length))
        flush()
        start = newline + 1
        newline = chunk.indexOf('\n', start)
      }
      pending += chunk.slice(start, start + workspaceLimits.lineChars + 1 - pending.length)
    }
    const buffer = Buffer.alloc(65536)
    while (true) {
      signal.throwIfAborted()
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null)
      if (!bytesRead) break
      const chunk = buffer.subarray(0, bytesRead)
      if (sampled < 8192 && chunk.subarray(0, 8192 - sampled).includes(0)) throw new ToolExecutionError('FS_NOT_TEXT', `cannot read "${target.path}": binary file`)
      sampled += chunk.length
      consume(decoder.decode(chunk, { stream: true }))
    }
    consume(decoder.decode())
    if (pending.length) flush()
    check()
    const after = probeWorkspaceFile(target.path)
    if (!after || workspaceVersion(after) !== workspaceVersion(before) || workspaceVersion(await handle.stat({ bigint: true })) !== workspaceVersion(before))
      throw new ToolExecutionError('FS_STALE_VERSION', 'File changed while reading — re-read the file, then retry')
    if (offset > totalLines && !(totalLines === 0 && offset === 1)) throw new ToolExecutionError('FS_NOT_FOUND', `offset ${offset} is out of range for "${target.path}" (${totalLines} lines)`)
    const end = lines.at(-1)?.number ?? offset - 1
    return { target, version: workspaceVersion(before), offset, lines, totalLines, truncatedByBytes, truncatedLines, next: end < totalLines ? end + 1 : null }
  } catch (error: unknown) {
    if (error instanceof TypeError) throw new ToolExecutionError('FS_NOT_TEXT', `cannot read "${target.path}": invalid UTF-8`)
    throw error
  } finally {
    await handle.close()
  }
}

/** The final version/path check and atomic publication have no asynchronous gap. */
export const writeWorkspaceAtomic = (
  target: WorkspaceTarget,
  bytes: Buffer,
  expected: string | null,
  mode: number | undefined,
  check: () => void,
  security?: { copy: (source: string, target: string) => void; replace: (source: string, target: string) => void },
): string => {
  if (bytes.length > workspaceLimits.fileBytes) throw new ToolExecutionError('FS_SIZE_LIMIT', `Writes are limited to ${workspaceLimits.fileBytes} bytes`)
  check()
  mkdirSync(dirname(target.path), { recursive: true })
  check()
  const staging = mkdtempSync(join(dirname(target.path), '.twilight-write-'))
  const temporary = join(staging, randomUUID())
  try {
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
    check()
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
