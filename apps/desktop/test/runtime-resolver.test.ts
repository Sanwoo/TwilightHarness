import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { unlinkSync, writeFileSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import { test } from 'node:test'
import type { RuntimeResources } from '@workspace/shared/capabilities'
import { payloadInventory, runtimeFingerprint, RuntimeResourceError, verifyRuntimePayload, verifyRuntimePayloadMetadata } from '../src/platform/primary-runtime/payload.ts'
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
    assert.match(failed.diagnostic?.message ?? '', /重装应用/u)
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
  assert.match(status.diagnostic?.message ?? '', /运行环境准备失败。请检查磁盘空间或权限后重试/u)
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
  await assert.rejects(inspectionResolver.resolve(), /运行环境准备失败/u)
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
    assert.equal(published.find((item) => item.phase === 'failed' && item.diagnostic?.code === 'integrity')?.diagnostic?.message, 'node 资源已损坏。')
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
        assert.match(error.message, /运行资源清单无效/u)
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
      assert.match(status.diagnostic?.message ?? '', /运行资源清单无效/u)
      assert.match(status.diagnostic?.message ?? '', /重装应用/u)
      assert.ok(!(status.diagnostic?.message ?? '').includes(caseDirectory))
      const prepared = await resolver.prepare()
      assert.equal(prepared.phase, 'failed')
      assert.equal(prepared.diagnostic?.code, 'integrity')
      assert.equal(prepared.diagnostic?.retryable, false)
      assert.match(prepared.diagnostic?.message ?? '', /运行资源清单无效/u)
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
    assert.match(sourceStatus.diagnostic?.message ?? '', /缺少运行资源清单/u)
    assert.match(sourceStatus.diagnostic?.message ?? '', /重装应用/u)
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
      assert.equal(status.diagnostic?.message, name === 'installed-manifest' ? '缺少运行资源清单。' : '缺少 node 资源。')
      assert.doesNotMatch(status.diagnostic?.message ?? '', /重装应用/u)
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
    assert.equal(sourceStatus.diagnostic?.message, '缺少运行资源根目录。请重装应用。')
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
    await assert.rejects(sourceResolver.resolve(), /缺少运行资源根目录/u)
    assert.equal(sourcePublished[0]?.phase, 'failed')
    assert.equal(sourcePublished[0]?.diagnostic?.code, 'missing')
    assert.equal(sourcePublished[0]?.diagnostic?.retryable, false)
    assert.equal(sourcePublished[0]?.diagnostic?.message, '缺少运行资源根目录。请重装应用。')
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
    assert.equal(installedStatus.diagnostic?.message, '缺少运行资源清单。')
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
    assert.equal(installedPublished[0]?.diagnostic?.message, '缺少运行资源清单。')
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
      assert.match(failed.diagnostic?.message ?? '', /运行环境准备失败/u)
      assert.doesNotMatch(failed.diagnostic?.message ?? '', /重装应用/u)
      assert.ok(!(failed.diagnostic?.message ?? '').includes(caseDirectory))
      for (const token of forbidden) assert.ok(!(failed.diagnostic?.message ?? '').includes(token))
      await resolver.close()
    }
  },
)

