import { parseDto, Sha256Schema } from '@workspace/shared/common'
import { createHash } from 'node:crypto'
import { lstat, readdir, readFile, readlink, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { Type, type Static } from 'typebox'
import { fileDigest } from '../../storage/file-digest.ts'
import { runtimeLockDigest, runtimePaths, runtimeTarget, runtimeVersions } from './runtime-definition.ts'

const ManifestSchema = Type.Object(
  {
    format: Type.Literal(1),
    lockDigest: Sha256Schema,
    platform: Type.String(),
    arch: Type.String(),
    versions: Type.Object({ node: Type.String(), pnpm: Type.String(), python: Type.String(), office: Type.String() }, { additionalProperties: false }),
    files: Type.Record(Type.String(), Type.Object({ sha256: Sha256Schema, executable: Type.Boolean() }, { additionalProperties: false })),
    links: Type.Record(Type.String(), Type.String()),
  },
  { additionalProperties: false },
)
export type RuntimeManifest = Static<typeof ManifestSchema>

export class RuntimeResourceError extends Error {
  readonly code: 'missing' | 'integrity' | 'incompatible' | 'execution'
  constructor(code: RuntimeResourceError['code'], message: string) {
    super(message)
    this.code = code
  }
}

const resourceOwners = new Set(['node', 'pnpm', 'python', 'office'])
const resourceOwner = (name: string): string | undefined => {
  const owner = /^dependencies\/([^/]+)(?:\/|$)/u.exec(name)?.[1]
  return owner && resourceOwners.has(owner) ? owner : undefined
}
const missingResourceMessage = (name: string, fallback = '缺少运行资源文件。'): string => {
  const owner = resourceOwner(name)
  return owner ? `缺少 ${owner} 资源。` : fallback
}

const resolvePayloadLink = async (root: string, path: string): Promise<{ target: string; destination: string }> => {
  try {
    const target = await readlink(join(root, path))
    const destination = relative(await realpath(root), await realpath(join(root, path)))
    return { target, destination }
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') throw new RuntimeResourceError('missing', missingResourceMessage(path, '缺少运行资源链接。'))
    if (code === 'ENOTDIR' || code === 'ELOOP') throw new RuntimeResourceError('integrity', '运行资源链接无效。')
    throw error
  }
}

/** Inventory ordinary files and relocatable internal links, without following links during traversal. */
export const payloadInventory = async (root: string, signal?: AbortSignal, directory = ''): Promise<{ files: string[]; links: Record<string, string> }> => {
  const files: string[] = []
  const links: Record<string, string> = {}
  const entries = await readdir(join(root, directory), { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') throw new RuntimeResourceError('missing', directory ? missingResourceMessage(directory, '缺少运行资源目录。') : '缺少运行资源根目录。')
    if (error.code === 'ENOTDIR') throw new RuntimeResourceError('integrity', directory ? '运行资源目录无效。' : '运行资源根目录无效。')
    throw error
  })
  for (const entry of entries) {
    signal?.throwIfAborted()
    const path = directory ? `${directory}/${entry.name}` : entry.name
    if (path === 'manifest.json' && !entry.isFile()) throw new RuntimeResourceError('integrity', '运行资源清单无效。')
    if (entry.isDirectory()) {
      const children = await payloadInventory(root, signal, path)
      files.push(...children.files)
      Object.assign(links, children.links)
    } else if (entry.isFile()) {
      if (path !== 'manifest.json') files.push(path)
    } else if (entry.isSymbolicLink()) {
      const { target, destination } = await resolvePayloadLink(root, path)
      if (isAbsolute(target) || destination === '..' || destination.startsWith(`..${sep}`) || isAbsolute(destination)) throw new RuntimeResourceError('integrity', '运行资源链接无效。')
      links[path] = target
    } else throw new RuntimeResourceError('integrity', '运行资源文件类型无效。')
  }
  return { files: files.sort(), links }
}

const assertPayloadRoot = async (root: string): Promise<void> => {
  const entry = await lstat(root).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') throw new RuntimeResourceError('missing', '缺少运行资源根目录。')
    if (error.code === 'ENOTDIR') throw new RuntimeResourceError('integrity', '运行资源根目录无效。')
    throw error
  })
  if (entry.isSymbolicLink() || !entry.isDirectory()) throw new RuntimeResourceError('integrity', '运行资源根目录无效。')
}

/** Metadata is only a reuse key for a previously verified payload, never an integrity authority. */
export const runtimeFingerprint = async (root: string, signal?: AbortSignal): Promise<string> => {
  await assertPayloadRoot(root)
  const inventory = await payloadInventory(root, signal)
  const digest = createHash('sha256').update(JSON.stringify(inventory))
  for (const name of ['', 'manifest.json', ...inventory.files, ...Object.keys(inventory.links).sort()]) {
    signal?.throwIfAborted()
    const stat = await lstat(join(root, name), { bigint: true }).catch((error: NodeJS.ErrnoException) => {
      if (name === 'manifest.json' && error.code === 'ENOENT') throw new RuntimeResourceError('missing', '缺少运行资源清单。')
      if (error.code === 'ENOTDIR') throw new RuntimeResourceError('integrity', name === 'manifest.json' || name === '' ? '运行资源根目录无效。' : '运行资源目录无效。')
      throw error
    })
    if (name === 'manifest.json' && !stat.isFile()) throw new RuntimeResourceError('integrity', '运行资源清单无效。')
    digest.update(JSON.stringify([name, String(stat.dev), String(stat.ino), String(stat.size), String(stat.mtimeNs), String(stat.ctimeNs), String(stat.mode)]))
  }
  return digest.digest('hex')
}

