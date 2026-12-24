import assert from 'node:assert/strict'
import { realpathSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createPluginHost } from '../src/extensions/plugins/plugin-host.ts'
import { createToolRegistry } from '../src/execution/tools/tool-registry.ts'

test('installed plugin client entries are never advertised into the privileged renderer', async (context): Promise<void> => {
  const directory = realpathSync.native(await mkdtemp(join(tmpdir(), 'TwilightHarness-plugin-host-')))
  context.after(() => rm(directory, { recursive: true, force: true }))
  await mkdir(join(directory, 'installed'))
  await writeFile(join(directory, 'installed', 'client.js'), 'export const activate = () => ({ dispose() {} })')
  const host = createPluginHost(createToolRegistry())
  try {
    host.activate(
      {
        manifestVersion: 1,
        abiVersion: 1,
        id: 'installed',
        version: '1.0.0',
        platforms: [process.platform as 'darwin' | 'win32' | 'linux'],
        hostEntry: 'host.js',
        clientEntry: 'installed/client.js',
        tools: [],
        skills: [],
        settings: [],
        resources: [],
      },
      () => ({ dispose: (): void => {} }),
      directory,
    )
    const catalog = host.catalog()
    assert.equal(catalog.length, 1)
    assert.equal(catalog[0]?.id, 'installed')
    assert.equal('clientEntry' in catalog[0]!, false, 'directory-installed clients must not be exposed to the workbench renderer')
  } finally {
    await host.dispose()
  }
})