test(
  'payload diagnostics name each runtime owner, fall back for unknown entries and cover missing links and directories',
  { skip: runtimeTarget(process.platform, process.arch) === undefined },
  async (context): Promise<void> => {
    const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-runtime-owner-'))
    context.after(() => rm(directory, { recursive: true, force: true }))
    const source = join(directory, 'primary-runtime')
    const manifestPin = join(source, '..', 'primary-runtime.sha256')
    await mkdir(source, { recursive: true })
    await writePayload(source, manifestPin)
    const digest = (await readFile(manifestPin, 'utf8')).trim()
    const paths = runtimePaths(source, process.platform)
    const owners = [
      ['pnpm', paths.pnpm],
      ['python', paths.python],
      ['office', paths.office],
    ] as const

    for (const [owner, path] of owners) {
      const original = await readFile(path)
      await writeFile(path, 'tampered')
      await assert.rejects(verifyRuntimePayload(source, digest, process.platform, process.arch), (error: unknown): boolean => {
        assert.ok(error instanceof RuntimeResourceError)
        assert.equal(error.code, 'integrity')
        assert.equal(error.message, `${owner} 资源已损坏。`)
        return true
      })
      await writeFile(path, original)
      await rm(path)
      await assert.rejects(verifyRuntimePayloadMetadata(source, digest, process.platform, process.arch), (error: unknown): boolean => {
        assert.ok(error instanceof RuntimeResourceError)
        assert.equal(error.code, 'missing')
        assert.equal(error.message, `缺少 ${owner} 资源。`)
        return true
      })
      await writeFile(path, original)
    }

    await rm(paths.pythonPackages, { recursive: true, force: true })
    await assert.rejects(verifyRuntimePayloadMetadata(source, digest, process.platform, process.arch), (error: unknown): boolean => {
      assert.ok(error instanceof RuntimeResourceError)
      assert.equal(error.code, 'missing')
      assert.equal(error.message, '缺少 python 资源。')
      return true
    })
    await mkdir(paths.pythonPackages, { recursive: true })

    const manifestPath = join(source, 'manifest.json')
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as {
      files: Record<string, { sha256: string; executable: boolean }>
      links: Record<string, string>
    }
    const extra = 'misc/extra.txt'
    await mkdir(join(source, 'misc'), { recursive: true })
    await writeFile(join(source, extra), 'extra')
    manifest.files[extra] = { sha256: sha256(await readFile(join(source, extra))), executable: false }
    manifest.links['dependencies/office/extra-link'] = 'manifest.json'
    manifest.links['misc/extra-link'] = 'manifest.json'
    await writeFile(manifestPath, JSON.stringify(manifest))
    await writeFile(manifestPin, sha256(await readFile(manifestPath)))
    const nextDigest = (await readFile(manifestPin, 'utf8')).trim()

    await assert.rejects(verifyRuntimePayloadMetadata(source, nextDigest, process.platform, process.arch), (error: unknown): boolean => {
      assert.ok(error instanceof RuntimeResourceError)
      assert.equal(error.code, 'missing')
      assert.equal(error.message, '缺少 office 资源。')
      return true
    })
    delete manifest.links['dependencies/office/extra-link']
    await writeFile(manifestPath, JSON.stringify(manifest))
    await writeFile(manifestPin, sha256(await readFile(manifestPath)))
    const linkDigest = (await readFile(manifestPin, 'utf8')).trim()
    await assert.rejects(verifyRuntimePayloadMetadata(source, linkDigest, process.platform, process.arch), (error: unknown): boolean => {
      assert.ok(error instanceof RuntimeResourceError)
      assert.equal(error.code, 'missing')
      assert.equal(error.message, '缺少运行资源链接。')
      return true
    })
    delete manifest.links['misc/extra-link']
    await writeFile(manifestPath, JSON.stringify(manifest))
    await writeFile(manifestPin, sha256(await readFile(manifestPath)))
    const fileDigest = (await readFile(manifestPin, 'utf8')).trim()
    await writeFile(join(source, extra), 'tampered-extra')
    await assert.rejects(verifyRuntimePayload(source, fileDigest, process.platform, process.arch), (error: unknown): boolean => {
      assert.ok(error instanceof RuntimeResourceError)
      assert.equal(error.code, 'integrity')
      assert.equal(error.message, '运行资源已损坏。')
      return true
    })
    await rm(join(source, extra))
    await assert.rejects(verifyRuntimePayloadMetadata(source, fileDigest, process.platform, process.arch), (error: unknown): boolean => {
      assert.ok(error instanceof RuntimeResourceError)
      assert.equal(error.code, 'missing')
      assert.equal(error.message, '缺少运行资源文件。')
      return true
    })
  },
)

