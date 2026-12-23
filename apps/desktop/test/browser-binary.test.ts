import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { browserExecutable, browserPin, type BrowserManifest } from '../src/capabilities/browser/browser-binary.ts'

test('bundled browser resolution rejects missing executables and accepts verified files', async (context): Promise<void> => {
  const root = await mkdtemp(join(tmpdir(), 'TwilightHarness-browser-binary-'))
  context.after(() => rm(root, { recursive: true, force: true }))
  const executable = join(root, 'chromium')
  const bytes = Buffer.from('bundled chromium placeholder')
  await writeFile(executable, bytes)
  const manifest: BrowserManifest = {
    format: 1,
    playwright: browserPin.playwright,
    revision: browserPin.revision,
    version: browserPin.version,
    platform: process.platform,
    arch: process.arch,
    executable: 'chromium',
    sha256: createHash('sha256').update(bytes).digest('hex'),
  }
  await writeFile(join(root, 'manifest.json'), JSON.stringify(manifest))
  assert.equal(await browserExecutable(root), executable)
  await rm(executable)
  await assert.rejects(browserExecutable(root), /Browser unavailable/)
})
