import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import { test } from 'node:test'
import type { RuntimeResources } from '@workspace/shared/capabilities'
import { RuntimeResourceError, verifyRuntimePayloadMetadata } from '../src/platform/primary-runtime/payload.ts'
import { runtimeLockDigest, runtimePaths, runtimeTarget, runtimeVersions } from '../src/platform/primary-runtime/runtime-definition.ts'
import { createRuntimeResolver } from '../src/platform/primary-runtime/runtime-resolver.ts'

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')

const writePayload = async (source: string, manifestPin: string, options: { validHashes?: boolean; node?: { content: string; executable?: boolean } } = {}): Promise<void> => {
  const validHashes = options.validHashes !== false
  const paths = runtimePaths(source, process.platform)
  await mkdir(paths.pythonPackages, { recursive: true })
  const entries = [paths.node, paths.pnpm, paths.python, paths.office]
  const names = entries.map((path): string => relative(source, path).split(sep).join('/'))
  const executable = (path: string): boolean => path === paths.node && options.node?.executable === true
  for (const path of entries) {
    await mkdir(dirname(path), { recursive: true })
    const content = path === paths.node && options.node ? options.node.content : `content:${relative(source, path)}`
    await writeFile(path, content, { mode: executable(path) ? 0o755 : 0o644 })
  }
  const files = Object.fromEntries(
    await Promise.all(
      entries.map(async (path, index) => {
        const bytes = await readFile(path)
        return [names[index]!, { sha256: validHashes ? sha256(bytes) : '0'.repeat(64), executable: executable(path) }]
      }),
    ),
  )
  await writeFile(
    join(source, 'manifest.json'),
    JSON.stringify({
      format: 1,
      lockDigest: runtimeLockDigest,
      platform: process.platform,
      arch: process.arch,
      versions: runtimeVersions,
      files,
      links: {},
    }),
  )
  await writeFile(manifestPin, sha256(await readFile(join(source, 'manifest.json'))))
}

const installPayload = async (source: string, directory: string, digest: string): Promise<string> => {
  const destination = join(directory, digest)
  await mkdir(directory, { recursive: true })
  await cp(source, destination, { recursive: true, verbatimSymlinks: true })
  return destination
}

test(
  'runtime status self-check validates metadata without hashing payload contents and keeps single-flight non-retryable source failures',
  { skip: runtimeTarget(process.platform, process.arch) === undefined },
  async (context): Promise<void> => {
    const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-runtime-resolver-'))
    context.after(() => rm(directory, { recursive: true, force: true }))
    const source = join(directory, 'primary-runtime')
    const manifestPin = join(directory, 'primary-runtime.sha256')
    await mkdir(source, { recursive: true })
    await writePayload(source, manifestPin, { validHashes: false })
    const published: RuntimeResources[] = []
    const resolver = createRuntimeResolver({
      source,
      manifestPin,
      directory: join(directory, 'profile-runtime'),
      publish: (status): void => {
        published.push(status)
      },
    })
    context.after(() => resolver.close())
    const status = await resolver.status()
    assert.equal(status.phase, 'unprepared')
    assert.equal(status.diagnostic?.code, 'not_prepared')
    assert.equal(status.diagnostic?.retryable, true)
    const first = resolver.prepare()
    const second = resolver.prepare()
    assert.equal(first, second)
    const [failed, duplicate] = await Promise.all([first, second])
    assert.deepEqual(duplicate, failed)
    assert.equal(failed.phase, 'failed')
    assert.equal(failed.diagnostic?.code, 'integrity')
    assert.equal(failed.diagnostic?.retryable, false)
    assert.match(failed.diagnostic?.message ?? '', /重新安装应用/u)
    assert.equal(published.filter((item) => item.phase === 'preparing').length, 1)
    assert.equal((await resolver.status()).phase, 'failed')
    assert.equal(published.at(-1)?.diagnostic?.retryable, false)
  },
)

