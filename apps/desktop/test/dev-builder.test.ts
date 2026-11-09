import assert from 'node:assert/strict'
import { test } from 'node:test'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createDevelopmentBuilder, developmentChanges } from '../scripts/dev-builder.ts'
import { desktopBuildSteps } from '../scripts/build-steps.ts'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const directory = join(root, 'apps/desktop')
const deferred = (): { promise: Promise<void>; resolve: () => void } => {
  let resolve!: () => void
  const promise = new Promise<void>((finish) => {
    resolve = finish
  })
  return { promise, resolve }
}
const fixture = (): {
  builder: ReturnType<typeof createDevelopmentBuilder>
  calls: string[]
  errors: unknown[]
  change: (path: string) => void
  intercept: (run: (step: string) => Promise<void>) => void
} => {
  const calls: string[] = []
  const errors: unknown[] = []
  let intercept: (step: string) => Promise<void> = async (): Promise<void> => {}
  const builder = createDevelopmentBuilder({
    root,
    directory,
    run: async (_command, args, cwd): Promise<void> => {
      const step = args.includes('turbo') ? 'dependencies' : args.includes('tsc') ? 'desktop' : args[0]!
      assert.equal(cwd, step === 'dependencies' ? root : directory)
      if (step === 'dependencies') assert.deepEqual(args, ['exec', 'turbo', 'run', 'build', '--filter=@workspace/contracts'])
      calls.push(step)
      await intercept(step)
    },
    stopDesktop: async (): Promise<void> => {
      calls.push('stop')
      await intercept('stop')
    },
    startDesktop: (): void => {
      calls.push('start')
    },
    failed: (error): void => {
      errors.push(error)
    },
  })
  return {
    builder,
    calls,
    errors,
    change: (path): void => {
      builder.invalidate(developmentChanges(root, directory, join(root, path)))
    },
    intercept: (run): void => {
      intercept = run
    },
  }
}
const desktopCycle = ['desktop', 'scripts/stage-trusted-skills.ts', 'scripts/build-preload.ts', 'scripts/execution-resources.ts']

test('development invalidation rebuilds only requested layers and native inputs', async () => {
  const { builder, change, calls } = fixture()
  change('apps/desktop/src/main.ts')
  assert.deepEqual(calls, [], 'Vite readiness gates the initial build')
  builder.start()
  await builder.settled()
  assert.deepEqual(calls.splice(0), ['dependencies', ...desktopCycle, 'scripts/build-native.ts', 'stop', 'start'])
  for (const path of ['apps/desktop/src/main.ts', 'apps/desktop/scripts/build-preload.ts']) {
    change(path)
    await builder.settled()
    assert.deepEqual(calls.splice(0), [...desktopCycle, 'stop', 'start'])
  }
  for (const path of ['packages/shared/src/capabilities/jobs.ts', 'packages/contracts/src/index.ts', 'packages/typescript-config/base.json']) {
    change(path)
    await builder.settled()
    assert.deepEqual(calls.splice(0), ['dependencies', ...desktopCycle, 'stop', 'start'])
  }
  for (const path of ['apps/desktop/native/Sources/CuaNative/main.swift', 'apps/desktop/scripts/build-native.ts']) {
    change(path)
    await builder.settled()
    assert.deepEqual(calls.splice(0), [...desktopCycle, 'scripts/build-native.ts', 'stop', 'start'])
  }
  for (const path of ['packages/shared/src/capabilities/native.ts', 'pnpm-lock.yaml', 'pnpm-workspace.yaml']) {
    change(path)
    await builder.settled()
    assert.deepEqual(calls.splice(0), ['dependencies', ...desktopCycle, 'scripts/build-native.ts', 'stop', 'start'])
  }
  assert.deepEqual(developmentChanges(root, directory, join(root, 'packages/shared-other/src/native.ts')), { dependencies: false, native: false })
  builder.close()
})

test('failure keeps Electron alive, does not spin, and retries dependency/native flags on the next change', async () => {
  const { builder, change, calls, errors, intercept } = fixture()
  builder.start()
  await builder.settled()
  calls.length = 0
  intercept(async (step): Promise<void> => {
    if (step === 'scripts/build-native.ts') throw new Error('native compile failed')
  })
  change('packages/shared/src/capabilities/native.ts')
  await builder.settled()
  assert.deepEqual(calls.splice(0), ['dependencies', ...desktopCycle, 'scripts/build-native.ts'])
  assert.equal(errors.length, 1)
  await builder.settled()
  assert.deepEqual(calls, [], 'Failure must wait for a new input instead of retrying forever')
  intercept(async (): Promise<void> => {})
  change('apps/desktop/src/main.ts')
  await builder.settled()
  assert.deepEqual(calls, ['dependencies', ...desktopCycle, 'scripts/build-native.ts', 'stop', 'start'])
  builder.close()
})

test('changes during a build coalesce and never restart an intermediate artifact', async () => {
  const { builder, change, calls, intercept } = fixture()
  builder.start()
  await builder.settled()
  calls.length = 0
  const gate = deferred()
  intercept(async (step): Promise<void> => {
    if (step === 'desktop') await gate.promise
  })
  change('apps/desktop/src/main.ts')
  change('packages/contracts/src/index.ts')
  change('packages/shared/src/capabilities/native.ts')
  change('apps/desktop/src/main.ts')
  gate.resolve()
  await builder.settled()
  assert.deepEqual(calls, [...desktopCycle, 'dependencies', ...desktopCycle, 'scripts/build-native.ts', 'stop', 'start'])
  builder.close()
})

test('a change during Electron shutdown still starts the successful build before a later failure', async () => {
  const { builder, change, calls, errors, intercept } = fixture()
  builder.start()
  await builder.settled()
  calls.length = 0
  const stopping = deferred()
  const stopped = deferred()
  intercept(async (step): Promise<void> => {
    if (step === 'stop') {
      stopping.resolve()
      await stopped.promise
    }
    if (step === 'dependencies') throw new Error('new contracts do not compile')
  })
  change('apps/desktop/src/main.ts')
  await stopping.promise
  change('packages/contracts/src/index.ts')
  stopped.resolve()
  await builder.settled()
  assert.deepEqual(calls, [...desktopCycle, 'stop', 'start', 'dependencies'])
  assert.equal(errors.length, 1)
  builder.close()
})

test('closing during compilation admits no later steps or replacement process', async () => {
  const { builder, calls, intercept } = fixture()
  const gate = deferred()
  intercept(async (): Promise<void> => {
    await gate.promise
  })
  builder.start()
  builder.close()
  gate.resolve()
  await builder.settled()
  assert.deepEqual(calls, ['dependencies'])
})

test('release compilation never reuses the development incremental cache', () => {
  assert.deepEqual(desktopBuildSteps(true, false)[0]!.args, ['exec', 'tsc', '--incremental', '--tsBuildInfoFile', 'dist/.dev.tsbuildinfo'])
  assert.deepEqual(desktopBuildSteps(false, true)[0]!.args, ['exec', 'tsc'])
  assert.equal(
    desktopBuildSteps(true, false).some((step) => step.args.includes('scripts/build-native.ts')),
    false,
  )
  assert.equal(desktopBuildSteps(false, true).at(-1)!.args[0], 'scripts/build-native.ts')
})
