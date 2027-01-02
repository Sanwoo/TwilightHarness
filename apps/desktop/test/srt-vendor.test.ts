import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import { onNodeModuleFile } from '../scripts/electron-builder-hooks.ts'
import { executionFiles } from '../scripts/execution-manifest.ts'
import { renderSrtVendorNotices } from '../scripts/srt-vendor-notices.ts'
import { assertSrtVendorSbomExtension, augmentSrtVendorSbom } from '../scripts/srt-vendor-sbom.ts'
import { isMainModule, srtVendorLicenseTokens, srtVendorManifest, verifySrtVendorPackage } from '../scripts/srt-vendor.ts'

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))
const desktopRoot = fileURLToPath(new URL('..', import.meta.url))
const sha256 = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex')
const packageDir = dirname(createRequire(import.meta.url).resolve('@anthropic-ai/sandbox-runtime/package.json'))

const licenseDigests: Record<string, string> = {
  'Apache-2.0.txt': '1210bc93eb85dd786c33192d5bcb7153a93922fa99fbc1512af6a7199cb41080',
  'BSD-2-Clause.txt': 'aa64d1b5539533d66c420ef040aa4bafbf990124702a79e3eab9057a2bc99bdd',
  'LGPL-2.1-or-later.txt': '20e50fe7aae3e56378ebf0417d9de904f55a0e61e4df315333e632a4d3555d95',
  'MIT.txt': 'c0fc02a86ae2b179c4729694c523bbf42da674e5136ed8e12e3cb2f26556ea9f',
  'Unicode-3.0.txt': 'f7db81051789b729fea528a63ec4c938fdcb93d9d61d97dc8cc2e9df6d47f2a1',
  'Unlicense.txt': '7e12e5df4bae12cb21581ba157ced20e1986a0508dd10d0e8a4ab9a4cf94e85c',
  'blessing.txt': '041ab8323343f44943c3b3c5e981e05d039af1f42a0a3b8d164955aac2d9e551',
}

const propertyValue = (component: Record<string, unknown>, name: string): unknown => {
  const properties = component.properties
  if (!Array.isArray(properties)) return undefined
  const match = properties.find((property) => typeof property === 'object' && property !== null && (property as { name?: unknown }).name === name)
  return typeof match === 'object' && match !== null ? (match as { value?: unknown }).value : undefined
}

test('srt vendor manifest pins every installed package file, vendor binary and component entry', (): void => {
  const manifest = srtVendorManifest
  assert.equal(manifest.manifestVersion, 1)
  assert.equal(manifest.files.length, 5)
  assert.equal(new Set(manifest.files.map((file) => file.path)).size, manifest.files.length)
  const installed = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as { version: string }
  assert.equal(installed.version, manifest.package.version)
  assert.ok(Object.keys(manifest.packageFiles).length > 200)
  for (const [file, digest] of Object.entries(manifest.packageFiles)) assert.match(digest, /^[0-9a-f]{64}$/u, file)
  for (const file of manifest.files) {
    assert.equal(manifest.packageFiles[file.path], file.sha256)
    assert.match(file.sha256, /^[0-9a-f]{64}$/u)
    const path = join(packageDir, file.path)
    assert.equal(sha256(path), file.sha256, `installed vendor digest drift: ${file.path}`)
    if (file.executable && process.platform !== 'win32') assert.notEqual(statSync(path).mode & 0o111, 0, `executable bit missing: ${file.path}`)
  }
  verifySrtVendorPackage(packageDir, 'exact')
  const componentKeys = manifest.components.map((component) => `${component.target}:${component.name}@${component.version}`)
  assert.equal(new Set(componentKeys).size, componentKeys.length)
  for (const component of manifest.components) assert.ok(component.copyright?.trim(), `missing copyright attribution: ${component.name}@${component.version}`)
  assert.ok(manifest.components.some((component) => component.name === 'glibc' && component.license === 'LGPL-2.1-or-later'))
  assert.ok(manifest.components.some((component) => component.name === 'sqlite3' && component.version === '3.46.0'))
  assert.ok(manifest.components.some((component) => component.name === 'hashbrown' && component.version === '0.17.1'))
  assert.ok(manifest.components.some((component) => component.name === 'rustc-demangle' && component.version === '0.1.27'))
  const tokens = new Set(manifest.components.flatMap((component) => srtVendorLicenseTokens(component.license)))
  assert.deepEqual([...tokens].sort(), ['Apache-2.0', 'BSD-2-Clause', 'LGPL-2.1-or-later', 'MIT', 'Unicode-3.0', 'Unlicense', 'blessing'])

  const policy = JSON.parse(readFileSync(join(repoRoot, 'scripts/license-policy.json'), 'utf8')) as {
    allowed: string[]
    reviewedExceptions: { license: string; packagePattern: string }[]
  }
  assert.ok(policy.allowed.includes('blessing'))
  const allowed = new Set(policy.allowed)
  for (const token of [...tokens, ...srtVendorLicenseTokens(manifest.package.license)]) {
    const covered = allowed.has(token) || policy.reviewedExceptions.some((entry) => entry.license === token && new RegExp(entry.packagePattern, 'u').test(manifest.package.name))
    assert.ok(covered, `license token outside policy: ${token}`)
  }
  assert.ok(policy.reviewedExceptions.some((entry) => entry.license === 'LGPL-2.1-or-later' && entry.packagePattern === '^@anthropic-ai/sandbox-runtime$'))

  const lock = parse(readFileSync(join(repoRoot, 'pnpm-lock.yaml'), 'utf8')) as {
    packages?: Record<string, { resolution?: { integrity?: string } }>
  }
  assert.equal(lock.packages?.[`${manifest.package.name}@${manifest.package.version}`]?.resolution?.integrity, manifest.package.tarballIntegrity)
})

