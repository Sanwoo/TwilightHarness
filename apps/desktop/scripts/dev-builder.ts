import { relative, sep } from 'node:path'
import { desktopBuildSteps } from './build-steps.ts'

interface Changes {
  dependencies: boolean
  native: boolean
}

/** Classify watched inputs, not emitted output, before coalescing a build cycle. */
export const developmentChanges = (root: string, directory: string, path: string): Changes => {
  const workspacePath = relative(root, path).split(sep).join('/')
  const desktopPath = relative(directory, path).split(sep).join('/')
  const dependencyConfig = ['pnpm-lock.yaml', 'pnpm-workspace.yaml', 'package.json'].includes(workspacePath)
  return {
    dependencies: dependencyConfig || /^(?:packages\/(?:shared|typescript-config))(?:\/|$)/u.test(workspacePath),
    native: dependencyConfig || desktopPath.startsWith('native/') || desktopPath === 'scripts/build-native.ts' || workspacePath === 'packages/shared/src/capabilities/native.ts',
  }
}

interface DevelopmentBuilder {
  start: () => void
  invalidate: (changes: Changes) => void
  close: () => void
  settled: () => Promise<void>
}

/** Own the existing serialized build/restart loop independently of filesystem and process adapters. */
export const createDevelopmentBuilder = (options: {
  root: string
  directory: string
  run: (command: string, args: string[], cwd: string) => Promise<void>
  stopDesktop: () => Promise<void>
  startDesktop: () => void
  failed: (error: unknown) => void
}): DevelopmentBuilder => {
  let ready = false
  let closing = false
  let dirty = true
  let nativeDirty = true
  let dependenciesDirty = true
  let building: Promise<void> | undefined
  const rebuild = (): void => {
    if (!ready || closing || building) return
    building = (async (): Promise<void> => {
      while (dirty && !closing) {
        dirty = false
        const native = nativeDirty
        nativeDirty = false
        const dependencies = dependenciesDirty
        dependenciesDirty = false
        try {
          if (dependencies) await options.run('pnpm', ['exec', 'turbo', 'run', 'build', '--filter=@workspace/shared'], options.root)
          for (const step of desktopBuildSteps({ development: true, native })) {
            if (closing) return
            await options.run(step.command, step.args, options.directory)
          }
        } catch (error: unknown) {
          nativeDirty ||= native
          dependenciesDirty ||= dependencies
          if (!closing) options.failed(error)
          continue
        }
        if (dirty || closing) continue
        await options.stopDesktop()
        if (closing) continue
        // A change during shutdown must not leave no running instance if its next build fails.
        options.startDesktop()
      }
    })().finally(() => {
      building = undefined
      if (dirty && !closing) rebuild()
    })
  }
  return {
    start: () => {
      ready = true
      rebuild()
    },
    invalidate: (changes) => {
      dirty = true
      dependenciesDirty ||= changes.dependencies
      nativeDirty ||= changes.native
      rebuild()
    },
    close: () => {
      closing = true
    },
    settled: async () => {
      while (building) await building
    },
  }
}