test(
  'profile runtime directory symlink is a retryable local preparation failure without reinstall guidance',
  { skip: process.platform === 'win32' || runtimeTarget(process.platform, process.arch) === undefined },
  async (context): Promise<void> => {
    const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-runtime-profile-symlink-'))
    context.after(() => rm(directory, { recursive: true, force: true }))
    const source = join(directory, 'primary-runtime')
    const manifestPin = join(directory, 'primary-runtime.sha256')
    await mkdir(source, { recursive: true })
    await writePayload(source, manifestPin)
    const profileRuntime = join(directory, 'profile-runtime')
    await mkdir(join(directory, 'redirected-runtime'), { recursive: true })
    await symlink(join(directory, 'redirected-runtime'), profileRuntime, 'dir')
    const resolver = createRuntimeResolver({ source, manifestPin, directory: profileRuntime, publish: () => {} })
    context.after(() => resolver.close())
    const failed = await resolver.prepare()
    assert.equal(failed.phase, 'failed')
    assert.equal(failed.diagnostic?.code, 'integrity')
    assert.equal(failed.diagnostic?.retryable, true)
    assert.equal(failed.diagnostic?.message, '准备目录无效。')
    assert.doesNotMatch(failed.diagnostic?.message ?? '', /重装应用/u)
    assert.ok(!(failed.diagnostic?.message ?? '').includes(directory))
  },
)

test(
  'prepare staging copy and verification failures stay retryable local preparation failures',
  { skip: runtimeTarget(process.platform, process.arch) === undefined },
  async (context): Promise<void> => {
    const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-runtime-staging-'))
    context.after(() => rm(directory, { recursive: true, force: true }))
    for (const [name, mutate, expectedCode, expectedMessage] of [
      ['tampered-copy', (sourcePath: string): void => writeFileSync(runtimePaths(sourcePath, process.platform).node, 'tampered-during-copy'), 'integrity', 'node 资源已损坏。'],
      ['missing-copy', (sourcePath: string): void => unlinkSync(runtimePaths(sourcePath, process.platform).node), 'missing', '缺少 node 资源。'],
    ] as const) {
      const caseDirectory = join(directory, name)
      const source = join(caseDirectory, 'primary-runtime')
      const manifestPin = join(caseDirectory, 'primary-runtime.sha256')
      await mkdir(source, { recursive: true })
      await writePayload(source, manifestPin)
      let mutated = false
      const resolver = createRuntimeResolver({
        source,
        manifestPin,
        directory: join(caseDirectory, 'profile-runtime'),
        publish: (status): void => {
          if (mutated || status.phase !== 'preparing' || status.progress !== '正在复制运行资源…') return
          mutated = true
          mutate(source)
        },
      })
      context.after(() => resolver.close())
      const failed = await resolver.prepare()
      assert.equal(mutated, true)
      assert.equal(failed.phase, 'failed')
      assert.equal(failed.diagnostic?.code, expectedCode)
      assert.equal(failed.diagnostic?.retryable, true)
      assert.equal(failed.diagnostic?.message, expectedMessage)
      assert.doesNotMatch(failed.diagnostic?.message ?? '', /重装应用/u)
      assert.ok(!(failed.diagnostic?.message ?? '').includes(caseDirectory))
      assert.deepEqual(
        (await readdir(join(caseDirectory, 'profile-runtime'))).filter((name) => name.startsWith('.preparing-')),
        [],
      )
    }
  },
)

