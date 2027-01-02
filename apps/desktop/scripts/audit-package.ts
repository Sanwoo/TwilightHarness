import { extractFile, listPackage } from '@electron/asar'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { access, readFile, readdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, sep } from 'node:path'
import { browserExecutable } from '../src/capabilities/browser/browser-binary.ts'
import { verifyRuntimePayload } from '../src/platform/primary-runtime/payload.ts'
import { trustedSkillManifest } from '../src/extensions/skills/trusted-skill-manifest.ts'
import { createTrustedSkills } from '../src/extensions/skills/trusted-skills.ts'
import { fileDigest } from '../src/storage/file-digest.ts'
import { execa } from 'execa'
import { parse } from 'yaml'
import { runtimeVersions, supply } from '../src/platform/primary-runtime/runtime-definition.ts'
import { executionFiles, executionUnpackedFiles, redundantExecutionFiles } from './execution-manifest.ts'
import { packagedTarget, sharpVersion } from './packaged-dependencies.ts'
import { packagingPlatform } from './packaging-platforms.ts'
import { renderSrtVendorNotices } from './srt-vendor-notices.ts'
import { srtVendorManifest, verifySrtVendorPackage } from './srt-vendor.ts'

interface PackageManifest {
  name: string
  version: string
  license?: unknown
  dependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
}

interface PackagedManifest extends PackageManifest {
  file: string
}

interface LockfileSnapshot {
  dependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
}

interface LockfilePackageEntry {
  resolution?: { integrity?: string }
}

interface LockfileData {
  packages?: Record<string, LockfilePackageEntry>
  snapshots?: Record<string, LockfileSnapshot>
}

