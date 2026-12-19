/**
 * Verified detachment of installed local package copies from pnpm hardlinks.
 * Every installed file is bounded, re-hashed and atomically replaced before publication is trusted.
 */
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { chmod, lstat, opendir, open, realpath, rename, rm } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import type { LocalPackageFile } from './plugin-package-tree.ts'

const localPackageEntryLimit = 20_000
const localPackageByteLimit = 512 * 1024 * 1024
const packageReadChunkBytes = 1024 * 1024
const packageOpenFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
const assertContainedPath = async (root: string, path: string): Promise<void> => {
  const resolved = await realpath(path)
  const inside = relative(root, resolved)
  if (inside === '' || (!inside.startsWith(`..${sep}`) && inside !== '..' && !isAbsolute(inside))) return
  throw new Error('Local plugin package contains a symbolic link outside its package root')
}

const copyInstalledFile = async (sourcePath: string, temporary: string, mode: number, limit: number, signal?: AbortSignal): Promise<number> => {
  const source = await open(sourcePath, packageOpenFlags)
  try {
    const opened = await source.stat()
    if (!opened.isFile()) throw new Error('Installed plugin package content differs from inspected source')
    if (opened.size > limit) throw new Error('Installed plugin package exceeds inspection limits')
    const target = await open(temporary, 'wx', mode)
    try {
      const buffer = Buffer.allocUnsafe(Math.min(packageReadChunkBytes, Math.max(1, opened.size)))
      let total = 0
      while (true) {
        signal?.throwIfAborted()
        const { bytesRead } = await source.read(buffer, 0, buffer.length, null)
        if (!bytesRead) break
        total += bytesRead
        if (total > limit) throw new Error('Installed plugin package exceeds inspection limits')
        let written = 0
        while (written < bytesRead) {
          const { bytesWritten } = await target.write(buffer, written, bytesRead - written, null)
          if (!bytesWritten) throw new Error('Installed plugin package content differs from inspected source')
          written += bytesWritten
        }
      }
      const after = await source.stat()
      if (total !== opened.size || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs || after.ctimeMs !== opened.ctimeMs || after.mode !== opened.mode)
        throw new Error('Installed plugin package content differs from inspected source')
      return total
    } finally {
      await target.close()
    }
  } finally {
    await source.close()
  }
}

const hashInstalledFile = async (path: string, limit: number, signal?: AbortSignal): Promise<string> => {
  const handle = await open(path, packageOpenFlags)
  try {
    const opened = await handle.stat()
    if (!opened.isFile()) throw new Error('Installed plugin package content differs from inspected source')
    if (opened.size > limit) throw new Error('Installed plugin package exceeds inspection limits')
    const hash = createHash('sha256')
    const buffer = Buffer.allocUnsafe(Math.min(packageReadChunkBytes, Math.max(1, opened.size)))
    let total = 0
    while (true) {
      signal?.throwIfAborted()
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null)
      if (!bytesRead) break
      total += bytesRead
      if (total > limit) throw new Error('Installed plugin package exceeds inspection limits')
      hash.update(buffer.subarray(0, bytesRead))
    }
    const after = await handle.stat()
    if (total !== opened.size || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs || after.ctimeMs !== opened.ctimeMs || after.mode !== opened.mode)
      throw new Error('Installed plugin package content differs from inspected source')
    return hash.digest('hex')
  } finally {
    await handle.close()
  }
}

interface DetachState {
  canonicalRoot: string
  expected: ReadonlyMap<string, LocalPackageFile>
  signal?: AbortSignal
  seen: Set<string>
  entries: number
  bytes: number
}

const replaceWithVerifiedCopy = async (state: DetachState, path: string, relativePath: string, expectedFile: LocalPackageFile): Promise<void> => {
  const remaining = localPackageByteLimit - state.bytes
  if (remaining <= 0) throw new Error('Installed plugin package exceeds inspection limits')
  await assertContainedPath(state.canonicalRoot, path)
  const temporary = `${path}.${randomUUID()}.copy`
  try {
    const copied = await copyInstalledFile(path, temporary, expectedFile.mode, remaining, state.signal)
    if (process.platform !== 'win32') await chmod(temporary, expectedFile.mode)
    const copy = await lstat(temporary)
    if (!copy.isFile() || copy.nlink !== 1 || (process.platform !== 'win32' && (copy.mode & 0o777) !== expectedFile.mode))
      throw new Error('Installed plugin package content differs from inspected source')
    if ((await hashInstalledFile(temporary, remaining, state.signal)) !== expectedFile.hash) throw new Error('Installed plugin package content differs from inspected source')
    await rename(temporary, path)
    const final = await lstat(path)
    if (!final.isFile() || final.nlink !== 1) throw new Error('Installed plugin package content differs from inspected source')
    state.seen.add(relativePath)
    state.bytes += copied
  } finally {
    await rm(temporary, { force: true })
  }
}

const walkDetachDirectory = async (state: DetachState, directory: string, prefix: string): Promise<void> => {
  state.signal?.throwIfAborted()
  await assertContainedPath(state.canonicalRoot, directory)
  const handle = await opendir(directory)
  try {
    for (let entry = await handle.read(); entry; entry = await handle.read()) {
      state.signal?.throwIfAborted()
      state.entries++
      if (state.entries > localPackageEntryLimit) throw new Error('Installed plugin package exceeds inspection limits')
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name
      const path = join(directory, entry.name)
      const stat = await lstat(path)
      if (stat.isSymbolicLink()) throw new Error('Installed plugin package contains a symbolic link')
      if (stat.isDirectory()) {
        await walkDetachDirectory(state, path, relativePath)
        continue
      }
      const expectedFile = state.expected.get(relativePath)
      if (!stat.isFile() || !expectedFile) throw new Error('Installed plugin package content differs from inspected source')
      const remaining = localPackageByteLimit - state.bytes
      if (remaining <= 0 || stat.size > remaining) throw new Error('Installed plugin package exceeds inspection limits')
      await replaceWithVerifiedCopy(state, path, relativePath, expectedFile)
    }
  } finally {
    await handle.close()
  }
}

/**
 * Replace pnpm's hardlinks with independent copies verified against the inspected snapshot.
 * pnpm may legitimately publish a subset of source files (`files`/`.npmignore`); every installed file must match
 * the snapshot, and manifest-required entries must be present.
 */
export const detachLocalPackageCopy = async (root: string, expected: ReadonlyMap<string, LocalPackageFile>, requiredPaths: readonly string[], signal?: AbortSignal): Promise<void> => {
  const state: DetachState = {
    canonicalRoot: await realpath(root),
    expected,
    ...(signal ? { signal } : {}),
    seen: new Set(),
    entries: 0,
    bytes: 0,
  }
  await walkDetachDirectory(state, root, '')
  for (const required of new Set(['package.json', ...requiredPaths])) if (!state.seen.has(required)) throw new Error(`Installed plugin package is missing required entry: ${required}`)
}
