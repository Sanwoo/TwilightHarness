/**
 * Module: extensions/plugins/plugin-installation-graph
 * Responsibility: verify installed pnpm package graphs, executable owners and installation-contained paths.
 * Boundary: read-only dependency graph inspection over an explicit installation directory.
 */
import { canonicalJson, parseDto } from '@workspace/shared/common'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { Type, type Static } from 'typebox'
import { parse } from 'yaml'
import { PackageMetadataSchema, installedPackageManifest } from './plugin-package.ts'

const fields = { additionalProperties: true }
const references = Type.Record(Type.String(), Type.String())
const lockSchema = Type.Object(
  {
    importers: Type.Record(Type.String(), Type.Object({ dependencies: Type.Optional(Type.Record(Type.String(), Type.Object({ version: Type.String(), specifier: Type.String() }, fields))) }, fields)),
    packages: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
    snapshots: Type.Optional(Type.Record(Type.String(), Type.Object({ dependencies: Type.Optional(references), optionalDependencies: Type.Optional(references) }, fields))),
  },
  fields,
)

/** Verified package graph identity and the paths/executables owned by one installed plugin. */
export interface PackageGraph {
  identity: string
  paths: Set<string>
  selectors: Set<string>
  bins: Map<string, Set<string>>
}

interface PackageGraphContext {
  directory: string
  lock: Static<typeof lockSchema>
  paths: Set<string>
  selectors: Set<string>
  bins: Map<string, Set<string>>
  nodes: Map<string, unknown>
}

/** Reject any package path that escapes the supplied installation root. */
export const inside = (root: string, path: string): string => {
  const name = relative(root, path)
  if (!name || name === '..' || name.startsWith(`..${sep}`) || isAbsolute(name)) throw new Error('Package path escaped its installation')
  return name
}

const resolveVisitedPackage = (context: PackageGraphContext, name: string, reference: string, path: string) => {
  const root = realpathSync.native(path)
  const local = inside(join(context.directory, 'node_modules/.pnpm'), root)
  const slot = local.split(sep)[0]!
  if (slot === 'node_modules' || !local.startsWith(`${slot}${sep}node_modules${sep}`)) throw new Error(`Unsupported pnpm package directory: ${name}`)
  const key = [`${name}@${reference}`, reference].find((candidate) => context.lock.snapshots && candidate in context.lock.snapshots)
  if (!key) throw new Error(`Cannot verify the locked dependency: ${name}@${reference}`)
  const base = Object.keys(context.lock.packages ?? {})
    .filter((candidate) => candidate === key || key.startsWith(`${candidate}(`))
    .sort((a, b) => b.length - a.length)[0]
  if (!base) throw new Error(`Cannot verify the package resolution: ${key}`)
  const location = inside(context.directory, root)
  return { root, slot, key, base, location }
}

const recordPackageBins = (directory: string, metadata: Static<typeof PackageMetadataSchema>, key: string, bins: Map<string, Set<string>>, paths: Set<string>): void => {
  const rawBins = metadata.bin
  const commands = typeof rawBins === 'string' ? [metadata.name.split('/').at(-1)!] : rawBins && typeof rawBins === 'object' && !Array.isArray(rawBins) ? Object.keys(rawBins) : []
  commands.forEach((command) => {
    if (!/^[a-zA-Z0-9._-]+$/.test(command) || command === '.' || command === '..') throw new Error('Invalid dependency executable name')
    bins.set(command, new Set([...(bins.get(command) ?? []), key]))
    for (const folder of ['node_modules/.bin', 'node_modules/.pnpm/node_modules/.bin']) {
      for (const suffix of ['', '.cmd', '.ps1']) {
        const bin = join(folder, command + suffix)
        if (existsSync(join(directory, bin))) paths.add(bin)
      }
    }
  })
}

const visitPackage = (context: PackageGraphContext, name: string, reference: string, path: string): void => {
  const { root, slot, key, base, location } = resolveVisitedPackage(context, name, reference, path)
  if (context.nodes.has(location)) return
  const metadata = parseDto(PackageMetadataSchema, JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')))
  const snapshot = context.lock.snapshots![key]!
  const links: Record<string, string | null> = {}
  context.nodes.set(location, null)
  context.paths.add(join('node_modules/.pnpm', slot))
  context.selectors.add(key)
  recordPackageBins(context.directory, metadata, key, context.bins, context.paths)
  const resolver = createRequire(join(root, 'package.json'))
  const locked = { ...snapshot.dependencies, ...snapshot.optionalDependencies }
  const names = new Set([...Object.keys(metadata.dependencies ?? {}), ...Object.keys(metadata.optionalDependencies ?? {}), ...Object.keys(metadata.peerDependencies ?? {}), ...Object.keys(locked)])
  names.forEach((dependency) => {
    const file = installedPackageManifest(resolver, dependency)
    if (!file) {
      if (metadata.dependencies?.[dependency]) throw new Error(`Installed dependency is missing: ${dependency}`)
      links[dependency] = null
      return
    }
    const dependencyRoot = realpathSync.native(dirname(file))
    links[dependency] = inside(context.directory, dependencyRoot)
    const ref = locked[dependency]
    if (!ref) throw new Error(`Dependency binding is absent from the lockfile: ${dependency}`)
    visitPackage(context, dependency, ref, dependencyRoot)
  })
  context.nodes.set(location, {
    name: metadata.name,
    version: metadata.version,
    dependencies: metadata.dependencies,
    optionalDependencies: metadata.optionalDependencies,
    peerDependencies: metadata.peerDependencies,
    resolution: context.lock.packages![base],
    snapshot,
    links,
  })
}

/** Walk the installed pnpm dependency graph rooted at one declared plugin package. */
export const packageGraph = (directory: string, packageName: string): PackageGraph => {
  const lock = parseDto(lockSchema, parse(readFileSync(join(directory, 'pnpm-lock.yaml'), 'utf8')))
  const selection = lock.importers['.']?.dependencies?.[packageName]
  if (!selection) throw new Error(`Installed dependency is absent from the lockfile: ${packageName}`)
  const context: PackageGraphContext = {
    directory,
    lock,
    paths: new Set(),
    selectors: new Set(),
    bins: new Map(),
    nodes: new Map(),
  }
  visitPackage(context, packageName, selection.version, join(directory, 'node_modules', packageName))
  context.paths.add(join('node_modules', packageName))
  return {
    identity: canonicalJson({ selection, nodes: Object.fromEntries([...context.nodes.entries()].sort(([a], [b]) => a.localeCompare(b))) }),
    paths: context.paths,
    selectors: context.selectors,
    bins: context.bins,
  }
}