/** Fail packaging if production entries, dependency pins, renderer isolation or excluded resources drift. */
export const auditPackage = async (root: string): Promise<void> => {
  const native = packagedTarget(process.platform, process.arch)
  const resources = packagingPlatform(process.platform, process.arch).resourcesPath(root, process.arch)
  const path = join(resources, 'app.asar')
  const unpacked = join(resources, 'app.asar.unpacked')
  const archive = (name: string): Buffer => extractFile(path, name.replaceAll('/', sep))
  const files = listPackage(path, { isPack: false }).map((name): string => name.replaceAll('\\', '/').replace(/^\//, ''))
  for (const required of [
    'dist/main.js',
    'dist/preload.cjs',
    'dist/platform/primary-runtime/lock.json',
    'dist/platform/primary-runtime/supply-lock.json',
    'dist/primary-runtime.sha256',
    'renderer/index.html',
    'renderer/icon.png',
    'renderer/.vite/manifest.json',
    'node_modules/@workspace/shared/dist/common/index.js',
    'node_modules/@vscode/ripgrep/package.json',
    'node_modules/papaparse/package.json',
    'node_modules/koffi/package.json',
    'node_modules/sharp/package.json',
    'node_modules/sherpa-onnx-node/package.json',
    'node_modules/@anthropic-ai/sandbox-runtime/package.json',
    'node_modules/@earendil-works/pi-codemode/package.json',
    'node_modules/agent-desktop/package.json',
    'node_modules/@crowecawcaw/xa11y/package.json',
  ])
    assert.ok(files.includes(required), `Missing production resource: ${required}`)
  for (const name of await readdir(join(root, 'apps/desktop/public')))
    assert.deepEqual(archive(`dist/public/${name}`), await readFile(join(root, 'apps/desktop/public', name)), `Packaged icon changed: ${name}`)
  assert.deepEqual(archive('renderer/icon.png'), await readFile(join(root, 'apps/renderer/public/icon.png')), 'Renderer icon differs from source')
  createTrustedSkills(join(resources, 'app.asar.unpacked/dist/trusted-skills'), [...trustedSkillManifest]).summaries('main')
  assert.ok(!files.some((file) => redundantExecutionFiles.includes(file)), 'Redundant worker entrypoint packaged')
  for (const required of executionFiles) assert.ok(files.includes(required), `Missing production resource: ${required}`)
  assert.equal(archive('dist/SRT-VENDOR-NOTICES.md').toString(), renderSrtVendorNotices(), 'Packaged SRT vendor notices are out of date with pinned manifest')
  await Promise.all(executionUnpackedFiles.map((required) => access(join(unpacked, required))))
  assert.ok(
    files.some((name) => /^renderer\/assets\/builtin-plugin-client-[a-zA-Z0-9_-]+\.js$/.test(name)),
    'Missing precompiled built-in client module',
  )
  assert.ok(
    files.some((name) => /^renderer\/assets\/speech-worklet-[a-zA-Z0-9_-]+\.js$/.test(name)),
    'Missing audio capture worklet',
  )
  for (const retired of [
    'runtime-cloud',
    'account',
    'email-login',
    'project-sync',
    'sync-http',
    'session-http',
    'artifact-store',
    'artifact-export',
    'artifact-ipc',
    'artifact-preload',
    'manual-reports',
    'change-impact',
    'dataset',
    'browser-fixture',
    'storage-smoke-main',
    'pi-storage-smoke',
    'local-lifecycle-smoke',
    'storage-smoke-journal',
  ])
    assert.ok(!files.some((name) => name.startsWith('dist/') && name.endsWith(`/${retired}.js`)), `Retired service packaged: ${retired}`)
  assert.ok(!files.some((name) => name === '.harness' || name.startsWith('.harness/') || name.startsWith('test/harness/')), 'Test harness entry packaged')
  assert.ok(!files.some((name) => name.startsWith('dist/') && /(?:^|\/)test-harness(?:\.js)?$/.test(name)), 'Test harness entry compiled into dist')
  assert.ok(
    !files
      .filter((name) => !native.allowedAddons.some((pattern) => pattern.test(name)))
      .some((name): boolean => /(^|\/)(better-sqlite3|sqlite3|@workspace\/server|\.env[^/]*)(\/|$)|\.sql$|\.node$|app-update\.yml$/.test(name)),
  )
  assert.ok(
    files.some((name) => new RegExp(`^node_modules/@koromix/koffi-${process.platform}-${process.arch}/.*\\.node$`).test(name)),
    'Missing target native session support',
  )
  for (const name of ['@vscode/ripgrep', native.ripgrepPackage]) {
    const pkg = JSON.parse(archive(`node_modules/${name}/package.json`).toString()) as { version: string }
    assert.equal(pkg.version, '1.18.0', `Unexpected search engine pin: ${name}`)
  }
  const sandboxRuntime = JSON.parse(archive('node_modules/@anthropic-ai/sandbox-runtime/package.json').toString()) as { version: string }
  assert.equal(sandboxRuntime.version, srtVendorManifest.package.version, `Unexpected sandbox runtime pin: ${srtVendorManifest.package.name}`)
  assert.ok(
    !files.some((name) => name.startsWith('node_modules/@vscode/ripgrep-') && name !== `node_modules/${native.ripgrepPackage}` && !name.startsWith(`node_modules/${native.ripgrepPackage}/`)),
    'Foreign ripgrep native resource packaged',
  )
  await access(join(unpacked, native.ripgrepBinaryFile), process.platform === 'win32' ? constants.F_OK : constants.X_OK)
  await runPackagedAudit(resources, packagedAudits.search)
  assert.ok(
    files.some((name) => name.startsWith(`node_modules/@crowecawcaw/xa11y-${native.xa11yTarget}/`) && name.endsWith('.node')),
    'Missing xa11y input native addon',
  )
  if (process.platform === 'darwin') {
    assert.ok(files.includes('node_modules/agent-desktop/package.json'), 'Missing native CUA CLI package')
    const binary = join(unpacked, `node_modules/agent-desktop/bin/agent-desktop-darwin-${process.arch === 'arm64' ? 'arm64' : 'x64'}`)
    await access(binary, constants.X_OK)
    for (const asset of ['dist/agent-desktop-helper.cjs', 'dist/codemode-worker.cjs', 'dist/quickjs.wasm']) await access(join(unpacked, asset))
  }
  const speechNative = native.speechPackage
  for (const name of ['sherpa-onnx-node', speechNative]) {
    const pkg = JSON.parse(archive(`node_modules/${name}/package.json`).toString()) as { version: string }
    assert.equal(pkg.version, '1.13.8', `Unexpected speech engine pin: ${name}`)
  }
  assert.ok(
    !files.some((name) => /^node_modules\/sherpa-onnx-/.test(name) && !['sherpa-onnx-node', speechNative].some((pkg) => name === `node_modules/${pkg}` || name.startsWith(`node_modules/${pkg}/`))),
    'Foreign speech native resource packaged',
  )
  await access(join(unpacked, `node_modules/${speechNative}/sherpa-onnx.node`))
  const nativeExtensions = native.nativeExtensions
  assert.ok(
    files.some((name) => name.startsWith(`node_modules/${speechNative}/`) && nativeExtensions.some((ext) => name.includes(`.${ext}`))),
    'Missing speech native shared libraries',
  )
  const imagePackages = native.imagePackages
  for (const [name, version] of imagePackages) {
    const pkg = JSON.parse(archive(`node_modules/${name}/package.json`).toString()) as { version: string }
    assert.equal(pkg.version, version, `Unexpected image engine pin: ${name}`)
  }
  assert.ok(
    !files.some((name) => /^node_modules\/@img\/sharp-/.test(name) && !imagePackages.some(([pkg]) => name === `node_modules/${pkg}` || name.startsWith(`node_modules/${pkg}/`))),
    'Foreign image native resource packaged',
  )
  await access(join(unpacked, native.imageNativeFile))
  assert.ok(
    files.some(
      (name) =>
        name.startsWith(`node_modules/@img/${process.platform === 'win32' ? `sharp-${process.platform}-${process.arch}` : `sharp-libvips-${process.platform}-${process.arch}`}/lib/`) &&
        /\.(?:dylib|dll|so(?:\.[\d.]+)?)$/.test(name),
    ),
    'Missing target libvips binary',
  )
  await browserExecutable(join(resources, 'browser'))
  for (const name of ['PLAYWRIGHT-LICENSE', 'PLAYWRIGHT-NOTICE', 'credits.html', 'terms.html']) await access(join(resources, 'browser', name))
  await runPackagedAudit(resources, packagedAudits.images)
  const pty = join(resources, 'node_modules/node-pty')
  await access(join(pty, `prebuilds/${native.target}/${process.platform === 'win32' ? 'conpty.node' : 'pty.node'}`))
  if (process.platform === 'darwin') await access(join(pty, `prebuilds/${native.target}/spawn-helper`), constants.X_OK)
  const sandboxSource = dirname(createRequire(import.meta.url).resolve('@anthropic-ai/sandbox-runtime/package.json'))
  const installedSandboxRuntime = JSON.parse(await readFile(join(sandboxSource, 'package.json'), 'utf8')) as { version: string }
  assert.equal(installedSandboxRuntime.version, srtVendorManifest.package.version, `Installed sandbox runtime version differs from pinned manifest: ${srtVendorManifest.package.name}`)
  verifySrtVendorPackage(sandboxSource, 'exact')
  verifySrtVendorPackage(join(root, '.desktop-stage/node_modules/@anthropic-ai/sandbox-runtime'), 'exact')
  verifySrtVendorPackage(join(unpacked, 'node_modules/@anthropic-ai/sandbox-runtime'), 'packaged')
  for (const vendor of srtVendorManifest.files) {
    const packagedVendor = join(unpacked, 'node_modules/@anthropic-ai/sandbox-runtime', vendor.path)
    const mode = process.platform !== 'win32' && vendor.executable ? constants.X_OK : constants.F_OK
    await access(packagedVendor, mode)
    await access(join(sandboxSource, vendor.path), constants.F_OK)
  }
  assert.ok(!files.some((name) => name.startsWith('node_modules/@deepseek-ai/dsh-sandbox-windows-acl/') || name === 'dist/sandbox-windows-acl.cjs'), 'Retired DSH sandbox runner must not be packaged')
  if (process.platform === 'win32') {
    for (const entry of ['conpty_console_list.node', 'conpty/conpty.dll', 'conpty/OpenConsole.exe']) await access(join(pty, 'prebuilds', native.target, entry))
  }
  assert.ok(!files.some((name) => name.startsWith('node_modules/node-pty/')), 'PTY must be outside ASAR')
  await assert.rejects(access(join(pty, 'third_party')), { code: 'ENOENT' })
  assert.deepEqual(await readdir(join(pty, 'prebuilds')), [native.target], 'Foreign PTY native resource packaged')
  await runPackagedAudit(resources, packagedAudits.pty)
  const preload = archive('dist/preload.cjs').toString()
  for (const match of preload.matchAll(/require\(["']([^"']+)["']\)/g)) assert.equal(match[1], 'electron')
  assert.doesNotMatch(preload, /electron-store|node:fs|fs\/promises/)
  for (const file of files.filter((name): boolean => name.startsWith('renderer/') && name.endsWith('.js'))) assert.doesNotMatch(archive(file).toString(), /electron-store|node:fs|fs\/promises/)
  const runtimeDigest = archive('dist/primary-runtime.sha256').toString().trim()
  const runtime = await verifyRuntimePayload(join(resources, 'primary-runtime'), runtimeDigest, process.platform, process.arch)
  const speechCheck = await execa(
    join(resources, 'primary-runtime/dependencies/node/bin', process.platform === 'win32' ? 'node.exe' : 'node'),
    [
      '-e',
      `const assert=require('node:assert/strict'); const s=require(${JSON.stringify(join(unpacked, 'node_modules/sherpa-onnx-node'))}); assert.equal(typeof s.OfflineRecognizer,'function'); assert.equal(typeof s.Vad,'function'); console.log('PACKAGED_SPEECH_NATIVE_OK', s.version, s.onnxruntimeVersion);`,
    ],
    { timeout: 30000, extendEnv: false, env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH } },
  )
  assert.match(speechCheck.stdout, /PACKAGED_SPEECH_NATIVE_OK/)
  console.log(speechCheck.stdout.trim())
  const runtimeFiles = Object.keys(runtime.files)
  const target = native.target
  const allowedNative = native.runtimeAddons
  for (const file of runtimeFiles) {
    assert.doesNotMatch(file, /(^|\/)(\.env(?:\.[^/]*)?|\.npmrc|\.pypirc|id_rsa|id_ed25519|credentials)(\/|$)/, `Credential-shaped runtime resource: ${file}`)
    if (file.endsWith('.node'))
      assert.ok(
        allowedNative.some((pattern) => pattern.test(file)),
        `Unapproved native runtime module for ${target}: ${file}`,
      )
  }
  const engine = `@deepseek-ai/libreoffice-kit-${process.platform === 'linux' ? 'wasm' : target}`
  assert.ok(runtimeFiles.includes(`dependencies/office/node_modules/${engine}/prebuilds.json`), 'Missing target Office engine')
  assert.ok(
    !runtimeFiles.some((file) => /node_modules\/@deepseek-ai\/libreoffice-kit-(?:darwin|win32|wasm)/.test(file) && !file.startsWith(`dependencies/office/node_modules/${engine}/`)),
    'Foreign Office engine packaged',
  )
  assert.ok(runtimeFiles.includes('legal/LICENSE-DSH') && runtimeFiles.includes('legal/npm.json'), 'Missing runtime legal resources')
  const lockText = await readFile(join(root, 'pnpm-lock.yaml'), 'utf8')
  const lock = parse(lockText) as LockfileData
  const lockPackages = lock.packages ?? {}
  const lockSnapshots = lock.snapshots ?? {}
  const srtLockEntry = lockPackages[`${srtVendorManifest.package.name}@${srtVendorManifest.package.version}`]
  assert.equal(
    srtLockEntry?.resolution?.integrity,
    srtVendorManifest.package.tarballIntegrity,
    `Sandbox runtime lockfile integrity differs from pinned tarball integrity: ${srtVendorManifest.package.name}`,
  )
  const snapshotsByName = new Map<string, [string, LockfileSnapshot][]>()
  for (const [key, snapshot] of Object.entries(lockSnapshots)) {
    const name = key.slice(0, key.indexOf('@', key.startsWith('@') ? 1 : 0))
    const entries = snapshotsByName.get(name) ?? []
    entries.push([key, snapshot])
    snapshotsByName.set(name, entries)
  }
  // Include nested node_modules copies so every packaged package version is pinned against the lockfile
  // and listed in the delivery manifest.
  const manifests = [...files.filter((name): boolean => /^node_modules\/(?:@[^/]+\/)?[^/]+(?:\/node_modules\/(?:@[^/]+\/)?[^/]+)*\/package\.json$/.test(name)), 'node_modules/node-pty/package.json']
  const manifestEntries: PackagedManifest[] = []
  for (const file of manifests) {
    const pkg = JSON.parse(file === 'node_modules/node-pty/package.json' ? await readFile(join(resources, file), 'utf8') : archive(file).toString()) as PackageManifest
    manifestEntries.push({ ...pkg, file })
  }
  const manifestsByFile = new Map(manifestEntries.map((entry) => [entry.file, entry]))
  const dependenciesByPin = new Map<string, { name: string; version: string; license: unknown }>()
  for (const pkg of manifestEntries) {
    const pin = `${pkg.name}@${pkg.version}`
    if (!pkg.name.startsWith('@workspace/')) {
      const hasLockPackage = lockPackages[pin] !== undefined || (snapshotsByName.get(pkg.name) ?? []).some(([key]) => key === pin || key.startsWith(`${pin}(`))
      assert.ok(hasLockPackage, `Dependency outside lockfile: ${pin}`)
      const parentFile = packageManifestParent(pkg.file)
      if (parentFile) {
        const parent = manifestsByFile.get(parentFile)
        assert.ok(parent, `Nested dependency ${pin} is missing parent package manifest: ${parentFile}`)
        const declared = parent.dependencies?.[pkg.name] ?? parent.optionalDependencies?.[pkg.name] ?? parent.peerDependencies?.[pkg.name]
        assert.notEqual(declared, undefined, `Nested dependency ${pin} is not declared by ${parent.name}@${parent.version}`)
        const parentPin = `${parent.name}@${parent.version}`
        const parentSnapshots = (snapshotsByName.get(parent.name) ?? []).filter(([key]) => key === parentPin || key.startsWith(`${parentPin}(`))
        assert.ok(parentSnapshots.length > 0, `Parent dependency outside lockfile snapshots: ${parentPin}`)
        const resolvesNested = parentSnapshots.some(([, snapshot]) => {
          const resolved = snapshot.dependencies?.[pkg.name] ?? snapshot.optionalDependencies?.[pkg.name]
          return resolved?.split('(')[0] === pkg.version
        })
        assert.ok(
          resolvesNested,
          `Parent ${parentPin} does not resolve nested dependency ${pin} in pnpm-lock.yaml (${parentSnapshots
            .map(([key, snapshot]) => `${key} -> ${snapshot.dependencies?.[pkg.name] ?? snapshot.optionalDependencies?.[pkg.name] ?? 'missing'}`)
            .join('; ')})`,
        )
      }
    }
    if (!dependenciesByPin.has(pin)) dependenciesByPin.set(pin, { name: pkg.name, version: pkg.version, license: pkg.license ?? 'REQUIRES_REVIEW' })
  }
  const dependencies = [...dependenciesByPin.values()]
  // Generated package metadata, not a release approval or a claim that all third-party terms were reviewed.
  await writeFile(
    join(root, `release/delivery-${process.platform}-${process.arch}.json`),
    JSON.stringify(
      {
        format: 1,
        platform: process.platform,
        arch: process.arch,
        signed: false,
        published: false,
        licenseReview: 'required-before-redistribution',
        lockSha256: createHash('sha256').update(lockText).digest('hex'),
        asarSha256: await fileDigest(path),
        dependencies,
        primaryRuntime: { sha256: runtimeDigest, versions: runtimeVersions, source: supply.source, engine },
        nativeCua:
          process.platform === 'darwin'
            ? { minimumOs: 14, upstream: 'f3803c96974ad4a94195fb97e5c637e9c2a3afe3', development: 'adhoc', formalSignedDelivery: 'not-verified' }
            : { status: 'unsupported' },
      },
      null,
      2,
    ),
  )
  console.log(
    `PACKAGE_CONTENTS_OK ${dependencies.length} pinned production dependencies; primary runtime and target Office engine verified; ESM, preload, shared contracts, Profile and Skills present; retired SQLite/server artifacts absent`,
  )
}

const packageManifestParent = (file: string): string | undefined => {
  const entry = /^node_modules\/(.+)\/package\.json$/.exec(file)?.[1]
  if (!entry) return undefined
  const chunks = entry.split('/node_modules/')
  return chunks.length < 2 ? undefined : `node_modules/${chunks.slice(0, -1).join('/node_modules/')}/package.json`
}

interface PackagedAudit {
  marker: RegExp
  env: () => NodeJS.ProcessEnv
  script: (resources: string) => string
}

/** Run an audit in the shipped Electron with only the caller's declared environment. */
const runPackagedAudit = async (resources: string, audit: PackagedAudit): Promise<void> => {
  const executable = process.platform === 'darwin' ? join(resources, '../MacOS/Twilight Harness') : join(resources, '..', process.platform === 'win32' ? 'Twilight Harness.exe' : 'twilight-harness')
  const { stdout, stderr } = await execa(executable, ['-e', audit.script(resources)], {
    extendEnv: false,
    env: { ...audit.env(), ELECTRON_RUN_AS_NODE: '1' },
    timeout: 60000,
  })
  assert.match(stdout, audit.marker)
  if (stderr.trim()) console.error(stderr.trim())
  console.log(stdout.trim())
}

const hostEnv = (name: string): string | undefined => process.env[name] ?? process.env[name.toUpperCase()] ?? process.env[name.toLowerCase()]

/** Small explicit environment for packaged audits; never inherit the whole host environment. */
const auditEnv = (): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(
    ['PATH', 'SystemRoot', 'ProgramData', 'LOCALAPPDATA', 'APPDATA', 'USERPROFILE', 'TEMP', 'TMP', 'windir', 'COMSPEC', 'PATHEXT'].flatMap((name) => {
      const value = hostEnv(name)
      return value === undefined ? [] : [[name, value]]
    }),
  ),
  ...(process.platform === 'win32' ? { SystemRoot: hostEnv('SystemRoot') ?? hostEnv('WINDIR') ?? 'C:\\Windows' } : {}),
})