test('electron-builder node module hook keeps only pinned srt-win executables on all targets', (): void => {
  assert.equal(onNodeModuleFile('/stage/node_modules/@anthropic-ai/sandbox-runtime/vendor/srt-win/x64/srt-win.exe'), true)
  assert.equal(onNodeModuleFile('C:\\stage\\node_modules\\@anthropic-ai\\sandbox-runtime\\vendor\\srt-win\\arm64\\srt-win.exe'), true)
  assert.equal(onNodeModuleFile('/stage/node_modules/@anthropic-ai/sandbox-runtime/vendor/srt-win/x64/other.exe'), false)
  assert.equal(onNodeModuleFile('/stage/node_modules/@anthropic-ai/sandbox-runtime/vendor/seccomp/x64/apply-seccomp'), false)
  assert.equal(onNodeModuleFile('/stage/node_modules/other/vendor/srt-win/x64/srt-win.exe'), false)
})

test('srt vendor license tokenizer preserves SPDX exceptions and plus suffixes', (): void => {
  assert.deepEqual(srtVendorLicenseTokens('Apache-2.0 WITH LLVM-exception'), ['Apache-2.0', 'LLVM-exception'])
  assert.deepEqual(srtVendorLicenseTokens('GPL-2.0+'), ['GPL-2.0+'])
  assert.deepEqual(srtVendorLicenseTokens('(MIT OR Apache-2.0) AND Unicode-3.0'), ['MIT', 'Apache-2.0', 'Unicode-3.0'])
})

