/**
 * Local plugin package tree inspection and verified copy detachment.
 * Symlinks, special files, package limits and cancellation fail closed before content is trusted.
 */
import { createHash } from 'node:crypto'
import { constants, type Dirent } from 'node:fs'
import { lstat, opendir, open, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'

/** One verified file in a local package snapshot. */
export interface LocalPackageFile {
  hash: string
  mode: number
}

/** Digest and file metadata for a local package tree. */
export interface LocalPackageTree {
  digest: string
  files: ReadonlyMap<string, LocalPackageFile>
}

/** Local package scan including the captured manifest document when requested. */
interface LocalPackageScan extends LocalPackageTree {
  packageJson?: Buffer
}

const ignoredLocalPackageEntries = new Set(['.git', 'node_modules'])
const localPackageFileLimit = 10_000
const localPackageDirectoryLimit = 10_000
const localPackageEntryLimit = localPackageFileLimit + localPackageDirectoryLimit
const localPackageByteLimit = 512 * 1024 * 1024
const localPackageManifestLimit = 4 * 1024 * 1024
const packageReadChunkBytes = 1024 * 1024
const packageOpenFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)

const assertContainedPath = async (root: string, path: string): Promise<void> => {
  const resolved = await realpath(path)
  const inside = relative(root, resolved)
  if (inside === '' || (!inside.startsWith(`..${sep}`) && inside !== '..' && !isAbsolute(inside))) return
  throw new Error('Local plugin package contains a symbolic link outside its package root')
}
const byPath = ([a]: readonly [string, unknown], [b]: readonly [string, unknown]): number => (a < b ? -1 : a > b ? 1 : 0)

/** Read a bounded snapshot of one file and verify it stayed unchanged during the read. */
export const readPackageEntry = async (path: string, limit: number, capture: boolean, signal?: AbortSignal): Promise<{ hash: string; mode: number; bytes: number; content?: Buffer }> => {
  const handle = await open(path, packageOpenFlags)
  try {
    const opened = await handle.stat()
    if (!opened.isFile()) throw new Error('Local plugin package contains unsupported file entries')
    if (opened.size > limit) throw new Error('Local plugin package exceeds inspection limits')
    const hash = createHash('sha256')
    const content: Buffer[] = []
    const buffer = Buffer.allocUnsafe(Math.min(packageReadChunkBytes, Math.max(1, opened.size)))
    let total = 0
    while (true) {
      signal?.throwIfAborted()
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null)
      if (!bytesRead) break
      total += bytesRead
      if (total > limit) throw new Error('Local plugin package exceeds inspection limits')
      hash.update(buffer.subarray(0, bytesRead))
      if (capture) content.push(Buffer.from(buffer.subarray(0, bytesRead)))
    }
    const after = await handle.stat()
    if (total !== opened.size || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs || after.ctimeMs !== opened.ctimeMs || after.mode !== opened.mode)
      throw new Error('Local plugin package changed during inspection')
    return {
      hash: hash.digest('hex'),
      mode: opened.mode & 0o777,
      bytes: total,
      ...(capture ? { content: Buffer.concat(content, total) } : {}),
    }
  } finally {
    await handle.close()
  }
}

/** Read the package manifest with directory-missing errors normalized for local package inspection. */
export const readLocalPackageManifest = async (root: string, signal?: AbortSignal): Promise<Buffer> => {
  const preflight = await readPackageEntry(join(root, 'package.json'), localPackageManifestLimit, true, signal).catch((error: unknown): never => {
    if (error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) throw new Error('Invalid package entry')
    throw error
  })
  if (!preflight.content) throw new Error('Invalid package entry')
  return preflight.content
}

interface LocalPackageScanState {
  canonicalRoot: string
  capturePackageJson: boolean
  signal?: AbortSignal
  files: Map<string, LocalPackageFile>
  packageJson?: Buffer
  bytes: number
  entries: number
  directories: number
}

