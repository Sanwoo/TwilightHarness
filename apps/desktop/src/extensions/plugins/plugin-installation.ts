import { parseDto } from '@workspace/shared/common'
import { randomUUID } from 'node:crypto'
import { constants, existsSync, lstatSync, readFileSync, readdirSync, readlinkSync, realpathSync } from 'node:fs'
import { copyFile, cp, mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { Type, type Static } from 'typebox'
import { parse, stringify } from 'yaml'
import { inside, packageGraph, type PackageGraph } from './plugin-installation-graph.ts'

const modulesSchema = Type.Object(
  {
    nodeLinker: Type.Literal('isolated'),
    virtualStoreDir: Type.Literal('.pnpm'),
    pendingBuilds: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 256 }), { maxItems: 256 })),
    ignoredBuilds: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 256 }), { maxItems: 256 })),
    allowBuilds: Type.Optional(Type.Record(Type.String(), Type.Boolean())),
  },
  { additionalProperties: true },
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

interface PluginInstallationOptions {
  directory: string
  target: PluginPublication
  protectedPackages: string[]
  replacing: boolean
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

const protectPluginGraphs = (directory: string, protectedPackages: string[]): { name: string; graph: PackageGraph }[] =>
  protectedPackages.map((name) => {
    try {
      return { name, graph: packageGraph(directory, name) }
    } catch (error: unknown) {
      throw new Error(`Cannot protect plugin ${name}: ${error instanceof Error ? error.message : 'Dependency verification failed'}`, { cause: error })
    }
  })

const relocateStagingEntries = async (staging: string, directory: string, path: string): Promise<void> => {
  const stat = lstatSync(path)
  if (stat.isSymbolicLink()) {
    const target = resolve(dirname(path), readlinkSync(path))
    if (target.startsWith(`${directory}${sep}`)) {
      await rm(path)
      await symlink(relative(dirname(path), join(staging, inside(directory, target))), path, process.platform === 'win32' ? 'junction' : undefined)
    } else inside(staging, target)
  } else if (stat.isDirectory()) {
    for (const name of readdirSync(path)) await relocateStagingEntries(staging, directory, join(path, name))
  }
}

/** The same depth keeps file: lock identities stable. Copies must not hardlink mutable package files. */
const prepareStagingDirectory = async (directory: string): Promise<string> => {
  const staging = await mkdtemp(join(dirname(directory), '.plugins-'))
  try {
    for (const name of ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'node_modules']) {
      if (existsSync(join(directory, name))) await cp(join(directory, name), join(staging, name), { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE })
    }
    if (existsSync(join(staging, 'node_modules'))) await relocateStagingEntries(staging, directory, join(staging, 'node_modules'))
    return staging
  } catch (error: unknown) {
    await rm(staging, { recursive: true, force: true })
    throw error
  }
}

const assertProtectedGraphs = (directory: string, staging: string, protectedGraphs: { name: string; graph: PackageGraph }[]): void => {
  for (const { name, graph } of protectedGraphs) {
    if (packageGraph(staging, name).identity !== graph.identity || packageGraph(directory, name).identity !== graph.identity)
      throw new Error(`Package operation would change the dependency graph of plugin ${name}; no files published`)
  }
}

const assertReplacementAllowed = (
  staging: string,
  protectedGraphs: { name: string; graph: PackageGraph }[],
  protectedPaths: Set<string>,
  protectedSelectors: Set<string>,
  target: PluginPublication,
): void => {
  const root = realpathSync.native(join(staging, 'node_modules', target.packageName))
  if ([...protectedPaths].some((path) => inside(staging, root).startsWith(`${path}${sep}`))) throw new Error('Target package is shared by another plugin; its installed files cannot be replaced')
  const targetGraph = packageGraph(staging, target.packageName)
  if ([...targetGraph.bins].some(([name, owners]) => protectedGraphs.some(({ graph }) => graph.bins.has(name)) && [...owners].some((owner) => !protectedSelectors.has(owner))))
    throw new Error('Target executable conflicts with another plugin; no files published')
}

