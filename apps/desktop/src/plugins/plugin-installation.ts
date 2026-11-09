import { randomUUID } from 'node:crypto'
import { constants, existsSync, lstatSync, readFileSync, readlinkSync, realpathSync, readdirSync } from 'node:fs'
import { copyFile, cp, mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { Type, type Static } from 'typebox'
import { parse, stringify } from 'yaml'
import { canonicalJson, parseDto } from '@workspace/shared'
import { PackageMetadataSchema } from './plugin-package.ts'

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
const modulesSchema = Type.Object(
  {
    nodeLinker: Type.Literal('isolated'),
    virtualStoreDir: Type.Literal('.pnpm'),
    pendingBuilds: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 256 }), { maxItems: 256 })),
    ignoredBuilds: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 256 }), { maxItems: 256 })),
    allowBuilds: Type.Optional(Type.Record(Type.String(), Type.Boolean())),
  },
  fields,
)
const publicationSchema = Type.Object({ operationId: Type.String({ format: 'uuid' }), packageName: Type.String(), pluginId: Type.String() }, { additionalProperties: false })
export type PluginPublication = Static<typeof publicationSchema>
export interface PluginBuildState {
  pending: string[]
  ignored: string[]
  all: string[]
}
export interface PluginInstallation {
  directory: string
  publish: (admit?: () => Promise<void>) => Promise<void>
  complete: () => Promise<void>
  close: () => Promise<void>
  publicationStarted: () => boolean
}