const listLocalPackageEntries = async (state: LocalPackageScanState, directory: string, prefix: string): Promise<Dirent[]> => {
  state.signal?.throwIfAborted()
  await assertContainedPath(state.canonicalRoot, directory)
  const handle = await opendir(directory)
  const listed: Dirent[] = []
  try {
    for (let entry = await handle.read(); entry; entry = await handle.read()) {
      state.signal?.throwIfAborted()
      if (!prefix && ignoredLocalPackageEntries.has(entry.name)) continue
      state.entries++
      if (state.entries > localPackageEntryLimit) throw new Error('Local plugin package exceeds inspection limits')
      listed.push(entry)
    }
  } finally {
    await handle.close()
  }
  listed.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  return listed
}

const recordLocalPackageFile = async (state: LocalPackageScanState, relativePath: string, path: string, stat: Awaited<ReturnType<typeof lstat>>): Promise<void> => {
  if (!stat.isFile()) throw new Error('Local plugin package contains unsupported file entries')
  if (state.files.size >= localPackageFileLimit) throw new Error('Local plugin package exceeds inspection limits')
  const remaining = localPackageByteLimit - state.bytes
  if (remaining <= 0) throw new Error('Local plugin package exceeds inspection limits')
  const capture = state.capturePackageJson && relativePath === 'package.json'
  const limit = capture ? Math.min(remaining, localPackageManifestLimit) : remaining
  await assertContainedPath(state.canonicalRoot, path)
  const read = await readPackageEntry(path, limit, capture, state.signal)
  state.bytes += read.bytes
  state.files.set(relativePath, { hash: read.hash, mode: read.mode })
  if (capture && read.content) state.packageJson = read.content
}

const scanLocalPackageEntry = async (state: LocalPackageScanState, directory: string, prefix: string, entry: Dirent): Promise<void> => {
  state.signal?.throwIfAborted()
  const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name
  const path = join(directory, entry.name)
  const stat = await lstat(path)
  if (stat.isSymbolicLink()) throw new Error('Local plugin package must not contain symbolic links')
  if (stat.isDirectory()) {
    state.directories++
    if (state.directories > localPackageDirectoryLimit) throw new Error('Local plugin package exceeds inspection limits')
    await scanLocalPackageDirectory(state, path, relativePath)
    return
  }
  await recordLocalPackageFile(state, relativePath, path, stat)
}

const scanLocalPackageDirectory = async (state: LocalPackageScanState, directory: string, prefix: string): Promise<void> => {
  const listed = await listLocalPackageEntries(state, directory, prefix)
  for (const entry of listed) await scanLocalPackageEntry(state, directory, prefix, entry)
}

const scanLocalPackage = async (root: string, capturePackageJson: boolean, signal?: AbortSignal): Promise<LocalPackageScan> => {
  const state: LocalPackageScanState = {
    canonicalRoot: await realpath(root),
    capturePackageJson,
    ...(signal ? { signal } : {}),
    files: new Map(),
    bytes: 0,
    entries: 0,
    directories: 0,
  }
  await scanLocalPackageDirectory(state, root, '')
  const digest = createHash('sha256')
  for (const [path, file] of [...state.files.entries()].sort(byPath)) digest.update(`${path}\0${file.mode.toString(8)}\0${file.hash}\n`)
  return { digest: digest.digest('hex'), files: state.files, ...(state.packageJson ? { packageJson: state.packageJson } : {}) }
}

/** Hash every local package file that pnpm may install; symlinks and special files fail closed. */
export const readLocalPackageTree = async (root: string, signal?: AbortSignal): Promise<LocalPackageTree> => {
  const { digest, files } = await scanLocalPackage(root, false, signal)
  return { digest, files }
}

/** Inspect every local package file and optionally capture the parsed manifest candidate. */
export const inspectLocalPackageTree = async (root: string, signal?: AbortSignal): Promise<LocalPackageTree & { packageJson: Buffer }> => {
  const scan = await scanLocalPackage(root, true, signal)
  if (!scan.packageJson) throw new Error('Invalid package entry')
  return { digest: scan.digest, files: scan.files, packageJson: scan.packageJson }
}
