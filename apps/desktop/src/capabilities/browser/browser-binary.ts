import { fileDigest } from '../../storage/file-digest.ts'

import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'

export interface BrowserManifest {
  format: 1
  playwright: string
  revision: string
  version: string
  platform: string
  arch: string
  executable: string
  sha256: string
}
const require = createRequire(import.meta.url)

interface BrowserPin {
  readonly playwright: string
  readonly revision: string
  readonly version: string
}

const loadBrowserPin = (): BrowserPin => {
  const packagePath = require.resolve('playwright-core/package.json')
  const metadata = JSON.parse(readFileSync(join(dirname(packagePath), 'browsers.json'), 'utf8')) as { browsers: { name: string; revision: string; browserVersion: string }[] }
  const chromiumPin = metadata.browsers.find((browser): boolean => browser.name === 'chromium')!
  return { playwright: (JSON.parse(readFileSync(packagePath, 'utf8')) as { version: string }).version, revision: chromiumPin.revision, version: chromiumPin.browserVersion }
}

let pin: BrowserPin | undefined
const readBrowserPin = (): BrowserPin => (pin ??= loadBrowserPin())
export const browserPin: BrowserPin = {
  get playwright() {
    return readBrowserPin().playwright
  },
  get revision() {
    return readBrowserPin().revision
  },
  get version() {
    return readBrowserPin().version
  },
}
let packagedRoot: string | undefined

/** Set the installed resource root once from main; pages and model inputs cannot choose executables. */
export const configureBrowserBinary = (resources: string): void => {
  packagedRoot = join(resources, 'browser')
}

const assertBrowserManifest = (manifest: BrowserManifest): void => {
  if (
    manifest.format !== 1 ||
    manifest.playwright !== browserPin.playwright ||
    manifest.revision !== browserPin.revision ||
    manifest.version !== browserPin.version ||
    manifest.platform !== process.platform ||
    manifest.arch !== process.arch
  )
    throw new Error('Browser version mismatch')
  if (typeof manifest.executable !== 'string' || isAbsolute(manifest.executable) || manifest.executable.split(/[\\/]/).includes('..')) throw new Error('Browser path rejected')
}

const resolveBundledBrowser = async (root: string, manifest: BrowserManifest): Promise<string> => {
  assertBrowserManifest(manifest)
  const executable = join(root, manifest.executable)
  if (!existsSync(executable) || !statSync(executable).isFile() || relative(realpathSync.native(root), realpathSync.native(executable)).startsWith(`..${sep}`))
    throw new Error('Browser binary missing')
  if ((await fileDigest(executable)) !== manifest.sha256) throw new Error('Browser hash mismatch')
  return executable
}

/** Resolve the pinned installation binary, failing closed without cache/system-browser fallback. */
export const browserExecutable = async (root: string | undefined = packagedRoot): Promise<string> => {
  if (!root) return (await import('playwright-core')).chromium.executablePath()
  try {
    const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8')) as BrowserManifest
    return await resolveBundledBrowser(root, manifest)
  } catch {
    throw new Error('Browser unavailable: bundled Chromium missing or incompatible; reinstall the application. Other local features remain available.')
  }
}
