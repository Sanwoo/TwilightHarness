import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { preparePluginInstallation, readPluginBuildState } from '../src/plugins/plugin-installation.ts'

test('package publication preserves another plugin and its built shared dependency in place', async (): Promise<void> => {
  const profile = realpathSync(await mkdtemp(join(tmpdir(), 'TwilightHarness-plugin-files-')))
  const directory = join(profile, 'plugins')
  const names = ['fixture-a', 'fixture-b', 'fixture-shared']
  const lock = {
    importers: { '.': { dependencies: Object.fromEntries(names.slice(0, 2).map((name) => [name, { specifier: '1.0.0', version: '1.0.0' }])) } },
    packages: Object.fromEntries(names.map((name) => [`${name}@1.0.0`, { resolution: { integrity: name } }])),
    snapshots: Object.fromEntries(names.map((name) => [`${name}@1.0.0`, name === 'fixture-b' ? { dependencies: { 'fixture-shared': '1.0.0' } } : {}])),
  }
  const writeJson = (path: string, value: unknown): Promise<void> => writeFile(path, JSON.stringify(value))
  let installation: Awaited<ReturnType<typeof preparePluginInstallation>> | undefined
  try {
    await mkdir(join(directory, 'node_modules/.pnpm'), { recursive: true })
    for (const name of names) {
      const path = join(directory, 'node_modules/.pnpm', `${name}@1.0.0`, 'node_modules', name)
      await mkdir(path, { recursive: true })
      await writeJson(join(path, 'package.json'), { name, version: '1.0.0', ...(name === 'fixture-b' ? { dependencies: { 'fixture-shared': '1.0.0' } } : {}) })
      await writeFile(join(path, 'runtime.dat'), `built ${name}`)
      if (name !== 'fixture-shared') await symlink(`.pnpm/${name}@1.0.0/node_modules/${name}`, join(directory, 'node_modules', name), 'junction')
    }
    await symlink('../../fixture-shared@1.0.0/node_modules/fixture-shared', join(directory, 'node_modules/.pnpm/fixture-b@1.0.0/node_modules/fixture-shared'), 'junction')
    await writeJson(join(directory, 'package.json'), { dependencies: { 'fixture-a': '1.0.0', 'fixture-b': '1.0.0' } })
    await writeJson(join(directory, 'pnpm-lock.yaml'), lock)
    await writeJson(join(directory, 'node_modules/.pnpm/lock.yaml'), lock)
    await writeJson(join(directory, 'node_modules/.modules.yaml'), { nodeLinker: 'isolated', virtualStoreDir: '.pnpm', pendingBuilds: [], ignoredBuilds: [] })
    const b = realpathSync(join(directory, 'node_modules/fixture-b'))
    const shared = realpathSync(join(b, '../fixture-shared'))
    const inode = lstatSync(b).ino
    installation = await preparePluginInstallation({ directory, target: { operationId: randomUUID(), packageName: 'fixture-a', pluginId: 'a' }, protectedPackages: ['fixture-b'], replacing: false })
    // pnpm's materialized result has lost the outputs; the running plugin has also written newer data.
    const stage = installation.directory
    await rm(join(stage, 'node_modules/fixture-a'))
    await rm(join(stage, 'node_modules/.pnpm/fixture-a@1.0.0'), { recursive: true })
    for (const path of [b, shared]) await rm(join(stage, path.slice(directory.length + 1), 'runtime.dat'))
    await writeFile(join(b, 'runtime.dat'), 'latest running data')
    delete lock.importers['.'].dependencies['fixture-a']
    delete lock.packages['fixture-a@1.0.0']
    delete lock.snapshots['fixture-a@1.0.0']
    await writeJson(join(stage, 'package.json'), { dependencies: { 'fixture-b': '1.0.0' } })
    await writeJson(join(stage, 'pnpm-lock.yaml'), lock)
    await writeJson(join(stage, 'node_modules/.pnpm/lock.yaml'), lock)
    await writeJson(join(stage, 'node_modules/.modules.yaml'), {
      nodeLinker: 'isolated',
      virtualStoreDir: '.pnpm',
      pendingBuilds: ['fixture-b@1.0.0', 'fixture-shared@1.0.0'],
      ignoredBuilds: ['fixture-b@1.0.0'],
    })
    await installation.publish()
    await installation.complete()
    assert.equal(existsSync(join(directory, 'node_modules/fixture-a')), false)
    assert.equal(realpathSync(join(directory, 'node_modules/fixture-b')), b)
    assert.equal(lstatSync(b).ino, inode)
    assert.equal(readFileSync(join(b, 'runtime.dat'), 'utf8'), 'latest running data')
    assert.equal(readFileSync(join(shared, 'runtime.dat'), 'utf8'), 'built fixture-shared')
    assert.deepEqual(readPluginBuildState(directory).all, [])
    assert.equal(existsSync(join(directory, '.publication.json')), false)
  } finally {
    await installation?.close()
    await rm(profile, { recursive: true, force: true })
  }
})
