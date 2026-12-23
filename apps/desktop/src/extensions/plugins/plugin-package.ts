/**
 * Plugin package compatibility, metadata validation and local source inspection facade.
 * Every component is checked before code or client resources cross the package boundary.
 */
import { parseDto } from '@workspace/shared/common'
import { pluginAbiVersion, PluginManifestSchema, type PluginInspection, type PluginManifest } from '@workspace/shared/capabilities'
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { Type, type Static } from 'typebox'
import { inspectLocalPackageTree, readLocalPackageManifest } from './plugin-package-tree.ts'

export { detachLocalPackageCopy } from './plugin-package-detach.ts'
export { readLocalPackageTree } from './plugin-package-tree.ts'

const fields = { additionalProperties: true }
const registrySelectorPattern = /^[0-9A-Za-z*^~<>=|+\-.\s]+$/
const localPathDependencyPattern = /^(?:\.{1,2}(?:[\\/]|$)|[\\/]|~[\\/]|[a-zA-Z]:)/
const tarballDependencyPattern = /\.(?:tgz|tar\.gz|tar|tar\.bz2|tbz2|tbz)$/i
const npmAliasPattern = /^npm:(@[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*|[a-z0-9][a-z0-9._-]*)(?:@(.+))?$/

/** Package manifest metadata inspected before any plugin code is evaluated. */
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
  fields,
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
  const root = realpathSync.native(directory)
  if (root !== directory || lstatSync(directory).isSymbolicLink()) throw new Error('Package root changed after verification')
  let path = root
  entry.split('/').forEach((part) => {
    path = join(path, part)
    if (lstatSync(path).isSymbolicLink()) throw new Error('Linked package entry is not allowed')
  })
  const inside = relative(root, realpathSync.native(path))
  if (!inside || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside) || !lstatSync(path).isFile()) throw new Error('Package entry escaped its installation')
  return path
}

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
  const preflight = await readLocalPackageManifest(root, signal)
  const metadata = parsePluginPackage(preflight, true)
  const reason = pluginCompatibility(metadata.manifest)
  if (!computeDigest) return { source: `file:${root}`, kind: 'local', ...metadata, compatible: !reason, reason }
  const snapshot = await inspectLocalPackageTree(root, signal)
  const scanned = parsePluginPackage(snapshot.packageJson, true)
  const scannedReason = pluginCompatibility(scanned.manifest)
  return { source: `file:${root}`, kind: 'local', ...scanned, contentDigest: snapshot.digest, compatible: !scannedReason, reason: scannedReason }
}

/** Read and validate the installed plugin manifest from a verified package entry. */
export const readPluginPackage = (directory: string): { packageName: string; manifest: PluginManifest } => parsePluginPackage(readFileSync(packageFile(directory, 'package.json')))

/** Report the first host compatibility issue, or null when the manifest can run on this host. */
export const pluginCompatibility = (manifest: PluginManifest): string | null =>
  manifest.abiVersion !== pluginAbiVersion
    ? `Plugin ABI ${manifest.abiVersion}; Host ABI ${pluginAbiVersion}`
    : !manifest.platforms.some((platform) => platform === process.platform)
      ? `Unsupported Host platform: ${process.platform}`
      : null
