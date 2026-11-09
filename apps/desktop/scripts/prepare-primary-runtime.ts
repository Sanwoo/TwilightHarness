import { createHash, randomUUID } from 'node:crypto'
import { chmod, cp, open, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { lock, supply, runtimeLockDigest, runtimePaths, runtimeTarget, runtimeVersions, type RuntimeTarget } from '../src/primary-runtime/pins.ts'
import { fileDigest, payloadInventory, verifyRuntimePayload, type RuntimeManifest } from '../src/primary-runtime/payload.ts'
import { smokeRuntimePayload } from '../src/primary-runtime/execute.ts'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const require = createRequire(import.meta.url)
// Reuse the archive readers already shipped by our pinned Electron build tools; never execute archive scripts.
const builder = createRequire(require.resolve('electron-builder'))
const tar = builder('tar') as { x: (options: { file: string; cwd: string; strip?: number }) => Promise<void> }
const { default: unzip } = (await import(pathToFileURL(builder.resolve('@electron-internal/extract-zip')).href)) as { default: (archive: string, options: { dir: string }) => Promise<void> }
const sourceRoot = fileURLToPath(new URL('../src/primary-runtime/', import.meta.url))
const cache = join(tmpdir(), 'twilight-runtime-downloads')

/** Hash-addressed, resumable build cache; a partial or corrupt download is never used as an archive. */
const download = async (url: string, digest: string, algorithm = 'sha256'): Promise<string> => {
  await mkdir(cache, { recursive: true })
  const path = join(cache, digest)
  try {
    if ((await fileDigest(path, undefined, algorithm)) === digest) return path
    await rm(path)
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  console.log(`RUNTIME_DOWNLOAD ${url}`)
  const response = await fetch(url, { signal: AbortSignal.timeout(600000) })
  if (!response.ok) throw new Error(`Runtime download failed: ${response.status} ${url}`)
  if (!response.body) throw new Error(`Runtime archive body missing: ${url}`)
  const temporary = `${path}.${randomUUID()}`
  const output = await open(temporary, 'wx')
  try {
    const hash = createHash(algorithm)
    for await (const chunk of response.body) {
      hash.update(chunk)
      await output.writeFile(chunk)
    }
    if (hash.digest('hex') !== digest) throw new Error(`Runtime archive hash mismatch: ${url}`)
    await output.close()
    await rename(temporary, path)
  } finally {
    await output.close()
    await rm(temporary, { force: true })
  }
  return path
}

const supports = (values: readonly string[] | undefined, value: string): boolean =>
  values === undefined || (!values.includes(`!${value}`) && (values.every((item) => item.startsWith('!')) || values.includes(value) || values.includes('any')))

const prunePnpm = async (directory: string, platform: string, arch: string): Promise<void> => {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === '.bin') continue
    const path = join(directory, entry.name)
    if (entry.name.startsWith('@')) {
      await prunePnpm(path, platform, arch)
      continue
    }
    const manifest = JSON.parse(await readFile(join(path, 'package.json'), 'utf8')) as { os?: string[]; cpu?: string[] }
    if (!supports(manifest.os, platform) || !supports(manifest.cpu, arch)) await rm(path, { recursive: true })
  }
}

export const preparedRuntimeRoot = (target: RuntimeTarget): string => join(root, '.runtime', target, 'primary-runtime')

