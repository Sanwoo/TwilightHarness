import { createDevelopmentBuilder, developmentChanges } from './dev-builder.ts'
import type { ChildProcess } from 'node:child_process'
import { execa } from 'execa'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { watch } from 'chokidar'
import electron from 'electron'
import { run, stop } from './build-process.ts'

const directory = fileURLToPath(new URL('../', import.meta.url))
const root = join(directory, '../..')
// 同一次 dev 中的 Electron 重启复用此目录；退出 dev 时删除，所以下次启动不会保留开发数据和模型配置。
const userData = await mkdtemp(join(tmpdir(), 'TwilightHarness-dev-'))
const url = 'http://127.0.0.1:5173/'
let desktop: ChildProcess | undefined
let compiler: ChildProcess | undefined
let closing = false

/** Only complete successful build cycles may replace the running Electron instance. */
const builder = createDevelopmentBuilder({
  root,
  directory,
  run: async (command, args, cwd): Promise<void> => {
    if (closing) throw new Error('Development is closing')
    try {
      await run(command, args, cwd, (child): void => {
        compiler = child
      })
    } finally {
      compiler = undefined
    }
  },
  stopDesktop: async (): Promise<void> => {
    if (desktop) await stop(desktop)
    desktop = undefined
  },
  startDesktop: (): void => {
    desktop = execa(electron as unknown as string, [directory, `--test-user-data=${userData}`], {
      cwd: directory,
      reject: false,
      cleanup: false,
      forceKillAfterDelay: false,
      windowsHide: false,
      stdio: 'inherit',
      detached: process.platform !== 'win32',
      env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, TWILIGHT_RENDERER_URL: url },
    }).nodeChildProcess
  },
  failed: (error): void => {
    console.error('Build failed; the running desktop is retained.', error)
  },
})

const watcher = watch(
  [
    ...['apps/desktop', 'packages/shared'].flatMap((workspace) => ['src', 'tsconfig.json', 'package.json'].map((path) => join(root, workspace, path))),
    join(directory, 'scripts'),
    join(directory, 'native'),
    join(directory, 'public'),
    join(directory, 'bundled'),
    join(root, 'packages/typescript-config'),
    ...['pnpm-lock.yaml', 'pnpm-workspace.yaml', 'package.json'].map((path) => join(root, path)),
  ],
  { ignoreInitial: true, ignored: (path) => /(?:^|[/\\])(?:node_modules|\.build|dist)(?:[/\\]|$)|NativeProtocol\.generated\.swift$/u.test(path) },
)
watcher.on('all', (_event, path) => {
  builder.invalidate(developmentChanges(root, directory, path))
})

/** Stop admission before draining the build and the isolated development profile. */
const cleanup = async (exitCode = 0): Promise<void> => {
  if (closing) return
  closing = true
  builder.close()
  await watcher.close()
  if (compiler) await stop(compiler)
  await builder.settled()
  if (desktop) await stop(desktop)
  await rm(userData, { recursive: true, force: true })
  process.exit(exitCode)
}
process.on('SIGINT', () => {
  void cleanup()
})
process.on('SIGTERM', () => {
  void cleanup()
})
watcher.on('error', (error) => {
  console.error(error)
  void cleanup(1)
})

const deadline = Date.now() + 30000
while (!closing) {
  try {
    if ((await fetch(url, { signal: AbortSignal.timeout(1000) })).ok) break
  } catch {
    /* Vite is still starting. */
  }
  if (Date.now() > deadline) await cleanup(1)
  await delay(200)
}
builder.start()
