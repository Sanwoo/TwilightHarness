import { parseDto } from '@workspace/shared/common'
import { pluginAbiVersion, PluginManifestSchema, type PluginManifest } from '@workspace/shared/capabilities'
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import { Type } from 'typebox'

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
export const readPluginPackage = (directory: string): { packageName: string; manifest: PluginManifest } => {
  const raw = parseDto(PackageMetadataSchema, JSON.parse(readFileSync(packageFile(directory, 'package.json'), 'utf8')))
  const manifest = parseDto(PluginManifestSchema, raw.twilight)
  if (raw.version !== manifest.version) throw new Error('Package and plugin versions must match')
  return { packageName: raw.name, manifest }
}
export const pluginCompatibility = (manifest: PluginManifest): string | null =>
  manifest.abiVersion !== pluginAbiVersion
    ? `Plugin ABI ${manifest.abiVersion}; Host ABI ${pluginAbiVersion}`
    : !manifest.platforms.some((platform) => platform === process.platform)
      ? `Unsupported Host platform: ${process.platform}`
      : null