/** Adapt the fixed DSH assembly to this carrier: locked archives, wheels and complete native/WASM Office closure. */
export const preparePrimaryRuntime = async (target: RuntimeTarget, destination = preparedRuntimeRoot(target)): Promise<{ root: string; sha256: string }> => {
  const platform = target.startsWith('mac-') ? 'darwin' : target.startsWith('win-') ? 'win32' : 'linux'
  const arch = target.endsWith('arm64') ? 'arm64' : 'x64'
  const pinPath = `${destination}.sha256`
  try {
    const digest = (await readFile(pinPath, 'utf8')).trim()
    await verifyRuntimePayload(destination, digest, platform, arch)
    return { root: destination, sha256: digest }
  } catch {
    /* Missing or obsolete build output is rebuilt from locked archives. */
  }
  await mkdir(dirname(destination), { recursive: true })
  const staging = await mkdtemp(join(dirname(destination), '.preparing-'))
  const payload = join(staging, 'payload')
  const artifact = lock.targets[target]
  try {
    const dependencies = join(payload, 'dependencies')
    await mkdir(dependencies, { recursive: true })
    const nodeName = `node-v${lock.nodeVersion}-${artifact.nodeArchive}`
    const nodeArchive = await download(`https://nodejs.org/dist/v${lock.nodeVersion}/${nodeName}`, artifact.nodeSha256)
    const unpackedNode = join(staging, 'node')
    await mkdir(unpackedNode)
    if (platform === 'win32') await unzip(nodeArchive, { dir: unpackedNode })
    else await tar.x({ file: nodeArchive, cwd: unpackedNode })
    const nodeSource = join(unpackedNode, nodeName.replace(/\.(zip|tar\.gz)$/, ''))
    await mkdir(join(dependencies, 'node/bin'), { recursive: true })
    await cp(join(nodeSource, platform === 'win32' ? 'node.exe' : 'bin/node'), runtimePaths(payload, platform).node)
    await cp(join(nodeSource, 'LICENSE'), join(dependencies, 'node/LICENSE'))
    if (platform !== 'win32') await chmod(runtimePaths(payload, platform).node, 0o755)
    const pythonName = `cpython-${lock.pythonVersion}+${lock.pythonRelease}-${artifact.pythonTarget}-install_only_stripped.tar.gz`
    await tar.x({
      file: await download(`https://github.com/astral-sh/python-build-standalone/releases/download/${lock.pythonRelease}/${encodeURIComponent(pythonName)}`, artifact.pythonSha256),
      cwd: dependencies,
    })
    const sitePackages = runtimePaths(payload, platform).pythonPackages
    await mkdir(sitePackages, { recursive: true })
    for (const wheel of [...artifact.wheels, ...lock.wheels]) await unzip(await download(wheel.url, wheel.sha256), { dir: sitePackages })

    const engineName = `@deepseek-ai/libreoffice-kit-${platform === 'linux' ? 'wasm' : `${platform}-${arch}`}`
    const npm = supply.packages.filter((pkg) => supports('os' in pkg ? pkg.os : undefined, platform) && supports('cpu' in pkg ? pkg.cpu : undefined, arch))
    const licenses: { name: string; version: string; license: unknown; source: string; integrity: string }[] = []
    for (const pkg of npm) {
      if (pkg.name.startsWith('@deepseek-ai/libreoffice-kit-') && pkg.name !== engineName) continue
      const destination = pkg.name === 'pnpm' ? join(dependencies, 'pnpm') : join(dependencies, 'office/node_modules', pkg.name)
      await mkdir(destination, { recursive: true })
      const digest = Buffer.from(pkg.integrity.slice('sha512-'.length), 'base64').toString('hex')
      await tar.x({ file: await download(pkg.url, digest, 'sha512'), cwd: destination, strip: 1 })
      const installed = JSON.parse(await readFile(join(destination, 'package.json'), 'utf8')) as { name: string; version: string; license?: unknown }
      if (installed.name !== pkg.name || installed.version !== pkg.version || !installed.license) throw new Error(`Runtime npm identity/license mismatch: ${pkg.name}`)
      licenses.push({ name: installed.name, version: installed.version, license: installed.license, source: pkg.url, integrity: pkg.integrity })
    }
    await prunePnpm(join(dependencies, 'pnpm/dist/node_modules'), platform, arch)
    // electron-builder omits VCS placeholders; exclude this empty upstream marker before hashing.
    await rm(join(dependencies, 'pnpm/dist/node_modules/undici/lib/llhttp/.gitkeep'), { force: true })
    const kit = JSON.parse(await readFile(join(dependencies, 'office/node_modules/@deepseek-ai/libreoffice-kit/package.json'), 'utf8')) as {
      license: string
      optionalDependencies: Record<string, string>
    }
    const engine = JSON.parse(await readFile(join(dependencies, 'office/node_modules', engineName, 'prebuilds.json'), 'utf8')) as {
      version: string
      platform: string
      status: string
      engine: { kind: string }
    }
    if (
      kit.license !== 'MPL-2.0' ||
      kit.optionalDependencies[engineName] !== supply.office ||
      engine.version !== supply.office ||
      engine.platform !== engineName.replace('@deepseek-ai/libreoffice-kit-', '') ||
      engine.status !== 'built' ||
      engine.engine.kind !== (platform === 'linux' ? 'wasm' : 'native')
    )
      throw new Error('Office engine pin/platform/license mismatch')

    await mkdir(join(payload, 'legal'))
    await cp(join(sourceRoot, 'lock.json'), join(payload, 'legal/python-lock.json'))
    await cp(join(sourceRoot, 'supply-lock.json'), join(payload, 'legal/supply-lock.json'))
    for (const [source, digest] of Object.entries(supply.source.files)) {
      const local =
        source === 'LICENSE'
          ? join(sourceRoot, 'LICENSE-DSH')
          : source === 'scripts/primary-runtime/lock.json'
            ? join(sourceRoot, 'lock.json')
            : source.startsWith('packages/skill/skill-office/assets/')
              ? join(sourceRoot, 'office-skills', source.slice('packages/skill/skill-office/assets/'.length))
              : undefined
      if (!local) continue
      if ((await fileDigest(local)) !== digest) throw new Error(`Fixed DSH source hash mismatch: ${source}`)
    }
    await cp(join(sourceRoot, 'LICENSE-DSH'), join(payload, 'legal/LICENSE-DSH'))
    await cp(join(sourceRoot, 'office-skills'), join(payload, 'office-skills'), { recursive: true })
    await writeFile(join(payload, 'legal/npm.json'), JSON.stringify(licenses, null, 2))
    const inventory = await payloadInventory(payload)
    const manifest: RuntimeManifest = { format: 1, lockDigest: runtimeLockDigest, platform, arch, versions: runtimeVersions, files: {}, links: inventory.links }
    for (const file of inventory.files) manifest.files[file] = { sha256: await fileDigest(join(payload, file)), executable: !!((await lstat(join(payload, file))).mode & 0o111) }
    const bytes = JSON.stringify(manifest, null, 2)
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    await writeFile(join(payload, 'manifest.json'), bytes)
    await verifyRuntimePayload(payload, sha256, platform, arch)
    if (platform === process.platform && arch === process.arch) {
      const smoke = await mkdtemp(join(tmpdir(), 'TwilightHarness-runtime-smoke-'))
      try {
        await smokeRuntimePayload(runtimePaths(payload, platform), smoke)
      } finally {
        await rm(smoke, { recursive: true, force: true })
      }
    }
    await verifyRuntimePayload(payload, sha256, platform, arch)
    await rm(destination, { recursive: true, force: true })
    await rename(payload, destination)
    await writeFile(pinPath, `${sha256}\n`)
    console.log(`RUNTIME_PREPARED ${target} ${sha256}`)
    return { root: destination, sha256 }
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { target: { type: 'string' } } })
  const target = values.target ?? runtimeTarget(process.platform, process.arch)
  if (!target || !Object.hasOwn(lock.targets, target)) throw new Error(`Unsupported runtime target; choose ${Object.keys(lock.targets).join(', ')}`)
  await preparePrimaryRuntime(target as RuntimeTarget)
}
