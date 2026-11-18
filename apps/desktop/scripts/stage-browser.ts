import { cp, mkdir, writeFile } from 'node:fs/promises'
import { fileDigest } from '../src/storage/file-digest.ts'

import { createRequire } from 'node:module'
import { dirname, join, relative } from 'node:path'
import { chromium } from 'playwright-core'
import { browserPin, type BrowserManifest } from '../src/capabilities/browser/browser-binary.ts'

/** Stage the already-installed matching host browser and its bundled legal resources; never download at runtime. */
export const stageBrowser = async (target: string): Promise<void> => {
  const executable = chromium.executablePath()
  let source = dirname(executable)
  while (!/^chromium-\d+$/.test(source.split(/[\\/]/).at(-1)!)) {
    const parent = dirname(source)
    if (parent === source) throw new Error('Install the pinned Playwright Chromium before packaging')
    source = parent
  }
  await mkdir(target, { recursive: true })
  await cp(source, join(target, 'binary'), { recursive: true, verbatimSymlinks: true })
  const manifest: BrowserManifest = {
    format: 1,
    ...browserPin,
    platform: process.platform,
    arch: process.arch,
    executable: ['binary', relative(source, executable)].join('/').replaceAll('\\', '/'),
    sha256: await fileDigest(executable),
  }
  await writeFile(join(target, 'manifest.json'), JSON.stringify(manifest, null, 2))
  const playwright = dirname(createRequire(import.meta.url).resolve('playwright-core/package.json'))
  await cp(join(playwright, 'LICENSE'), join(target, 'PLAYWRIGHT-LICENSE'))
  await cp(join(playwright, 'NOTICE'), join(target, 'PLAYWRIGHT-NOTICE'))
  // Extract the binary's own notices offline so they remain reviewable alongside the installation.
  const browser = await chromium.launch({ executablePath: executable, headless: true, chromiumSandbox: true })
  try {
    if (browser.version() !== browserPin.version) throw new Error('Installed browser does not match Playwright metadata')
    const page = await browser.newPage()
    for (const name of ['credits', 'terms']) {
      await page.goto(`chrome://${name}`)
      await writeFile(join(target, `${name}.html`), await page.content())
    }
  } finally {
    await browser.close()
  }
}
