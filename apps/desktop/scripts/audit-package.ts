import { extractFile, listPackage } from '@electron/asar'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { access, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { browserExecutable } from '../src/capabilities/browser/browser-binary.ts'
import { verifyRuntimePayload } from '../src/platform/primary-runtime/payload.ts'
import { trustedSkillManifest } from '../src/extensions/skills/trusted-skill-manifest.ts'
import { createTrustedSkills } from '../src/extensions/skills/trusted-skills.ts'
import { fileDigest } from '../src/storage/file-digest.ts'
import { auditExecutionResources } from './audit-execution-resources.ts'
import { nativeAssets } from './execution-manifest.ts'

import { execa } from 'execa'
import { runtimeVersions, supply } from '../src/platform/primary-runtime/runtime-definition.ts'
import { auditPackagedImages } from './audit-packaged-images.ts'
import { auditPackagedPty } from './audit-packaged-pty.ts'
import { auditPackagedSearch } from './audit-packaged-search.ts'
import { packagedTarget } from './packaged-target.ts'

/** Fail packaging if production entries, dependency pins, renderer isolation or excluded resources drift. */
export const auditPackage = async (root: string): Promise<void> => {
  const native = packagedTarget(process.platform, process.arch)
  const resources =
    process.platform === 'darwin'
      ? join(root, `release/mac${process.arch === 'arm64' ? '-arm64' : ''}/Twilight Harness.app/Contents/Resources`)
      : join(root, `release/${process.platform === 'win32' ? `win${process.arch === 'arm64' ? '-arm64' : ''}` : `linux${process.arch === 'x64' ? '' : `-${process.arch}`}`}-unpacked/resources`)
  const path = join(resources, 'app.asar')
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
    'node_modules/@workspace/shared/dist/index.js',
    'node_modules/@vscode/ripgrep/package.json',
    'node_modules/papaparse/package.json',
    'node_modules/koffi/package.json',
    'node_modules/sharp/package.json',
    'node_modules/sherpa-onnx-node/package.json',
    'node_modules/@deepseek-ai/node-addon-system/package.json',
  ])
    assert.ok(files.includes(required), `Missing production resource: ${required}`)
  for (const name of await readdir(join(root, 'apps/desktop/public')))
    assert.deepEqual(extractFile(path, `dist/public/${name}`), await readFile(join(root, 'apps/desktop/public', name)), `Packaged icon changed: ${name}`)
  assert.deepEqual(extractFile(path, 'renderer/icon.png'), await readFile(join(root, 'apps/renderer/public/icon.png')), 'Renderer icon differs from source')
  createTrustedSkills(join(resources, 'app.asar.unpacked/dist/trusted-skills'), [...trustedSkillManifest]).summaries('main')
  await auditExecutionResources(files, join(resources, 'app.asar.unpacked'))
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
  assert.ok(
    !files
      .filter((name) => !native.allowedAddons.some((pattern) => pattern.test(name)))
      .some((name): boolean => /(^|\/)(better-sqlite3|sqlite3|@workspace\/server|\.env[^/]*)(\/|$)|\.sql$|\.node$|app-update\.yml$/.test(name)),
  )
  assert.ok(
    files.some((name) => new RegExp(`^node_modules/@koromix/koffi-${process.platform}-${process.arch}/.*\\.node$`).test(name)),
    'Missing target native session support',
  )
  const unpacked = join(resources, 'app.asar.unpacked')
  for (const name of ['@vscode/ripgrep', native.ripgrepPackage]) {
    const pkg = JSON.parse(extractFile(path, `node_modules/${name}/package.json`).toString()) as { version: string }
    assert.equal(pkg.version, '1.18.0', `Unexpected search engine pin: ${name}`)
  }
  assert.ok(
    !files.some((name) => name.startsWith('node_modules/@vscode/ripgrep-') && name !== `node_modules/${native.ripgrepPackage}` && !name.startsWith(`node_modules/${native.ripgrepPackage}/`)),
    'Foreign ripgrep native resource packaged',
  )
  await access(join(unpacked, native.ripgrepBinaryFile), process.platform === 'win32' ? constants.F_OK : constants.X_OK)
  await auditPackagedSearch(resources)
  if (process.platform === 'darwin') {
    assert.ok(files.includes('dist/native.sha256'), 'Native resource pin must be inside ASAR')
    for (const asset of nativeAssets) await access(join(unpacked, asset))
    const binary = join(unpacked, 'dist/native/twilight-cua-native')
    const manifest = JSON.parse(await readFile(join(unpacked, 'dist/native/manifest.json'), 'utf8')) as {
      protocol: number
      arch: string
      minimumOs: number
      upstream: string
      signing: string
      sha256: string
    }
    assert.equal(
      createHash('sha256')
        .update(await readFile(join(unpacked, 'dist/native/manifest.json')))
        .digest('hex'),
      extractFile(path, 'dist/native.sha256').toString().trim(),
    )
    await access(binary, constants.X_OK)
    assert.equal(manifest.protocol, 1)
    assert.equal(manifest.arch, process.arch)
    assert.equal(manifest.minimumOs, 14)
    assert.equal(manifest.upstream, 'f3803c96974ad4a94195fb97e5c637e9c2a3afe3')
    assert.equal(manifest.signing, 'development-adhoc')
    assert.equal(
      createHash('sha256')
        .update(await readFile(binary))
        .digest('hex'),
      manifest.sha256,
      'Native helper integrity changed during packaging',
    )
    await execa('/usr/bin/codesign', ['--verify', '--strict', binary])
    const architecture = await execa('/usr/bin/lipo', ['-archs', binary])
    assert.equal(architecture.stdout.trim(), process.arch === 'x64' ? 'x86_64' : 'arm64')
  } else assert.ok(!nativeAssets.some((asset) => files.includes(asset)), 'Native macOS helper packaged on unsupported platform')
  const speechNative = native.speechPackage
  for (const name of ['sherpa-onnx-node', speechNative]) {
    const pkg = JSON.parse(extractFile(path, `node_modules/${name}/package.json`).toString()) as { version: string }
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
    const pkg = JSON.parse(extractFile(path, `node_modules/${name}/package.json`).toString()) as { version: string }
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
  await auditPackagedImages(resources)
  const pty = join(resources, 'node_modules/node-pty')
  await access(join(pty, `prebuilds/${native.target}/${process.platform === 'win32' ? 'conpty.node' : 'pty.node'}`))
  if (process.platform === 'darwin') await access(join(pty, `prebuilds/${native.target}/spawn-helper`), constants.X_OK)
  if (process.platform === 'linux') await access(join(unpacked, `node_modules/@deepseek-ai/node-addon-system-linux-${process.arch}/bin/landlock-run`), constants.X_OK)
  if (process.platform === 'linux') for (const libc of ['glibc', 'musl']) await access(join(unpacked, `node_modules/@deepseek-ai/node-addon-system-linux-${process.arch}/bin/${libc}/system.node`))
  else if (process.platform !== 'win32') await access(join(unpacked, `node_modules/@deepseek-ai/node-addon-system-${process.platform}-${process.arch}/bin/system.node`))
  if (process.platform === 'win32') {
    for (const entry of ['conpty_console_list.node', 'conpty/conpty.dll', 'conpty/OpenConsole.exe']) await access(join(pty, 'prebuilds', native.target, entry))
  }
  assert.ok(!files.some((name) => name.startsWith('node_modules/node-pty/')), 'PTY must be outside ASAR')
  await assert.rejects(access(join(pty, 'third_party')), { code: 'ENOENT' })
  assert.deepEqual(await readdir(join(pty, 'prebuilds')), [native.target], 'Foreign PTY native resource packaged')
  await auditPackagedPty(resources)
  const preload = extractFile(path, 'dist/preload.cjs').toString()
  for (const match of preload.matchAll(/require\(["']([^"']+)["']\)/g)) assert.equal(match[1], 'electron')
  assert.doesNotMatch(preload, /electron-store|node:fs|fs\/promises/)
  for (const file of files.filter((name): boolean => name.startsWith('renderer/') && name.endsWith('.js')))
    assert.doesNotMatch(extractFile(path, file).toString(), /electron-store|node:fs|fs\/promises/)
  const runtimeDigest = extractFile(path, 'dist/primary-runtime.sha256').toString().trim()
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
  const lock = await readFile(join(root, 'pnpm-lock.yaml'), 'utf8')
  const dependencies: { name: string; version: string; license: unknown }[] = []
  const manifests = [...files.filter((name): boolean => /^node_modules\/(?:@[^/]+\/)?[^/]+\/package.json$/.test(name)), 'node_modules/node-pty/package.json']
  for (const file of manifests) {
    const pkg = JSON.parse(file === 'node_modules/node-pty/package.json' ? await readFile(join(resources, file), 'utf8') : extractFile(path, file).toString()) as {
      name: string
      version: string
      license?: unknown
    }
    if (!pkg.name.startsWith('@workspace/')) {
      const pin = RegExp.escape(`${pkg.name}@${pkg.version}`)
      assert.match(lock, new RegExp(`^  ['"]?${pin}(?:[:('"\\n])`, 'm'), `Dependency outside lockfile: ${pkg.name}@${pkg.version}`)
    }
    dependencies.push({ name: pkg.name, version: pkg.version, license: pkg.license ?? 'REQUIRES_REVIEW' })
  }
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
        lockSha256: createHash('sha256').update(lock).digest('hex'),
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
