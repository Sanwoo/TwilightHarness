import type { PluginHost } from '../src/extensions/plugins/plugin-host.ts'
import type { PluginOperationAuthority } from '../src/extensions/plugins/plugin-manager.ts'
import type { PluginManifest, PluginRecord, PluginState } from '@workspace/shared/capabilities'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { linkSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { mkdir, mkdtemp, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openPluginManager } from '../src/extensions/plugins/plugin-manager.ts'
import { detachLocalPackageCopy, readLocalPackageTree } from '../src/extensions/plugins/plugin-package.ts'
import { writeJsonFile } from '../src/storage/atomic-json.ts'

const manifest: PluginManifest = {
  manifestVersion: 1,
  abiVersion: 1,
  id: 'demo',
  version: '1.0.0',
  platforms: [process.platform as 'darwin' | 'win32' | 'linux'],
  hostEntry: 'host.js',
  tools: [],
  skills: [],
  settings: [],
  resources: [],
}

const testHost = (): PluginHost => ({
  capabilities: () => undefined,
  setWithdrawnCapabilities: () => {},
  dispose: async () => {},
  subscribe: () => () => {},
  activate: () => async () => {},
  catalog: () => [],
  retireClient: () => {},
  retire: () => {},
  canDispose: () => false,
  read: () => null,
  readResource: () => null,
  write: async () => null,
})
const testRuntime = {
  resolve: async (): Promise<never> => {
    throw new Error('Not used')
  },
} as never

test('plugin manager rejects operations whose confirmed installed record drifted', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-plugin-manager-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const record: PluginRecord = {
    packageName: 'twilight-demo',
    source: 'file:/tmp/demo',
    manifest,
    enabled: true,
    compatible: true,
    reason: null,
    pendingBuilds: [],
  }
  const state: PluginState = { revision: 1, plugins: [record], operations: [] }
  writeJsonFile(join(directory, 'plugins', 'manager.json'), { snapshot: { state, version: 1 } })
  const manager = await openPluginManager({
    directory,
    host: testHost(),
    processes: {} as never,
    runtime: testRuntime,
  })
  try {
    const shown = manager.view().plugins[0]!
    assert.equal(shown.manifest.id, 'demo')
    const authority = (expectedRecord: PluginRecord | null | undefined): PluginOperationAuthority => ({
      signal: new AbortController().signal,
      guard: async (): Promise<void> => {},
      approveBuilds: async (): Promise<boolean> => false,
      ...(expectedRecord === undefined ? {} : { expectedRecord }),
    })
    const stale = await manager.operate(randomUUID(), { action: 'disable', pluginId: 'demo' }, authority({ ...shown, reason: 'stale confirmation' }))
    assert.match(stale.error?.message ?? '', /Plugin record changed during confirmation/)
    assert.equal(manager.view().plugins[0]?.enabled, true, 'a drifted record must not be mutated')

    const disabled = await manager.operate(randomUUID(), { action: 'disable', pluginId: 'demo' }, authority(shown))
    assert.equal(disabled.error, null)
    assert.equal(manager.view().plugins[0]?.enabled, false)

    const staleEnable = await manager.operate(randomUUID(), { action: 'enable', pluginId: 'demo' }, authority(shown))
    assert.match(staleEnable.error?.message ?? '', /Plugin record changed during confirmation/)
    assert.equal(manager.view().plugins[0]?.enabled, false, 'a stale enable confirmation must not reactivate the plugin')
  } finally {
    await manager.close()
  }
})

test('local plugin inspection binds canonical source and rejects package drift after confirmation', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-plugin-inspect-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const packageDirectory = join(directory, 'plugin-source')
  await mkdir(packageDirectory, { recursive: true })
  const localManifest: PluginManifest = { ...manifest, id: 'local-demo' }
  await writeFile(join(packageDirectory, 'package.json'), JSON.stringify({ name: 'twilight-local-demo', version: localManifest.version, twilight: localManifest }))
  const manager = await openPluginManager({ directory, host: testHost(), processes: {} as never, runtime: testRuntime })
  try {
    const inspection = await manager.inspectSource(randomUUID(), `file:${packageDirectory}`, {
      signal: new AbortController().signal,
      guard: async (): Promise<void> => {},
    })
    assert.equal(inspection.kind, 'local')
    assert.equal(inspection.source, `file:${realpathSync.native(packageDirectory)}`)
    assert.equal(inspection.packageName, 'twilight-local-demo')
    assert.equal(inspection.manifest.id, 'local-demo')
    const receipt = await manager.operate(
      randomUUID(),
      { action: 'install', source: inspection.source },
      {
        signal: new AbortController().signal,
        guard: async (): Promise<void> => {},
        approveBuilds: async (): Promise<boolean> => false,
        expectedInspection: { ...inspection, manifest: { ...inspection.manifest, hostEntry: 'changed-host.js' } },
      },
    )
    assert.match(receipt.error?.message ?? '', /Plugin package changed during confirmation/)
    assert.equal(manager.view().plugins.length, 0)
  } finally {
    await manager.close()
  }
})