const assertManifestRuntime = (manifest: RuntimeManifest, platform: string, arch: string): void => {
  if (
    !runtimeTarget(platform, arch) ||
    manifest.platform !== platform ||
    manifest.arch !== arch ||
    manifest.lockDigest !== runtimeLockDigest ||
    JSON.stringify(manifest.versions) !== JSON.stringify(runtimeVersions)
  )
    throw new RuntimeResourceError('incompatible', '运行资源版本不匹配。')
}

const verifiedPayloadNames = (inventory: { files: string[]; links: Record<string, string> }, manifest: RuntimeManifest): string[] => {
  const names = Object.keys(manifest.files).sort()
  const inventoryFiles = new Set(inventory.files)
  const missingFiles = names.filter((name) => !inventoryFiles.has(name))
  const missingLinks = Object.keys(manifest.links)
    .filter((name) => inventory.links[name] === undefined)
    .sort()
  if (missingFiles.length > 0) throw new RuntimeResourceError('missing', missingResourceMessage(missingFiles[0]!))
  if (missingLinks.length > 0) throw new RuntimeResourceError('missing', missingResourceMessage(missingLinks[0]!, '缺少运行资源链接。'))
  if (JSON.stringify(inventory.files) !== JSON.stringify(names) || JSON.stringify(Object.entries(inventory.links).sort()) !== JSON.stringify(Object.entries(manifest.links).sort()))
    throw new RuntimeResourceError('integrity', '运行资源内容异常。')
  return names
}

const verifyPayloadFile = async (root: string, name: string, pin: { sha256: string; executable: boolean }, platform: string, signal?: AbortSignal): Promise<void> => {
  const path = join(root, name)
  if ((await fileDigest(path, signal)) !== pin.sha256 || (platform !== 'win32' && !!((await lstat(path)).mode & 0o111) !== pin.executable)) {
    const owner = resourceOwner(name)
    throw new RuntimeResourceError('integrity', owner ? `${owner} 资源已损坏。` : '运行资源已损坏。')
  }
}

const assertRuntimePaths = async (root: string, platform: string): Promise<void> => {
  for (const [name, path] of Object.entries(runtimePaths(root, platform))) {
    const owner = name === 'pythonPackages' ? 'python' : name
    const entry = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') throw new RuntimeResourceError('missing', `缺少 ${owner} 资源。`)
      if (error.code === 'ENOTDIR') throw new RuntimeResourceError('integrity', `${owner} 资源入口无效。`)
      throw error
    })
    if (name === 'pythonPackages' ? !entry.isDirectory() : !entry.isFile()) throw new RuntimeResourceError('integrity', `${owner} 资源入口无效。`)
  }
}

const readPayloadManifest = async (root: string): Promise<Buffer> => {
  const path = join(root, 'manifest.json')
  const entry = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') throw new RuntimeResourceError('missing', '缺少运行资源清单。')
    if (error.code === 'ENOTDIR') throw new RuntimeResourceError('integrity', '运行资源根目录无效。')
    throw error
  })
  if (!entry.isFile()) throw new RuntimeResourceError('integrity', '运行资源清单无效。')
  return readFile(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') throw new RuntimeResourceError('missing', '缺少运行资源清单。')
    if (error.code === 'ENOTDIR') throw new RuntimeResourceError('integrity', '运行资源根目录无效。')
    throw error
  })
}

const parsePayloadManifest = (bytes: Buffer): RuntimeManifest => {
  try {
    return parseDto(ManifestSchema, JSON.parse(bytes.toString()) as unknown)
  } catch {
    throw new RuntimeResourceError('integrity', '运行资源清单无效。')
  }
}

const verifyPayloadShape = async (root: string, expected: string, platform: string, arch: string, signal?: AbortSignal): Promise<{ manifest: RuntimeManifest; names: string[] }> => {
  signal?.throwIfAborted()
  await assertPayloadRoot(root)
  const bytes = await readPayloadManifest(root)
  if (!/^[a-f0-9]{64}$/.test(expected) || createHash('sha256').update(bytes).digest('hex') !== expected) throw new RuntimeResourceError('integrity', '运行资源清单校验失败。')
  const manifest = parsePayloadManifest(bytes)
  assertManifestRuntime(manifest, platform, arch)
  const inventory = await payloadInventory(root, signal)
  const names = verifiedPayloadNames(inventory, manifest)
  await assertRuntimePaths(root, platform)
  return { manifest, names }
}

/** Validate the manifest pin, runtime compatibility, inventory shape and required entry points without hashing payload bytes. */
export const verifyRuntimePayloadMetadata = async (root: string, expected: string, platform: string, arch: string, signal?: AbortSignal): Promise<RuntimeManifest> =>
  (await verifyPayloadShape(root, expected, platform, arch, signal)).manifest

/** Verify every payload byte against a manifest anchored in the app, including libraries and engine assets. */
export const verifyRuntimePayload = async (root: string, expected: string, platform: string, arch: string, signal?: AbortSignal): Promise<RuntimeManifest> => {
  const { manifest, names } = await verifyPayloadShape(root, expected, platform, arch, signal)
  for (const name of names) await verifyPayloadFile(root, name, manifest.files[name]!, platform, signal)
  return manifest
}