const preparePluginBuildState = async (staging: string, directory: string, beforeBuilds: PluginBuildState, protectedSelectors: Set<string>): Promise<void> => {
  const modules = readModules(staging)
  for (const kind of ['pendingBuilds', 'ignoredBuilds'] as const) {
    const original = kind === 'pendingBuilds' ? beforeBuilds.pending : beforeBuilds.ignored
    modules[kind] = [...new Set([...(modules[kind] ?? []).filter((name) => !protectedSelectors.has(name)), ...original.filter((name) => protectedSelectors.has(name))])]
  }
  modules.allowBuilds = {}
  const moduleText = stringify(modules).replaceAll(staging, directory)
  await savePluginFile(join(staging, 'node_modules/.modules.yaml'), moduleText)
}

const isProtectedInstallPath = (protectedPaths: Set<string>, name: string): boolean => {
  let prefix = ''
  for (const part of name.split(sep)) {
    prefix = prefix ? `${prefix}${sep}${part}` : part
    if (protectedPaths.has(prefix)) return true
  }
  return false
}

const inspectStagedLinks = (staging: string, protectedPaths: Set<string>, name: string): void => {
  if (isProtectedInstallPath(protectedPaths, name)) return
  const path = join(staging, name)
  const stat = lstatSync(path)
  if (stat.isSymbolicLink()) inside(join(staging, 'node_modules'), resolve(dirname(path), readlinkSync(path)))
  else if (stat.isDirectory()) readdirSync(path).forEach((child) => inspectStagedLinks(staging, protectedPaths, join(name, child)))
  else if ((name.includes(`${sep}.bin${sep}`) || name.endsWith('.yaml')) && readFileSync(path, 'utf8').includes(staging))
    throw new Error('Package metadata or executable retains a temporary installation path')
}

const publishStagedPath = async (staging: string, directory: string, protectedPaths: Set<string>, name: string): Promise<void> => {
  if (isProtectedInstallPath(protectedPaths, name)) return
  const source = join(staging, name)
  const destination = join(directory, name)
  const stat = lstatSync(source, { throwIfNoEntry: false })
  const current = lstatSync(destination, { throwIfNoEntry: false })
  if (stat?.isDirectory()) {
    if (current && !current.isDirectory()) await rm(destination, { recursive: true, force: true })
    await mkdir(destination, { recursive: true })
    const children = new Set([...readdirSync(source), ...(current?.isDirectory() ? readdirSync(destination) : [])])
    for (const child of children) await publishStagedPath(staging, directory, protectedPaths, join(name, child))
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

/** pnpm may replace every local file dependency. Only target-owned materialization is published. */
export const preparePluginInstallation = async (options: PluginInstallationOptions): Promise<PluginInstallation> => {
  const directory = realpathSync.native(options.directory)
  const previous = readPluginPublication(directory)
  if (previous && previous.packageName !== options.target.packageName) throw new Error(`Repair the incomplete package operation for ${previous.packageName} before modifying this scope`)
  const protectedGraphs = protectPluginGraphs(directory, options.protectedPackages)
  const protectedPaths = new Set(protectedGraphs.flatMap(({ graph }) => [...graph.paths]))
  const protectedSelectors = new Set(protectedGraphs.flatMap(({ graph }) => [...graph.selectors]))
  const beforeBuilds = existsSync(join(directory, 'node_modules')) ? readPluginBuildState(directory) : { pending: [], ignored: [], all: [] }
  const staging = await prepareStagingDirectory(directory)
  let publicationStarted = false
  return {
    directory: staging,
    publish: async (admit): Promise<void> => {
      assertProtectedGraphs(directory, staging, protectedGraphs)
      if (options.replacing) assertReplacementAllowed(staging, protectedGraphs, protectedPaths, protectedSelectors, options.target)
      await preparePluginBuildState(staging, directory, beforeBuilds, protectedSelectors)
      inspectStagedLinks(staging, protectedPaths, 'node_modules')
      await admit?.()
      publicationStarted = true
      await savePluginFile(join(directory, '.publication.json'), JSON.stringify(options.target))
      // Config is published after package files. An interruption leaves a marker that blocks activation.
      await publishStagedPath(staging, directory, protectedPaths, 'node_modules')
      for (const name of ['pnpm-lock.yaml', 'package.json']) await publishStagedPath(staging, directory, protectedPaths, name)
    },
    complete: async () => {
      await rm(join(directory, '.publication.json'), { force: true })
      publicationStarted = false
    },
    close: () => rm(staging, { recursive: true, force: true }),
    publicationStarted: () => publicationStarted,
  }
}