test('local plugin install rejects changed host contents while manifest metadata stays identical', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-plugin-content-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const packageDirectory = join(directory, 'plugin-source')
  await mkdir(packageDirectory, { recursive: true })
  const localManifest: PluginManifest = { ...manifest, id: 'local-content-demo' }
  await writeFile(join(packageDirectory, 'package.json'), JSON.stringify({ name: 'twilight-local-content-demo', version: localManifest.version, twilight: localManifest }))
  await writeFile(join(packageDirectory, 'host.js'), 'export const activate = () => ({ dispose() {} })\n')
  const tree = await readLocalPackageTree(packageDirectory)
  const copied = join(directory, 'copied')
  await mkdir(copied)
  linkSync(join(packageDirectory, 'package.json'), join(copied, 'package.json'))
  linkSync(join(packageDirectory, 'host.js'), join(copied, 'host.js'))
  await detachLocalPackageCopy(copied, tree.files, ['package.json', 'host.js'])
  assert.equal(statSync(join(copied, 'host.js')).nlink, 1, 'detached copies must not remain hardlinked to the confirmed source')
  await writeFile(join(packageDirectory, 'host.js'), 'export const activate = () => ({ dispose() {}, mutatedAfterDetach: true })\n')
  assert.equal(readFileSync(join(copied, 'host.js'), 'utf8'), 'export const activate = () => ({ dispose() {} })\n', 'mutating the confirmed source after detach must not change the staged copy')
  await writeFile(join(packageDirectory, 'host.js'), 'export const activate = () => ({ dispose() {} })\n')
  const drifted = join(directory, 'drifted')
  await mkdir(drifted)
  linkSync(join(packageDirectory, 'package.json'), join(drifted, 'package.json'))
  await writeFile(join(drifted, 'host.js'), 'export const activate = () => ({ dispose() {}, injected: true })\n')
  await assert.rejects(detachLocalPackageCopy(drifted, tree.files, ['package.json', 'host.js']), /differs from inspected source/)
  const manager = await openPluginManager({ directory, host: testHost(), processes: {} as never, runtime: testRuntime })
  try {
    const inspection = await manager.inspectSource(randomUUID(), `file:${packageDirectory}`, {
      signal: new AbortController().signal,
      guard: async (): Promise<void> => {},
    })
    assert.match(inspection.contentDigest ?? '', /^[0-9a-f]{64}$/)
    await writeFile(join(packageDirectory, 'host.js'), 'export const activate = () => ({ dispose() {}, injected: true })\n')
    const receipt = await manager.operate(
      randomUUID(),
      { action: 'install', source: inspection.source },
      {
        signal: new AbortController().signal,
        guard: async (): Promise<void> => {},
        approveBuilds: async (): Promise<boolean> => false,
        expectedInspection: inspection,
      },
    )
    assert.match(receipt.error?.message ?? '', /Plugin package changed during confirmation/)
    assert.equal(manager.view().plugins.length, 0)
  } finally {
    await manager.close()
  }
})