test('filesystem execution failures remain retryable in status, inspection and preparation', { skip: runtimeTarget(process.platform, process.arch) === undefined }, async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-runtime-execution-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const source = join(directory, 'primary-runtime')
  const manifestPin = join(directory, 'primary-runtime.sha256')
  await mkdir(source, { recursive: true })
  await writePayload(source, manifestPin)
  const unreadablePin = join(directory, 'pin-directory')
  await mkdir(unreadablePin)
  const published: RuntimeResources[] = []
  const resolver = createRuntimeResolver({
    source,
    manifestPin: unreadablePin,
    directory: join(directory, 'profile-runtime'),
    publish: (status): void => {
      published.push(status)
    },
  })
  context.after(() => resolver.close())
  const status = await resolver.status()
  assert.equal(status.phase, 'failed')
  assert.equal(status.diagnostic?.code, 'execution')
  assert.equal(status.diagnostic?.retryable, true)
  assert.match(status.diagnostic?.message ?? '', /检查磁盘空间或权限/u)
  assert.ok(!(status.diagnostic?.message ?? '').includes(unreadablePin))
  assert.ok(!(status.diagnostic?.message ?? '').includes(directory))
  const prepared = await resolver.prepare()
  assert.equal(prepared.phase, 'failed')
  assert.equal(prepared.diagnostic?.code, 'execution')
  assert.equal(prepared.diagnostic?.retryable, true)

  const inspectionPublished: RuntimeResources[] = []
  const inspectionResolver = createRuntimeResolver({
    source,
    manifestPin: unreadablePin,
    directory: join(directory, 'profile-runtime'),
    publish: (status): void => {
      inspectionPublished.push(status)
    },
  })
  context.after(() => inspectionResolver.close())
  await assert.rejects(inspectionResolver.resolve(), /检查磁盘空间或权限/u)
  assert.equal(inspectionPublished[0]?.phase, 'failed')
  assert.equal(inspectionPublished[0]?.diagnostic?.code, 'execution')
  assert.equal(inspectionPublished[0]?.diagnostic?.retryable, true)
})

test(
  'metadata-ready installed payload still requires full verification in resolve and attempts automatic preparation',
  { skip: runtimeTarget(process.platform, process.arch) === undefined },
  async (context): Promise<void> => {
    const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-runtime-verify-'))
    context.after(() => rm(directory, { recursive: true, force: true }))
    const source = join(directory, 'primary-runtime')
    const manifestPin = join(directory, 'primary-runtime.sha256')
    await mkdir(source, { recursive: true })
    await writePayload(source, manifestPin)
    const digest = (await readFile(manifestPin, 'utf8')).trim()
    const profileRuntime = join(directory, 'profile-runtime')
    const destination = await installPayload(source, profileRuntime, digest)
    const published: RuntimeResources[] = []
    const resolver = createRuntimeResolver({
      source,
      manifestPin,
      directory: profileRuntime,
      publish: (status): void => {
        published.push(status)
      },
    })
    context.after(() => resolver.close())
    const status = await resolver.status()
    assert.equal(status.phase, 'ready')
    await writeFile(runtimePaths(destination, process.platform).node, 'corrupted-installed-node')
    await assert.rejects(resolver.resolve())
    assert.ok(published.some((item) => item.phase === 'failed' && item.diagnostic?.code === 'integrity' && item.diagnostic.retryable))
    assert.ok(published.some((item) => item.phase === 'preparing'))
  },
)

test(
  'lightweight status does not overwrite an existing failure with metadata-only readiness',
  { skip: runtimeTarget(process.platform, process.arch) === undefined },
  async (context): Promise<void> => {
    const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-runtime-state-'))
    context.after(() => rm(directory, { recursive: true, force: true }))
    const source = join(directory, 'primary-runtime')
    const manifestPin = join(directory, 'primary-runtime.sha256')
    await mkdir(source, { recursive: true })
    await writePayload(source, manifestPin)
    const digest = (await readFile(manifestPin, 'utf8')).trim()
    const profileRuntime = join(directory, 'profile-runtime')
    await installPayload(source, profileRuntime, digest)
    const resolver = createRuntimeResolver({
      source,
      manifestPin,
      directory: profileRuntime,
      publish: () => {},
    })
    context.after(() => resolver.close())
    assert.equal((await resolver.status()).phase, 'ready')
    await writeFile(runtimePaths(source, process.platform).node, 'tampered-source-node')
    const failed = await resolver.prepare()
    assert.equal(failed.phase, 'failed')
    assert.equal(failed.diagnostic?.code, 'integrity')
    assert.equal(failed.diagnostic?.retryable, false)
    const status = await resolver.status()
    assert.equal(status.phase, 'failed')
    assert.equal(status.diagnostic?.code, 'integrity')
    assert.equal(status.diagnostic?.retryable, false)
  },
)