test(
  'dangling and cyclic payload symlinks map to controlled missing or integrity diagnostics without leaking paths',
  { skip: process.platform === 'win32' || runtimeTarget(process.platform, process.arch) === undefined },
  async (context): Promise<void> => {
    const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-runtime-links-'))
    context.after(() => rm(directory, { recursive: true, force: true }))
    const cases = [
      {
        name: 'dangling',
        setup: async (root: string): Promise<void> => {
          await symlink('missing-target', join(root, 'dangling-link'))
        },
        code: 'missing',
        message: '缺少运行资源链接。',
      },
      {
        name: 'cyclic',
        setup: async (root: string): Promise<void> => {
          await symlink('loop-b', join(root, 'loop-a'))
          await symlink('loop-a', join(root, 'loop-b'))
        },
        code: 'integrity',
        message: '运行资源链接无效。',
      },
    ] as const

    for (const entry of cases) {
      const sourceDirectory = join(directory, `${entry.name}-source`)
      const source = join(sourceDirectory, 'primary-runtime')
      const sourcePin = join(sourceDirectory, 'primary-runtime.sha256')
      await mkdir(source, { recursive: true })
      await writePayload(source, sourcePin)
      await entry.setup(source)
      const sourceResolver = createRuntimeResolver({ source, manifestPin: sourcePin, directory: join(sourceDirectory, 'profile-runtime'), publish: () => {} })
      context.after(() => sourceResolver.close())
      const sourceStatus = await sourceResolver.status()
      assert.equal(sourceStatus.phase, 'failed')
      assert.equal(sourceStatus.diagnostic?.code, entry.code)
      assert.equal(sourceStatus.diagnostic?.retryable, false)
      assert.equal(sourceStatus.diagnostic?.message, `${entry.message}请重装应用。`)
      assert.ok(!(sourceStatus.diagnostic?.message ?? '').includes(sourceDirectory))
      const sourcePublished: RuntimeResources[] = []
      const sourceInspection = createRuntimeResolver({
        source,
        manifestPin: sourcePin,
        directory: join(sourceDirectory, 'profile-runtime'),
        publish: (status): void => {
          sourcePublished.push(status)
        },
      })
      context.after(() => sourceInspection.close())
      await assert.rejects(sourceInspection.resolve())
      assert.equal(sourcePublished[0]?.diagnostic?.code, entry.code)
      assert.equal(sourcePublished[0]?.diagnostic?.retryable, false)
      assert.equal(sourcePublished[0]?.diagnostic?.message, `${entry.message}请重装应用。`)

      const installedDirectory = join(directory, `${entry.name}-installed`)
      const installedSource = join(installedDirectory, 'primary-runtime')
      const installedPin = join(installedDirectory, 'primary-runtime.sha256')
      await mkdir(installedSource, { recursive: true })
      await writePayload(installedSource, installedPin)
      const digest = (await readFile(installedPin, 'utf8')).trim()
      const profileRuntime = join(installedDirectory, 'profile-runtime')
      const destination = await installPayload(installedSource, profileRuntime, digest)
      await entry.setup(destination)
      const installedResolver = createRuntimeResolver({ source: installedSource, manifestPin: installedPin, directory: profileRuntime, publish: () => {} })
      context.after(() => installedResolver.close())
      const installedStatus = await installedResolver.status()
      assert.equal(installedStatus.phase, 'failed')
      assert.equal(installedStatus.diagnostic?.code, entry.code)
      assert.equal(installedStatus.diagnostic?.retryable, true)
      assert.equal(installedStatus.diagnostic?.message, entry.message)
      assert.doesNotMatch(installedStatus.diagnostic?.message ?? '', /重装应用/u)
      assert.ok(!(installedStatus.diagnostic?.message ?? '').includes(installedDirectory))
    }
  },
)

