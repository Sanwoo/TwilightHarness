import { build, context, type BuildOptions } from 'esbuild'
import { chmod, copyFile, cp, mkdir, readdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { executionAssets, executionEntries, executionModules } from './execution-manifest.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const options: BuildOptions = {
  bundle: true,
  platform: 'node',
  target: 'node24',
  external: ['node-pty', 'koffi', '@crowecawcaw/xa11y', '@anthropic-ai/sandbox-runtime'],
}
await Promise.all(
  executionEntries.map(async ({ source, output, format }): Promise<void> => {
    const entry: BuildOptions = {
      ...options,
      format,
      entryPoints: [join(root, source)],
      outfile: join(root, output),
      ...(format === 'cjs'
        ? { define: { 'import.meta.url': '__resourceUrl' }, banner: { js: 'const __resourceUrl = require("node:url").pathToFileURL(__filename).href;' } }
        : { packages: 'external' }),
    }
    if (process.argv.includes('--watch')) await (await context(entry)).watch()
    else await build(entry)
  }),
)
await Promise.all(
  executionAssets.map(async ({ source, output }): Promise<void> => {
    await mkdir(dirname(join(root, output)), { recursive: true })
    await copyFile(join(root, source), join(root, output))
  }),
)
await cp(join(root, 'public'), join(root, 'dist/public'), { recursive: true })
// The upstream pinned archive ships this helper without its executable bit.
const pty = join(dirname(createRequire(import.meta.url).resolve('node-pty/package.json')), 'prebuilds')
for (const target of await readdir(pty)) {
  if (target.startsWith('darwin-')) await chmod(join(pty, target, 'spawn-helper'), 0o755)
}
// QuickJS WASM for the pi-codemode sandbox is copied beside the worker entrypoints.
const piCodemode = fileURLToPath(import.meta.resolve('@earendil-works/pi-codemode'))
const quickjsWasm = createRequire(piCodemode).resolve('quickjs-wasi/quickjs.wasm')
await copyFile(quickjsWasm, join(root, 'dist/quickjs.wasm'))

// Preserve installed Runtime and plugin entrypoints after source-only renames.
await Promise.all(
  executionModules.map(async ({ source, output }): Promise<void> => {
    const module = source.replace(/^src\//u, 'dist/').replace(/\.ts$/u, '.js')
    if (module === output) return
    await mkdir(dirname(join(root, output)), { recursive: true })
    await writeFile(join(root, output), `export * from ${JSON.stringify('./' + relative(dirname(output), module).replaceAll('\\', '/'))}\n`)
  }),
)