test('srt package tree verification rejects missing, extra and modified files', (): void => {
  const root = mkdtempSync(join(tmpdir(), 'srt-package-tree-'))
  try {
    mkdirSync(join(root, 'dist'), { recursive: true })
    mkdirSync(join(root, 'vendor/x'), { recursive: true })
    writeFileSync(join(root, 'package.json'), '{}')
    writeFileSync(join(root, 'LICENSE'), 'license')
    writeFileSync(join(root, 'dist/index.js'), 'console.log(1)')
    writeFileSync(join(root, 'vendor/x/tool'), 'binary')
    const manifest = structuredClone(srtVendorManifest)
    manifest.packageFiles = Object.fromEntries(['LICENSE', 'dist/index.js', 'package.json', 'vendor/x/tool'].map((file) => [file, sha256(join(root, file))]))
    manifest.files = [{ path: 'vendor/x/tool', sha256: sha256(join(root, 'vendor/x/tool')), executable: false, target: 'srt-win' }]
    mkdirSync(join(root, 'node_modules/zod'), { recursive: true })
    writeFileSync(join(root, 'node_modules/zod/package.json'), '{"name":"zod","version":"3.25.76"}')
    verifySrtVendorPackage(root, 'exact', manifest)
    verifySrtVendorPackage(root, 'packaged', manifest)
    rmSync(join(root, 'node_modules'), { recursive: true })
    writeFileSync(join(root, 'vendor/x/extra'), 'extra')
    assert.throws(() => verifySrtVendorPackage(root, 'packaged', manifest), /unexpected files/u)
    rmSync(join(root, 'vendor/x/extra'))
    writeFileSync(join(root, 'vendor/x/tool'), 'tampered')
    assert.throws(() => verifySrtVendorPackage(root, 'exact', manifest), /pinned SHA-256/u)
    writeFileSync(join(root, 'vendor/x/tool'), 'binary')
    rmSync(join(root, 'dist/index.js'))
    assert.throws(() => verifySrtVendorPackage(root, 'packaged', manifest), /missing required files/u)
    assert.throws(() => verifySrtVendorPackage(root, 'exact', manifest), /missing pinned files/u)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('generated srt vendor notices and license texts are current, complete and packaged', (): void => {
  const manifest = srtVendorManifest
  const noticePath = fileURLToPath(new URL('../src/platform/resources/SRT-VENDOR-NOTICES.md', import.meta.url))
  const content = readFileSync(noticePath, 'utf8')
  assert.equal(content, renderSrtVendorNotices())
  assert.ok(executionFiles.includes('dist/SRT-VENDOR-NOTICES.md'))
  assert.ok(content.includes(`${Object.keys(manifest.packageFiles).length}-file upstream package tree`))
  const glibcVersion = manifest.components.find((component) => component.name === 'glibc')?.version
  assert.ok(glibcVersion && content.includes(`glibc-${glibcVersion}.tar.xz`))
  for (const file of manifest.files) assert.ok(content.includes(file.sha256), `missing vendor digest in notice: ${file.path}`)
  for (const component of manifest.components) {
    assert.ok(content.includes(`| ${component.name} | ${component.version} | ${component.license} |`), `missing component in notice: ${component.name}@${component.version}`)
  }
  for (const token of ['Apache-2.0', 'MIT', 'BSD-2-Clause', 'Unicode-3.0', 'Unlicense', 'LGPL-2.1-or-later', 'blessing']) {
    assert.ok(content.includes(`### ${token}`), `missing license text section: ${token}`)
  }
  const licenseDir = join(desktopRoot, 'scripts/srt-vendor/licenses')
  for (const [file, digest] of Object.entries(licenseDigests)) {
    const path = join(licenseDir, file)
    assert.equal(sha256(path), digest, `license text digest drift: ${file}`)
    assert.ok(readFileSync(path, 'utf8').trim().length > 100, `license text is unexpectedly short: ${file}`)
  }
  const thirdParty = readFileSync(fileURLToPath(new URL('../src/platform/resources/THIRD-PARTY-NOTICES.md', import.meta.url)), 'utf8')
  assert.match(thirdParty, /SRT-VENDOR-NOTICES\.md/u)
  assert.ok(!thirdParty.includes(manifest.package.tarballIntegrity), 'THIRD-PARTY-NOTICES duplicates manifest-pinned integrity')
})

test('srt vendor scripts detect symlinked CLI invocations and --check drift', (): void => {
  const notices = join(desktopRoot, 'scripts/srt-vendor-notices.ts')
  const direct = spawnSync(process.execPath, [notices, '--check'], { encoding: 'utf8' })
  assert.equal(direct.status, 0, direct.stderr)
  assert.match(direct.stdout, /up to date/u)
  assert.equal(isMainModule(new URL('file:///nonexistent-srt-vendor-script.ts').href, ['node', notices]), false)
  if (process.platform === 'win32') return
  const dir = mkdtempSync(join(tmpdir(), 'srt-vendor-cli-'))
  try {
    const link = join(dir, 'notices-link.ts')
    symlinkSync(notices, link)
    const viaSymlink = spawnSync(process.execPath, [link, '--check'], { encoding: 'utf8' })
    assert.equal(viaSymlink.status, 0, viaSymlink.stderr)
    assert.match(viaSymlink.stdout, /up to date/u)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('CycloneDX SBOM extension adds hashes, runtime/build scopes and components idempotently', (): void => {
  const manifest = srtVendorManifest
  const original = {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    components: [
      { type: 'library', name: '@anthropic-ai/sandbox-runtime', version: manifest.package.version },
      { type: 'library', name: 'serde', version: '1.0.228' },
      { type: 'library', name: 'unrelated-package', version: '1.0.0' },
    ],
  }
  const snapshot = structuredClone(original)
  const extended = augmentSrtVendorSbom(original)
  assert.deepEqual(original, snapshot)
  const components = extended.components as Record<string, unknown>[]
  assert.equal(components.filter((component) => component.name === 'unrelated-package').length, 1)
  assert.equal(components.filter((component) => component.name === '@anthropic-ai/sandbox-runtime').length, 1)
  assert.equal(components.filter((component) => component.name === 'serde' && propertyValue(component, 'twilight:srt-vendor') === 'component').length, 1)
  const files = components.filter((component) => propertyValue(component, 'twilight:srt-vendor') === 'file')
  assert.equal(files.length, manifest.files.length)
  for (const vendor of manifest.files) {
    const match = files.find((component) => component.name === vendor.path) as { hashes?: { alg?: string; content?: string }[] } | undefined
    assert.ok(match)
    assert.deepEqual(match.hashes, [{ alg: 'SHA-256', content: vendor.sha256 }])
  }
  const vendorComponents = components.filter((component) => propertyValue(component, 'twilight:srt-vendor') === 'component')
  assert.equal(vendorComponents.length, manifest.components.length)
  const glibc = vendorComponents.find((component) => component.name === 'glibc')
  assert.ok(glibc)
  assert.equal(glibc.scope, 'required')
  assert.equal(propertyValue(glibc, 'twilight:srt-vendor:target'), 'apply-seccomp')
  assert.equal(propertyValue(glibc, 'twilight:srt-vendor:role'), 'runtime')
  assert.equal(propertyValue(glibc, 'twilight:srt-vendor:embeddedIn'), 'vendor/seccomp/x64/apply-seccomp, vendor/seccomp/arm64/apply-seccomp')
  assert.equal(propertyValue(glibc, 'twilight:srt-vendor:buildInputFor'), undefined)
  assert.deepEqual(glibc.licenses, [{ expression: 'LGPL-2.1-or-later' }])
  const sqlite = vendorComponents.find((component) => component.name === 'sqlite3')
  assert.ok(sqlite)
  assert.deepEqual(sqlite.licenses, [{ license: { name: 'SQLite Blessing' } }])
  const buildComponent = vendorComponents.find((component) => component.name === 'syn')
  assert.ok(buildComponent)
  assert.equal(buildComponent.scope, 'excluded')
  assert.equal(propertyValue(buildComponent, 'twilight:srt-vendor:buildInputFor'), 'vendor/srt-win/x64/srt-win.exe, vendor/srt-win/arm64/srt-win.exe')
  assert.equal(propertyValue(buildComponent, 'twilight:srt-vendor:embeddedIn'), undefined)
  assert.doesNotThrow(() => assertSrtVendorSbomExtension(extended))
  assert.throws(() => assertSrtVendorSbomExtension(original), /incomplete/u)
  assert.deepEqual(augmentSrtVendorSbom(extended), extended)

  const withDuplicateTargets = structuredClone(manifest)
  withDuplicateTargets.components.push(
    { name: 'shared-target-component', version: '1.0.0', license: 'MIT', source: 'https://example.invalid/a', target: 'srt-win', role: 'runtime', copyright: 'Copyright A' },
    { name: 'shared-target-component', version: '1.0.0', license: 'MIT', source: 'https://example.invalid/b', target: 'apply-seccomp', role: 'runtime', copyright: 'Copyright B' },
  )
  const duplicateResult = augmentSrtVendorSbom({ bomFormat: 'CycloneDX', components: [] }, withDuplicateTargets)
  const duplicates = (duplicateResult.components as Record<string, unknown>[]).filter(
    (component) => component.name === 'shared-target-component' && propertyValue(component, 'twilight:srt-vendor') === 'component',
  )
  assert.equal(duplicates.length, 2)
  assert.equal(new Set(duplicates.map((component) => component['bom-ref'])).size, 2)
  assert.doesNotThrow(() => assertSrtVendorSbomExtension(duplicateResult, withDuplicateTargets))

  const withoutPackage = augmentSrtVendorSbom({ bomFormat: 'CycloneDX', components: [] })
  const addedPackages = (withoutPackage.components as Record<string, unknown>[]).filter((component) => component.name === '@anthropic-ai/sandbox-runtime')
  assert.equal(addedPackages.length, 1)
  assert.equal(addedPackages[0]?.purl, 'pkg:npm/%40anthropic-ai/sandbox-runtime@0.0.84')
  assert.throws(() => augmentSrtVendorSbom({}), /CycloneDX/u)
  assert.throws(() => augmentSrtVendorSbom({ bomFormat: 'CycloneDX', components: 'invalid' }), /array/u)
})

test('srt vendor SBOM CLI extends and verifies a CycloneDX file through a symlink', (): void => {
  if (process.platform === 'win32') return
  const dir = mkdtempSync(join(tmpdir(), 'srt-vendor-sbom-'))
  try {
    const script = join(desktopRoot, 'scripts/srt-vendor-sbom.ts')
    const link = join(dir, 'sbom-link.ts')
    const target = join(dir, 'sample.cdx.json')
    symlinkSync(script, link)
    writeFileSync(target, JSON.stringify({ bomFormat: 'CycloneDX', specVersion: '1.5', components: [] }))
    const extend = spawnSync(process.execPath, [link, target], { encoding: 'utf8' })
    assert.equal(extend.status, 0, extend.stderr)
    const check = spawnSync(process.execPath, [link, '--check', target], { encoding: 'utf8' })
    assert.equal(check.status, 0, check.stderr)
    assert.match(check.stdout, /Verified/u)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