test(
  'payload roots replaced by regular files map ENOTDIR to controlled integrity on source and installed paths without leaking paths',
  { skip: runtimeTarget(process.platform, process.arch) === undefined },
  async (context): Promise<void> => {
    const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-runtime-enotdir-'))
    context.after(() => rm(directory, { recursive: true, force: true }))

    const sourceCase = join(directory, 'source-file')
    const source = join(sourceCase, 'primary-runtime')
    const sourcePin = join(sourceCase, 'primary-runtime.sha256')
    await mkdir(source, { recursive: true })
    await writePayload(source, sourcePin)
    await rm(source, { recursive: true })
    await writeFile(source, 'not-a-directory')
    await assert.rejects(payloadInventory(source), (error: unknown): boolean => {
      assert.ok(error instanceof RuntimeResourceError)
      assert.equal(error.code, 'integrity')
      assert.equal(error.message, '运行资源根目录无效。')
      assert.ok(!error.message.includes(sourceCase))
      return true
    })
    await assert.rejects(runtimeFingerprint(source), (error: unknown): boolean => {
      assert.ok(error instanceof RuntimeResourceError)
      assert.equal(error.code, 'integrity')
      assert.equal(error.message, '运行资源根目录无效。')
      assert.ok(!error.message.includes(sourceCase))
      return true
    })
    const sourceResolver = createRuntimeResolver({ source, manifestPin: sourcePin, directory: join(sourceCase, 'profile-runtime'), publish: () => {} })
    context.after(() => sourceResolver.close())
    const sourceStatus = await sourceResolver.status()
    assert.equal(sourceStatus.phase, 'failed')
    assert.equal(sourceStatus.diagnostic?.code, 'integrity')
    assert.equal(sourceStatus.diagnostic?.retryable, false)
    assert.equal(sourceStatus.diagnostic?.message, '运行资源根目录无效。请重装应用。')
    assert.ok(!(sourceStatus.diagnostic?.message ?? '').includes(sourceCase))
    const sourcePrepared = await sourceResolver.prepare()
    assert.equal(sourcePrepared.phase, 'failed')
    assert.equal(sourcePrepared.diagnostic?.code, 'integrity')
    assert.equal(sourcePrepared.diagnostic?.retryable, false)
    assert.equal(sourcePrepared.diagnostic?.message, '运行资源根目录无效。请重装应用。')

    const installedCase = join(directory, 'installed-file')
    const installedSource = join(installedCase, 'primary-runtime')
    const installedPin = join(installedCase, 'primary-runtime.sha256')
    await mkdir(installedSource, { recursive: true })
    await writePayload(installedSource, installedPin)
    const digest = (await readFile(installedPin, 'utf8')).trim()
    const profileRuntime = join(installedCase, 'profile-runtime')
    const destination = await installPayload(installedSource, profileRuntime, digest)
    await rm(destination, { recursive: true })
    await writeFile(destination, 'not-a-directory')
    await assert.rejects(runtimeFingerprint(destination), (error: unknown): boolean => {
      assert.ok(error instanceof RuntimeResourceError)
      assert.equal(error.code, 'integrity')
      assert.equal(error.message, '运行资源根目录无效。')
      assert.ok(!error.message.includes(installedCase))
      return true
    })
    const installedResolver = createRuntimeResolver({ source: installedSource, manifestPin: installedPin, directory: profileRuntime, publish: () => {} })
    context.after(() => installedResolver.close())
    const installedStatus = await installedResolver.status()
    assert.equal(installedStatus.phase, 'failed')
    assert.equal(installedStatus.diagnostic?.code, 'integrity')
    assert.equal(installedStatus.diagnostic?.retryable, true)
    assert.equal(installedStatus.diagnostic?.message, '运行资源根目录无效。')
    assert.doesNotMatch(installedStatus.diagnostic?.message ?? '', /重装应用/u)
    assert.ok(!(installedStatus.diagnostic?.message ?? '').includes(installedCase))
  },
)