test(
  'corrupt manifest JSON and invalid manifest schema map to controlled non-retryable integrity failures',
  { skip: runtimeTarget(process.platform, process.arch) === undefined },
  async (context): Promise<void> => {
    const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-runtime-manifest-'))
    context.after(() => rm(directory, { recursive: true, force: true }))
    for (const [name, mutate] of [
      ['corrupt-json', 'corrupt'],
      ['invalid-schema', 'schema'],
    ] as const) {
      const caseDirectory = join(directory, name)
      const source = join(caseDirectory, 'primary-runtime')
      const manifestPin = join(caseDirectory, 'primary-runtime.sha256')
      await mkdir(source, { recursive: true })
      await writePayload(source, manifestPin)
      const manifestPath = join(source, 'manifest.json')
      if (mutate === 'corrupt') await writeFile(manifestPath, '{"format":1,')
      else await writeFile(manifestPath, JSON.stringify({ ...JSON.parse(await readFile(manifestPath, 'utf8')), format: 2 }))
      await writeFile(manifestPin, sha256(await readFile(manifestPath)))
      const digest = (await readFile(manifestPin, 'utf8')).trim()
      await assert.rejects(verifyRuntimePayloadMetadata(source, digest, process.platform, process.arch), (error: unknown): boolean => {
        assert.ok(error instanceof RuntimeResourceError)
        assert.equal(error.code, 'integrity')
        assert.match(error.message, /运行资源清单格式或内容无效/u)
        assert.ok(!error.message.includes(caseDirectory))
        return true
      })
      const resolver = createRuntimeResolver({
        source,
        manifestPin,
        directory: join(caseDirectory, 'profile-runtime'),
        publish: () => {},
      })
      const status = await resolver.status()
      assert.equal(status.phase, 'failed')
      assert.equal(status.diagnostic?.code, 'integrity')
      assert.equal(status.diagnostic?.retryable, false)
      assert.match(status.diagnostic?.message ?? '', /运行资源清单格式或内容无效/u)
      assert.match(status.diagnostic?.message ?? '', /重新安装应用/u)
      assert.ok(!(status.diagnostic?.message ?? '').includes(caseDirectory))
      const prepared = await resolver.prepare()
      assert.equal(prepared.phase, 'failed')
      assert.equal(prepared.diagnostic?.code, 'integrity')
      assert.equal(prepared.diagnostic?.retryable, false)
      assert.match(prepared.diagnostic?.message ?? '', /运行资源清单格式或内容无效/u)
      await resolver.close()
    }
  },
)

test(
  'missing built-in source and missing installed payload are classified and guided differently',
  { skip: runtimeTarget(process.platform, process.arch) === undefined },
  async (context): Promise<void> => {
    const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-runtime-missing-'))
    context.after(() => rm(directory, { recursive: true, force: true }))

    const sourceRoot = join(directory, 'source-case')
    const source = join(sourceRoot, 'primary-runtime')
    const sourcePin = join(sourceRoot, 'primary-runtime.sha256')
    await mkdir(source, { recursive: true })
    await writePayload(source, sourcePin)
    await rm(join(source, 'manifest.json'))
    const sourceResolver = createRuntimeResolver({ source, manifestPin: sourcePin, directory: join(sourceRoot, 'profile-runtime'), publish: () => {} })
    context.after(() => sourceResolver.close())
    const sourceStatus = await sourceResolver.status()
    assert.equal(sourceStatus.phase, 'failed')
    assert.equal(sourceStatus.diagnostic?.code, 'missing')
    assert.equal(sourceStatus.diagnostic?.retryable, false)
    assert.match(sourceStatus.diagnostic?.message ?? '', /运行资源清单缺失/u)
    assert.match(sourceStatus.diagnostic?.message ?? '', /重新安装应用/u)
    assert.ok(!(sourceStatus.diagnostic?.message ?? '').includes(sourceRoot))
    await sourceResolver.close()

    for (const name of ['installed-manifest', 'installed-entry'] as const) {
      const caseDirectory = join(directory, name)
      const caseSource = join(caseDirectory, 'primary-runtime')
      const manifestPin = join(caseDirectory, 'primary-runtime.sha256')
      await mkdir(caseSource, { recursive: true })
      await writePayload(caseSource, manifestPin)
      const digest = (await readFile(manifestPin, 'utf8')).trim()
      const profileRuntime = join(caseDirectory, 'profile-runtime')
      const destination = await installPayload(caseSource, profileRuntime, digest)
      const remove = name === 'installed-manifest' ? 'manifest.json' : relative(caseSource, runtimePaths(caseSource, process.platform).node)
      await rm(join(destination, remove))
      const resolver = createRuntimeResolver({ source: caseSource, manifestPin, directory: profileRuntime, publish: () => {} })
      const status = await resolver.status()
      assert.equal(status.phase, 'failed')
      assert.equal(status.diagnostic?.code, 'missing')
      assert.equal(status.diagnostic?.retryable, true)
      assert.match(status.diagnostic?.message ?? '', /可通过修复运行环境重新准备/u)
      assert.doesNotMatch(status.diagnostic?.message ?? '', /重新安装应用/u)
      assert.ok(!(status.diagnostic?.message ?? '').includes(caseDirectory))
      await resolver.close()
    }
  },
)

