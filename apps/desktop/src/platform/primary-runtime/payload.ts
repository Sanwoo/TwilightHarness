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

/** Inventory ordinary files and relocatable internal links, without following links during traversal. */
export const payloadInventory = async (root: string, signal?: AbortSignal, directory = ''): Promise<{ files: string[]; links: Record<string, string> }> => {
  const files: string[] = []
  const links: Record<string, string> = {}
  for (const entry of await readdir(join(root, directory), { withFileTypes: true })) {
    signal?.throwIfAborted()
    const path = directory ? `${directory}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      const children = await payloadInventory(root, signal, path)
      files.push(...children.files)
      Object.assign(links, children.links)
    } else if (entry.isFile()) {
      if (path !== 'manifest.json') files.push(path)
    } else if (entry.isSymbolicLink()) {
      const target = await readlink(join(root, path))
      const destination = relative(await realpath(root), await realpath(join(root, path)))
      if (isAbsolute(target) || destination === '..' || destination.startsWith(`..${sep}`) || isAbsolute(destination)) throw new RuntimeResourceError('integrity', `资源链接越界：${path}`)
      links[path] = target
    } else throw new RuntimeResourceError('integrity', `不支持的资源文件：${path}`)
  }
  return { files: files.sort(), links }
}

/** Metadata is only a reuse key for a previously verified payload, never an integrity authority. */
export const runtimeFingerprint = async (root: string, signal?: AbortSignal): Promise<string> => {
  const inventory = await payloadInventory(root, signal)
  const digest = createHash('sha256').update(JSON.stringify(inventory))
  for (const name of ['', 'manifest.json', ...inventory.files, ...Object.keys(inventory.links).sort()]) {
    signal?.throwIfAborted()
    const stat = await lstat(join(root, name), { bigint: true })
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
    throw new RuntimeResourceError('incompatible', '运行资源版本或平台不匹配。')
}

const verifiedPayloadNames = (inventory: { files: string[]; links: Record<string, string> }, manifest: RuntimeManifest): string[] => {
  const names = Object.keys(manifest.files).sort()
  if (JSON.stringify(inventory.files) !== JSON.stringify(names) || JSON.stringify(Object.entries(inventory.links).sort()) !== JSON.stringify(Object.entries(manifest.links).sort()))
    throw new RuntimeResourceError('integrity', '运行资源文件缺失或包含未登记内容。')
  return names
}

const verifyPayloadFile = async (root: string, name: string, pin: { sha256: string; executable: boolean }, platform: string, signal?: AbortSignal): Promise<void> => {
  const path = join(root, name)
  if ((await fileDigest(path, signal)) !== pin.sha256 || (platform !== 'win32' && !!((await lstat(path)).mode & 0o111) !== pin.executable))
    throw new RuntimeResourceError('integrity', `运行资源内容损坏：${name}`)
}

const assertRuntimePaths = async (root: string, platform: string): Promise<void> => {
  for (const [name, path] of Object.entries(runtimePaths(root, platform))) {
    const entry = await lstat(path)
    if (name === 'pythonPackages' ? !entry.isDirectory() : !entry.isFile()) throw new RuntimeResourceError('missing', '运行资源入口缺失。')
  }
}

/** Verify every payload byte against a manifest anchored in the app, including libraries and engine assets. */
export const verifyRuntimePayload = async (root: string, expected: string, platform: string, arch: string, signal?: AbortSignal): Promise<RuntimeManifest> => {
  signal?.throwIfAborted()
  const bytes = await readFile(join(root, 'manifest.json'))
  if (!/^[a-f0-9]{64}$/.test(expected) || createHash('sha256').update(bytes).digest('hex') !== expected) throw new RuntimeResourceError('integrity', '运行资源清单 hash 不匹配。')
  const manifest = parseDto(ManifestSchema, JSON.parse(bytes.toString()) as unknown)
  assertManifestRuntime(manifest, platform, arch)
  if ((await lstat(root)).isSymbolicLink()) throw new RuntimeResourceError('integrity', '运行资源根目录不能为符号链接。')
  const inventory = await payloadInventory(root, signal)
  const names = verifiedPayloadNames(inventory, manifest)
  for (const name of names) await verifyPayloadFile(root, name, manifest.files[name]!, platform, signal)
  await assertRuntimePaths(root, platform)
  return manifest
}