test(
  'nested symlink ENOTDIR and symlink manifest map to controlled integrity without leaking paths on source and installed payloads',
  { skip: process.platform === 'win32' || runtimeTarget(process.platform, process.arch) === undefined },
  async (context): Promise<void> => {
    const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-runtime-link-enotdir-'))
    context.after(() => rm(directory, { recursive: true, force: true }))
    const cases = [
      {
        name: 'nested-enotdir',
        mutate: async (root: string): Promise<void> => {
          await symlink('dependencies/node/bin/node/child', join(root, 'bad-link'))
        },
        message: '运行资源链接无效。',
      },
      {
        name: 'manifest-symlink-enotdir',
        mutate: async (root: string): Promise<void> => {
          await rm(join(root, 'manifest.json'))
          await symlink('dependencies/node/bin/node/child', join(root, 'manifest.json'))
        },
        message: '运行资源清单无效。',
      },
    ] as const

    for (const entry of cases) {
      const sourceDirectory = join(directory, `${entry.name}-source`)
      const source = join(sourceDirectory, 'primary-runtime')
      const sourcePin = join(sourceDirectory, 'primary-runtime.sha256')
      await mkdir(source, { recursive: true })
      await writePayload(source, sourcePin)
      const digest = (await readFile(sourcePin, 'utf8')).trim()
      await entry.mutate(source)

      await assert.rejects(runtimeFingerprint(source), (error: unknown): boolean => {
        assert.ok(error instanceof RuntimeResourceError)
        assert.equal(error.code, 'integrity')
        assert.equal(error.message, entry.message)
        assert.ok(!error.message.includes(sourceDirectory))
        return true
      })
      await assert.rejects(verifyRuntimePayloadMetadata(source, digest, process.platform, process.arch), (error: unknown): boolean => {
        assert.ok(error instanceof RuntimeResourceError)
        assert.equal(error.code, 'integrity')
        assert.equal(error.message, entry.message)
        assert.ok(!error.message.includes(sourceDirectory))
        return true
      })
      const sourceResolver = createRuntimeResolver({ source, manifestPin: sourcePin, directory: join(sourceDirectory, 'profile-runtime'), publish: () => {} })
      context.after(() => sourceResolver.close())
      const sourceStatus = await sourceResolver.status()
      assert.equal(sourceStatus.phase, 'failed')
      assert.equal(sourceStatus.diagnostic?.code, 'integrity')
      assert.equal(sourceStatus.diagnostic?.retryable, false)
      assert.equal(sourceStatus.diagnostic?.message, `${entry.message}请重装应用。`)
      assert.ok(!(sourceStatus.diagnostic?.message ?? '').includes(sourceDirectory))
      const sourcePrepared = await sourceResolver.prepare()
      assert.equal(sourcePrepared.phase, 'failed')
      assert.equal(sourcePrepared.diagnostic?.code, 'integrity')
      assert.equal(sourcePrepared.diagnostic?.retryable, false)
      assert.equal(sourcePrepared.diagnostic?.message, `${entry.message}请重装应用。`)
      assert.ok(!(sourcePrepared.diagnostic?.message ?? '').includes(sourceDirectory))
      const sourcePublished: RuntimeResources[] = []
      const sourceInspection = createRuntimeResolver({
        source,
        manifestPin: sourcePin,
        directory: join(sourceDirectory, 'profile-runtime'),
        publish: (status): void => {
          sourcePublished.push(status)
        },
      })
      context.after(() => sourceInspection.close())
      await assert.rejects(sourceInspection.resolve(), new RegExp(entry.message, 'u'))
      assert.equal(sourcePublished[0]?.phase, 'failed')
      assert.equal(sourcePublished[0]?.diagnostic?.code, 'integrity')
      assert.equal(sourcePublished[0]?.diagnostic?.retryable, false)
      assert.equal(sourcePublished[0]?.diagnostic?.message, `${entry.message}请重装应用。`)
      assert.ok(!(sourcePublished[0]?.diagnostic?.message ?? '').includes(sourceDirectory))

      const installedDirectory = join(directory, `${entry.name}-installed`)
      const installedSource = join(installedDirectory, 'primary-runtime')
      const installedPin = join(installedDirectory, 'primary-runtime.sha256')
      await mkdir(installedSource, { recursive: true })
      await writePayload(installedSource, installedPin)
      const installedDigest = (await readFile(installedPin, 'utf8')).trim()
      const profileRuntime = join(installedDirectory, 'profile-runtime')
      const destination = await installPayload(installedSource, profileRuntime, installedDigest)
      await entry.mutate(destination)
      await assert.rejects(runtimeFingerprint(destination), (error: unknown): boolean => {
        assert.ok(error instanceof RuntimeResourceError)
        assert.equal(error.code, 'integrity')
        assert.equal(error.message, entry.message)
        return true
      })
      const installedResolver = createRuntimeResolver({ source: installedSource, manifestPin: installedPin, directory: profileRuntime, publish: () => {} })
      context.after(() => installedResolver.close())
      const installedStatus = await installedResolver.status()
      assert.equal(installedStatus.phase, 'failed')
      assert.equal(installedStatus.diagnostic?.code, 'integrity')
      assert.equal(installedStatus.diagnostic?.retryable, true)
      assert.equal(installedStatus.diagnostic?.message, entry.message)
      assert.doesNotMatch(installedStatus.diagnostic?.message ?? '', /重装应用/u)
      assert.ok(!(installedStatus.diagnostic?.message ?? '').includes(installedDirectory))
    }
  },
)