test(
  'lightweight status and resolve inspection classify missing source root and installed manifest as controlled missing with matching guidance',
  { skip: runtimeTarget(process.platform, process.arch) === undefined },
  async (context): Promise<void> => {
    const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-runtime-inspection-missing-'))
    context.after(() => rm(directory, { recursive: true, force: true }))

    const sourceCase = join(directory, 'missing-source-root')
    const source = join(sourceCase, 'primary-runtime')
    const sourcePin = join(sourceCase, 'primary-runtime.sha256')
    await mkdir(source, { recursive: true })
    await writePayload(source, sourcePin)
    await rm(source, { recursive: true })
    const sourceStatusResolver = createRuntimeResolver({ source, manifestPin: sourcePin, directory: join(sourceCase, 'profile-runtime'), publish: () => {} })
    context.after(() => sourceStatusResolver.close())
    const sourceStatus = await sourceStatusResolver.status()
    assert.equal(sourceStatus.phase, 'failed')
    assert.equal(sourceStatus.diagnostic?.code, 'missing')
    assert.equal(sourceStatus.diagnostic?.retryable, false)
    assert.equal(sourceStatus.diagnostic?.message, '运行资源根目录缺失。 请重新安装应用，或检查安装资源是否完整。')
    assert.ok(!(sourceStatus.diagnostic?.message ?? '').includes(sourceCase))
    const sourcePublished: RuntimeResources[] = []
    const sourceResolver = createRuntimeResolver({
      source,
      manifestPin: sourcePin,
      directory: join(sourceCase, 'profile-runtime'),
      publish: (status): void => {
        sourcePublished.push(status)
      },
    })
    context.after(() => sourceResolver.close())
    await assert.rejects(sourceResolver.resolve(), /运行资源根目录缺失/u)
    assert.equal(sourcePublished[0]?.phase, 'failed')
    assert.equal(sourcePublished[0]?.diagnostic?.code, 'missing')
    assert.equal(sourcePublished[0]?.diagnostic?.retryable, false)
    assert.equal(sourcePublished[0]?.diagnostic?.message, '运行资源根目录缺失。 请重新安装应用，或检查安装资源是否完整。')
    assert.ok(!(sourcePublished[0]?.diagnostic?.message ?? '').includes(sourceCase))

    const installedCase = join(directory, 'missing-installed-manifest')
    const installedSource = join(installedCase, 'primary-runtime')
    const installedPin = join(installedCase, 'primary-runtime.sha256')
    await mkdir(installedSource, { recursive: true })
    await writePayload(installedSource, installedPin)
    const digest = (await readFile(installedPin, 'utf8')).trim()
    const profileRuntime = join(installedCase, 'profile-runtime')
    const destination = await installPayload(installedSource, profileRuntime, digest)
    await rm(join(destination, 'manifest.json'))
    const installedStatusResolver = createRuntimeResolver({ source: installedSource, manifestPin: installedPin, directory: profileRuntime, publish: () => {} })
    context.after(() => installedStatusResolver.close())
    const installedStatus = await installedStatusResolver.status()
    assert.equal(installedStatus.phase, 'failed')
    assert.equal(installedStatus.diagnostic?.code, 'missing')
    assert.equal(installedStatus.diagnostic?.retryable, true)
    assert.equal(installedStatus.diagnostic?.message, '运行资源清单缺失。 可通过修复运行环境重新准备。')
    assert.ok(!(installedStatus.diagnostic?.message ?? '').includes(installedCase))
    const installedPublished: RuntimeResources[] = []
    const installedResolver = createRuntimeResolver({
      source: installedSource,
      manifestPin: installedPin,
      directory: profileRuntime,
      publish: (status): void => {
        installedPublished.push(status)
      },
    })
    context.after(() => installedResolver.close())
    await assert.rejects(installedResolver.resolve())
    assert.equal(installedPublished[0]?.phase, 'failed')
    assert.equal(installedPublished[0]?.diagnostic?.code, 'missing')
    assert.equal(installedPublished[0]?.diagnostic?.retryable, true)
    assert.equal(installedPublished[0]?.diagnostic?.message, '运行资源清单缺失。 可通过修复运行环境重新准备。')
    assert.ok(!(installedPublished[0]?.diagnostic?.message ?? '').includes(installedCase))
  },
)