const packagedAudits: Record<'search' | 'images' | 'pty', PackagedAudit> = {
  search: {
    marker: /PACKAGED_SEARCH_OK/,
    env: () => auditEnv(),
    script: (resources) => {
      const binary = join(resources, 'app.asar.unpacked', packagedTarget(process.platform, process.arch).ripgrepBinaryFile)
      return `
    const assert = require('node:assert/strict');
    const { execFileSync } = require('node:child_process');
    const { mkdtemp, realpath, rm, writeFile } = require('node:fs/promises');
    const { createRequire } = require('node:module');
    const { tmpdir } = require('node:os');
    const { join } = require('node:path');
    const local = createRequire(${JSON.stringify(join(resources, 'app.asar/package.json'))});
    const { searchWorkspace } = local('./dist/resources/workspace/workspace-search.js');
    const { resolveSearchBinary } = local('./dist/resources/workspace/workspace-search-process.js');
    (async () => {
      const binary = await resolveSearchBinary();
      assert.equal(binary, ${JSON.stringify(binary)});
      assert.match(execFileSync(binary, ['--version'], { encoding: 'utf8' }), /^ripgrep 15\\.0\\.0\\b/);
      const cwd = await realpath(await mkdtemp(join(tmpdir(), 'TwilightHarness-search 中文-')));
      try {
        await writeFile(join(cwd, '.hidden.ts'), 'hidden needle\\n');
        await writeFile(join(cwd, 'visible.ts'), 'first\\nvisible needle\\n');
        await writeFile(join(cwd, 'large.ts'), Array.from({ length: 2000 }, (_, i) => 'needle ' + i + ' ' + 'x'.repeat(80)).join('\\n'));
        const target = path => ({ id: path, grantId: 'package-audit', path, displayPath: path });
        const guard = value => assert.ok(value.path === cwd || value.path.startsWith(cwd + require('node:path').sep));
        const search = (name, input) => searchWorkspace(name, input, cwd, target(cwd), target, guard, new AbortController().signal);
        const files = await search('glob', { pattern: '*.ts' });
        assert.deepEqual(files.files.map(file => file.path).sort(), ['.hidden.ts', 'large.ts', 'visible.ts']);
        const result = await search('grep', { pattern: 'needle', include: '*.ts' });
        assert.equal(result.total, 2002);
        assert.equal(result.matches.length, 2002);
        assert.equal(result.matches.filter(match => match.path === 'large.ts').length, 2000);
        assert.ok(result.matches.some(match => match.path === 'visible.ts' && match.line === 2));
        assert.equal((await search('grep', { pattern: 'absent-pattern' })).total, 0);
        console.log('PACKAGED_SEARCH_OK ripgrep 1.18.0, ' + process.platform + '/' + process.arch + ', bundled executable, Unicode paths, glob, full grep and empty results');
      } finally {
        await rm(cwd, { recursive: true, force: true });
      }
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `
    },
  },
  images: {
    marker: /PACKAGED_IMAGES_OK/,
    env: () => ({ ...auditEnv(), SHARP_IGNORE_GLOBAL_LIBVIPS: '1' }),
    script: (resources) => `
    const assert = require('node:assert/strict');
    const { createRequire } = require('node:module');
    const local = createRequire(${JSON.stringify(join(resources, 'app.asar/package.json'))});
    const { normalizeChatImage } = local('./dist/resources/attachments/chat-image.js');
    assert.ok(!Object.keys(require.cache).some(path => /[\\\\/]sharp[\\\\/](?:dist|lib)[\\\\/]/.test(path)), 'sharp initialized at startup');
    const sharp = local('sharp');
    assert.equal(sharp.versions.sharp, '${sharpVersion}');
    assert.equal(process.arch, '${process.arch}');
    (async () => {
      const source = await sharp({ create: { width: 3000, height: 2000, channels: 4, background: { r: 20, g: 70, b: 160, alpha: 0.5 } } }).withMetadata({ orientation: 6 }).png().toBuffer();
      const result = await normalizeChatImage(source, 'image/png');
      const facts = await sharp(result.data).metadata();
      await sharp(result.data).raw().toBuffer();
      assert.equal(result.mediaType, 'image/webp');
      assert.ok(result.height > result.width && result.width * result.height <= 2048 * 2048);
      assert.equal(facts.width, result.width); assert.equal(facts.height, result.height);
      assert.equal(facts.hasAlpha, true); assert.equal(facts.depth, 'uchar'); assert.equal(facts.space, 'srgb');
      assert.equal(facts.orientation, undefined); assert.equal(facts.hasProfile, false);
      console.log('PACKAGED_IMAGES_OK sharp ${sharpVersion}, ' + process.platform + '/' + process.arch + ', EXIF, alpha, decode and normalization');
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `,
  },
  pty: {
    marker: /PACKAGED_PTY_OK/,
    env: () => auditEnv(),
    script: (resources) => `
    const assert = require('node:assert/strict');
    const { readdirSync, readFileSync } = require('node:fs');
    const { createRequire } = require('node:module');
    const { mkdtemp, realpath, rm, writeFile } = require('node:fs/promises');
    const { tmpdir } = require('node:os');
    const { join } = require('node:path');
    const resources = ${JSON.stringify(resources)};
    const local = createRequire(join(resources, 'app.asar/package.json'));
    const worker = createRequire(join(resources, 'app.asar.unpacked/dist/process-worker.cjs'));
    const manifest = join(resources, 'node_modules/node-pty/package.json');
    assert.equal(local.resolve('node-pty/package.json'), manifest);
    assert.equal(worker.resolve('node-pty/package.json'), manifest);
    assert.equal(process.env.DSH_NODE_PTY_SPAWN_HELPER, undefined);
    const { createProcessHost } = local('./dist/platform/process/process-host.js');
    const { runtimePaths } = local('./dist/platform/primary-runtime/runtime-definition.js');
    const paths = runtimePaths(join(resources, 'primary-runtime'), process.platform);
    const host = createProcessHost({ resolve: async () => paths });
    (async () => {
      const cwd = await realpath(await mkdtemp(join(tmpdir(), 'TwilightHarness-packaged-pty-')));
      let failure;
      try {
        const support = await host.support();
        assert.equal(support.shells.pty, true);
        assert.equal(support.available, true);
        const policy = { mode: 'read-only', workspaceRoot: cwd, additionalWritableRoots: [] };
        const launch = (program, options = {}) => ({ executable: paths.node, args: ['-e', program], cwd, policy, timeoutMs: 10000, pty: true, ...options });
        const start = (program, output, options) => host.start(launch(program, options), new AbortController().signal, undefined, undefined, output);
        if (process.platform === 'win32') {
          await writeFile(join(cwd, 'probe.txt'), 'probe');
          await assert.rejects(start("process.stdout.write('SHOULD_NOT_RUN')"), error => error && error.code === 'PROCESS_UNSUPPORTED_MODE');
          const restricted = await start("const assert=require('node:assert/strict'); const fs=require('node:fs'); assert.equal(fs.readFileSync('probe.txt','utf8'),'probe'); process.stdout.write('RESTRICTED_OK')", undefined, { pty: false });
          const restrictedResult = await restricted.result;
          assert.equal(restrictedResult.exitCode, 0, JSON.stringify(restrictedResult));
          assert.equal(restrictedResult.runner, support.runner);
          assert.equal(restrictedResult.enforcement, support.enforcement);
          assert.ok(restrictedResult.stdout.includes('RESTRICTED_OK'), JSON.stringify(restrictedResult));
        }
        const ptyPolicy = process.platform === 'win32' ? { ...policy, mode: 'danger-full-access' } : policy;
        const startPty = (program, output) => start(program, output, { policy: ptyPolicy });
        const interactive = await startPty("const assert=require('node:assert/strict'); assert.equal(process.stdin.isTTY,true); assert.equal(process.stdout.isTTY,true); assert.equal(process.stdout.columns,100); assert.equal(process.stdout.rows,30); assert.equal(process.env.TERM,'xterm-256color'); const rl=require('node:readline').createInterface({input:process.stdin}); rl.once('line',line=>process.stdout.write('ANSWER:'+line+' CWD:'+process.cwd(),()=>process.exit(7)));");
        interactive.input('中文🙂\\n');
        const result = await interactive.result;
        assert.equal(result.exitCode, 7, JSON.stringify(result));
        assert.equal(result.runner, ptyPolicy.mode === 'danger-full-access' ? 'unrestricted' : support.runner);
        assert.ok(result.stdout.includes('ANSWER:中文🙂 CWD:' + cwd), JSON.stringify(result));
        const flood = await startPty("process.stdout.write('x'.repeat(1048576)+'PTY_TAIL')");
        const tail = await flood.result;
        assert.equal(tail.exitCode, 0, JSON.stringify(tail.error));
        assert.equal(tail.truncated, true);
        assert.ok(tail.stdout.endsWith('PTY_TAIL'));
        const marker = 'TwilightHarness-pty-descendant-' + process.pid + '-' + Date.now();
        const ready = Promise.withResolvers();
        let output = '';
        const waiting = await startPty("const child=require('node:child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'," + JSON.stringify(marker) + "],{stdio:'ignore'}); console.log('CHILD_PID:'+child.pid); setInterval(()=>{},1000)", chunk => {
          output += chunk.text;
          const match = /CHILD_PID:(\\d+)/.exec(output);
          if (match) ready.resolve(Number(match[1]));
        });
        const descendant = await Promise.race([ready.promise, waiting.result.then(result => { throw new Error('PTY exited before child readiness: ' + JSON.stringify(result)); })]);
        const cancelled = await waiting.cancel('package-audit');
        assert.equal(cancelled.status, 'cancelled');
        assert.equal(cancelled.cancellationReason, 'package-audit');
        await new Promise(resolve => setTimeout(resolve, 100));
        assert.throws(() => process.kill(cancelled.pid, 0), { code: 'ESRCH' });
        if (process.platform === 'linux') {
          const survivors = readdirSync('/proc').filter(entry => /^\\d+$/.test(entry)).filter(pid => {
            try { return readFileSync('/proc/' + pid + '/cmdline', 'utf8').includes(marker); } catch { return false; }
          });
          assert.deepEqual(survivors, []);
        } else {
          assert.throws(() => process.kill(descendant, 0), { code: 'ESRCH' });
        }
      } catch (error) {
        failure = error;
      }
      try {
        await host.close();
      } catch (error) {
        console.error('Packaged PTY host close failed:', error);
        failure ??= error;
      }
      try {
        await rm(cwd, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      } catch (error) {
        console.error('Packaged PTY temp cleanup failed:', error);
        failure ??= error;
      }
      if (failure) throw failure;
      console.log('PACKAGED_PTY_OK ' + process.platform + '/' + process.arch + ', stock node-pty, ' + (process.platform === 'win32' ? 'explicit danger-full-access PTY, restricted srt-win non-PTY' : 'sandbox') + ', Unicode, exit, bounded output and tree cancellation');
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `,
  },
}