export const savePluginFile = async (path: string, text: string | null): Promise<void> => {
  if (text === null) return rm(path, { force: true })
  const temporary = `${path}.${randomUUID()}.tmp`
  await writeFile(temporary, text, { mode: 0o600, flush: true })
  await rename(temporary, path)
}
export const readPluginPublication = (directory: string): PluginPublication | undefined => {
  const path = join(directory, '.publication.json')
  return existsSync(path) ? parseDto(publicationSchema, JSON.parse(readFileSync(path, 'utf8'))) : undefined
}
const readModules = (directory: string): Static<typeof modulesSchema> => {
  const path = join(directory, 'node_modules/.modules.yaml')
  if (!existsSync(path)) throw new Error('pnpm build state unavailable; restore the installation before activation')
  return parseDto(modulesSchema, parse(readFileSync(path, 'utf8')))
}
export const readPluginBuildState = (directory: string): PluginBuildState => {
  const modules = readModules(directory)
  const pending = [...new Set(modules.pendingBuilds ?? [])]
  const ignored = [...new Set(modules.ignoredBuilds ?? [])]
  return { pending, ignored, all: [...new Set([...pending, ...ignored])] }
}
const inside = (root: string, path: string): string => {
  const name = relative(root, path)
  if (!name || name === '..' || name.startsWith(`..${sep}`) || isAbsolute(name)) throw new Error('Package path escaped its installation')
  return name
}
interface PackageGraph {
  identity: string
  paths: Set<string>
  selectors: Set<string>
  bins: Map<string, Set<string>>
}
const packageGraph = (directory: string, packageName: string): PackageGraph => {
  const lock = parseDto(lockSchema, parse(readFileSync(join(directory, 'pnpm-lock.yaml'), 'utf8')))
  const selection = lock.importers['.']?.dependencies?.[packageName]
  if (!selection) throw new Error(`Installed dependency is absent from the lockfile: ${packageName}`)
  const paths = new Set<string>()
  const selectors = new Set<string>()
  const bins = new Map<string, Set<string>>()
  const nodes = new Map<string, unknown>()
  const visit = (name: string, reference: string, path: string): void => {
    const root = realpathSync(path)
    const local = inside(join(directory, 'node_modules/.pnpm'), root)
    const slot = local.split(sep)[0]!
    if (slot === 'node_modules' || !local.startsWith(`${slot}${sep}node_modules${sep}`)) throw new Error(`Unsupported pnpm package directory: ${name}`)
    const key = [`${name}@${reference}`, reference].find((key) => lock.snapshots && key in lock.snapshots)
    if (!key) throw new Error(`Cannot verify the locked dependency: ${name}@${reference}`)
    const base = Object.keys(lock.packages ?? {})
      .filter((candidate) => candidate === key || key.startsWith(`${candidate}(`))
      .sort((a, b) => b.length - a.length)[0]
    if (!base) throw new Error(`Cannot verify the package resolution: ${key}`)
    const location = inside(directory, root)
    if (nodes.has(location)) return
    const metadata = parseDto(PackageMetadataSchema, JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')))
    const snapshot = lock.snapshots![key]!
    const links: Record<string, string | null> = {}
    nodes.set(location, null)
    paths.add(join('node_modules/.pnpm', slot))
    selectors.add(key)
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
    const resolver = createRequire(join(root, 'package.json'))
    const locked = { ...snapshot.dependencies, ...snapshot.optionalDependencies }
    const names = new Set([...Object.keys(metadata.dependencies ?? {}), ...Object.keys(metadata.optionalDependencies ?? {}), ...Object.keys(metadata.peerDependencies ?? {}), ...Object.keys(locked)])
    names.forEach((dependency) => {
      const file = resolver.resolve
        .paths(dependency)
        ?.map((path) => join(path, dependency, 'package.json'))
        .find((file) => existsSync(file))
      if (!file) {
        if (metadata.dependencies?.[dependency]) throw new Error(`Installed dependency is missing: ${dependency}`)
        links[dependency] = null
        return
      }
      const dependencyRoot = realpathSync(dirname(file))
      links[dependency] = inside(directory, dependencyRoot)
      const ref = locked[dependency]
      if (!ref) throw new Error(`Dependency binding is absent from the lockfile: ${dependency}`)
      visit(dependency, ref, dependencyRoot)
    })
    nodes.set(location, {
      name: metadata.name,
      version: metadata.version,
      dependencies: metadata.dependencies,
      optionalDependencies: metadata.optionalDependencies,
      peerDependencies: metadata.peerDependencies,
      resolution: lock.packages![base],
      snapshot,
      links,
    })
  }
  visit(packageName, selection.version, join(directory, 'node_modules', packageName))
  paths.add(join('node_modules', packageName))
  return { identity: canonicalJson({ selection, nodes: Object.fromEntries([...nodes.entries()].sort(([a], [b]) => a.localeCompare(b))) }), paths, selectors, bins }
}

/** pnpm may replace every local file dependency. Only target-owned materialization is published. */
export const preparePluginInstallation = async (options: { directory: string; target: PluginPublication; protectedPackages: string[]; replacing: boolean }): Promise<PluginInstallation> => {
  const directory = realpathSync(options.directory)
  const previous = readPluginPublication(directory)
  if (previous && previous.packageName !== options.target.packageName) throw new Error(`Repair the incomplete package operation for ${previous.packageName} before modifying this scope`)
  const protectedGraphs = options.protectedPackages.map((name) => {
    try {
      return { name, graph: packageGraph(directory, name) }
    } catch (error: unknown) {
      throw new Error(`Cannot protect plugin ${name}: ${error instanceof Error ? error.message : 'Dependency verification failed'}`, { cause: error })
    }
  })
  const protectedPaths = new Set(protectedGraphs.flatMap(({ graph }) => [...graph.paths]))
  const protectedSelectors = new Set(protectedGraphs.flatMap(({ graph }) => [...graph.selectors]))
  const beforeBuilds = existsSync(join(directory, 'node_modules')) ? readPluginBuildState(directory) : { pending: [], ignored: [], all: [] }
  // The same depth keeps file: lock identities stable. Copies must not hardlink mutable package files.
  const staging = await mkdtemp(join(dirname(directory), '.plugins-'))
  let publicationStarted = false
  try {
    for (const name of ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'node_modules']) {
      if (existsSync(join(directory, name))) await cp(join(directory, name), join(staging, name), { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE })
    }
    const relocate = async (path: string): Promise<void> => {
      const stat = lstatSync(path)
      if (stat.isSymbolicLink()) {
        const target = resolve(dirname(path), readlinkSync(path))
        if (target.startsWith(`${directory}${sep}`)) {
          await rm(path)
          await symlink(relative(dirname(path), join(staging, inside(directory, target))), path, process.platform === 'win32' ? 'junction' : undefined)
        } else inside(staging, target)
      } else if (stat.isDirectory()) {
        for (const name of readdirSync(path)) await relocate(join(path, name))
      }
    }
    if (existsSync(join(staging, 'node_modules'))) await relocate(join(staging, 'node_modules'))
  } catch (error: unknown) {
    await rm(staging, { recursive: true, force: true })
    throw error
  }
  return {
    directory: staging,
    publish: async (admit): Promise<void> => {
      for (const { name, graph } of protectedGraphs) {
        if (packageGraph(staging, name).identity !== graph.identity || packageGraph(directory, name).identity !== graph.identity)
          throw new Error(`Package operation would change the dependency graph of plugin ${name}; no files published`)
      }
      if (options.replacing) {
        const root = realpathSync(join(staging, 'node_modules', options.target.packageName))
        if ([...protectedPaths].some((path) => inside(staging, root).startsWith(`${path}${sep}`))) throw new Error('Target package is shared by another plugin; its installed files cannot be replaced')
        const targetGraph = packageGraph(staging, options.target.packageName)
        if ([...targetGraph.bins].some(([name, owners]) => protectedGraphs.some(({ graph }) => graph.bins.has(name)) && [...owners].some((owner) => !protectedSelectors.has(owner))))
          throw new Error('Target executable conflicts with another plugin; no files published')
      }
      const modules = readModules(staging)
      for (const kind of ['pendingBuilds', 'ignoredBuilds'] as const) {
        const original = kind === 'pendingBuilds' ? beforeBuilds.pending : beforeBuilds.ignored
        modules[kind] = [...new Set([...(modules[kind] ?? []).filter((name) => !protectedSelectors.has(name)), ...original.filter((name) => protectedSelectors.has(name))])]
      }
      modules.allowBuilds = {}
      const moduleText = stringify(modules).replaceAll(staging, directory)
      await savePluginFile(join(staging, 'node_modules/.modules.yaml'), moduleText)
      const protectedFile = (name: string): boolean => [...protectedPaths].some((path) => name === path || name.startsWith(`${path}${sep}`))
      const inspectLinks = (name: string): void => {
        if (protectedFile(name)) return
        const path = join(staging, name)
        const stat = lstatSync(path)
        if (stat.isSymbolicLink()) inside(join(staging, 'node_modules'), resolve(dirname(path), readlinkSync(path)))
        else if (stat.isDirectory()) readdirSync(path).forEach((child) => inspectLinks(join(name, child)))
        else if ((name.includes(`${sep}.bin${sep}`) || name.endsWith('.yaml')) && readFileSync(path, 'utf8').includes(staging))
          throw new Error('Package metadata or executable retains a temporary installation path')
      }
      inspectLinks('node_modules')
      const publish = async (name: string): Promise<void> => {
        if (protectedFile(name)) return
        const source = join(staging, name)
        const destination = join(directory, name)
        const stat = lstatSync(source, { throwIfNoEntry: false })
        const current = lstatSync(destination, { throwIfNoEntry: false })
        if (stat?.isDirectory()) {
          if (current && !current.isDirectory()) await rm(destination, { recursive: true, force: true })
          await mkdir(destination, { recursive: true })
          const children = new Set([...readdirSync(source), ...(current?.isDirectory() ? readdirSync(destination) : [])])
          for (const child of children) await publish(join(name, child))
        } else if (!stat) {
          await rm(destination, { recursive: true, force: true })
        } else {
          const temporary = `${destination}.${randomUUID()}.tmp`
          if (stat.isSymbolicLink()) {
            const target = resolve(dirname(source), readlinkSync(source))
            await symlink(relative(dirname(destination), join(directory, inside(staging, target))), temporary, process.platform === 'win32' ? 'junction' : undefined)
          } else await copyFile(source, temporary, constants.COPYFILE_FICLONE)
          if (current?.isDirectory()) await rm(destination, { recursive: true })
          await rename(temporary, destination)
        }
      }
      await admit?.()
      publicationStarted = true
      await savePluginFile(join(directory, '.publication.json'), JSON.stringify(options.target))
      // Config is published after package files. An interruption leaves a marker that blocks activation.
      await publish('node_modules')
      for (const name of ['pnpm-lock.yaml', 'package.json']) await publish(name)
    },
    complete: async () => {
      await rm(join(directory, '.publication.json'), { force: true })
      publicationStarted = false
    },
    close: () => rm(staging, { recursive: true, force: true }),
    publicationStarted: () => publicationStarted,
  }
}
