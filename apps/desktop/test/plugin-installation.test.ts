import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { packageGraph } from '../src/extensions/plugins/plugin-installation-graph.ts'
import { preparePluginInstallation } from '../src/extensions/plugins/plugin-installation.ts'
import { pendingBuildSelectors } from '../src/extensions/plugins/plugin-manager-lifecycle.ts'
import type { PluginManagerState } from '../src/extensions/plugins/plugin-manager-state.ts'

const writePackage = async (directory: string, name: string, version: string, dependencies: Record<string, string> = {}): Promise<void> => {
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'package.json'), JSON.stringify({ name, version, ...(Object.keys(dependencies).length ? { dependencies } : {}) }))
}

const linkDirectory = async (target: string, path: string): Promise<void> => {
  await mkdir(dirname(path), { recursive: true })
  await symlink(target, path, 'dir')
}

const writeScopeFiles = async (directory: string): Promise<void> => {
  await writeFile(join(directory, 'package.json'), JSON.stringify({ name: 'plugin-scope', private: true }))
  await writeFile(
    join(directory, 'pnpm-lock.yaml'),
    [
      "lockfileVersion: '9.0'",
      'importers:',
      '  .:',
      '    dependencies:',
      '      plugin:',
      '        specifier: 1.0.0',
      '        version: 1.0.0',
      'packages:',
      '  plugin@1.0.0: {}',
      '  dep@2.0.0: {}',
      'snapshots:',
      '  plugin@1.0.0:',
      '    dependencies:',
      '      dep: 2.0.0',
      '  dep@2.0.0: {}',
      '',
    ].join('\n'),
  )
  await writeFile(join(directory, 'node_modules/.modules.yaml'), 'nodeLinker: isolated\nvirtualStoreDir: .pnpm\npendingBuilds: []\nignoredBuilds: []\nallowBuilds: {}\n')
}

test('installed plugin package graph resolves locked dependencies and pending build selectors', async (context): Promise<void> => {
  const base = realpathSync.native(await mkdtemp(join(tmpdir(), 'TwilightHarness-plugin-graph-')))
  context.after(() => rm(base, { recursive: true, force: true }))
  const directory = join(base, 'scope')
  const pluginRoot = join(directory, 'node_modules/.pnpm/plugin@1.0.0/node_modules/plugin')
  const dependencyRoot = join(directory, 'node_modules/.pnpm/dep@2.0.0/node_modules/dep')
  await writePackage(pluginRoot, 'plugin', '1.0.0', { dep: '2.0.0' })
  await writePackage(dependencyRoot, 'dep', '2.0.0')
  await linkDirectory(pluginRoot, join(directory, 'node_modules/plugin'))
  await linkDirectory(dependencyRoot, join(directory, 'node_modules/.pnpm/plugin@1.0.0/node_modules/dep'))
  await writeScopeFiles(directory)
  const graph = packageGraph(directory, 'plugin')
  assert.ok(graph.paths.has(join('node_modules', 'plugin')))
  assert.ok(graph.selectors.has('plugin@1.0.0'))
  assert.ok(graph.selectors.has('dep@2.0.0'))
  assert.deepEqual(pendingBuildSelectors({ directory } as PluginManagerState, 'plugin', ['plugin@1.0.0', 'dep@2.0.0', 'other@3.0.0']), ['plugin@1.0.0', 'dep@2.0.0'])
})

test('plugin installation publishes replacement checks against the staged package root', async (context): Promise<void> => {
  const base = realpathSync.native(await mkdtemp(join(tmpdir(), 'TwilightHarness-plugin-replace-')))
  context.after(() => rm(base, { recursive: true, force: true }))
  const directory = join(base, 'scope')
  await writePackage(join(directory, 'node_modules/plugin'), 'plugin', '1.0.0')
  await writeScopeFiles(directory)
  const target = { operationId: randomUUID(), packageName: 'plugin', pluginId: 'plugin' }
  const replacing = await preparePluginInstallation({ directory, target, protectedPackages: [], replacing: true })
  try {
    await assert.rejects(replacing.publish(), /Package path escaped its installation/)
  } finally {
    await replacing.close()
  }
})