test(
  'missing or invalid manifest pin is reported directly as non-retryable source failure in status and prepare',
  { skip: runtimeTarget(process.platform, process.arch) === undefined },
  async (context): Promise<void> => {
    const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-runtime-pin-'))
    context.after(() => rm(directory, { recursive: true, force: true }))
    for (const [name, mutate, expectedCode, expectedMessage] of [
      ['missing', async (pin: string): Promise<void> => rm(pin), 'missing', '缺少运行校验文件。请重装应用。'],
      ['invalid', async (pin: string): Promise<void> => writeFile(pin, 'not-a-sha256'), 'integrity', '运行校验文件无效。请重装应用。'],
    ] as const) {
      const caseDirectory = join(directory, name)
      const source = join(caseDirectory, 'primary-runtime')
      const manifestPin = join(caseDirectory, 'primary-runtime.sha256')
      await mkdir(source, { recursive: true })
      await writePayload(source, manifestPin)
      await mutate(manifestPin)
      const resolver = createRuntimeResolver({ source, manifestPin, directory: join(caseDirectory, 'profile-runtime'), publish: () => {} })
      context.after(() => resolver.close())
      const status = await resolver.status()
      assert.equal(status.phase, 'failed')
      assert.equal(status.diagnostic?.code, expectedCode)
      assert.equal(status.diagnostic?.retryable, false)
      assert.equal(status.diagnostic?.message, expectedMessage)
      assert.ok(!(status.diagnostic?.message ?? '').includes(caseDirectory))
      const prepared = await resolver.prepare()
      assert.equal(prepared.phase, 'failed')
      assert.equal(prepared.diagnostic?.code, expectedCode)
      assert.equal(prepared.diagnostic?.retryable, false)
      assert.equal(prepared.diagnostic?.message, expectedMessage)
      await resolver.close()
    }
  },
)

test('cancelling an in-flight preparation publishes cancelled and removes staging', { skip: runtimeTarget(process.platform, process.arch) === undefined }, async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-runtime-prepare-cancel-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const source = join(directory, 'primary-runtime')
  const manifestPin = join(directory, 'primary-runtime.sha256')
  await mkdir(source, { recursive: true })
  await writePayload(source, manifestPin)
  const profileRuntime = join(directory, 'profile-runtime')
  const copying = Promise.withResolvers<void>()
  const published: RuntimeResources[] = []
  let signalled = false
  const resolver = createRuntimeResolver({
    source,
    manifestPin,
    directory: profileRuntime,
    publish: (status): void => {
      published.push(status)
      if (!signalled && status.phase === 'preparing' && status.progress === '正在复制运行资源…') {
        signalled = true
        copying.resolve()
      }
    },
  })
  context.after(() => resolver.close())
  const preparation = resolver.prepare()
  await copying.promise
  const cancelled = await resolver.cancel()
  const prepared = await preparation
  assert.equal(cancelled.phase, 'cancelled')
  assert.equal(cancelled.diagnostic?.code, 'cancelled')
  assert.equal(cancelled.diagnostic?.retryable, true)
  assert.equal(cancelled.diagnostic?.message, '准备已取消。')
  assert.deepEqual(prepared, cancelled)
  assert.ok(published.some((item) => item.phase === 'cancelled' && item.diagnostic?.code === 'cancelled'))
  assert.deepEqual(
    (await readdir(profileRuntime)).filter((name) => name.startsWith('.preparing-')),
    [],
  )
})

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