test('local plugin inspection rejects local path dependencies that pnpm would hardlink outside the verified package', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-plugin-local-dep-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const manager = await openPluginManager({ directory, host: testHost(), processes: {} as never, runtime: testRuntime })
  try {
    const dependencyCases = [
      { dependencies: { helper: 'file:./helper' } },
      { dependencies: { helper: '../helper' } },
      { dependencies: { helper: '/tmp/helper' } },
      { dependencies: { helper: 'workspace:*' } },
      { dependencies: { helper: 'link:../helper' } },
      { dependencies: { helper: 'git+file:./helper' } },
      { dependencies: { helper: 'C:helper' } },
      { dependencies: { helper: 'x/../../../../../../../../tmp/helper.tgz' } },
      { dependencies: { helper: '.helper' } },
      { dependencies: { helper: 'helper.tgz' } },
      { dependencies: { helper: 'x\\..\\helper.tgz' } },
      { dependencies: { helper: 'npm:alias@file:../../helper' } },
      { dependencies: { helper: 'npm:../helper' } },
      { dependencies: { helper: 'https://example.invalid/helper.tgz' } },
      { dependencies: { helper: '-g' } },
      { optionalDependencies: { helper: '--foo' } },
      { dependencies: { helper: 'npm:alias@-1.0.0' } },
      { dependencies: { helper: 'file:../helper' }, optionalDependencies: { helper: '1.0.0' } },
      { dependencies: { helper: '1.0.0' }, peerDependencies: { helper: 'file:../helper' } },
      { optionalDependencies: { helper: './helper' } },
    ] as const
    for (const [index, fields] of dependencyCases.entries()) {
      const packageDirectory = join(directory, `plugin-${index}`)
      await mkdir(packageDirectory, { recursive: true })
      const localManifest: PluginManifest = { ...manifest, id: `local-dep-${index}` }
      await writeFile(
        join(packageDirectory, 'package.json'),
        JSON.stringify({
          name: `twilight-local-dep-${index}`,
          version: localManifest.version,
          ...fields,
          twilight: localManifest,
        }),
      )
      await writeFile(join(packageDirectory, 'host.js'), 'export const activate = () => ({ dispose() {} })\n')
      await assert.rejects(
        manager.inspectSource(randomUUID(), `file:${packageDirectory}`, {
          signal: new AbortController().signal,
          guard: async (): Promise<void> => {},
        }),
        /本地插件包不能声明本地路径依赖/,
      )
    }
    const registryDirectory = join(directory, 'registry-deps')
    await mkdir(registryDirectory)
    const registryManifest: PluginManifest = { ...manifest, id: 'registry-dep-demo' }
    await writeFile(
      join(registryDirectory, 'package.json'),
      JSON.stringify({
        name: 'twilight-registry-dep-demo',
        version: registryManifest.version,
        dependencies: { helper: '^1.2.3', tagged: 'latest', aliased: 'npm:@scope/pkg@^1.2.3' },
        peerDependencies: { peer: '>=1.0.0 <2.0.0' },
        twilight: registryManifest,
      }),
    )
    const registryInspection = await manager.inspectSource(randomUUID(), `file:${registryDirectory}`, {
      signal: new AbortController().signal,
      guard: async (): Promise<void> => {},
    })
    assert.equal(registryInspection.packageName, 'twilight-registry-dep-demo')
  } finally {
    await manager.close()
  }
})

test('local plugin package inspection and copy reject oversized files before reading', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-plugin-limits-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const packageDirectory = join(directory, 'plugin-source')
  await mkdir(packageDirectory, { recursive: true })
  const localManifest: PluginManifest = { ...manifest, id: 'limited-demo' }
  await writeFile(join(packageDirectory, 'package.json'), JSON.stringify({ name: 'twilight-limited-demo', version: localManifest.version, twilight: localManifest }))
  await writeFile(join(packageDirectory, 'host.js'), 'export const activate = () => ({ dispose() {} })\n')
  await writeFile(join(packageDirectory, 'huge.bin'), '')
  await truncate(join(packageDirectory, 'huge.bin'), 512 * 1024 * 1024 + 1)
  const manager = await openPluginManager({ directory, host: testHost(), processes: {} as never, runtime: testRuntime })
  try {
    await assert.rejects(
      manager.inspectSource(randomUUID(), `file:${packageDirectory}`, {
        signal: new AbortController().signal,
        guard: async (): Promise<void> => {},
      }),
      /inspection limits/,
    )
    const authority = { signal: new AbortController().signal, guard: async (): Promise<void> => {}, approveBuilds: async (): Promise<boolean> => false }
    const inspected = await manager.operate(randomUUID(), { action: 'inspect', source: `file:${packageDirectory}` }, authority)
    assert.equal(inspected.error, null, 'plain inspection validates the manifest without hashing package contents')
    assert.equal(inspected.inspection?.packageName, 'twilight-limited-demo')
    assert.equal(inspected.inspection?.contentDigest, undefined)
    const plainDirectory = join(directory, 'plain-directory')
    await mkdir(plainDirectory)
    await writeFile(join(plainDirectory, 'huge.bin'), '')
    await truncate(join(plainDirectory, 'huge.bin'), 512 * 1024 * 1024 + 1)
    await assert.rejects(
      manager.inspectSource(randomUUID(), `file:${plainDirectory}`, {
        signal: new AbortController().signal,
        guard: async (): Promise<void> => {},
      }),
      /Invalid package entry/,
    )
    const plain = await manager.operate(randomUUID(), { action: 'inspect', source: `file:${plainDirectory}` }, authority)
    assert.match(plain.error?.message ?? '', /Invalid package entry/)
  } finally {
    await manager.close()
  }
  await assert.rejects(readLocalPackageTree(packageDirectory), /inspection limits/)
  const aborted = new AbortController()
  aborted.abort()
  await assert.rejects(readLocalPackageTree(packageDirectory, aborted.signal), /abort/i)
  const source = join(directory, 'small-source')
  await mkdir(source)
  await writeFile(join(source, 'package.json'), JSON.stringify({ name: 'twilight-copy-demo', version: localManifest.version, twilight: localManifest }))
  await writeFile(join(source, 'host.js'), 'export const activate = () => ({ dispose() {} })\n')
  const tree = await readLocalPackageTree(source)
  const copied = join(directory, 'oversized-copy')
  await mkdir(copied)
  await writeFile(join(copied, 'package.json'), readFileSync(join(source, 'package.json')))
  await writeFile(join(copied, 'host.js'), '')
  await truncate(join(copied, 'host.js'), 512 * 1024 * 1024 + 1)
  await assert.rejects(detachLocalPackageCopy(copied, tree.files, ['package.json', 'host.js']), /inspection limits/)
})