test(
  'prepare execution-stage ENOENT stays retryable execution and diagnostic text omits paths and subprocess output',
  { skip: process.platform === 'win32' || runtimeTarget(process.platform, process.arch) === undefined },
  async (context): Promise<void> => {
    const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-runtime-command-'))
    context.after(() => rm(directory, { recursive: true, force: true }))
    for (const [name, content, forbidden] of [
      ['missing-interpreter', '#!/nonexistent/interpreter\n', ['/nonexistent/interpreter', 'spawn']],
      ['failing-command', '#!/bin/sh\necho "SECRET_PATH /private/secret/runtime-token" >&2\nexit 1\n', ['SECRET_PATH', '/private/secret/runtime-token', '/bin/sh', 'exit 1']],
    ] as const) {
      const caseDirectory = join(directory, name)
      const source = join(caseDirectory, 'primary-runtime')
      const manifestPin = join(caseDirectory, 'primary-runtime.sha256')
      await mkdir(source, { recursive: true })
      await writePayload(source, manifestPin, { node: { content, executable: true } })
      const resolver = createRuntimeResolver({ source, manifestPin, directory: join(caseDirectory, 'profile-runtime'), publish: () => {} })
      const failed = await resolver.prepare()
      assert.equal(failed.phase, 'failed')
      assert.equal(failed.diagnostic?.code, 'execution')
      assert.equal(failed.diagnostic?.retryable, true)
      assert.match(failed.diagnostic?.message ?? '', /检查磁盘空间或权限/u)
      assert.doesNotMatch(failed.diagnostic?.message ?? '', /重新安装应用/u)
      assert.ok(!(failed.diagnostic?.message ?? '').includes(caseDirectory))
      for (const token of forbidden) assert.ok(!(failed.diagnostic?.message ?? '').includes(token))
      await resolver.close()
    }
  },
)

test('cancelling an in-flight status check allows a later status call to self-check again', { skip: runtimeTarget(process.platform, process.arch) === undefined }, async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-runtime-cancel-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const source = join(directory, 'primary-runtime')
  const manifestPin = join(directory, 'primary-runtime.sha256')
  await mkdir(source, { recursive: true })
  await writePayload(source, manifestPin)
  const resolver = createRuntimeResolver({ source, manifestPin, directory: join(directory, 'profile-runtime'), publish: () => {} })
  context.after(() => resolver.close())
  const first = resolver.status()
  await resolver.cancel()
  assert.equal((await first).phase, 'unprepared')
  const manifestPath = join(source, 'manifest.json')
  await writeFile(manifestPath, '{"format":1,')
  await writeFile(manifestPin, sha256(await readFile(manifestPath)))
  const rechecked = await resolver.status()
  assert.equal(rechecked.phase, 'failed')
  assert.equal(rechecked.diagnostic?.code, 'integrity')
  assert.equal(rechecked.diagnostic?.retryable, false)
})
