import { build } from 'esbuild'
import { resolve, relative, sep, join } from 'node:path'
import assert from 'node:assert/strict'
import { execa } from 'execa'
import { mkdtemp, rm } from 'node:fs/promises'

import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import electron from 'electron'

const desktop = fileURLToPath(new URL('../', import.meta.url))
const sourceRoot = join(desktop, 'src') + sep
const outdir = join(desktop, '.runtime/storage-smoke')
const entry = join(outdir, 'main.mjs')
await build({
  entryPoints: [join(desktop, 'test/storage-smoke/main.ts')],
  outfile: entry,
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  packages: 'external',
  plugins: [
    {
      name: 'production-modules',
      setup: (builder): void => {
        builder.onResolve({ filter: /^\./ }, (args) => {
          const source = resolve(args.resolveDir, args.path)
          if (!source.startsWith(sourceRoot)) return
          const target = join(desktop, 'dist', relative(sourceRoot, source)).replace(/\.ts$/u, '.js')
          return { path: relative(outdir, target).split(sep).join('/'), external: true }
        })
      },
    },
  ],
})

const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-storage-'))
/** Run real Electron twice with the same isolated profile and bounded process lifetime. */
const launch = async (restart: boolean): Promise<void> => {
  const child = execa(electron as unknown as string, [entry, `--profile=${directory}`, ...(restart ? ['--restart'] : [])], {
    cwd: directory,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
    stdin: 'ignore',
    timeout: 120000,
    killSignal: 'SIGKILL',
  })
  let output = ''
  const receive = (chunk: Buffer): void => {
    output += chunk.toString()
    process.stdout.write(chunk)
  }
  child.nodeChildProcess.stdout!.on('data', receive)
  child.nodeChildProcess.stderr!.on('data', receive)
  try {
    await child
  } catch (error: unknown) {
    if (error instanceof Error && 'timedOut' in error && error.timedOut) {
      const stage = [...output.matchAll(/TWILIGHT_PI_STORAGE_STAGE restart=(?:true|false) phase=([a-z-]+)/gu)].at(-1)?.[1] ?? 'launch'
      throw new Error(`Storage smoke timed out (restart=${restart}, phase=${stage})`, { cause: error })
    }
    throw error
  }
  assert.ok(output.includes(`TWILIGHT_PI_STORAGE_OK restart=${restart}`))
}

try {
  await launch(false)
  await launch(true)
} finally {
  await rm(directory, { recursive: true, force: true })
}