test('plugin source inspection shares the serial operation queue and cancels active processes', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-plugin-inspect-queue-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  let active = 0
  let maxActive = 0
  const starts: { signal: AbortSignal; resolve: (result: unknown) => void }[] = []
  const processes = {
    start: async (_launch: unknown, signal: AbortSignal) => {
      active++
      maxActive = Math.max(maxActive, active)
      const result = Promise.withResolvers<unknown>()
      let released = false
      const release = async (): Promise<void> => {
        if (released) return
        released = true
        active--
      }
      const onAbort = (): void => {
        result.resolve({
          id: 'process',
          pid: null,
          status: 'cancelled',
          runner: 'unrestricted',
          enforcement: 'none',
          exitCode: null,
          signal: null,
          error: null,
          cancellationReason: 'cancelled',
          stdout: '',
          stderr: '',
          truncated: false,
        })
      }
      signal.addEventListener('abort', onAbort, { once: true })
      starts.push({
        signal,
        resolve: (value: unknown) => result.resolve(value),
      })
      return {
        id: 'process',
        result: result.promise,
        read: () => ({ chunks: [], next: 0, truncated: false }),
        input: () => {},
        end: () => {},
        cancel: async () => result.promise,
        revokeTools: async (): Promise<void> => {},
        release: async (): Promise<void> => {
          signal.removeEventListener('abort', onAbort)
          await release()
        },
      }
    },
    startNode: async (): Promise<never> => {
      throw new Error('Not used')
    },
    support: async (): Promise<never> => {
      throw new Error('Not used')
    },
    close: async (): Promise<void> => {},
  }
  const manager = await openPluginManager({
    directory,
    host: testHost(),
    processes: processes as never,
    runtime: {
      resolve: async (): Promise<unknown> => ({ node: '/node', pnpm: '/pnpm', python: '', pythonPackages: '', office: '' }),
    } as never,
  })
  const waitFor = async (condition: () => boolean): Promise<void> => {
    const deadline = Date.now() + 2000
    while (!condition()) {
      if (Date.now() > deadline) throw new Error('Timed out waiting for plugin inspection')
      await new Promise<void>((resolve): void => {
        setTimeout(resolve, 1)
      })
    }
  }
  try {
    const firstId = randomUUID()
    const secondId = randomUUID()
    const authority = { signal: new AbortController().signal, guard: async (): Promise<void> => {} }
    const first = manager.inspectSource(firstId, 'demo-package@1.0.0', authority)
    const second = manager.inspectSource(secondId, 'other-package@2.0.0', authority)
    const secondOutcome = second.then(
      () => undefined,
      (error: unknown) => error,
    )
    await waitFor(() => starts.length === 1)
    assert.equal(maxActive, 1, 'plugin inspections must not start concurrent package processes')
    const compatibleManifest = { ...manifest, id: 'inspection-demo' }
    starts[0]!.resolve({
      id: 'process',
      pid: 1,
      status: 'completed',
      runner: 'unrestricted',
      enforcement: 'none',
      exitCode: 0,
      signal: null,
      error: null,
      cancellationReason: null,
      stdout: JSON.stringify({ name: 'demo-package', version: '1.0.0', twilight: compatibleManifest }),
      stderr: '',
      truncated: false,
    })
    const inspection = await first
    assert.equal(inspection.packageName, 'demo-package')
    assert.equal(inspection.manifest.id, 'inspection-demo')
    await waitFor(() => starts.length === 2)
    assert.equal(maxActive, 1, 'the second inspection must wait for the first to finish')
    await manager.cancel(secondId)
    assert.equal(starts[1]?.signal.aborted, true)
    assert.match(String(await secondOutcome), /cancelled/)
  } finally {
    await manager.close()
  }
})

