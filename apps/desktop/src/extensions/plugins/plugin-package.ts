import { parseDto } from '@workspace/shared/common'
import { pluginAbiVersion, PluginManifestSchema, type PluginInspection, type PluginManifest } from '@workspace/shared/capabilities'
import { createHash, randomUUID } from 'node:crypto'
import { constants, existsSync, lstatSync, readFileSync, realpathSync, type Dirent } from 'node:fs'
import { chmod, lstat, opendir, open, realpath, rename, rm } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { Type, type Static } from 'typebox'

export const PackageMetadataSchema = Type.Object(
  {
    name: Type.String({ pattern: '^(?:@[a-z0-9_-]+/)?[a-z0-9][a-z0-9._-]*$' }),
    version: Type.String(),
    bin: Type.Optional(Type.Union([Type.String(), Type.Record(Type.String(), Type.String())])),
    twilight: Type.Optional(Type.Unknown()),
    dependencies: Type.Optional(Type.Record(Type.String(), Type.String())),
    optionalDependencies: Type.Optional(Type.Record(Type.String(), Type.String())),
    peerDependencies: Type.Optional(Type.Record(Type.String(), Type.String())),
  },
  { additionalProperties: true },
)

/** Follow Node's installed search paths even when package exports hide package.json. */
export const installedPackageManifest = (resolver: NodeJS.Require, name: string): string | undefined =>
  resolver.resolve
    .paths(name)
    ?.map((root) => join(root, name, 'package.json'))
    .find((file) => existsSync(file))

