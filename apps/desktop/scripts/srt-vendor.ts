import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export type SrtVendorRole = 'runtime' | 'build'
export type SrtVendorTarget = 'srt-win' | 'apply-seccomp' | 'srt-proxy-agent'

export interface SrtVendorFile {
  path: string
  sha256: string
  executable: boolean
  target: SrtVendorTarget
}

export interface SrtVendorComponent {
  name: string
  version: string
  license: string
  source: string
  target: SrtVendorTarget
  role: SrtVendorRole
  copyright?: string | undefined
  description?: string | undefined
}

export interface SrtVendorManifest {
  manifestVersion: number
  package: {
    name: string
    version: string
    license: string
    repository: string
    source: string
    upstreamCommit: string
    tarball: string
    tarballIntegrity: string
  }
  packageFiles: Record<string, string>
  files: SrtVendorFile[]
  components: SrtVendorComponent[]
}

const manifestFile = fileURLToPath(new URL('./srt-vendor-manifest.json', import.meta.url))
const targets = new Set<SrtVendorTarget>(['srt-win', 'apply-seccomp', 'srt-proxy-agent'])
const roles = new Set<SrtVendorRole>(['runtime', 'build'])

const validateManifest = (manifest: SrtVendorManifest): SrtVendorManifest => {
  if (manifest.manifestVersion !== 1) throw new Error('Unsupported srt vendor manifest version')
  if (!manifest.package?.name || !manifest.package.version || !manifest.package.tarballIntegrity) throw new Error('Invalid srt vendor manifest package')
  if (!manifest.packageFiles || Object.keys(manifest.packageFiles).length === 0) throw new Error('srt vendor package file digests missing')
  for (const [file, digest] of Object.entries(manifest.packageFiles)) {
    if (!file || file.startsWith('/') || file.includes('\\') || file.split('/').includes('..') || !/^[0-9a-f]{64}$/u.test(digest)) {
      throw new Error(`Invalid srt vendor package file digest: ${file}`)
    }
  }
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) throw new Error('srt vendor manifest files missing')
  const paths = new Set<string>()
  for (const file of manifest.files) {
    if (!file.path || paths.has(file.path) || !/^[0-9a-f]{64}$/u.test(file.sha256) || !targets.has(file.target) || typeof file.executable !== 'boolean') {
      throw new Error(`Invalid srt vendor manifest file: ${String(file.path)}`)
    }
    if (manifest.packageFiles[file.path] !== file.sha256) throw new Error(`srt vendor manifest file digest disagrees with packageFiles: ${file.path}`)
    paths.add(file.path)
  }
  if (!Array.isArray(manifest.components) || manifest.components.length === 0) throw new Error('srt vendor manifest components missing')
  const keys = new Set<string>()
  for (const component of manifest.components) {
    const key = `${component.target}:${component.name}@${component.version}`
    if (!component.name || !component.version || !component.license || !component.source || !targets.has(component.target) || !roles.has(component.role) || keys.has(key)) {
      throw new Error(`Invalid srt vendor manifest component: ${key}`)
    }
    keys.add(key)
  }
  return manifest
}

/** Source-controlled expected digests, vendor files and embedded third-party components for srt. */
export const srtVendorManifest = validateManifest(JSON.parse(readFileSync(manifestFile, 'utf8')) as SrtVendorManifest)

/** Extract SPDX license identifiers from an SPDX expression for notice text coverage checks. */
export const srtVendorLicenseTokens = (expression: string): string[] =>
  [...new Set(expression.match(/[A-Za-z0-9.+-]+/g) ?? [])].filter((token): boolean => token !== 'AND' && token !== 'OR' && token !== 'WITH')

/** True when the current module is the process entrypoint, including invocation through symlinks. */
export const isMainModule = (moduleUrl: string, argv: string[] = process.argv): boolean => {
  const entry = argv[1]
  if (!entry) return false
  try {
    const current = realpathSync(fileURLToPath(moduleUrl))
    const invoked = realpathSync(resolve(entry))
    return process.platform === 'win32' ? current.toLowerCase() === invoked.toLowerCase() : current === invoked
  } catch {
    return false
  }
}

const packageFileDigest = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex')
// Installed and packaged trees may nest runtime dependencies under node_modules/; audit-package
// validates those package manifests and versions against the lockfile, while this list covers
// only files shipped by the upstream tarball.
const ignoredPackagePath = (relative: string): boolean => relative === 'node_modules' || relative.startsWith('node_modules/')

const listPackageFiles = (root: string, base = ''): string[] =>
  readdirSync(base ? join(root, base) : root, { withFileTypes: true }).flatMap((entry) => {
    const relative = base ? `${base}/${entry.name}` : entry.name
    if (ignoredPackagePath(relative)) return []
    if (entry.isDirectory()) return listPackageFiles(root, relative)
    if (entry.isFile()) return [relative]
    throw new Error(`Unexpected sandbox-runtime package entry: ${relative}`)
  })

/**
 * Verify the full @anthropic-ai/sandbox-runtime package tree against pinned digests.
 * `exact` rejects any missing/extra file; `packaged` allows electron-builder omissions (README, declarations)
 * but rejects extra files and requires runtime JS, package metadata, license and all vendor binaries.
 */
export const verifySrtVendorPackage = (root: string, mode: 'exact' | 'packaged', manifest: SrtVendorManifest = srtVendorManifest): void => {
  const expected = manifest.packageFiles
  const actual = listPackageFiles(root).sort()
  const actualSet = new Set(actual)
  const expectedKeys = Object.keys(expected).sort()
  const extra = actual.filter((file) => expected[file] === undefined)
  if (extra.length > 0) throw new Error(`Sandbox runtime package has unexpected files: ${extra.slice(0, 5).join(', ')}`)
  if (mode === 'exact') {
    const missing = expectedKeys.filter((file) => !actualSet.has(file))
    if (missing.length > 0) throw new Error(`Sandbox runtime package is missing pinned files: ${missing.slice(0, 5).join(', ')}`)
  } else {
    const required = expectedKeys.filter((file) => file === 'package.json' || file === 'LICENSE' || /^dist\/.*\.js$/u.test(file) || manifest.files.some((entry) => entry.path === file))
    const missing = required.filter((file) => !actualSet.has(file))
    if (missing.length > 0) throw new Error(`Packaged sandbox runtime is missing required files: ${missing.slice(0, 5).join(', ')}`)
  }
  for (const file of actual) {
    const digest = expected[file]
    if (!digest) throw new Error(`Sandbox runtime package has unexpected file: ${file}`)
    if (packageFileDigest(join(root, file)) !== digest) throw new Error(`Sandbox runtime package file does not match pinned SHA-256: ${file}`)
  }
}