test('queued plugin operations cancel promptly without waiting for the active queue item', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-plugin-queued-cancel-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  let starts = 0
  let finishFirst: (() => void) | undefined
  const processes = {
    start: async (_launch: unknown, signal: AbortSignal) => {
      starts++
      const result = Promise.withResolvers<unknown>()
      const onAbort = (): void => {
        result.resolve({
          id: 'process',
          pid: null,
          status: 'cancelled',
          runner: 'unrestricted',
          enforcement: 'none',
          exitCode: null,
          signal: null,
          error: null,
          cancellationReason: 'cancelled',
          stdout: '',
          stderr: '',
          truncated: false,
        })
      }
      signal.addEventListener('abort', onAbort, { once: true })
      if (starts === 1)
        finishFirst = () => {
          result.resolve({
            id: 'process',
            pid: 1,
            status: 'completed',
            runner: 'unrestricted',
            enforcement: 'none',
            exitCode: 0,
            signal: null,
            error: null,
            cancellationReason: null,
            stdout: JSON.stringify({ name: 'demo-package', version: '1.0.0', twilight: { ...manifest, id: 'queued-cancel-demo' } }),
            stderr: '',
            truncated: false,
          })
        }
      else if (starts === 2)
        result.resolve({
          id: 'process',
          pid: 1,
          status: 'completed',
          runner: 'unrestricted',
          enforcement: 'none',
          exitCode: 0,
          signal: null,
          error: null,
          cancellationReason: null,
          stdout: JSON.stringify({ name: 'retried-package', version: manifest.version, twilight: { ...manifest, id: 'queued-retry-demo' } }),
          stderr: '',
          truncated: false,
        })
      return {
        id: 'process',
        result: result.promise,
        release: async (): Promise<void> => {
          signal.removeEventListener('abort', onAbort)
        },
      }
    },
    startNode: async (): Promise<never> => {
      throw new Error('Not used')
    },
    support: async (): Promise<never> => {
      throw new Error('Not used')
    },
    close: async (): Promise<void> => {},
  }
  const manager = await openPluginManager({
    directory,
    host: testHost(),
    processes: processes as never,
    runtime: {
      resolve: async (): Promise<unknown> => ({ node: '/node', pnpm: '/pnpm', python: '', pythonPackages: '', office: '' }),
    } as never,
  })
  try {
    const authority = { signal: new AbortController().signal, guard: async (): Promise<void> => {} }
    const first = manager.inspectSource(randomUUID(), 'demo-package@1.0.0', authority)
    const secondId = randomUUID()
    const second = manager.inspectSource(secondId, 'other-package@2.0.0', authority)
    const secondOutcome = second.then(
      () => undefined,
      (error: unknown) => error,
    )
    const deadline = Date.now() + 2000
    while (starts === 0) {
      if (Date.now() > deadline) throw new Error('Timed out waiting for first plugin inspection')
      await new Promise<void>((resolve): void => {
        setTimeout(resolve, 1)
      })
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        manager.cancel(secondId),
        new Promise<never>((_, reject): void => {
          timer = setTimeout((): void => reject(new Error('cancel waited for the queued operation')), 250)
        }),
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
    assert.match(String(await secondOutcome), /cancelled before start/)
    assert.equal(starts, 1, 'cancelling a queued inspection must not start a process')
    const retried = manager.inspectSource(secondId, 'other-package@2.0.0', authority)
    const retriedOutcome = retried.then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    )
    await new Promise<void>((resolve): void => {
      setImmediate(resolve)
    })
    assert.equal(starts, 1, 'retrying the same operation id must queue behind the active operation')
    finishFirst?.()
    const inspection = await first
    assert.equal(inspection.packageName, 'demo-package')
    const retriedResult = await retriedOutcome
    assert.ok('value' in retriedResult, `retry must be accepted after a queued cancel: ${String('error' in retriedResult ? retriedResult.error : '')}`)
    assert.equal(retriedResult.value.packageName, 'retried-package')
    await new Promise<void>((resolve): void => {
      setImmediate(resolve)
    })
    assert.equal(starts, 2, 'the cancelled attempt must not run when the queue advances; only the retry runs')
  } finally {
    await manager.close()
  }
})