/** Every component is checked before code or client resources cross the package boundary. */
export const packageFile = (directory: string, entry: string): string => {
  if (!entry || isAbsolute(entry) || entry.includes('\\') || entry.split('/').some((part) => !part || part === '.' || part === '..')) throw new Error('Invalid package entry')
  const root = realpathSync(directory)
  if (root !== directory || lstatSync(directory).isSymbolicLink()) throw new Error('Package root changed after verification')
  let path = root
  entry.split('/').forEach((part) => {
    path = join(path, part)
    if (lstatSync(path).isSymbolicLink()) throw new Error('Linked package entry is not allowed')
  })
  const inside = relative(root, realpathSync(path))
  if (!inside || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside) || !lstatSync(path).isFile()) throw new Error('Package entry escaped its installation')
  return path
}
export interface LocalPackageFile {
  hash: string
  mode: number
}
export interface LocalPackageTree {
  digest: string
  files: ReadonlyMap<string, LocalPackageFile>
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

const readPackageEntry = async (path: string, limit: number, capture: boolean, signal?: AbortSignal): Promise<{ hash: string; mode: number; bytes: number; content?: Buffer }> => {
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

const scanLocalPackage = async (root: string, capturePackageJson: boolean, signal?: AbortSignal): Promise<LocalPackageTree & { packageJson?: Buffer }> => {
  const canonicalRoot = await realpath(root)
  const files = new Map<string, LocalPackageFile>()
  let packageJson: Buffer | undefined
  let bytes = 0
  let entries = 0
  let directories = 0
  const walk = async (directory: string, prefix: string): Promise<void> => {
    signal?.throwIfAborted()
    await assertContainedPath(canonicalRoot, directory)
    const handle = await opendir(directory)
    const listed: Dirent[] = []
    try {
      for (let entry = await handle.read(); entry; entry = await handle.read()) {
        signal?.throwIfAborted()
        if (!prefix && ignoredLocalPackageEntries.has(entry.name)) continue
        entries++
        if (entries > localPackageEntryLimit) throw new Error('Local plugin package exceeds inspection limits')
        listed.push(entry)
      }
    } finally {
      await handle.close()
    }
    listed.sort((a, b) => byPath([a.name, null], [b.name, null]))
    for (const entry of listed) {
      signal?.throwIfAborted()
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name
      const path = join(directory, entry.name)
      const stat = await lstat(path)
      if (stat.isSymbolicLink()) throw new Error('Local plugin package must not contain symbolic links')
      if (stat.isDirectory()) {
        directories++
        if (directories > localPackageDirectoryLimit) throw new Error('Local plugin package exceeds inspection limits')
        await walk(path, relativePath)
        continue
      }
      if (!stat.isFile()) throw new Error('Local plugin package contains unsupported file entries')
      if (files.size >= localPackageFileLimit) throw new Error('Local plugin package exceeds inspection limits')
      const remaining = localPackageByteLimit - bytes
      if (remaining <= 0) throw new Error('Local plugin package exceeds inspection limits')
      const capture = capturePackageJson && relativePath === 'package.json'
      const limit = capture ? Math.min(remaining, localPackageManifestLimit) : remaining
      await assertContainedPath(canonicalRoot, path)
      const read = await readPackageEntry(path, limit, capture, signal)
      bytes += read.bytes
      files.set(relativePath, { hash: read.hash, mode: read.mode })
      if (capture) packageJson = read.content
    }
  }
  await walk(root, '')
  const digest = createHash('sha256')
  for (const [path, file] of [...files.entries()].sort(byPath)) digest.update(`${path}\0${file.mode.toString(8)}\0${file.hash}\n`)
  return { digest: digest.digest('hex'), files, ...(packageJson ? { packageJson } : {}) }
}

/** Hash every local package file that pnpm may install; symlinks and special files fail closed. */
export const readLocalPackageTree = async (root: string, signal?: AbortSignal): Promise<LocalPackageTree> => {
  const { digest, files } = await scanLocalPackage(root, false, signal)
  return { digest, files }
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

/**
 * Replace pnpm's hardlinks with independent copies verified against the inspected snapshot.
 * pnpm may legitimately publish a subset of source files (`files`/`.npmignore`); every installed file must match
 * the snapshot, and manifest-required entries must be present.
 */
export const detachLocalPackageCopy = async (root: string, expected: ReadonlyMap<string, LocalPackageFile>, requiredPaths: readonly string[], signal?: AbortSignal): Promise<void> => {
  const canonicalRoot = await realpath(root)
  const seen = new Set<string>()
  let entries = 0
  let bytes = 0
  const walk = async (directory: string, prefix: string): Promise<void> => {
    signal?.throwIfAborted()
    await assertContainedPath(canonicalRoot, directory)
    const handle = await opendir(directory)
    try {
      for (let entry = await handle.read(); entry; entry = await handle.read()) {
        signal?.throwIfAborted()
        entries++
        if (entries > localPackageEntryLimit) throw new Error('Installed plugin package exceeds inspection limits')
        const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name
        const path = join(directory, entry.name)
        const stat = await lstat(path)
        if (stat.isSymbolicLink()) throw new Error('Installed plugin package contains a symbolic link')
        if (stat.isDirectory()) {
          await walk(path, relativePath)
          continue
        }
        const expectedFile = expected.get(relativePath)
        if (!stat.isFile() || !expectedFile) throw new Error('Installed plugin package content differs from inspected source')
        const remaining = localPackageByteLimit - bytes
        if (remaining <= 0 || stat.size > remaining) throw new Error('Installed plugin package exceeds inspection limits')
        await assertContainedPath(canonicalRoot, path)
        const temporary = `${path}.${randomUUID()}.copy`
        try {
          const copied = await copyInstalledFile(path, temporary, expectedFile.mode, remaining, signal)
          if (process.platform !== 'win32') await chmod(temporary, expectedFile.mode)
          const copy = await lstat(temporary)
          if (!copy.isFile() || copy.nlink !== 1 || (process.platform !== 'win32' && (copy.mode & 0o777) !== expectedFile.mode))
            throw new Error('Installed plugin package content differs from inspected source')
          if ((await hashInstalledFile(temporary, remaining, signal)) !== expectedFile.hash) throw new Error('Installed plugin package content differs from inspected source')
          await rename(temporary, path)
          const final = await lstat(path)
          if (!final.isFile() || final.nlink !== 1) throw new Error('Installed plugin package content differs from inspected source')
          seen.add(relativePath)
          bytes += copied
        } finally {
          await rm(temporary, { force: true })
        }
      }
    } finally {
      await handle.close()
    }
  }
  await walk(root, '')
  for (const required of new Set(['package.json', ...requiredPaths])) if (!seen.has(required)) throw new Error(`Installed plugin package is missing required entry: ${required}`)
}

const localPathDependencyPattern = /^(?:\.{1,2}(?:[\\/]|$)|[\\/]|~[\\/]|[a-zA-Z]:)/
const registrySelectorPattern = /^[0-9A-Za-z*^~<>=|+\-.\s]+$/
const npmAliasPattern = /^npm:(@[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*|[a-z0-9][a-z0-9._-]*)(?:@(.+))?$/
const tarballDependencyPattern = /\.(?:tgz|tar\.gz|tar|tar\.bz2|tbz2|tbz)$/i

const isRegistryDependencySpecifier = (specifier: string): boolean => {
  const value = specifier.trim()
  const alias = value.startsWith('npm:') ? npmAliasPattern.exec(value) : undefined
  const selector = value.startsWith('npm:') ? (alias?.[2] ?? (alias ? 'latest' : undefined)) : value
  return (
    !!selector &&
    !selector.startsWith('.') &&
    !selector.startsWith('-') &&
    !selector.includes('/') &&
    !selector.includes('\\') &&
    !tarballDependencyPattern.test(selector) &&
    !localPathDependencyPattern.test(selector) &&
    registrySelectorPattern.test(selector)
  )
}

const assertLocalPluginDependencies = (raw: Static<typeof PackageMetadataSchema>): void => {
  for (const field of [raw.dependencies, raw.optionalDependencies, raw.peerDependencies]) {
    for (const [name, spec] of Object.entries(field ?? {})) {
      if (!isRegistryDependencySpecifier(spec)) throw new Error(`本地插件包不能声明本地路径依赖或非注册表依赖（${name}: ${spec}）；请先打包或发布依赖。`)
    }
  }
}

const parsePluginPackage = (content: Buffer, rejectLocalDependencies = false): { packageName: string; manifest: PluginManifest } => {
  const raw = parseDto(PackageMetadataSchema, JSON.parse(content.toString('utf8')))
  if (rejectLocalDependencies) assertLocalPluginDependencies(raw)
  const manifest = parseDto(PluginManifestSchema, raw.twilight)
  if (raw.version !== manifest.version) throw new Error('Package and plugin versions must match')
  return { packageName: raw.name, manifest }
}

/** Resolve a local package source to its canonical directory and optionally bind its installed file contents. */
export const inspectLocalPluginSource = async (source: string, signal?: AbortSignal, computeDigest = true): Promise<PluginInspection | undefined> => {
  const path = source.startsWith('file:') ? source.slice(5) : source
  if (!isAbsolute(path)) return undefined
  const root = await realpath(path)
  const preflight = await readPackageEntry(join(root, 'package.json'), localPackageManifestLimit, true, signal).catch((error: unknown): never => {
    if (error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) throw new Error('Invalid package entry')
    throw error
  })
  if (!preflight.content) throw new Error('Invalid package entry')
  const metadata = parsePluginPackage(preflight.content, true)
  const reason = pluginCompatibility(metadata.manifest)
  if (!computeDigest) return { source: `file:${root}`, kind: 'local', ...metadata, compatible: !reason, reason }
  const snapshot = await scanLocalPackage(root, true, signal)
  if (!snapshot.packageJson) throw new Error('Invalid package entry')
  const scanned = parsePluginPackage(snapshot.packageJson, true)
  const scannedReason = pluginCompatibility(scanned.manifest)
  return { source: `file:${root}`, kind: 'local', ...scanned, contentDigest: snapshot.digest, compatible: !scannedReason, reason: scannedReason }
}

export const readPluginPackage = (directory: string): { packageName: string; manifest: PluginManifest } => parsePluginPackage(readFileSync(packageFile(directory, 'package.json')))
export const pluginCompatibility = (manifest: PluginManifest): string | null =>
  manifest.abiVersion !== pluginAbiVersion
    ? `Plugin ABI ${manifest.abiVersion}; Host ABI ${pluginAbiVersion}`
    : !manifest.platforms.some((platform) => platform === process.platform)
      ? `Unsupported Host platform: ${process.platform}`
      : null
